/**
 * `/fork <agent> [task…]` and `/revive <agent>`.
 *
 * fork   — a NEW worker whose session is a fork of the source's (same conversation up to the
 *          source's last safe point) in its own worktree, seeded from the source's current files.
 *          The source is never touched: it keeps its turn, gets no message and no new history.
 *          Adapters that can't fork refuse by name; nothing is faked with a summary.
 * revive — brings an exited agent of this run back with its session and worktree (a worktree saved
 *          to its branch as `baton wip: <agent>` and removed is checked out again), or wakes a
 *          sleeping one. (`/resume` stays the run-level command.)
 */
import type { AgentInfo, ForkSpec } from "@batonsh/protocol"
import { LIFECYCLE_TYPES, pastWorker, resumeWorker } from "./history.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"
import { forkOption } from "./takeover.ts"

export interface ForkRequest {
  source: string
  /** The fork's first prompt. */
  task?: string
  name?: string
}

export interface ForkResult {
  info: AgentInfo
  from: string
  /** Where its session branched off. */
  at: "last safe point" | "its saved session"
}

/** `/fork <agent> [task…]` → source + task (a leading @ is fine). */
export function parseFork(rest: string): { source: string; task?: string } {
  const m = /^@?([\w.:-]+)[,:]?(?:\s+([\s\S]+))?$/.exec(rest.trim())
  if (!m) throw new Error("usage: /fork <agent> [task…]")
  return { source: m[1] as string, ...(m[2]?.trim() ? { task: m[2].trim() } : {}) }
}

/** The first prompt of a fork that was given a task. */
export function forkPrompt(source: string, task: string): string {
  return (
    `You are a fork of ${source}: you have its conversation up to the point you branched off, and your worktree started from its files as they were then. ` +
    `What ${source} does from now on happens in the original, not to you.\n\n${task}`
  )
}

function sessionOf(src: AgentRuntime): ForkSpec | undefined {
  if (src.session) {
    const spec = src.session.forkSpec?.()
    if (spec) return spec
    const id = src.session.resumeId()
    return id ? { resumeId: id, options: forkOption(src.info.adapter) } : undefined
  }
  // asleep: its session is closed but saved; the fork branches from the whole of it
  if (src.sleeping) return { resumeId: src.sleeping.resumeId, options: forkOption(src.info.adapter) }
  return undefined
}

export async function forkAgent(rt: Runtime, req: ForkRequest): Promise<ForkResult> {
  const src = rt.findAgent(req.source)
  if (!src) {
    const gone = rt.state.findAgent(req.source.replace(/^@/, ""))
    throw new Error(gone ? `${gone.name} has exited: /revive ${gone.name} first, then /fork it` : `no agent "${req.source}"`)
  }
  const name = src.info.name
  if (src.info.isOrchestrator) throw new Error("the lead can't be forked (a run has one lead): fork a worker")
  if (src.closing) throw new Error(`${name} is stopping`)
  if (!src.caps.fork) throw new Error(`fork not supported by ${name} (${src.info.adapter})`)
  const spec = sessionOf(src)
  if (!spec) throw new Error(`${name} has no session yet to fork: try again once it has started`)
  const info = await rt.spawn({
    adapter: src.info.adapter,
    name: req.name || `${name}-fork`,
    ...(src.info.model ? { model: src.info.model } : {}),
    ...(src.info.effort ? { effort: src.info.effort } : {}),
    ...(src.info.role ? { role: src.info.role } : {}),
    approval: src.baseApproval,
    label: `fork of ${name}`,
    resumeId: spec.resumeId,
    options: spec.options,
    seedFrom: src.info.agentId,
    ...(req.task ? { prompt: forkPrompt(name, req.task) } : {}),
  })
  // forking is for this first start only: a later wake from sleep resumes the fork's own session
  const r = rt.agents.get(info.agentId)
  if (r?.startCfg?.options) {
    const rest = { ...r.startCfg.options }
    for (const k of Object.keys(spec.options)) delete rest[k]
    r.startCfg = { ...r.startCfg, options: rest }
  }
  rt.emit({ type: "orch.note", data: { level: "info", text: `${info.name} forked from ${name}${req.task ? " with a task" : ""}` } })
  return { info, from: name, at: src.sleeping ? "its saved session" : "last safe point" }
}

export interface ReviveResult {
  info: AgentInfo
  state: "woke" | "revived"
}

export async function reviveAgent(rt: Runtime, ref: string): Promise<ReviveResult> {
  const name = ref.replace(/^@/, "").trim()
  if (!name) throw new Error("usage: /revive <agent>")
  const live = rt.findAgent(name)
  if (live?.info.isOrchestrator) throw new Error("the lead comes back with /resume (a past run) or on its own; /revive is for workers")
  if (live && !live.closing) {
    if (!live.sleeping) throw new Error(`${live.info.name} is already running`)
    await rt.wake(live)
    return { info: live.info, state: "woke" }
  }
  const past = pastWorker(rt.store.query({ runId: rt.runId, types: LIFECYCLE_TYPES }), name)
  if (!past) throw new Error(`no worker "${name}" in this run to bring back (/resume continues an earlier run)`)
  if (past.agent.exitedAt === undefined) throw new Error(`${past.agent.info.name} is still running`)
  const info = await resumeWorker(rt, rt.runId, past.oldId, past.agent)
  rt.emit({
    type: "orch.note",
    data: {
      level: "info",
      text: `${info.name} is back${past.agent.session ? " with its session" : ": its session couldn't be resumed, so it starts fresh with its checkpoint"}`,
    },
  })
  return { info, state: "revived" }
}

export const FORK_COMMANDS: Record<string, string> = {
  fork: "/fork <agent> [task…] — a new agent that starts from that agent's conversation and current files (the original keeps working); the task is its first prompt",
  revive: "/revive <agent> — bring an exited or sleeping agent of this run back with its session and worktree (/resume continues a past run)",
}

/** `/fork` and `/revive` for the input handler. */
export async function runForkCommand(rt: Runtime, cmd: "fork" | "revive", rest: string): Promise<{ routedTo: string[]; command: string; output: string }> {
  if (cmd === "fork") {
    const f = await forkAgent(rt, parseFork(rest))
    return {
      routedTo: [f.info.name],
      command: "fork",
      output: `${f.info.name} forked from ${f.from} (its session as of its ${f.at}, in a worktree from ${f.from}'s current files)`,
    }
  }
  const r = await reviveAgent(rt, rest)
  return {
    routedTo: [r.info.name],
    command: "revive",
    output: r.state === "woke" ? `${r.info.name} woke up` : `${r.info.name} is back with its session and worktree`,
  }
}
