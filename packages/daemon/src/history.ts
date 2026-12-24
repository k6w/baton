/**
 * Run history: summaries of past runs (from the event store), Markdown/JSONL export, and
 * resume — restart a run's agents with their native session ids and re-adopt worktrees that
 * still hold unmerged work.
 */
import { existsSync } from "node:fs"
import { type EventStore, type FeedItem, formatCost, formatDuration, type RunRow, RunState, titleFromTask } from "@batonsh/kernel"
import type { AgentInfo, BatonEvent } from "@batonsh/protocol"
import { reviveWorktree } from "./gc.ts"
import { isStartingNewChat } from "./newchat.ts"
import { renderRunReport } from "./report-html.ts"
import { DAEMON_RESTARTED, type Runtime } from "./runtime.ts"
import type { UndoEntry } from "./workspace.ts"

export interface RunSummary {
  runId: string
  startedAt: number
  /** Its last event: a resumed run is as recent as what was last said in it. */
  lastActiveAt: number
  endedAt?: number
  title: string
  agents: number
  adapters: string[]
  costUsd: number
  toolCalls: number
  added: number
  removed: number
  merged: number
  current: boolean
  /** Names of the run's agents (for search). */
  agentNames: string[]
  /** A name the user gave the run (shown instead of the first prompt). */
  name?: string
  /** Pinned runs are listed first. */
  pinned?: boolean
  /** Its lead was still up when it ended, with a conversation to resume (plain `baton` continues it). */
  unfinished?: boolean
  /** This run continued an earlier run (plain `baton` auto-resumed it). */
  continued?: boolean
  /** Runs folded into this one: earlier parts of the same conversation, the latest first. */
  earlier?: string[]
}

/** What the user set on a run: a name and/or a pin (kept in the store's kv table). */
export interface RunMeta {
  name?: string
  pinned?: boolean
}

const PINNED_KEY = "runs:pinned"

function readJson<T>(rt: Runtime, key: string, fallback: T): T {
  try {
    return (JSON.parse(rt.store.getKV(key) ?? "null") as T | null) ?? fallback
  } catch {
    return fallback
  }
}

/**
 * Runs that are one conversation, each group latest first. A run resumed today goes on under its own
 * id; older versions started a new run and recorded where it came from (store.resumeLinks). When such
 * a run took over several, it belongs with the last one its lead went on with.
 */
function conversations(store: EventStore): string[][] {
  const parent = new Map(store.resumeLinks().map((l) => [l.runId, l.from]))
  const groups = new Map<string, Set<string>>()
  for (const [runId, from] of parent) {
    const all = new Set([runId, from, ...(groups.get(runId) ?? []), ...(groups.get(from) ?? [])])
    for (const id of all) groups.set(id, all)
  }
  if (!groups.size) return []
  const order = new Map(store.listRuns(Number.MAX_SAFE_INTEGER).map((r, i) => [r.runId, i]))
  return [...new Set(groups.values())].map((g) => [...g].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)))
}

/** The runs that are one conversation with `runId`, itself included, the latest first. */
export const conversationParts = (store: EventStore, runId: string): string[] => conversations(store).find((c) => c.includes(runId)) ?? [runId]

/** The lead's native session as recorded in the runs `runId` carried on (it may not have been recorded again). */
export function earlierSession(store: EventStore, runId: string): string | undefined {
  const seen = new Set([runId])
  const links = store.resumeLinks()
  for (let from = links.findLast((l) => l.runId === runId)?.from; from && !seen.has(from); ) {
    seen.add(from)
    const session = lastLead(store.query({ runId: from, types: LIFECYCLE_TYPES }))?.agent.session
    if (session) return session
    const at = from
    from = links.findLast((l) => l.runId === at)?.from
  }
  return undefined
}

export function runMeta(rt: Runtime, runId: string): RunMeta {
  return readJson<RunMeta>(rt, `runmeta:${runId}`, {})
}

/** Rename (`name: ""`/null clears it) and/or pin a run. */
export function setRunMeta(rt: Runtime, runId: string, patch: { name?: string | null; pinned?: boolean }, inParts = false): RunMeta {
  if (!rt.store.query({ runId, limit: 1 }).length) throw new Error(`no run ${runId}`)
  const meta = { ...runMeta(rt, runId) }
  if (patch.name !== undefined) {
    const name = (patch.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120)
    if (name) meta.name = name
    else delete meta.name
    // the live run's header and tab follow the name (cleared: back to the task's title)
    if (runId === rt.runId) {
      if (name) rt.setTitle(name, "user")
      else if (rt.state.titleBy === "user") {
        const auto = titleFromTask(firstPrompt(rt.store.query({ runId, types: ["turn.started"] })) ?? "")
        rt.emit({ type: "run.title", data: { title: auto, by: "auto" } })
      }
    }
  }
  if (patch.pinned !== undefined) {
    if (patch.pinned) meta.pinned = true
    else delete meta.pinned
    const pinned = new Set(readJson<string[]>(rt, PINNED_KEY, []))
    if (patch.pinned) pinned.add(runId)
    else pinned.delete(runId)
    rt.store.setKV(PINNED_KEY, JSON.stringify([...pinned]))
  }
  rt.store.setKV(`runmeta:${runId}`, JSON.stringify(meta))
  // the entry stands for the whole conversation: a name or pin on an earlier part must not come back
  if (!inParts)
    for (const id of conversations(rt.store).find((c) => c.includes(runId)) ?? []) {
      const m = runMeta(rt, id)
      if (id !== runId && ((patch.name !== undefined && m.name) || (patch.pinned !== undefined && m.pinned)))
        setRunMeta(rt, id, { ...(patch.name !== undefined ? { name: null } : {}), ...(patch.pinned !== undefined ? { pinned: false } : {}) }, true)
    }
  return meta
}

function fold(events: BatonEvent[]): RunState {
  const st = new RunState()
  // exports show a run in full, agents that stopped included
  st.trimExited = false
  for (const e of events) st.apply(e)
  return st
}

function firstPrompt(events: BatonEvent[]): string | undefined {
  for (const e of events) if (e.type === "turn.started" && e.data.prompt && !e.data.prompt.startsWith("[baton]")) return e.data.prompt
  return undefined
}

/** What a run summary is made of; everything but the tool output, so big runs stay cheap. */
const SUMMARY_TYPES = [
  "run.resumed",
  "run.ended",
  "run.title",
  "agent.spawned",
  "agent.updated",
  "agent.session",
  "agent.exited",
  "usage.updated",
  "tool.call",
  "turn.started",
  "workspace.merge",
]

const NO_TASK = "(no task)"

/** The run's title: the latest run.title, else one made from its first task. */
export function runTitle(events: BatonEvent[]): string {
  let title: string | undefined
  for (const e of events) if (e.type === "run.title" && e.data.title) title = e.data.title
  return title ?? (titleFromTask(firstPrompt(events) ?? "") || NO_TASK)
}

/** Whether this run continued an earlier run (its title was set by "resume"). */
function isContinued(events: BatonEvent[]): boolean {
  for (const e of events) if (e.type === "run.title" && e.data.by === "resume") return true
  return false
}

export function summarize(rt: Runtime, runId: string): RunSummary | undefined {
  const first = rt.store.query({ runId, limit: 1 })[0]
  if (!first) return undefined
  const events = rt.store.query({ runId, types: SUMMARY_TYPES })
  const st = fold(events)
  const diff = rt.store.diffTotals(runId)
  // a run that went on after it ended is over when it last ended
  const ended = events.findLast((e) => e.type === "run.ended" || e.type === "run.resumed")
  const merged = events.filter((e) => e.type === "workspace.merge" && e.data.status === "merged" && (e.data.files?.length ?? 0) > 0).length
  return {
    runId,
    startedAt: first.ts,
    lastActiveAt: rt.store.query({ runId, last: 1 })[0]?.ts ?? first.ts,
    endedAt: ended?.type === "run.ended" ? ended.ts : undefined,
    title: runTitle(events),
    agents: st.agents.size,
    adapters: [...new Set([...st.agents.values()].map((a) => a.adapter))],
    costUsd: st.totals.costUsd,
    toolCalls: st.totals.toolCalls,
    added: diff.added,
    removed: diff.removed,
    merged,
    current: runId === rt.runId,
    agentNames: [...new Set([...st.agents.values()].map((a) => a.name))],
    ...(runId !== rt.runId && resumableAgents(events).some((r) => r.agent.info.isOrchestrator && (r.agent.session ?? earlierSession(rt.store, runId)))
      ? { unfinished: true }
      : {}),
    ...(isContinued(events) ? { continued: true } : {}),
  }
}

/**
 * Recent conversations, the last active first, pinned ones before the rest (even when older than
 * `limit`), with the user's names and pins. Runs that older versions split when resuming are one
 * entry. Past runs don't change: their summaries are kept in the store, keyed by their last event.
 */
export function listRunSummaries(rt: Runtime, limit = 30): RunSummary[] {
  const out: RunSummary[] = []
  const rows = rt.store.listRuns(Number.MAX_SAFE_INTEGER)
  const byId = new Map(rows.map((r) => [r.runId, r]))
  const groups = new Map(conversations(rt.store).flatMap((c) => c.map((id) => [id, c] as const)))
  const pins = new Set(readJson<string[]>(rt, PINNED_KEY, []))
  const summaryOf = (r: RunRow): RunSummary | undefined => {
    if (r.runId === rt.runId) return summarize(rt, r.runId)
    const key = `summary4:${r.runId}`
    const cached = readJson<{ lastSeq: number; summary: RunSummary } | null>(rt, key, null)
    if (cached?.lastSeq === r.lastSeq) return { ...cached.summary, current: false }
    const s = summarize(rt, r.runId)
    if (s) rt.store.setKV(key, JSON.stringify({ lastSeq: r.lastSeq, summary: s }))
    return s
  }
  let shown = 0
  for (const r of rows) {
    const parts = groups.get(r.runId) ?? [r.runId]
    if (parts[0] !== r.runId) continue // shown as part of its conversation
    if (shown >= limit && !parts.some((id) => pins.has(id))) continue
    const all = parts.flatMap((id) => summaryOf(byId.get(id) as RunRow) ?? [])
    const s = all[0]
    if (!s) continue
    const metas = parts.map((id) => runMeta(rt, id))
    const name = metas.find((m) => m.name)?.name
    const pinned = metas.some((m) => m.pinned) || undefined
    // opened and closed again without a word: nothing to come back to
    if (!all.some((x) => x.current) && !name && !pinned && all.every((x) => x.agents === 0 && x.title === NO_TASK)) continue
    shown++
    out.push({ ...(all.length > 1 ? joined(all) : s), name, pinned })
  }
  // stable: pinned first, each group latest first (the order listRuns gave)
  return [...out.filter((r) => r.pinned), ...out.filter((r) => !r.pinned)]
}

/** One entry for the runs of a conversation (latest first). */
function joined(all: RunSummary[]): RunSummary {
  const sum = (f: (s: RunSummary) => number) => all.reduce((n, s) => n + f(s), 0)
  const agentNames = [...new Set(all.flatMap((s) => s.agentNames))]
  return {
    ...(all[0] as RunSummary),
    startedAt: Math.min(...all.map((s) => s.startedAt)),
    agents: agentNames.length,
    agentNames,
    adapters: [...new Set(all.flatMap((s) => s.adapters))],
    costUsd: sum((s) => s.costUsd),
    toolCalls: sum((s) => s.toolCalls),
    added: sum((s) => s.added),
    removed: sum((s) => s.removed),
    merged: sum((s) => s.merged),
    earlier: all.slice(1).map((s) => s.runId),
  }
}

/** A run's events; for a conversation older versions split over several runs, all of them as one log. */
function conversationEvents(rt: Runtime, runId: string): BatonEvent[] {
  const parts = conversations(rt.store).find((c) => c[0] === runId)
  if (!parts) return rt.store.query({ runId })
  return parts
    .flatMap((id) => rt.store.query({ runId: id }))
    .sort((a, b) => a.seq - b.seq)
    .flatMap((e) => (e.type === "agent.history" && parts.includes(e.data.fromRun) ? [] : [{ ...e, runId }]))
}

/** `redacted`: the caller redacts the text (the HTML report says so in its footer). */
export function exportRun(rt: Runtime, runId: string, format: "md" | "jsonl" | "html", opts: { redacted?: boolean } = {}): string {
  const events = conversationEvents(rt, runId)
  if (format === "jsonl") return `${events.map((e) => JSON.stringify(e)).join("\n")}\n`
  if (format === "html") return exportHtml(rt, runId, events, opts.redacted !== false)
  const st = fold(events)
  const s = summarize(rt, runId)
  const out: string[] = []
  out.push(`# ${runMeta(rt, runId).name ?? s?.title ?? runId}`, "")
  out.push(
    `- run: \`${runId}\` · started ${new Date(s?.startedAt ?? 0).toLocaleString()}${s?.endedAt ? ` · lasted ${formatDuration(s.endedAt - s.startedAt)}` : ""}`,
    `- agents: ${[...st.agents.values()].map((a) => `${a.name} (${a.adapter}${a.model ? `/${a.model}` : ""})`).join(", ")}`,
    `- ${st.totals.toolCalls} tool calls · +${st.totals.added} −${st.totals.removed} · ${formatCost(st.totals.costUsd)}`,
    "",
  )
  const name = (id?: string) => (id ? (st.agents.get(id)?.name ?? id) : "baton")
  const text = new Map<string, string>()
  for (const e of events) {
    switch (e.type) {
      case "turn.started":
        if (e.data.prompt)
          out.push(
            `### ${name(e.agentId)} ← ${e.data.prompt.startsWith("[baton]") ? "message" : "task"}`,
            "",
            `> ${e.data.prompt.split("\n").join("\n> ")}`,
            "",
          )
        break
      case "message.completed":
        if (e.data.role === "assistant" && e.data.text.trim()) out.push(`**${name(e.agentId)}:** ${e.data.text.trim()}`, "")
        text.set(e.data.messageId, e.data.text)
        break
      case "tool.call":
        out.push(`- \`${name(e.agentId)}\` ${e.data.title}`)
        break
      // `/btw`: shown to the user only, never part of the agent's conversation
      case "btw.asked":
        out.push(`- _side question (/btw) to ${e.data.agent}${e.data.path === "digest" ? ", from a summary" : ""}:_ ${e.data.question.split("\n")[0]}`)
        break
      case "btw.answered":
        out.push(
          `  - _side answer from ${name(e.data.agentId)} (not in its context):_ ${(e.data.error ?? e.data.text).split("\n").join(" ").slice(0, 600)}`,
          "",
        )
        break
      case "bus.message":
        if (e.data.kind !== "heartbeat" && e.data.kind !== "progress") out.push(`- ⇄ ${name(e.data.from)} → ${name(e.data.to)}: ${e.data.body.split("\n")[0]}`)
        break
      case "workspace.merge":
        if (e.data.status === "merged" || e.data.status === "failed" || e.data.status === "conflict")
          out.push(
            `- **merge ${e.data.status}** (${name(e.agentId)})${e.data.files?.length ? `: ${e.data.files.join(", ")}` : ""}${e.data.detail ? ` — ${e.data.detail}` : ""}`,
          )
        break
      case "review.verdict":
        out.push(`- **review** of ${name(e.data.author)} by ${name(e.data.reviewer)}: ${e.data.verdict} — ${e.data.notes.split("\n")[0]}`)
        break
      case "error":
        out.push(`- ▲ ${name(e.agentId)}: ${e.data.message}`)
        break
    }
  }
  return `${out.join("\n")}\n`
}

/** The events that say which agents a run had and how each one ended. */
export const LIFECYCLE_TYPES = ["agent.spawned", "agent.updated", "agent.session", "agent.exited", "workspace.created", "workspace.removed", "run.ended"]
/** Runs from before 0.3.7 don't list their agents in run.ended: exits this close to it were the shutdown. */
const SHUTDOWN_WINDOW_MS = 15_000

export interface PastAgent {
  info: AgentInfo
  session?: string
  workspace?: { path: string; branch?: string; base?: string; mode: string }
  /** Its worktree as last created, even when later removed (its branch may still hold its saved work). */
  lastWorkspace?: { path: string; branch?: string; base?: string; mode: string }
  exitedAt?: number
  /** When it was spawned (a run.ended before that doesn't speak for it). */
  spawnedAt?: number
  /** Resumed, and its session has not been reported yet. */
  starting?: boolean
  /** Its exit was the daemon dying, recorded when the run continued: it was still running. */
  restarted?: boolean
}

/** Every agent the lifecycle events mention, as it was last seen, plus how the run ended. */
function foldPast(events: BatonEvent[]): { agents: Map<string, PastAgent>; ended: { ts: number; agents?: string[] } | undefined } {
  const agents = new Map<string, PastAgent>()
  let ended: { ts: number; agents?: string[] } | undefined
  for (const e of events) {
    const a = e.agentId ? agents.get(e.agentId) : undefined
    switch (e.type) {
      case "agent.spawned":
        // spawned again (resumed): the same agent, whose session and worktree count until it reports new ones
        agents.delete(e.data.agentId)
        agents.set(e.data.agentId, {
          info: { ...e.data },
          spawnedAt: e.ts,
          ...(a ? { starting: true, session: a.session, workspace: a.workspace, lastWorkspace: a.lastWorkspace } : {}),
        })
        break
      case "agent.updated":
        if (a) for (const [k, v] of Object.entries(e.data)) if (v !== undefined) (a.info as Record<string, unknown>)[k] = v
        break
      case "agent.session":
        if (a) {
          a.session = e.data.sessionId
          a.starting = false
        }
        break
      case "agent.exited":
        if (a && a.exitedAt === undefined) {
          a.exitedAt = e.ts
          // a lead resumed that never got as far as its session (logged out, offline) was not stopped either
          if (e.data.reason === DAEMON_RESTARTED || (a.starting && a.info.isOrchestrator && e.data.reason !== "killed")) a.restarted = true
        }
        break
      case "workspace.created":
        if (a) a.workspace = a.lastWorkspace = e.data
        break
      case "workspace.removed":
        if (a && !e.data.kept) a.workspace = undefined
        break
      case "run.ended":
        ended = { ts: e.ts, agents: e.data.agents }
        break
    }
  }
  return { agents, ended }
}

/**
 * The agents a resume brings back: the ones still running when the run ended (or when the
 * daemon died). Agents that were killed, failed or finished before that stay gone; an agent
 * spawned again under the same name counts once, as its latest self.
 */
export function resumableAgents(events: BatonEvent[]): { oldId: string; agent: PastAgent }[] {
  const { agents, ended } = foldPast(events)
  const alive = (id: string, a: PastAgent) => {
    // run.ended lists who was running then; an agent spawned after it (a continued run) isn't on it
    if (ended?.agents && (a.spawnedAt === undefined || a.spawnedAt <= ended.ts)) return ended.agents.includes(id)
    if (a.exitedAt === undefined || a.restarted) return true
    // the shutdown window is before the end: what stopped later (the run went on) was stopped then
    return !!ended && a.exitedAt <= ended.ts && ended.ts - a.exitedAt <= SHUTDOWN_WINDOW_MS
  }
  const byName = new Map<string, { oldId: string; agent: PastAgent }>()
  for (const [oldId, agent] of agents) {
    if (!alive(oldId, agent)) continue
    // later spawns under the same name replace earlier ones
    byName.set(agent.info.isOrchestrator ? "\0lead" : agent.info.name.toLowerCase(), { oldId, agent })
  }
  return [...byName.values()]
}

/**
 * The run's merges that were never undone, oldest first, from the undo records in its
 * workspace.merge events.
 */
export function undoEntries(events: BatonEvent[]): UndoEntry[] {
  const names = new Map<string, string>()
  let out: UndoEntry[] = []
  for (const e of events) {
    if (e.type === "agent.spawned") names.set(e.data.agentId, e.data.name)
    if (e.type !== "workspace.merge" || !e.data.undo) continue
    const u = e.data.undo
    if (e.data.status === "merged" && u.before && e.agentId)
      out.push({
        agentId: e.agentId,
        agentName: names.get(e.agentId) ?? e.agentId,
        files: (e.data.files ?? []).map((path) => ({ path, added: 0, removed: 0 })),
        before: u.before,
        after: u.after,
        ...(u.prevBase ? { prevBase: u.prevBase } : {}),
        ...(u.landed ? { landed: u.landed } : {}),
      })
    else if (e.data.status === "undone") out = out.filter((x) => x.after !== u.after)
  }
  return out
}

export interface ResumeOptions {
  auto?: boolean
  force?: boolean
}

/**
 * Resume a past run: it becomes the run this daemon works on, under its own id. Its conversation is
 * on screen again (the state is its event log), new events go on in the same log, and its lead and the
 * agents still running when it ended come back as themselves, with their native sessions and
 * worktrees. The run that was open is closed like `/new` does and stays in the history. Resuming the
 * run that is open only brings back what is missing. `auto`: Baton continues it by itself (its budget then keeps
 * counting). `force`: agents of the open run that are mid-turn are stopped too (otherwise it is refused). Returns the names of the agents it started.
 */
export function resumeRun(rt: Runtime, runId: string, opts: ResumeOptions = {}): Promise<string[]> {
  // the daemon (continuing an unfinished run), the CLI and an update restart can all ask at once:
  // one resume per run, the others share it; another run waits its turn
  const cur = resuming.get(rt)
  const target = conversationOf(rt, runId)
  if (cur?.runId === target) return cur.done
  let leadUp!: () => void
  const lead = new Promise<void>((r) => {
    leadUp = r
  })
  rt.leadResuming = lead
  const start = () => doResume(rt, target, leadUp, opts)
  const done = (cur ? cur.done.then(start, start) : start()).finally(() => {
    leadUp()
    if (rt.leadResuming === lead) rt.leadResuming = undefined
    if (resuming.get(rt)?.done === done) resuming.delete(rt)
  })
  resuming.set(rt, { runId: target, done })
  return done
}

const resuming = new WeakMap<Runtime, { runId: string; done: Promise<string[]> }>()

/** The run to go on with for `runId`: itself, or the latest run that carried its conversation on. */
function conversationOf(rt: Runtime, runId: string): string {
  const parts = conversations(rt.store).find((c) => c.includes(runId)) ?? [runId]
  return parts.includes(rt.runId) ? rt.runId : (parts[0] as string)
}

/** Close the open run (its agents stop; resuming it brings them back) and open `runId` in its place. True when a conversation was left. */
async function switchRun(rt: Runtime, runId: string, opts: ResumeOptions): Promise<boolean> {
  if (isStartingNewChat(rt)) throw new Error("starting a new chat — try again in a moment")
  await rt.leadStartSettled()
  const live = [...rt.agents.values()].filter((a) => !a.closing)
  const busy = live.filter((a) => a.busy).map((a) => a.info.name)
  if (busy.length && !opts.force)
    throw new Error(
      `${busy.join(", ")} ${busy.length === 1 ? "is" : "are"} still working: wait for the turn to end or stop it (!all), then resume the other run`,
    )
  const agents = rt.agentsToResume()
  await Promise.all(live.map((a) => rt.kill(a.info.agentId)))
  // sessions written out and worktrees saved: the same agents may come back right away
  await Promise.all([...rt.agents.values()].flatMap((a) => [a.sessionClosed, a.cleanedUp]))
  if (agents.length) rt.emit({ type: "run.ended", data: { reason: "switched", agents } })
  const talked = rt.store.query({ runId: rt.runId, types: ["turn.started"], limit: 1 }).length > 0
  rt.openRun(runId, !opts.auto)
  return talked
}

async function doResume(rt: Runtime, runId: string, leadUp: () => void, opts: ResumeOptions): Promise<string[]> {
  const events = rt.store.query({ runId, types: LIFECYCLE_TYPES })
  if (!events.length) throw new Error(`no run ${runId}`)
  const left = runId !== rt.runId && (await switchRun(rt, runId, opts))
  const started: string[] = []
  // the lead first: a message typed meanwhile waits for it
  let leadError: unknown
  const lead = lastLead(events)
  if (lead)
    try {
      const name = await resumeLead(rt, runId, lead.oldId, lead.agent)
      if (name) started.push(name)
    } catch (e) {
      leadError = e
      const text = `The lead could not be brought back: ${e instanceof Error ? e.message : e}. Your next message tries its session again (/new starts a fresh conversation).`
      rt.emit({ type: "orch.note", data: { level: "warn", text } }, lead.oldId)
    }
  leadUp()
  if (left)
    rt.emit(
      { type: "orch.note", data: { level: "info", text: "Back in this conversation; the one you left is in the history (ctrl+r)." } },
      rt.state.orchestratorId,
    )
  for (const { oldId, agent } of resumableAgents(events)) {
    const info = agent.info
    if (info.isOrchestrator) continue
    if (rt.runId !== runId) return started // /new meanwhile
    // read per agent, not once: what started meanwhile (a spawn) counts too
    if ([...rt.agents.values()].some((a) => !a.closing && a.info.name.toLowerCase() === info.name.toLowerCase())) continue
    try {
      started.push((await resumeWorker(rt, runId, oldId, agent)).name)
    } catch (e) {
      const text = `${info.name} could not be brought back: ${e instanceof Error ? e.message : e}`
      rt.emit({ type: "orch.note", data: { level: "warn", text } }, rt.state.orchestratorId)
    }
  }
  // the run's merges can still be undone (their commits are pinned under refs/baton/undo/*)
  const undo = undoEntries(rt.store.query({ runId, types: ["agent.spawned", "workspace.merge"] }))
  if (undo.length) await rt.collab.workspaces.restoreUndo(undo).catch(() => 0)
  if (leadError) throw leadError
  return started
}

/**
 * Bring one past worker back: its worktree (checked out again from its branch when the folder was
 * removed, saved work included), then a new agent resuming its native session (or, where that can't
 * be resumed, a fresh one carrying its checkpoint). Throws when it can't start.
 */
export async function resumeWorker(rt: Runtime, runId: string, oldId: string, agent: PastAgent): Promise<AgentInfo> {
  const info = agent.info
  // it may have stopped a moment ago: its worktree is saved and let go first
  await rt.agents.get(oldId)?.cleanedUp
  // a worktree retired when the agent exited (its work saved on its branch) is no longer its "workspace",
  // but the branch is still there: reviveWorktree checks it out again, or finds nothing and a fresh one is made
  const ws = agent.workspace ?? agent.lastWorkspace
  if (ws?.mode === "worktree" && !existsSync(ws.path) && ws.branch)
    await reviveWorktree(rt.projectRoot, ws.path, ws.branch, rt.config.workspace).catch((e) =>
      rt.emit({ type: "log", data: { level: "warn", message: `resume ${info.name}: ${e instanceof Error ? e.message : e}` } }),
    )
  const adopt = ws?.mode === "worktree" && existsSync(ws.path) ? ws : undefined
  return rt.spawn({
    adapter: info.adapter,
    name: info.name,
    label: info.label,
    model: info.model,
    ...(info.effort ? { effort: info.effort } : {}),
    role: info.role,
    // a planning agent's approval reads "ask" (Baton holds it there): it goes back to the one it had
    approval: ((info.mode === "plan" && info.planApproval) || info.approval) as never,
    // still planning when the run stopped: it comes back read-only until you approve its plan
    ...(info.mode === "plan" ? { mode: "plan" as const } : {}),
    resumeId: agent.session,
    // a session that can't be resumed starts fresh with its checkpoint, worktree state and task
    restore: { runId, agentId: oldId },
    adoptWorkspace: adopt ? { path: adopt.path, branch: adopt.branch, base: adopt.base } : undefined,
  })
}

/** The latest worker of `runId` called `name`, alive or not (for `/revive`). */
export function pastWorker(events: BatonEvent[], name: string): { oldId: string; agent: PastAgent } | undefined {
  const found = [...foldPast(events).agents].filter(([, a]) => !a.info.isOrchestrator && a.info.name.toLowerCase() === name.toLowerCase())
  const last = found.at(-1)
  return last ? { oldId: last[0], agent: last[1] } : undefined
}

/** The run's lead as it last was, still up at the end or not: resuming a run is going on with it. */
function lastLead(events: BatonEvent[]): { oldId: string; agent: PastAgent } | undefined {
  const last = [...foldPast(events).agents].filter(([, a]) => a.info.isOrchestrator).at(-1)
  return last && { oldId: last[0], agent: last[1] }
}

/** Bring the run's lead back with its own conversation (native session). Its name, or undefined when a lead is up already. */
async function resumeLead(rt: Runtime, runId: string, oldId: string, agent: PastAgent): Promise<string | undefined> {
  if (rt.orchestrator()) return undefined
  const info = agent.info
  const params = {
    adapter: info.adapter,
    model: info.model,
    ...(info.effort ? { effort: info.effort } : {}),
    label: info.label,
    resumeId: agent.session ?? earlierSession(rt.store, runId),
    // a session that is gone starts fresh: that is said on its pane, and it gets a brief of the conversation
    restore: { runId, agentId: oldId },
  }
  await rt.agents.get(oldId)?.cleanedUp
  try {
    return (await rt.spawnLead(params)).info.name
  } catch (e) {
    rt.leadToRetry = params
    throw e
  }
}

/** History is for reading back: long outputs and diffs are cut to what a card shows. */
const HISTORY_OUTPUT = 2000
const HISTORY_DIFF_LINES = 60

export function slimItem(it: FeedItem): FeedItem {
  if (it.kind !== "tool") return it
  return {
    ...it,
    ...(it.output && it.output.length > HISTORY_OUTPUT ? { output: it.output.slice(-HISTORY_OUTPUT) } : {}),
    diffs: it.diffs.map((d) => (d.lines.length > HISTORY_DIFF_LINES ? { ...d, lines: d.lines.slice(0, HISTORY_DIFF_LINES) } : d)),
  }
}

// ───────────────────────────── HTML export ─────────────────────────────

/** A run as one self-contained, shareable page (report-html.ts). */
function exportHtml(rt: Runtime, runId: string, events: BatonEvent[], redacted: boolean): string {
  const s = summarize(rt, runId)
  return renderRunReport(events, {
    runId,
    title: runMeta(rt, runId).name ?? s?.title ?? runId,
    projectName: rt.state.projectName,
    ...(s?.startedAt ? { startedAt: s.startedAt } : {}),
    ...(s?.endedAt ? { endedAt: s.endedAt } : {}),
    ...(s ? { merged: s.merged } : {}),
    redacted,
  })
}
