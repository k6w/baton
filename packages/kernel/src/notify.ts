/**
 * Attention routing: decide which events deserve a desktop notification / bell, honoring
 * [notify] settings and whether the terminal currently has focus. Pure decision function +
 * a small dispatcher, so it's testable.
 */

import type { BatonEvent } from "@batonsh/protocol"
import type { BatonConfig } from "./config.ts"
import type { RunState } from "./projection.ts"

export type NotifyKind = "approval" | "question" | "done" | "error" | "merge"

export interface Notice {
  kind: NotifyKind
  title: string
  body: string
}

/** Which notice (if any) an event produces. `prevBusy` = was anything busy before this event. */
export function noticeFor(e: BatonEvent, run: RunState): Notice | undefined {
  const name = e.agentId ? (run.agents.get(e.agentId)?.name ?? "agent") : "baton"
  switch (e.type) {
    case "permission.requested":
      return { kind: "approval", title: "Baton — approval needed", body: `${name}: ${e.data.title}` }
    case "question.requested": {
      const q = e.data.questions[0]
      return { kind: "question", title: "Baton — question for you", body: `${name}: ${q?.question ?? "a question"}` }
    }
    case "turn.completed": {
      if (!e.agentId || e.agentId !== run.orchestratorId) return undefined
      // the lead finished and nobody is still working
      const busy = [...run.agents.values()].some((a) => a.agentId !== e.agentId && (a.status === "busy" || a.status === "awaiting_approval"))
      if (busy) return undefined
      return { kind: "done", title: "Baton — done", body: "The orchestrator finished; all agents are idle." }
    }
    case "error":
      return e.data.fatal ? { kind: "error", title: `Baton — ${name} failed`, body: e.data.message } : undefined
    case "orch.note":
      // an error note (a scheduled /selftest found a broken agent, …) is worth hearing about
      return e.data.level === "error" ? { kind: "error", title: "Baton — needs a look", body: e.data.text.split("\n")[0] ?? "" } : undefined
    case "workspace.merge":
      if (e.data.status === "merged" && e.data.files?.length)
        return { kind: "merge", title: "Baton — merged", body: `${name}: ${e.data.files.length} file(s) landed` }
      if (e.data.status === "failed" || e.data.status === "conflict")
        return { kind: "merge", title: `Baton — merge ${e.data.status}`, body: `${name}: ${e.data.detail ?? ""}` }
      return undefined
    default:
      return undefined
  }
}

/**
 * How to tell the user. `focusMode` (do-not-disturb) holds everything except approvals and errors —
 * the two things that block work.
 */
export function shouldNotify(n: Notice, cfg: BatonConfig["notify"], focused: boolean, focusMode = false): { desktop: boolean; bell: boolean; sound: boolean } {
  const none = { desktop: false, bell: false, sound: false }
  if (!cfg.events.includes(n.kind)) return none
  if (focusMode && n.kind !== "approval" && n.kind !== "question" && n.kind !== "error") return none
  // sounds also play while you're looking at Baton: that's when you'd hear them
  const sound = cfg.sound !== "off" || !!cfg.sounds[n.kind]
  if (focused && !cfg.when_focused) return { desktop: false, bell: false, sound }
  return { desktop: cfg.desktop, bell: cfg.bell, sound }
}

/** `[ui] notify`: which per-worker changes notify you. */
export type WorkerNotifyMode = "needs-you" | "needs-you-or-finished" | "off"

/** What a worker is doing, as far as you're concerned. */
export type WorkerAttention = "question" | "approval" | "working" | "finished" | "idle" | "gone"

/** A worker's state from the run: an open question beats an approval beats working. */
export function workerAttention(run: RunState, agentId: string, prev?: WorkerAttention): WorkerAttention {
  const a = run.agents.get(agentId)
  if (!a || a.status === "exited") return "gone"
  for (const q of run.questions.values()) if (q.agentId === agentId) return "question"
  for (const p of run.approvals.values()) if (p.agentId === agentId) return "approval"
  if (a.status === "busy" || a.status === "awaiting_approval") return "working"
  // a worker that stops working has finished (until it starts again)
  return prev === "working" || prev === "finished" ? "finished" : "idle"
}

/**
 * Per-worker notifications: "asked a question", "needs approval", "finished its task". Keeps each
 * worker's last state; the first report of a worker is its baseline (nothing fires), after that
 * exactly one notice per change into a state the mode cares about. The lead is left to
 * {@link noticeFor} ("done" when everyone is idle).
 */
export class WorkerNotifier {
  private last = new Map<string, WorkerAttention>()
  constructor(public mode: WorkerNotifyMode = "needs-you") {}

  /** Feed every event (after it was applied to `run`). */
  observe(e: BatonEvent, run: RunState): Notice | undefined {
    const id = e.agentId ?? (e.type === "agent.spawned" ? e.data.agentId : undefined)
    if (!id || id === run.orchestratorId) return undefined
    const before = this.last.get(id)
    const now = workerAttention(run, id, before)
    if (now === "gone") {
      this.last.delete(id)
      return undefined
    }
    this.last.set(id, now)
    if (before === undefined || before === now || this.mode === "off") return undefined
    const name = run.agents.get(id)?.name ?? "agent"
    if (now === "question") {
      const q = [...run.questions.values()].find((x) => x.agentId === id)?.questions[0]
      return { kind: "approval", title: `Baton — ${name} asked a question`, body: q?.question ?? "a question for you" }
    }
    if (now === "approval") {
      const p = [...run.approvals.values()].find((x) => x.agentId === id)
      return { kind: "approval", title: `Baton — ${name} needs approval`, body: p?.title ?? "an approval is waiting" }
    }
    if (now === "finished" && this.mode === "needs-you-or-finished")
      return { kind: "done", title: `Baton — ${name} finished its task`, body: run.agents.get(id)?.lastActivity ?? `${name} is idle` }
    return undefined
  }

  /** Whether {@link noticeFor}'s own approval/question notice for this event is covered here (no duplicates). */
  covers(e: BatonEvent, run: RunState): boolean {
    return this.mode !== "off" && (e.type === "permission.requested" || e.type === "question.requested") && !!e.agentId && e.agentId !== run.orchestratorId
  }
}
