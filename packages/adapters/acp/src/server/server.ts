/**
 * Baton as an ACP agent (`baton acp`): an editor that speaks the Agent Client Protocol (Zed, …)
 * drives a whole Baton team as if it were one agent.
 *
 *   initialize      → capabilities (no auth); starts opening the project's daemon
 *   session/new     → the project's Baton run (the session id is the run id)
 *   session/load    → that run again (the current one, or a past one resumed from history)
 *   session/prompt  → input to the lead; ends once the whole team is idle
 *   session/update  ← the lead's messages and thoughts, every agent's tool calls (workers' prefixed
 *                     with their name), workers' replies as thoughts, the task plan as the plan
 *   session/request_permission ← approvals the daemon's policy left to a person, the lead's plan,
 *                     agents' multiple-choice questions
 *   session/cancel  → interrupt every agent that is working
 *
 * The server talks to the daemon through the SDK client; the caller decides how a project's daemon
 * is opened (and, when the connection closes, what to stop: see packages/cli/src/acp-server.ts).
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import * as acp from "@agentclientprotocol/sdk"
import { BATON_VERSION, type BatonEvent, type EventData } from "@batonsh/protocol"
import type { BatonClient, LiveRun } from "../../../../sdk/src/client.ts"
import { acpKind, acpPermissionOptions, acpPlan, acpToolContent, acpToolId, hasAudio, imageExt, promptText } from "./map.ts"

export interface OpenedProject {
  client: BatonClient
  /** This server started the daemon (nobody else was using the project). */
  started: boolean
}

export interface BatonAcpOptions {
  /** Open the Baton daemon for the project that contains `cwd`, starting one if none runs. */
  open(cwd: string): Promise<OpenedProject>
  /** The project to open as soon as the client initializes (it saves the wait on session/new). */
  defaultRoot?: string
  /** Diagnostics (stderr: stdout carries the protocol). */
  log?: (msg: string) => void
  /** How long the whole team must stay idle before a prompt turn ends (ms, default 2500). */
  settleMs?: number
  /** A prompt nobody started working on by then ends (the lead failed to start, say) (ms, default 120 000). */
  startTimeoutMs?: number
  /** Wait before forwarding an approval: the daemon's policy settles most at once (ms, default 150). */
  permissionDelayMs?: number
}

export interface Project {
  root: string
  client: BatonClient
  live: LiveRun
  started: boolean
  /** A prompt from this server made the team work (what to stop when the editor goes). */
  prompted: boolean
}

interface Turn {
  started: boolean
  cancelled: boolean
  timer?: ReturnType<typeof setTimeout>
  startTimer?: ReturnType<typeof setTimeout>
  finish(reason: acp.StopReason): void
  fail(err: Error): void
}

interface Session {
  /** The id the editor knows (the run id when it was created or loaded). */
  id: string
  /** The Baton run it follows. */
  runId: string
  project: Project
  turn?: Turn
  lastLeadMessage?: string
  lastPlan: string
  /** Questions to the editor in flight, by Baton request id. */
  asked: Map<string, AbortController>
}

const BUSY = new Set(["busy", "starting", "awaiting_approval"])

export class BatonAcpServer {
  /** Projects by the folder they were asked for, and by their root (one connection per project). */
  private projects = new Map<string, Promise<Project>>()
  private byRoot = new Map<string, Promise<Project>>()
  private sessions = new Map<string, Session>()
  private conn?: acp.AgentConnection
  private readonly settleMs: number
  private readonly permissionDelayMs: number
  private readonly startTimeoutMs: number
  /** Permission asks waiting out permissionDelayMs (cleared on close). */
  private permissionTimers = new Set<ReturnType<typeof setTimeout>>()

  constructor(private opts: BatonAcpOptions) {
    this.settleMs = opts.settleMs ?? 2500
    this.permissionDelayMs = opts.permissionDelayMs ?? 150
    this.startTimeoutMs = opts.startTimeoutMs ?? 120_000
  }

  /** The ACP agent app (handlers only): `connect(stream)` serves one client. */
  app(): acp.AgentApp {
    return acp
      .agent({ name: "baton" })
      .onRequest("initialize", (c) => this.initialize(c.params))
      .onRequest("authenticate", () => ({}))
      .onRequest("session/new", (c) => this.newSession(c.params))
      .onRequest("session/load", (c) => this.loadSession(c.params))
      .onRequest("session/prompt", (c) => this.prompt(c.params))
      .onNotification("session/cancel", (c) => this.cancel(c.params.sessionId))
  }

  /** Serve one ACP client on `stream`; resolves when it is gone. */
  connect(stream: acp.Stream): acp.AgentConnection {
    this.conn = this.app().connect(stream)
    return this.conn
  }

  /** Every project this server opened (the caller stops what it started). */
  async opened(): Promise<Project[]> {
    const out: Project[] = []
    for (const p of this.projects.values()) {
      const proj = await p.catch(() => undefined)
      if (proj && !out.includes(proj)) out.push(proj)
    }
    return out
  }

  /** The editor is gone: end open turns, interrupt the work this server's prompts started. */
  async close(): Promise<void> {
    for (const t of this.permissionTimers) clearTimeout(t)
    this.permissionTimers.clear()
    for (const s of this.sessions.values()) if (s.turn) s.turn.finish("cancelled")
    for (const p of await this.opened()) {
      if (p.prompted && !p.client.closed) await this.interruptAll(p)
      await p.live.stop().catch(() => {})
    }
  }

  private log(msg: string) {
    this.opts.log?.(msg)
  }

  // ── handlers ──

  private initialize(params: acp.InitializeRequest): acp.InitializeResponse {
    if (this.opts.defaultRoot) void this.project(this.opts.defaultRoot).catch((e) => this.log(`baton acp: ${errText(e)}`))
    return {
      protocolVersion: Math.min(params.protocolVersion, acp.PROTOCOL_VERSION),
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
      },
      authMethods: [],
      agentInfo: { name: "baton", title: "Baton", version: BATON_VERSION },
    }
  }

  private async newSession(params: acp.NewSessionRequest): Promise<acp.NewSessionResponse> {
    const p = await this.project(params.cwd)
    // a second thread on the same project: start a fresh Baton conversation (like /new)
    const current = p.live.state.runId
    const ours = [...this.sessions.values()].some((s) => s.project === p && s.runId === current)
    if (ours && hasConversation(p)) {
      const r = await p.client.submit("/new")
      if (!(await until(() => p.live.state.runId !== current, 10_000)))
        throw acp.RequestError.internalError(undefined, r.output ?? "Baton could not start a new conversation")
    }
    const runId = p.live.state.runId
    this.sessions.set(runId, { id: runId, runId, project: p, lastPlan: "", asked: new Map() })
    return { sessionId: runId }
  }

  private async loadSession(params: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse> {
    const p = await this.project(params.cwd)
    if (p.live.state.runId !== params.sessionId) {
      const { runs } = await p.client.call("runs.list", { limit: 500 })
      if (!runs.some((r) => r.runId === params.sessionId)) throw acp.RequestError.resourceNotFound(params.sessionId)
      // a past run: its agents come back (with their conversation) in the current run
      await p.client.call("run.resume", { runId: params.sessionId })
    }
    const s: Session = { id: params.sessionId, runId: p.live.state.runId, project: p, lastPlan: "", asked: new Map() }
    this.sessions.set(s.id, s)
    // replay the conversation with the lead
    const lead = p.live.state.orchestratorId
    if (lead)
      for (const item of p.live.state.feed(lead).items) {
        if (item.kind === "user") await this.update(s, { sessionUpdate: "user_message_chunk", content: { type: "text", text: item.text } })
        else if (item.kind === "message")
          await this.update(s, {
            sessionUpdate: item.role === "thought" ? "agent_thought_chunk" : "agent_message_chunk",
            content: { type: "text", text: `${item.text}\n\n` },
          })
      }
    await this.sendPlan(s)
    return {}
  }

  private async prompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
    const s = this.session(params.sessionId)
    if (s.turn) throw acp.RequestError.invalidRequest(undefined, "a prompt is already running in this session")
    const p = s.project
    const text = promptText(params.prompt, (data, mimeType, n) => saveImage(p.root, data, mimeType, n))
    if (hasAudio(params.prompt))
      await this.update(s, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "(audio isn't supported: Baton passed on the rest of your message)\n\n" },
      })
    if (!text) return { stopReason: "end_turn" }
    p.prompted = true
    let resolveTurn!: (r: acp.StopReason) => void
    let rejectTurn!: (e: Error) => void
    const done = new Promise<acp.StopReason>((resolve, reject) => {
      resolveTurn = resolve
      rejectTurn = reject
    })
    const turn: Turn = {
      started: false,
      cancelled: false,
      finish: (reason) => {
        clearTimeout(turn.timer)
        clearTimeout(turn.startTimer)
        if (s.turn === turn) s.turn = undefined
        resolveTurn(reason)
      },
      fail: (err) => {
        clearTimeout(turn.timer)
        clearTimeout(turn.startTimer)
        if (s.turn === turn) s.turn = undefined
        rejectTurn(err)
      },
    }
    s.turn = turn
    // routed to the lead, but nobody ever starts working (it failed to come up): don't leave the editor waiting
    turn.startTimer = setTimeout(() => {
      if (s.turn !== turn || turn.started || this.teamBusy(p)) return
      void this.update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n\n⚠ Baton's lead did not start working on this.\n" } })
      turn.finish("end_turn")
    }, this.startTimeoutMs)
    // not awaited: the turn may end (start timeout, cancel, the daemon going away) while the daemon is still answering
    void (async () => {
      try {
        const r = await p.client.submit(text)
        if (s.turn !== turn) return
        // a /command answered right away, or nothing to deliver to
        if (r.output) await this.update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: r.output } })
        if (r.shell)
          await this.update(s, {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `\`\`\`\n$ ${r.shell.command}\n${r.shell.output}\n\`\`\`` },
          })
        if (!r.routedTo.length && !this.teamBusy(p)) turn.finish("end_turn")
        else this.checkSettled(s)
      } catch (e) {
        turn.fail(e instanceof Error ? e : new Error(String(e)))
      }
    })()
    return { stopReason: await done }
  }

  private async cancel(sessionId: string) {
    const s = this.sessions.get(sessionId)
    if (!s?.turn) return
    s.turn.cancelled = true
    for (const ctrl of s.asked.values()) ctrl.abort()
    await this.interruptAll(s.project)
    s.turn?.finish("cancelled")
  }

  // ── Baton → editor ──

  private async project(cwd: string): Promise<Project> {
    const known = this.projects.get(cwd)
    if (known) return known
    const opening = (async () => {
      const { client, started } = await this.opts.open(cwd)
      const root = client.projectRoot
      // the same project under another folder name (a subfolder, a symlink): keep one connection. The
      // entry is set right after open() with no await in between, so two openings never wait on each other
      const same = this.byRoot.get(root)
      if (same) {
        client.close()
        const o = await same
        // the duplicate may be the one that started the daemon: the survivor must stop it at the end
        if (started) o.started = true
        return o
      }
      const building = (async () => {
        const live = await client.live()
        const p: Project = { root, client, live, started, prompted: false }
        live.onEvent((e) => this.onEvent(p, e))
        client.onClose((reason) => {
          for (const s of this.sessions.values())
            if (s.project === p && s.turn) s.turn.fail(acp.RequestError.internalError(undefined, `the Baton daemon went away (${reason})`))
          for (const [k, v] of this.projects) if (v === opening) this.projects.delete(k)
          if (this.byRoot.get(root) === building) this.byRoot.delete(root)
        })
        return p
      })()
      this.byRoot.set(root, building)
      building.catch(() => {
        if (this.byRoot.get(root) === building) this.byRoot.delete(root)
        client.close()
      })
      return building
    })()
    this.projects.set(cwd, opening)
    opening.catch(() => this.projects.delete(cwd))
    return opening.catch((e) => {
      throw acp.RequestError.internalError(undefined, `could not open Baton for ${cwd}: ${errText(e)}`)
    })
  }

  private session(id: string): Session {
    const s = this.sessions.get(id)
    if (!s) throw acp.RequestError.resourceNotFound(id)
    if (s.runId !== s.project.live.state.runId)
      throw acp.RequestError.invalidRequest(undefined, "this Baton conversation has ended (a newer one started): open a new thread")
    return s
  }

  /** The session following the project's current run (the newest one if several do). */
  private current(p: Project): Session | undefined {
    let found: Session | undefined
    for (const s of this.sessions.values()) if (s.project === p && s.runId === p.live.state.runId) found = s
    return found
  }

  private update(s: Session, update: acp.SessionUpdate): Promise<void> {
    if (!this.conn || this.conn.signal.aborted) return Promise.resolve()
    return this.conn.client.notify("session/update", { sessionId: s.id, update }).catch((e) => this.log(`baton acp: update failed: ${errText(e)}`))
  }

  private onEvent(p: Project, e: BatonEvent) {
    const s = this.current(p)
    if (!s) return
    try {
      this.forward(s, e)
    } catch (err) {
      this.log(`baton acp: ${e.type}: ${errText(err)}`)
    }
    if (s.turn) {
      if (e.type === "turn.started") s.turn.started = true
      // the lead failed before it got going (its error was shown above): the turn is over
      const lead = !e.agentId || e.agentId === p.live.state.orchestratorId
      if (
        !s.turn.started &&
        lead &&
        ((e.type === "error" && (!!e.agentId || e.data.fatal)) || (e.type === "agent.exited" && !!e.agentId)) &&
        !this.teamBusy(p)
      ) {
        s.turn.finish("end_turn")
        return
      }
      this.checkSettled(s)
    }
  }

  private forward(s: Session, e: BatonEvent) {
    const state = s.project.live.state
    const agentId = e.agentId ?? ""
    const lead = !!agentId && agentId === state.orchestratorId
    const name = state.agents.get(agentId)?.name ?? agentId
    switch (e.type) {
      case "message.delta": {
        const d = e.data as EventData<"message.delta">
        if (!lead || d.role === "user" || !d.text) return
        if (d.role === "thought") {
          void this.update(s, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: d.text } })
          return
        }
        const sep = s.lastLeadMessage && s.lastLeadMessage !== d.messageId ? "\n\n" : ""
        s.lastLeadMessage = d.messageId
        void this.update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: sep + d.text } })
        return
      }
      case "message.completed": {
        const d = e.data as EventData<"message.completed">
        if (lead || d.role !== "assistant" || !d.text.trim()) return
        void this.update(s, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: `\n**${name}:** ${d.text}\n` } })
        return
      }
      case "tool.call": {
        const d = e.data as EventData<"tool.call">
        void this.update(s, {
          sessionUpdate: "tool_call",
          toolCallId: acpToolId(agentId, d.toolCallId),
          title: lead ? d.title : `${name}: ${d.title}`,
          kind: acpKind(d.kind),
          status: d.status ?? "pending",
          ...(d.locations?.length ? { locations: d.locations.map((l) => ({ path: l.path, ...(l.line != null ? { line: l.line } : {}) })) } : {}),
          ...(d.rawInput !== undefined ? { rawInput: d.rawInput } : {}),
        })
        return
      }
      case "tool.update": {
        const d = e.data as EventData<"tool.update">
        const content =
          acpToolContent(d.content) ?? (d.summary ? [{ type: "content" as const, content: { type: "text" as const, text: d.summary } }] : undefined)
        void this.update(s, {
          sessionUpdate: "tool_call_update",
          toolCallId: acpToolId(agentId, d.toolCallId),
          ...(d.status ? { status: d.status } : {}),
          ...(d.title ? { title: lead ? d.title : `${name}: ${d.title}` } : {}),
          ...(content ? { content } : {}),
          ...(d.rawOutput !== undefined ? { rawOutput: d.rawOutput } : {}),
        })
        return
      }
      case "error": {
        const d = e.data as EventData<"error">
        if (agentId && !lead) return
        void this.update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n\n⚠ ${d.message}\n` } })
        return
      }
      case "plan.updated":
        if (lead) void this.sendPlan(s)
        return
      case "task.created":
      case "task.state":
      case "task.updated":
        void this.sendPlan(s)
        return
      case "task.plan": {
        const d = e.data as EventData<"task.plan">
        if (d.status === "proposed") void this.askPlan(s, d.planId, d.notes)
        else s.asked.get(`plan/${d.planId}`)?.abort()
        return
      }
      case "permission.requested": {
        const d = e.data as EventData<"permission.requested">
        // the policy settles most (Baton's own tools, allow rules) at once: ask only about what's left
        const t = setTimeout(() => {
          this.permissionTimers.delete(t)
          if (state.approvals.has(d.requestId)) void this.askPermission(s, agentId, name, lead, d)
        }, this.permissionDelayMs)
        this.permissionTimers.add(t)
        return
      }
      case "permission.resolved":
      case "question.answered": {
        const d = e.data as { requestId: string }
        s.asked.get(d.requestId)?.abort()
        return
      }
      case "question.requested":
        void this.askQuestions(s, agentId, e.data as EventData<"question.requested">)
        return
    }
  }

  private async sendPlan(s: Session) {
    const state = s.project.live.state
    const lead = state.orchestratorId ? state.agents.get(state.orchestratorId) : undefined
    const entries = acpPlan(state.orderedTasks(), lead?.planEntries, (id) => state.agents.get(id)?.name ?? state.findAgent(id)?.name)
    const key = JSON.stringify(entries)
    if (key === s.lastPlan) return
    s.lastPlan = key
    await this.update(s, { sessionUpdate: "plan", entries })
  }

  /** Put a question to the editor; `null` when it was cancelled (by either side) or failed. */
  private async ask(s: Session, key: string, req: Omit<acp.RequestPermissionRequest, "sessionId">): Promise<string | null> {
    if (!this.conn || this.conn.signal.aborted) return null
    const ctrl = new AbortController()
    s.asked.get(key)?.abort()
    s.asked.set(key, ctrl)
    try {
      const res = await this.conn.client.request("session/request_permission", { sessionId: s.id, ...req }, { cancellationSignal: ctrl.signal })
      if (ctrl.signal.aborted) return null
      return res.outcome.outcome === "selected" ? res.outcome.optionId : null
    } catch (e) {
      if (!ctrl.signal.aborted) this.log(`baton acp: permission request failed: ${errText(e)}`)
      return null
    } finally {
      if (s.asked.get(key) === ctrl) s.asked.delete(key)
    }
  }

  private async askPermission(s: Session, agentId: string, name: string, lead: boolean, d: EventData<"permission.requested">) {
    const state = s.project.live.state
    const options = acpPermissionOptions(d.options)
    const picked = await this.ask(s, d.requestId, {
      toolCall: {
        toolCallId: d.toolCallId ? acpToolId(agentId, d.toolCallId) : `${agentId}/permission-${d.requestId}`,
        title: lead ? d.title : `${name}: ${d.title}`,
        ...(d.kind ? { kind: acpKind(d.kind) } : {}),
        status: "pending",
        ...(d.command || d.detail ? { content: [{ type: "content", content: { type: "text", text: d.command ?? d.detail ?? "" } }] } : {}),
      },
      options,
    })
    if (!state.approvals.has(d.requestId)) return // answered elsewhere meanwhile (TUI, policy, timeout)
    // The editor picked one of the agent's own options; null (cancelled, or "Reject") denies. A request
    // without options of its own was shown Baton's generic Allow / Reject: allow takes the agent's first allow option.
    let optionId: string | null = picked
    if (!d.options.length)
      optionId = picked === "allow" ? (state.approvals.get(d.requestId)?.options.find((o) => o.kind.startsWith("allow"))?.optionId ?? null) : null
    await s.project.client.respond(agentId, d.requestId, optionId).catch((e) => this.log(`baton acp: ${errText(e)}`))
  }

  private async askPlan(s: Session, planId: string, notes?: string) {
    const state = s.project.live.state
    const tasks = state.orderedTasks()
    const text = [notes, ...tasks.map((t, i) => `${i + 1}. ${t.title}`)].filter(Boolean).join("\n")
    const picked = await this.ask(s, `plan/${planId}`, {
      toolCall: {
        toolCallId: `plan/${planId}`,
        title: "Approve the lead's plan",
        kind: "think",
        status: "pending",
        content: [{ type: "content", content: { type: "text", text } }],
      },
      options: [
        { optionId: "approve", name: "Approve", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    })
    if (picked === null || state.plan?.planId !== planId || state.plan.status !== "proposed") return
    await s.project.client.call("plan.decide", { approved: picked === "approve" }).catch((e) => this.log(`baton acp: ${errText(e)}`))
  }

  private async askQuestions(s: Session, agentId: string, d: EventData<"question.requested">) {
    const answers: Record<string, string> = {}
    for (const [i, q] of d.questions.entries()) {
      const picked = await this.ask(s, d.requestId, {
        toolCall: { toolCallId: `${agentId}/question-${d.requestId}-${i}`, title: q.question, kind: "other", status: "pending" },
        options: [
          ...q.options.map((o, j) => ({ optionId: String(j), name: o.description ? `${o.label} — ${o.description}` : o.label, kind: "allow_once" as const })),
          { optionId: "skip", name: "Don't answer", kind: "reject_once" as const },
        ],
      })
      const label = picked !== null && picked !== "skip" ? q.options[Number(picked)]?.label : undefined
      if (!s.project.live.state.questions.has(d.requestId)) return // answered elsewhere
      if (label === undefined) {
        await s.project.client.answerQuestion(agentId, d.requestId, null).catch((e) => this.log(`baton acp: ${errText(e)}`))
        return
      }
      answers[q.question] = label
    }
    await s.project.client.answerQuestion(agentId, d.requestId, answers).catch((e) => this.log(`baton acp: ${errText(e)}`))
  }

  // ── turns ──

  private teamBusy(p: Project): boolean {
    const st = p.live.state
    for (const a of st.agents.values()) if (BUSY.has(a.status)) return true
    return st.approvals.size > 0 || st.questions.size > 0 || st.plan?.status === "proposed"
  }

  /** A turn ends once the team has worked and then stayed idle for `settleMs` (results hand work back to the lead). */
  private checkSettled(s: Session) {
    const t = s.turn
    if (!t || t.cancelled) return
    const busy = this.teamBusy(s.project)
    if (busy) t.started = true
    if (t.timer) clearTimeout(t.timer)
    t.timer = undefined
    if (busy || !t.started) return
    t.timer = setTimeout(() => {
      if (s.turn === t && !this.teamBusy(s.project)) t.finish("end_turn")
    }, this.settleMs)
  }

  private async interruptAll(p: Project) {
    const busy = [...p.live.state.agents.values()].filter((a) => BUSY.has(a.status))
    await Promise.allSettled(busy.map((a) => p.client.interrupt(a.agentId)))
  }
}

/** Newline-delimited JSON-RPC over a byte stream pair (stdio): what `BatonAcpServer.connect` takes. */
export function ndJsonStream(output: WritableStream<Uint8Array>, input: ReadableStream<Uint8Array>): acp.Stream {
  return acp.ndJsonStream(output, input)
}

function hasConversation(p: Project): boolean {
  const st = p.live.state
  return st.agents.size > 0 || (st.orchestratorId ? st.feed(st.orchestratorId).items.length > 0 : false)
}

async function until(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > deadline) return false
    await Bun.sleep(20)
  }
  return true
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

let imageSeq = 0

/** An ACP image's bytes, saved where the daemon attaches images from (.baton/attachments). */
function saveImage(root: string, data: string, mimeType: string, n: number): string | undefined {
  try {
    const base = join(root, ".baton", "attachments")
    const dir = join(base, `acp-${Date.now().toString(36)}-${++imageSeq}`)
    mkdirSync(dir, { recursive: true })
    if (!existsSync(join(base, ".gitignore"))) writeFileSync(join(base, ".gitignore"), "*\n")
    const file = join(dir, `image-${n}.${imageExt(mimeType)}`)
    writeFileSync(file, Buffer.from(data, "base64"))
    return file
  } catch {
    return undefined
  }
}
