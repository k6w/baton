/**
 * Worker checkpoints: "where I am" saved so a crash, a respawn or a session that couldn't be
 * resumed continues instead of re-deriving everything from the worktree.
 *
 * - Agents save one with the `checkpoint(note)` bus tool. Baton asks for one every
 *   `workspace.checkpoint_every_s` of busy time, when a turn ends with uncommitted work, and when
 *   the context window is nearly full (a steer while busy, otherwise a note read with the next
 *   message).
 * - Baton also writes automatic ones from its own state (todo list, last message head, files
 *   changed) at the same moments, so agents that can't call tools (no MCP) have one too.
 * - Stored per agent in the run state dir (`.baton/run/checkpoints/<agentId>.json`: the latest
 *   one the agent wrote, the latest automatic one, and a short history).
 * - A worker that comes back in a fresh session (no resume, or resume failed) gets the latest
 *   checkpoint, its worktree's `git status` / diff stat and its original task with its first prompt.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { formatDuration, projectPaths, RunState } from "@batonsh/kernel"
import { type BatonEvent, newId, runCapture } from "@batonsh/protocol"
import type { AgentRuntime, Runtime } from "./runtime.ts"

export interface Checkpoint {
  at: number
  runId: string
  agentId: string
  name: string
  note: string
  /** Written by Baton from its own state (the agent didn't call the tool). */
  auto?: boolean
  /** Why it was taken: interval, turn-end, context, tool. */
  reason?: string
}

export interface CheckpointFile {
  agentId: string
  name: string
  /** The latest one the agent wrote itself. */
  latest?: Checkpoint
  /** The latest automatic one. */
  auto?: Checkpoint
  /** Newest last, both kinds. */
  history: Checkpoint[]
}

const HISTORY = 20
const MAX_NOTE = 8000
/** Share of the context window in use from which an agent is asked to checkpoint (once per checkpoint). */
const CONTEXT_PCT = 85
/** A turn-end ask is skipped when a checkpoint is this fresh. */
const FRESH_MS = 60_000

export const CHECKPOINT_ASK =
  '[baton] Checkpoint time: call the baton checkpoint tool now with "where I am": goal, done so far, files touched, next steps, open questions (a few lines each). Then carry on; no reply needed.'

export const checkpointDir = (root: string) => join(projectPaths(root).run, "checkpoints")
const fileOf = (root: string, agentId: string) => join(checkpointDir(root), `${agentId.replace(/[^\w.-]/g, "_")}.json`)

export function readCheckpoints(root: string, agentId: string): CheckpointFile | undefined {
  const path = fileOf(root, agentId)
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, "utf8")) as CheckpointFile
  } catch {
    return undefined
  }
}

export function writeCheckpoint(root: string, cp: Checkpoint): CheckpointFile {
  const cur = readCheckpoints(root, cp.agentId) ?? { agentId: cp.agentId, name: cp.name, history: [] }
  const next: CheckpointFile = {
    ...cur,
    name: cp.name,
    ...(cp.auto ? { auto: cp } : { latest: cp }),
    history: [...cur.history, cp].slice(-HISTORY),
  }
  mkdirSync(checkpointDir(root), { recursive: true })
  const path = fileOf(root, cp.agentId)
  // written whole, then moved into place: a crash mid-write never leaves half a file
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2))
  renameSync(tmp, path)
  return next
}

/** The agent's own latest checkpoint, and Baton's automatic one when it is newer. */
export function bestCheckpoints(f: CheckpointFile | undefined): Checkpoint[] {
  if (!f) return []
  const out: Checkpoint[] = []
  if (f.latest) out.push(f.latest)
  if (f.auto && (!f.latest || f.auto.at > f.latest.at)) out.push(f.auto)
  return out
}

export function formatCheckpoint(cp: Checkpoint, now = Date.now()): string {
  const age = formatDuration(Math.max(0, now - cp.at))
  return `${cp.auto ? "Automatic checkpoint (Baton, from what it saw)" : "Your checkpoint"}, ${age} ago:\n${cp.note.trim()}`
}

interface Track {
  /** Busy time since the last checkpoint (or ask). */
  busyMs: number
  /** The current turn started then (clock time). */
  busySince?: number
  lastAt: number
  /** Asked about a nearly full context already (until the next checkpoint). */
  ctxAsked?: boolean
  turnStartedAt?: number
}

export class Checkpoints {
  /** The clock (tests inject one). */
  now: () => number = () => Date.now()
  private track = new Map<string, Track>()

  constructor(private rt: Runtime) {}

  private everyMs(): number {
    return (this.rt.config.workspace.checkpoint_every_s ?? 300) * 1000
  }

  private t(agentId: string): Track {
    let t = this.track.get(agentId)
    if (!t) {
      t = { busyMs: 0, lastAt: this.now() }
      this.track.set(agentId, t)
    }
    return t
  }

  /** Busy-time bookkeeping and the turn-end / context checks (called for every stored agent event). */
  onEvent(a: AgentRuntime, e: BatonEvent): void {
    if (a.info.isOrchestrator) return
    const t = this.t(a.info.agentId)
    switch (e.type) {
      case "turn.started":
        t.busySince ??= this.now()
        t.turnStartedAt = this.now()
        break
      case "turn.completed":
      case "turn.interrupted":
        if (t.busySince !== undefined) t.busyMs += this.now() - t.busySince
        t.busySince = undefined
        if (this.everyMs() > 0 && !a.closing) void this.atTurnEnd(a).catch(() => {})
        break
      case "usage.updated": {
        if (this.everyMs() <= 0 || t.ctxAsked) break
        const u = this.rt.state.agents.get(a.info.agentId)?.usage
        const pct = u?.contextPct ?? (u?.contextTokens !== undefined && u.contextLimit ? (u.contextTokens / u.contextLimit) * 100 : undefined)
        if (pct !== undefined && pct >= CONTEXT_PCT) {
          t.ctxAsked = true
          this.ask(a, "context")
        }
        break
      }
    }
  }

  /**
   * `/clear` or `/compact`: the conversation the per-conversation state was about is gone (or
   * summarised), so the nearly-full-context ask may fire again when the new context fills up.
   */
  contextReset(agentId: string): void {
    const t = this.track.get(agentId)
    if (!t) return
    t.ctxAsked = false
    t.turnStartedAt = undefined
  }

  /** Busy time so far (the running turn included). */
  busyMs(agentId: string, now = this.now()): number {
    const t = this.track.get(agentId)
    if (!t) return 0
    return t.busyMs + (t.busySince !== undefined ? now - t.busySince : 0)
  }

  /** The interval check (watchdog timer): workers busy for checkpoint_every_s since their last checkpoint are asked. Returns their names. */
  tick(now = this.now()): string[] {
    const every = this.everyMs()
    if (every <= 0) return []
    const asked: string[] = []
    for (const a of this.rt.agents.values()) {
      if (a.closing || a.info.isOrchestrator || a.held || !a.session) continue
      if (this.busyMs(a.info.agentId, now) < every) continue
      this.ask(a, "interval")
      asked.push(a.info.name)
    }
    return asked
  }

  /** Ask `a` to checkpoint (a steer while busy, else read with its next message); agents without the bus get an automatic one. */
  ask(a: AgentRuntime, reason: string): void {
    const t = this.t(a.info.agentId)
    t.busyMs = 0
    if (t.busySince !== undefined) t.busySince = this.now()
    t.lastAt = this.now()
    // Baton's own snapshot first: there is one even if the agent never answers
    this.auto(a, reason)
    if (!a.caps.mcp) return
    if (a.busy && a.caps.steer && a.session?.steer) {
      void this.rt.promptAgent(a.info.agentId, CHECKPOINT_ASK, { from: "baton", delivery: "steer", expectResult: false }).catch(() => {})
      return
    }
    // idle (or can't steer): a quiet note read along with the next message, never a turn of its own
    if (a.inbox.some((m) => m.from === "baton" && m.body === CHECKPOINT_ASK)) return
    a.inbox.push({ messageId: newId("msg"), from: "baton", fromName: "baton", kind: "chat", body: CHECKPOINT_ASK, ts: this.now(), quiet: true })
  }

  /** A turn ended with uncommitted work in a worktree and no fresh checkpoint: ask for one. */
  private async atTurnEnd(a: AgentRuntime): Promise<void> {
    const id = a.info.agentId
    const ws = this.rt.state.workspaces.get(id)
    if (ws?.mode !== "worktree") return
    const t = this.t(id)
    if (this.now() - t.lastAt < FRESH_MS) return
    const r = await runCapture(["git", "status", "--porcelain"], { cwd: ws.path, timeoutMs: 10_000 }).catch(() => undefined)
    if (r?.code !== 0 || !r.stdout.trim() || a.closing) return
    this.ask(a, "turn-end")
  }

  /** Save a checkpoint the agent wrote (the checkpoint tool). */
  save(a: AgentRuntime, note: string, reason = "tool"): Checkpoint {
    const text = note.trim()
    if (!text) throw new Error("note is required: goal, done so far, files touched, next steps, open questions")
    const cp: Checkpoint = {
      at: this.now(),
      runId: this.rt.runId,
      agentId: a.info.agentId,
      name: a.info.name,
      note: text.length > MAX_NOTE ? `${text.slice(0, MAX_NOTE)}… [truncated]` : text,
      reason,
    }
    this.store(a, cp)
    const t = this.t(a.info.agentId)
    t.busyMs = 0
    if (t.busySince !== undefined) t.busySince = this.now()
    t.lastAt = this.now()
    t.ctxAsked = false
    // asked and answered: the queued reminder is moot
    const i = a.inbox.findIndex((m) => m.from === "baton" && m.body === CHECKPOINT_ASK)
    if (i >= 0) a.inbox.splice(i, 1)
    return cp
  }

  /** Baton's own checkpoint from what it saw: the todo list, the last message's head, files changed. */
  auto(a: AgentRuntime, reason: string): Checkpoint | undefined {
    const note = autoNote(this.rt, a)
    if (!note) return undefined
    const cp: Checkpoint = { at: this.now(), runId: this.rt.runId, agentId: a.info.agentId, name: a.info.name, note, auto: true, reason }
    this.store(a, cp)
    return cp
  }

  private store(a: AgentRuntime, cp: Checkpoint): void {
    try {
      writeCheckpoint(this.rt.projectRoot, cp)
    } catch (e) {
      this.rt.emit({ type: "log", data: { level: "warn", message: `checkpoint for ${a.info.name}: ${e instanceof Error ? e.message : e}` } }, a.info.agentId)
    }
    this.rt.emit({ type: "agent.checkpoint", data: { note: cp.note.slice(0, 600), ...(cp.auto ? { auto: true } : {}), reason: cp.reason } }, a.info.agentId)
  }

  /**
   * The checkpoints that say where `a` is: across its own file, the one it continues (`from`) and
   * the agent it was resumed from — the newest one it wrote, plus Baton's newest automatic one if later.
   */
  latestFor(a: AgentRuntime, from?: { agentId: string }): Checkpoint[] {
    const ids = [...new Set([from?.agentId, a.info.agentId, a.restoredFrom?.agentId].filter((x): x is string => !!x))]
    const merged: CheckpointFile = { agentId: a.info.agentId, name: a.info.name, history: [] }
    for (const id of ids) {
      const f = readCheckpoints(this.rt.projectRoot, id)
      if (!f) continue
      if (f.latest && (!merged.latest || f.latest.at > merged.latest.at)) merged.latest = f.latest
      if (f.auto && (!merged.auto || f.auto.at > merged.auto.at)) merged.auto = f.auto
    }
    return bestCheckpoints(merged)
  }

  forget(agentId: string): void {
    this.track.delete(agentId)
  }

  /**
   * What a worker starting a fresh session gets ahead of its first prompt: its latest
   * checkpoint(s), its worktree's state and its original task.
   */
  async brief(a: AgentRuntime, from: { runId: string; agentId: string }): Promise<string> {
    if (a.info.isOrchestrator) return conversationBrief(this.rt, from)
    const cps = this.latestFor(a, from)
    const task =
      originalTask(this.rt, from.runId, from.agentId) ?? (a.restoredFrom ? originalTask(this.rt, a.restoredFrom.runId, a.restoredFrom.agentId) : undefined)
    const cwd = this.rt.state.workspaces.get(a.info.agentId)?.path ?? a.info.cwd
    const git = await worktreeState(cwd)
    const out = [
      "[baton] Your previous session ended and could not be resumed: this is a fresh session with no memory of it. Continue the work from where it stopped (don't start over): check the state below, then carry on.",
    ]
    if (task) out.push(`## Your original task\n${task}`)
    for (const cp of cps) out.push(`## ${formatCheckpoint(cp, this.now())}`)
    if (!cps.length) out.push("## Checkpoint\n(none saved: work out where you are from the worktree below)")
    if (git) out.push(`## Your worktree now (${cwd})\n${git}`)
    return out.join("\n\n")
  }
}

/** How much of the earlier conversation a lead starting fresh gets (its latest part). */
const BRIEF_CHARS = 12_000
const BRIEF_MESSAGE_CHARS = 1500

/**
 * What a lead starting a fresh session (its own could not be resumed) gets ahead of its first
 * prompt: the latest part of the conversation it had, as the screen showed it (including what
 * that run had itself resumed).
 */
export function conversationBrief(rt: Runtime, from: { runId: string; agentId: string }): string {
  const st = new RunState()
  const spawned = rt.store.query({ runId: from.runId, agentId: from.agentId, types: ["agent.spawned"], limit: 1 })[0]
  if (spawned) st.apply(spawned)
  for (const e of rt.store.query({ runId: from.runId, agentId: from.agentId, last: 4000 })) st.apply(e)
  const lines: string[] = []
  let size = 0
  const items = st.feed(from.agentId).items
  for (let i = items.length - 1; i >= 0 && size < BRIEF_CHARS; i--) {
    const it = items[i]!
    let line: string | undefined
    if (it.kind === "user" && it.text.trim()) line = `**${it.from && it.from !== "user" ? it.from : "User"}:** ${it.text.trim()}`
    else if (it.kind === "message" && it.role === "assistant" && it.text.trim()) line = `**You:** ${it.text.trim()}`
    if (!line) continue
    if (line.length > BRIEF_MESSAGE_CHARS) line = `${line.slice(0, BRIEF_MESSAGE_CHARS)}… [cut]`
    lines.unshift(line)
    size += line.length
  }
  return [
    "[baton] Your previous session ended and could not be resumed: this is a fresh session with no memory of it. Below is the latest part of the conversation you had with the user (and your team). Continue from where it stopped (don't start over): re-check the project state where it matters, then carry on.",
    `## The conversation so far\n${lines.length ? lines.join("\n\n") : "(nothing recorded)"}`,
  ].join("\n\n")
}

/** The first prompt an agent got in a run (its task). */
export function originalTask(rt: Runtime, runId: string, agentId: string, max = 4000): string | undefined {
  const e = rt.store.query({ runId, agentId, types: ["turn.started"], limit: 1 })[0]
  const p = e?.type === "turn.started" ? e.data.prompt?.trim() : undefined
  if (!p) return undefined
  return p.length > max ? `${p.slice(0, max)}… [cut]` : p
}

async function worktreeState(cwd: string): Promise<string | undefined> {
  const run = (args: string[]) =>
    runCapture(["git", ...args], { cwd, timeoutMs: 10_000, maxBytes: 8000 })
      .then((r) => (r.code === 0 ? r.stdout.trim() : undefined))
      .catch(() => undefined)
  const [status, stat, log] = await Promise.all([run(["status", "--short", "--branch"]), run(["diff", "--stat", "HEAD"]), run(["log", "--oneline", "-5"])])
  if (status === undefined) return undefined
  return [`git status:\n${status || "(clean)"}`, stat ? `uncommitted diff:\n${stat}` : undefined, log ? `recent commits:\n${log}` : undefined]
    .filter(Boolean)
    .join("\n\n")
}

function autoNote(rt: Runtime, a: AgentRuntime): string | undefined {
  const view = rt.state.agents.get(a.info.agentId)
  const ws = rt.state.workspaces.get(a.info.agentId)
  const parts: string[] = ["(automatic, from Baton's view of the session)"]
  const todo = view?.planEntries
  if (todo?.length)
    parts.push(`Todo:\n${todo.map((e) => `- [${e.status === "completed" ? "x" : e.status === "in_progress" ? "~" : " "}] ${e.content}`).join("\n")}`)
  const last = (a.lastAssistantText.trim() || a.lastSummary?.trim() || "").split("\n").slice(0, 8).join("\n")
  if (last) parts.push(`Last message:\n${last.length > 800 ? `${last.slice(0, 800)}…` : last}`)
  if (ws?.files.length)
    parts.push(
      `Files changed: ${ws.files
        .map((f) => f.path)
        .slice(0, 40)
        .join(", ")}${ws.files.length > 40 ? ` (+${ws.files.length - 40} more)` : ""}`,
    )
  if (a.info.label) parts.push(`Task label: ${a.info.label}`)
  return parts.length > 1 ? parts.join("\n\n") : undefined
}
