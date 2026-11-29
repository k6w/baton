/** A small, fixed team run (lead + two workers) for the timeline / conversation / radar / digest tests. */
import type { BatonEvent, EventType } from "@batonsh/protocol"

export const T0 = 1_700_000_000_000

export function teamRun(): BatonEvent[] {
  const out: BatonEvent[] = []
  let seq = 0
  const ev = <T extends EventType>(sec: number, type: T, data: unknown, agentId?: string): void => {
    seq++
    out.push({ id: `e${seq}`, seq, ts: T0 + sec * 1000, runId: "r1", ...(agentId ? { agentId } : {}), type, data } as unknown as BatonEvent)
  }
  const spawn = (sec: number, agentId: string, name: string, adapter: string, extra: Record<string, unknown> = {}) =>
    ev(sec, "agent.spawned", { agentId, name, adapter, cwd: `/wt/${name}`, ...extra }, agentId)
  ev(0, "run.started", { cwd: "/proj", mode: "orchestrator" })
  spawn(0, "lead", "lead", "claude", { isOrchestrator: true })
  ev(1, "turn.started", { turnId: "l1", prompt: "build the login page" }, "lead")
  spawn(5, "a1", "codex-1", "codex")
  ev(5, "agent.session", { sessionId: "sess-codex-1" }, "a1")
  ev(5, "workspace.created", { path: "/wt/codex-1", branch: "baton/codex-1", mode: "worktree" }, "a1")
  spawn(6, "a2", "claude-2", "claude")
  ev(6, "agent.session", { sessionId: "sess-claude-2" }, "a2")
  ev(6, "workspace.created", { path: "/wt/claude-2", branch: "baton/claude-2", mode: "worktree" }, "a2")
  ev(8, "turn.completed", { turnId: "l1" }, "lead")
  ev(10, "turn.started", { turnId: "t1", prompt: "write the form" }, "a1")
  ev(11, "lease.claimed", { leaseId: "L1", globs: ["src/login/**"], exclusive: true, expiresAt: T0 + 3_600_000 }, "a1")
  ev(12, "tool.call", { toolCallId: "c1", kind: "edit", name: "Edit", title: "Edit(src/login/form.tsx)", status: "completed" }, "a1")
  ev(12, "turn.started", { turnId: "t2", prompt: "write the API" }, "a2")
  ev(14, "tool.call", { toolCallId: "c2", kind: "execute", name: "Bash", title: "Ran bun test", status: "in_progress" }, "a2")
  ev(15, "tool.update", { toolCallId: "c2", status: "failed" }, "a2")
  ev(16, "permission.requested", { requestId: "p1", title: "Run rm -rf dist", options: [] }, "a2")
  ev(
    20,
    "bus.message",
    { messageId: "m1", from: "a1", to: "a2", kind: "request", body: "what is the login endpoint?", delivery: "queue", priority: "normal" },
    "a1",
  )
  ev(
    28,
    "bus.message",
    { messageId: "m2", from: "a2", to: "a1", kind: "reply", body: "POST /api/login", replyTo: "m1", delivery: "queue", priority: "normal" },
    "a2",
  )
  ev(30, "bus.message", { messageId: "m3", from: "a1", to: "lead", kind: "request", body: "may I touch src/api?", delivery: "queue", priority: "normal" }, "a1")
  ev(31, "bus.message", { messageId: "hb", from: "a1", to: "lead", kind: "heartbeat", body: "alive", delivery: "queue", priority: "low" }, "a1")
  ev(
    32,
    "workspace.changed",
    {
      files: [
        { path: "src/login/form.tsx", added: 40, removed: 2 },
        { path: "src/api/routes.ts", added: 3, removed: 0 },
      ],
      added: 43,
      removed: 2,
    },
    "a1",
  )
  ev(
    33,
    "workspace.changed",
    {
      files: [
        { path: "src/api/routes.ts", added: 12, removed: 1 },
        { path: "src/api/login.ts", added: 30, removed: 0 },
      ],
      added: 42,
      removed: 1,
    },
    "a2",
  )
  ev(34, "workspace.conflict", { with: "a2", files: ["src/api/routes.ts"], kind: "merge" }, "a1")
  ev(40, "turn.completed", { turnId: "t1" }, "a1")
  ev(46, "permission.resolved", { requestId: "p1", optionId: "y", kind: "allow_once", by: "user", who: "ana" }, "a2")
  ev(48, "error", { message: "tests failed" }, "a2")
  ev(50, "turn.completed", { turnId: "t2" }, "a2")
  ev(52, "workspace.merge", { status: "merged", files: ["src/login/form.tsx"] }, "a1")
  ev(55, "usage.updated", { input: 1000, output: 500, costUsd: 0.42 }, "a1")
  ev(56, "workspace.merge", { status: "failed", detail: "tests failed" }, "a2")
  ev(58, "question.requested", { requestId: "q1", questions: [{ question: "Which colour scheme?", header: "", options: [], multiSelect: false }] }, "lead")
  ev(60, "turn.started", { turnId: "t3", prompt: "fix the tests" }, "a2")
  return out
}
