/**
 * Run history: summaries of past runs (from the event store), Markdown/JSONL export, and
 * resume — restart a run's agents with their native session ids and re-adopt worktrees that
 * still hold unmerged work.
 */
import { existsSync } from "node:fs"
import { type FeedItem, formatCost, formatDuration, RunState, titleFromTask } from "@batonsh/kernel"
import type { AgentInfo, BatonEvent } from "@batonsh/protocol"
import { reviveWorktree } from "./gc.ts"
import { renderRunReport } from "./report-html.ts"
import { type AgentRuntime, DAEMON_RESTARTED, type Runtime } from "./runtime.ts"
import type { UndoEntry } from "./workspace.ts"

export interface RunSummary {
  runId: string
  startedAt: number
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

export function runMeta(rt: Runtime, runId: string): RunMeta {
  return readJson<RunMeta>(rt, `runmeta:${runId}`, {})
}

/** Rename (`name: ""`/null clears it) and/or pin a run. */
export function setRunMeta(rt: Runtime, runId: string, patch: { name?: string | null; pinned?: boolean }): RunMeta {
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

/** The run's title: the latest run.title, else one made from its first task. */
export function runTitle(events: BatonEvent[]): string {
  let title: string | undefined
  for (const e of events) if (e.type === "run.title" && e.data.title) title = e.data.title
  return title ?? (titleFromTask(firstPrompt(events) ?? "") || "(no task)")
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
  const merged = events.filter((e) => e.type === "workspace.merge" && e.data.status === "merged" && (e.data.files?.length ?? 0) > 0).length
  return {
    runId,
    startedAt: first.ts,
    endedAt: events.find((e) => e.type === "run.ended")?.ts,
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
    ...(runId !== rt.runId && resumableAgents(events).some((r) => r.agent.info.isOrchestrator && r.agent.session) ? { unfinished: true } : {}),
    ...(isContinued(events) ? { continued: true } : {}),
  }
}

/**
 * Recent runs, pinned ones first (even when older than `limit`), with the user's names and pins.
 * Past runs don't change: their summaries are kept in the store, keyed by their last event.
 */
export function listRunSummaries(rt: Runtime, limit = 30): RunSummary[] {
  const out: RunSummary[] = []
  const rows = rt.store.listRuns(limit)
  const listed = new Set(rows.map((r) => r.runId))
  const pinned = readJson<string[]>(rt, PINNED_KEY, []).filter((id) => !listed.has(id))
  const extra = pinned.length ? rt.store.listRuns(Number.MAX_SAFE_INTEGER).filter((r) => pinned.includes(r.runId)) : []
  for (const r of [...rows, ...extra]) {
    const key = `summary3:${r.runId}`
    let s: RunSummary | undefined
    if (r.runId !== rt.runId) {
      const cached = readJson<{ lastSeq: number; summary: RunSummary } | null>(rt, key, null)
      if (cached?.lastSeq === r.lastSeq) s = { ...cached.summary, current: false }
    }
    if (!s) {
      s = summarize(rt, r.runId)
      if (!s) continue
      if (r.runId !== rt.runId) rt.store.setKV(key, JSON.stringify({ lastSeq: r.lastSeq, summary: s }))
    }
    const meta = runMeta(rt, r.runId)
    out.push({ ...s, name: meta.name, pinned: meta.pinned })
  }
  // stable: pinned first, each group newest first (the order listRuns gave)
  return [...out.filter((r) => r.pinned), ...out.filter((r) => !r.pinned)]
}

/** `redacted`: the caller redacts the text (the HTML report says so in its footer). */
export function exportRun(rt: Runtime, runId: string, format: "md" | "jsonl" | "html", opts: { redacted?: boolean } = {}): string {
  const events = rt.store.query({ runId })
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
        agents.set(e.data.agentId, { info: { ...e.data }, spawnedAt: e.ts })
        break
      case "agent.updated":
        if (a) for (const [k, v] of Object.entries(e.data)) if (v !== undefined) (a.info as Record<string, unknown>)[k] = v
        break
      case "agent.session":
        if (a) a.session = e.data.sessionId
        break
      case "agent.exited":
        if (a && a.exitedAt === undefined) {
          a.exitedAt = e.ts
          if (e.data.reason === DAEMON_RESTARTED) a.restarted = true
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
    return !!ended && ended.ts - a.exitedAt <= SHUTDOWN_WINDOW_MS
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
 * workspace.merge events. `ids` maps an old agent id to the agent that resumed it.
 */
export function undoEntries(events: BatonEvent[], ids: Map<string, string> = new Map()): UndoEntry[] {
  const names = new Map<string, string>()
  let out: UndoEntry[] = []
  for (const e of events) {
    if (e.type === "agent.spawned") names.set(e.data.agentId, e.data.name)
    if (e.type !== "workspace.merge" || !e.data.undo) continue
    const u = e.data.undo
    if (e.data.status === "merged" && u.before && e.agentId)
      out.push({
        agentId: ids.get(e.agentId) ?? e.agentId,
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

/**
 * Resume a past run in the current daemon: the agents that were still running when it ended
 * come back with their native sessions (adapters that support resume) and their worktrees.
 * Only lifecycle events and each agent's latest events are read, so a big run resumes quickly.
 */
export function resumeRun(rt: Runtime, runId: string): Promise<string[]> {
  // the daemon (continuing an unfinished run), the CLI and an update restart can all ask at once:
  // one resume per run at a time, the others share it
  const runs = resuming.get(rt) ?? new Map<string, Promise<string[]>>()
  resuming.set(rt, runs)
  const inFlight = runs.get(runId)
  if (inFlight) return inFlight
  const p = doResume(rt, runId).finally(() => {
    if (runs.get(runId) === p) runs.delete(runId)
  })
  runs.set(runId, p)
  return p
}

const resuming = new WeakMap<Runtime, Map<string, Promise<string[]>>>()

async function doResume(rt: Runtime, runId: string): Promise<string[]> {
  const events = rt.store.query({ runId, types: LIFECYCLE_TYPES })
  if (!events.length) throw new Error(`no run ${runId}`)
  const history = (oldId: string, newId: string) => {
    // the old feed as the screen showed it, rebuilt from the agent's latest events only
    const st = new RunState()
    const spawned = events.find((e) => e.type === "agent.spawned" && e.data.agentId === oldId)
    if (spawned) st.apply(spawned)
    for (const e of rt.store.query({ runId, agentId: oldId, last: HISTORY_EVENTS })) st.apply(e)
    const items = st.feed(oldId).items.slice(-HISTORY_ITEMS).map(slimItem)
    if (items.length) rt.emit({ type: "agent.history", data: { fromRun: runId, items: items as unknown as Record<string, unknown>[] } }, newId)
  }
  const started: string[] = []
  const ids = new Map<string, string>()
  // the run it continues names this one (a "continue" typed next is no title)
  // skip title update when continuing the same run (daemon restart)
  if (runId !== rt.runId) {
    const past = runMeta(rt, runId).name ?? runTitle(rt.store.query({ runId, types: ["run.title", "turn.started"] }))
    if (past !== "(no task)") rt.setTitle(past, "resume")
  }
  // the team's PLAN carries over to the run that continues it
  try {
    rt.planDoc.adopt(runId)
  } catch {}
  // read per agent, not once: what started meanwhile (another resume, a spawn) counts too
  const live = () => new Set([...rt.agents.values()].filter((a) => !a.closing).map((a) => a.info.name.toLowerCase()))
  // the lead first: a message typed meanwhile waits for it instead of starting a fresh lead
  const resumable = resumableAgents(events).sort((x, y) => Number(!!y.agent.info.isOrchestrator) - Number(!!x.agent.info.isOrchestrator))
  for (const { oldId, agent } of resumable) {
    const info = agent.info
    if (info.isOrchestrator) {
      const r = await resumeLead(rt, runId, oldId, agent)
      if (!r.shown) history(oldId, r.lead.info.agentId)
      if (r.started) started.push(r.lead.info.name)
      continue
    }
    if (live().has(info.name.toLowerCase())) continue
    try {
      const a = await resumeWorker(rt, runId, oldId, agent)
      ids.set(oldId, a.agentId)
      history(oldId, a.agentId)
      started.push(a.name)
    } catch (e) {
      rt.emit({ type: "log", data: { level: "warn", message: `resume ${info.name}: ${e instanceof Error ? e.message : e}` } })
    }
  }
  // the run's merges can still be undone (their commits are pinned under refs/baton/undo/*)
  const merges = rt.store.query({ runId, types: ["agent.spawned", "workspace.merge"] })
  const undo = undoEntries(merges, ids)
  if (undo.length) await rt.collab.workspaces.restoreUndo(undo).catch(() => 0)
  return started
}

/**
 * Bring one past worker back: its worktree (checked out again from its branch when the folder was
 * removed, saved work included), then a new agent resuming its native session (or, where that can't
 * be resumed, a fresh one carrying its checkpoint). Throws when it can't start.
 */
export async function resumeWorker(rt: Runtime, runId: string, oldId: string, agent: PastAgent): Promise<AgentInfo> {
  const info = agent.info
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

/**
 * Bring a past run's lead back with its own conversation (native session). A lead that is
 * already up makes way unless it is busy: showing the old transcript on a lead that has a
 * different conversation is what made "continue" land in a new chat. A busy lead keeps its
 * conversation and gets a brief of the resumed one with its next message.
 */
async function resumeLead(rt: Runtime, runId: string, oldId: string, agent: PastAgent): Promise<{ lead: AgentRuntime; started: boolean; shown?: boolean }> {
  const info = agent.info
  const restore = { runId, agentId: oldId }
  const params = {
    adapter: info.adapter,
    model: info.model,
    ...(info.effort ? { effort: info.effort } : {}),
    label: info.label,
    resumeId: agent.session,
    restore,
  }
  const ours = (a: AgentRuntime) => a.restoredFrom?.runId === runId && a.restoredFrom.agentId === oldId
  const prior = rt.orchestrator()
  // this run is already back (resumed twice): nothing to do
  if (prior && ours(prior)) return { lead: prior, started: false, shown: true }
  // (a lead someone else is starting right now is waited for, not doubled)
  const cur = await rt.spawnLead(params)
  if (ours(cur)) return { lead: cur, started: true }
  if (agent.session && cur.session?.resumeId() === agent.session) return { lead: cur, started: false }
  const note = (id: string, text: string) => rt.emit({ type: "orch.note", data: { level: "info", text } }, id)
  if (cur.busy) {
    cur.restoreBrief = restore
    note(cur.info.agentId, "The lead is busy, so it keeps its current conversation: its next message comes with a brief of the resumed run's conversation.")
    return { lead: cur, started: false }
  }
  const talked = rt.store.query({ runId: rt.runId, agentId: cur.info.agentId, types: ["turn.started"], limit: 1 }).length > 0
  await rt.kill(cur.info.agentId)
  const lead = await rt.spawnLead(params)
  if (talked && ours(lead))
    note(lead.info.agentId, "Switched the lead to the resumed run's conversation; what you said to the lead before stays in this run's history (ctrl+r).")
  return { lead, started: ours(lead) }
}

/** How much of each agent's earlier conversation a resume brings back. */
const HISTORY_ITEMS = 150
/** The events read per agent to rebuild it (its latest ones). */
const HISTORY_EVENTS = 4000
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
