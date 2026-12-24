/**
 * `/btw`: ask an agent's context a side question without it ever knowing.
 *
 * The target keeps working: its turn is not interrupted, steered or queued behind, nothing goes
 * to its inbox and nothing is added to its session. The answer is shown to the user only, as
 * `btw.*` events that carry no envelope agentId (so the agent's feed, checkpoints and delivery
 * never see them; `btw.delta` is live-only, never stored).
 *
 * Two ways to answer:
 *   fork   — the live session answers from a throwaway fork of itself (AgentSession.sideQuestion):
 *            the agent's full context as of its last completed point, read-only, discarded after.
 *   digest — the agent is asleep / gone, or its adapter can't fork: a fresh throwaway session of
 *            the same adapter and model gets a summary Baton builds from its own record of the
 *            agent (task, todo, checkpoint, changed files, recent messages and tool calls).
 *
 * Follow-ups to the same agent continue the side thread (earlier Q&A is folded into the next
 * question) until it is closed. One side question at a time per target; the run budget applies.
 */
import { existsSync } from "node:fs"
import type { AgentEvent, AgentSession, SessionConfig } from "@batonsh/protocol"
import { newId } from "@batonsh/protocol"
import { formatCheckpoint, originalTask } from "./checkpoints.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"

export type BtwPath = "fork" | "digest"

/** What the side answer is told (on top of the agent's own context). */
export const BTW_SYSTEM =
  "This is a side question from the user (/btw), asked while you keep working. Answer it briefly from what you already know about your work so far. " +
  "Do not change anything: no edits, no commands, no messages to anyone; do not continue your task here. This answer is not part of your conversation."

/** A digest answer gives up after this long. */
export const BTW_TIMEOUT_MS = 3 * 60_000
/** How long `/btw` typed in the web view waits for its answer (it has no panel to stream into). */
export const btwLimits = { remoteWaitMs: 60_000 }
const DIGEST_CHARS = 14_000
const ITEM_CHARS = 1200

interface Turn {
  question: string
  answer: string
}

interface Thread {
  threadId: string
  agentId: string
  agent: string
  turns: Turn[]
  closed: boolean
  running?: { btwId: string; abort: AbortController; done: Promise<{ text: string; error?: string }> }
}

interface BtwState {
  threads: Map<string, Thread>
}

const states = new WeakMap<Runtime, BtwState>()
function stateOf(rt: Runtime): BtwState {
  let s = states.get(rt)
  if (!s) {
    s = { threads: new Map() }
    states.set(rt, s)
    // shutdown and /new end every side thread: running forks and throwaway sessions are stopped
    rt.store.subscribe((e) => {
      if (e.type === "run.ended") queueMicrotask(() => closeAllBtw(rt))
    })
  }
  return s
}

export interface BtwAsk {
  question: string
  /** Agent name / id (an optional leading @); default: the lead. */
  target?: string
  /** Continue this side thread (default: the open thread with that agent, else a new one). */
  threadId?: string
  who?: string
}

export interface BtwStarted {
  btwId: string
  threadId: string
  agentId: string
  agent: string
  path: BtwPath
  /** Settles once the answer (or its error) was emitted, with it. */
  done: Promise<{ text: string; error?: string }>
}

/** `/btw [@agent] question` → target + question. A first word naming a live agent is the target. */
export function parseBtw(rt: Runtime, rest: string): { target?: string; question: string } {
  const text = rest.trim()
  const m = /^@?([\w.:*-]+)[,:]?\s+([\s\S]+)$/.exec(text)
  if (m && (text.startsWith("@") || rt.findAgent(m[1] as string))) {
    const name = m[1] as string
    if (text.startsWith("@") && !rt.findAgent(name) && !/^(lead|orchestrator)$/i.test(name)) throw new Error(`no agent "${name}"`)
    return { target: name, question: (m[2] as string).trim() }
  }
  if (/^@\S+$/.test(text)) throw new Error("usage: /btw [@agent] <question>")
  return { question: text }
}

function resolveTarget(rt: Runtime, target?: string): AgentRuntime {
  const name = target?.replace(/^@/, "").trim()
  if (!name || /^(lead|orchestrator)$/i.test(name)) {
    const lead = rt.orchestrator()
    if (!lead) throw new Error("there is no orchestrator yet to ask — /btw @<agent> asks a worker")
    return lead
  }
  const a = rt.findAgent(name)
  if (!a) throw new Error(`no agent "${name}"`)
  return a
}

/** Can this agent's live session answer from a fork right now? */
function forkable(a: AgentRuntime): AgentSession | undefined {
  const s = a.session
  if (!s || a.closing || a.sleeping || typeof s.sideQuestion !== "function") return undefined
  return s
}

/** The side thread's earlier Q&A folded in front of the new question. */
export function sideText(turns: Turn[], question: string): string {
  if (!turns.length) return question
  const earlier = turns.map((t, i) => `Q${i + 1}: ${t.question}\nA${i + 1}: ${t.answer}`).join("\n\n")
  return `Earlier side questions in this thread (for context):\n\n${earlier}\n\nNew side question: ${question}`
}

/** Ask. Returns once the question is accepted; the answer streams as btw.delta / btw.answered. */
export function askBtw(rt: Runtime, ask: BtwAsk): BtwStarted {
  const question = ask.question.trim()
  if (!question) throw new Error("usage: /btw [@agent] <question>")
  const st = stateOf(rt)
  let thread = ask.threadId ? st.threads.get(ask.threadId) : undefined
  if (ask.threadId && (!thread || thread.closed)) throw new Error(`side thread ${ask.threadId} is closed`)
  const a = thread ? rt.agents.get(thread.agentId) : resolveTarget(rt, ask.target)
  if (!a) throw new Error("that agent is gone")
  const budget = rt.config.budget.run_usd
  if (budget && rt.state.budgetSpentUsd >= budget)
    throw new Error(`budget exceeded ($${rt.state.budgetSpentUsd.toFixed(2)} of $${budget.toFixed(2)}) — /btw is paused until the budget is raised`)
  for (const t of st.threads.values())
    if (t.agentId === a.info.agentId && t.running) throw new Error(`a /btw to ${a.info.name} is still answering — wait for it (or close it)`)
  if (!thread) {
    thread = [...st.threads.values()].reverse().find((t) => t.agentId === a.info.agentId && !t.closed)
    if (!thread) {
      thread = { threadId: newId("btwt"), agentId: a.info.agentId, agent: a.info.name, turns: [], closed: false }
      st.threads.set(thread.threadId, thread)
    }
  }
  const btwId = newId("btw")
  const session = forkable(a)
  const path: BtwPath = session ? "fork" : "digest"
  const th = thread
  rt.emit({
    type: "btw.asked",
    data: { btwId, threadId: th.threadId, agentId: a.info.agentId, agent: a.info.name, question, path, ...(ask.who ? { author: ask.who } : {}) },
  })
  const abort = new AbortController()
  const done = answer(rt, a, th, btwId, question, session, abort.signal)
  th.running = { btwId, abort, done }
  return { btwId, threadId: th.threadId, agentId: a.info.agentId, agent: a.info.name, path, done }
}

async function answer(rt: Runtime, a: AgentRuntime, th: Thread, btwId: string, question: string, session: AgentSession | undefined, signal: AbortSignal) {
  const started = Date.now()
  const text = sideText(th.turns, question)
  let streamed = ""
  const onDelta = (t: string) => {
    if (!t || signal.aborted) return
    streamed += t
    rt.store.append(rt.runId, { type: "btw.delta", data: { btwId, threadId: th.threadId, text: t } }, { live: true, trusted: true })
  }
  let out: { text: string; costUsd?: number; error?: string; path?: BtwPath }
  // closing the thread ends the answer now, whether or not the adapter honours the signal
  const aborted = new Promise<never>((_, rej) => {
    if (signal.aborted) rej(new Error("closed"))
    signal.addEventListener("abort", () => rej(new Error("closed")), { once: true })
  })
  aborted.catch(() => {})
  try {
    if (session) {
      try {
        out = await Promise.race([session.sideQuestion!({ text, systemPrompt: BTW_SYSTEM, signal, onDelta }), aborted])
      } catch (e) {
        if (signal.aborted) throw e
        // the fork failed (an adapter quirk, the session ended meanwhile): answer from the digest
        rt.emit({ type: "log", data: { level: "warn", message: `/btw ${a.info.name}: fork failed (${errText(e)}); answering from a summary` } })
        if (streamed) onDelta("\n\n— the fork failed; answering from Baton's summary instead —\n\n")
        out = { ...(await Promise.race([digestAnswer(rt, a, text, signal, onDelta), aborted])), path: "digest" }
      }
    } else out = await Promise.race([digestAnswer(rt, a, text, signal, onDelta), aborted])
  } catch (e) {
    out = { text: streamed, error: signal.aborted ? "closed" : errText(e) }
  }
  const final = out.text || streamed
  if (!out.error && final) th.turns.push({ question, answer: final })
  th.running = undefined
  const result = { text: final, ...(out.error ? { error: out.error } : {}) }
  rt.emit({
    type: "btw.answered",
    data: {
      btwId,
      threadId: th.threadId,
      agentId: a.info.agentId,
      text: final,
      ms: Date.now() - started,
      ...(out.costUsd ? { costUsd: out.costUsd } : {}),
      ...(out.error ? { error: out.error } : {}),
      ...(out.path ? { path: out.path } : {}),
    },
  })
  return result
}

/** Close a side thread: a running answer is stopped, follow-ups start a new thread. */
export function closeBtw(rt: Runtime, threadId: string): boolean {
  const th = stateOf(rt).threads.get(threadId)
  if (!th || th.closed) return false
  th.closed = true
  th.running?.abort.abort()
  stateOf(rt).threads.delete(threadId)
  rt.emit({ type: "btw.closed", data: { threadId } })
  return true
}

/** Close every side thread (shutdown, /new). */
export function closeAllBtw(rt: Runtime): void {
  for (const id of [...stateOf(rt).threads.keys()]) closeBtw(rt, id)
}

/** The side threads with an answer still running (tests, shutdown). */
export function runningBtw(rt: Runtime): Promise<unknown>[] {
  return [...stateOf(rt).threads.values()].flatMap((t) => (t.running ? [t.running.done] : []))
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const clip = (s: string, n = ITEM_CHARS) => (s.length > n ? `${s.slice(0, n)}… [cut]` : s)

/** What Baton knows about an agent, for an answer that can't come from its own context. */
export function buildDigest(rt: Runtime, a: AgentRuntime): string {
  const id = a.info.agentId
  const view = rt.state.agents.get(id)
  const out: string[] = []
  const who = [a.info.adapter, a.info.model, a.info.role, a.info.isOrchestrator ? "the orchestrator (lead)" : "a worker"].filter(Boolean).join(" · ")
  out.push(`# ${a.info.name} (${who})\nStatus: ${view?.status ?? "unknown"}${a.info.label ? ` · task label: ${a.info.label}` : ""}`)
  const task = originalTask(rt, rt.runId, id) ?? (a.restoredFrom ? originalTask(rt, a.restoredFrom.runId, a.restoredFrom.agentId) : undefined)
  if (task) out.push(`## Its task\n${task}`)
  const plan = view?.planEntries
  if (plan?.length)
    out.push(`## Its todo list\n${plan.map((p) => `- [${p.status === "completed" ? "x" : p.status === "in_progress" ? "~" : " "}] ${p.content}`).join("\n")}`)
  try {
    const cps = rt.checkpoints.latestFor(a)
    if (cps.length) out.push(cps.map((cp) => `## ${formatCheckpoint(cp)}`).join("\n\n"))
  } catch {}
  const ws = rt.state.workspaces.get(id)
  if (ws?.files.length) out.push(`## Files it changed (${ws.path})\n${ws.files.map((f) => `- ${f.path} (+${f.added} −${f.removed})`).join("\n")}`)
  const lines: string[] = []
  let size = 0
  const items = rt.state.feed(id).items
  for (let i = items.length - 1; i >= 0 && size < DIGEST_CHARS; i--) {
    const it = items[i]!
    let line: string | undefined
    if (it.kind === "user" && it.text.trim()) line = `**${it.from && it.from !== "user" ? it.from : "User"} → it:** ${clip(it.text.trim())}`
    else if (it.kind === "message" && it.role === "assistant" && it.text.trim()) line = `**${a.info.name}:** ${clip(it.text.trim())}`
    else if (it.kind === "tool") line = `- tool ${it.status}: ${clip(it.title, 200)}${it.summary ? ` — ${clip(it.summary, 200)}` : ""}`
    else if (it.kind === "bus" && it.body.trim()) line = `**${it.direction === "in" ? `${it.from} → it` : `it → ${it.to}`}:** ${clip(it.body.trim(), 600)}`
    else if (it.kind === "error") line = `- error: ${clip(it.text, 300)}`
    if (!line) continue
    lines.unshift(line)
    size += line.length
  }
  out.push(`## Its recent activity (oldest first)\n${lines.length ? lines.join("\n") : "(nothing recorded)"}`)
  return out.join("\n\n")
}

/**
 * Options that make a throwaway session read-only whatever the project's settings say, per adapter
 * family. Others must surface every permission request (they are all refused).
 */
export const READ_ONLY_OPTIONS: Record<string, Record<string, unknown>> = {
  // no tools at all; no settings sources (so no project allow-rules or hooks), no MCP, one turn
  claude: { tools: [], settingSources: [], strictMcpConfig: true, maxTurns: 1, permissionMode: "default" },
  codex: { sandbox: "read-only", approvalPolicy: "untrusted", shellDiffs: false },
}

/**
 * The digest session's config, built from scratch: the agent's model, binary, env and provider (to
 * run as it does), never its options or args (a bypass mode, allow rules), bus or resume id.
 */
export function digestConfig(a: AgentRuntime, cwd: string): SessionConfig {
  const from = a.startCfg
  const family = a.adapter.family
  const readOnly = READ_ONLY_OPTIONS[family]
  if (!readOnly && !a.caps.permissions && family !== "mock")
    throw new Error(`${a.info.adapter} can't be held read-only for a side answer (it decides permissions itself)`)
  // the mock is in-process and never touches files: its pacing options are kept (demo, tests)
  const options = family === "mock" ? { ...(from?.options ?? {}), fork: false } : (readOnly ?? {})
  return {
    agentId: newId("btwa"),
    name: `${a.info.name}-btw`,
    cwd,
    ...(a.info.model ? { model: a.info.model } : {}),
    ...(from?.provider ? { provider: from.provider } : {}),
    ...(from?.env ? { env: from.env } : {}),
    ...(from?.command ? { command: from.command } : {}),
    systemPrompt: BTW_SYSTEM,
    mcpServers: [],
    approval: "ask",
    options,
  }
}

/** A fresh throwaway session of the agent's adapter answers from the digest; nothing it asks is allowed. */
async function digestAnswer(
  rt: Runtime,
  a: AgentRuntime,
  text: string,
  signal: AbortSignal,
  onDelta: (t: string) => void,
): Promise<{ text: string; costUsd?: number }> {
  const digest = buildDigest(rt, a)
  const cwd = [a.startCfg?.cwd, rt.state.workspaces.get(a.info.agentId)?.path, a.info.cwd].find((p): p is string => !!p && existsSync(p)) ?? rt.projectRoot
  const cfg = digestConfig(a, cwd)
  const prompt =
    `You are answering a side question about the agent "${a.info.name}" on its behalf. You don't have its conversation: below is Baton's summary of what it has done so far. ` +
    `Answer from that summary (say so when it doesn't tell); keep it short; change nothing.\n\n---\n${digest}\n---\n\n${text}`
  const ac = new AbortController()
  const stop = () => ac.abort()
  signal.addEventListener("abort", stop, { once: true })
  let session: AgentSession | undefined
  let msg = ""
  let completed = ""
  let cost: number | undefined
  let settle!: (err?: string) => void
  const ended = new Promise<string | undefined>((res) => {
    settle = res
  })
  // a request raised before start() returned is refused as soon as the session is known
  const early: ((s: AgentSession) => Promise<void> | undefined)[] = []
  const refuse = (f: (s: AgentSession) => Promise<void> | undefined) => {
    if (session) void f(session)?.catch(() => {})
    else early.push(f)
  }
  const onEvent = (ev: AgentEvent) => {
    switch (ev.type) {
      case "message.delta":
        if (ev.data.role === "assistant") {
          msg += ev.data.text
          onDelta(ev.data.text)
        }
        break
      case "message.completed":
        if (ev.data.role === "assistant") {
          if (!msg) onDelta(ev.data.text)
          else if (ev.data.text.startsWith(msg) && ev.data.text.length > msg.length) onDelta(ev.data.text.slice(msg.length))
          completed += (completed ? "\n\n" : "") + ev.data.text
          msg = ""
        }
        break
      case "usage.updated":
        if (ev.data.costUsd !== undefined) cost = ev.data.mode === "delta" ? (cost ?? 0) + ev.data.costUsd : ev.data.costUsd
        break
      case "permission.requested":
        // read-only: whatever it asks to do is refused
        refuse((s) => s.respondPermission(ev.data.requestId, null))
        break
      case "question.requested":
        refuse((s) => s.answerQuestion?.(ev.data.requestId, null))
        break
      case "turn.completed":
        settle()
        break
      case "turn.interrupted":
        settle("interrupted")
        break
      case "agent.exited":
        settle(ev.data.reason ?? "exited")
        break
      case "error":
        if (ev.data.fatal) settle(ev.data.message)
        break
    }
  }
  const timer = setTimeout(() => settle("timed out"), BTW_TIMEOUT_MS)
  signal.addEventListener("abort", () => settle("closed"), { once: true })
  try {
    session = await a.adapter.start(cfg, { emit: onEvent, log: () => {}, signal: ac.signal })
    for (const f of early.splice(0)) void f(session)?.catch(() => {})
    if (signal.aborted) throw new Error("closed")
    await session.prompt({ text: prompt })
    const err = await ended
    if (err && !completed && !msg) throw new Error(err)
    return { text: completed || msg, ...(cost ? { costUsd: cost } : {}) }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", stop)
    await session?.close().catch(() => {})
    ac.abort()
  }
}
