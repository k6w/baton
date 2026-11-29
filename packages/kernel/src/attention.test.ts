import { expect, test } from "bun:test"
import { APPROVE_GUARD_MS, attentionItems, displayStatus, EventStore, guardApprove, RunState, resolveSelection, urgentCount } from "./index.ts"

test("attention queue: ordering and sources", () => {
  const s = new EventStore()
  const run = s.createRun("/p")
  const st = new RunState()
  s.subscribe((e) => st.apply(e))
  const spawn = (id: string, name: string) =>
    s.append(run, { type: "agent.spawned", data: { agentId: id, name, adapter: "codex", cwd: "/p" } }, { agentId: id })
  spawn("a", "codex-1")
  spawn("b", "codex-2")
  spawn("c", "codex-3")
  s.append(run, { type: "workspace.created", data: { path: "/wt/b", mode: "worktree", branch: "x" } }, { agentId: "b" })
  s.append(run, { type: "workspace.changed", data: { files: [{ path: "a.ts", added: 1, removed: 0 }], added: 1, removed: 0 } }, { agentId: "b" })
  s.append(run, { type: "agent.status", data: { status: "ready" } }, { agentId: "b" })
  s.append(run, { type: "agent.status", data: { status: "busy" } }, { agentId: "c" })
  s.append(run, { type: "agent.attention", data: { reason: "stalled", detail: "no activity for 6m" } }, { agentId: "c" })
  s.append(run, { type: "permission.requested", data: { requestId: "r1", title: "Bash(rm -rf dist)", options: [] } }, { agentId: "a" })
  const items = attentionItems(st)
  expect(items.map((i) => i.kind)).toEqual(["approval", "stalled", "ready"])
  expect(items[0]!.title).toBe("codex-1: Bash(rm -rf dist)")
  expect(urgentCount(items)).toBe(2)
  // activity clears the stall flag
  s.append(run, { type: "tool.call", data: { toolCallId: "t", kind: "read", name: "Read", title: "Read(x)" } }, { agentId: "c" })
  expect(attentionItems(st).map((i) => i.kind)).toEqual(["approval", "ready"])
})

test("attention ids are stable across re-sorts; selection follows the id", () => {
  const s = new EventStore()
  const run = s.createRun("/p")
  const st = new RunState()
  s.subscribe((e) => st.apply(e))
  for (const [id, name] of [
    ["a", "one"],
    ["b", "two"],
  ] as const)
    s.append(run, { type: "agent.spawned", data: { agentId: id, name, adapter: "codex", cwd: "/p" } }, { agentId: id })
  s.append(run, { type: "permission.requested", data: { requestId: "r2", title: "Bash(make)", options: [] } }, { agentId: "b" })
  s.append(run, { type: "agent.status", data: { status: "error" } }, { agentId: "a" })
  const before = attentionItems(st)
  expect(before.map((i) => i.id)).toEqual(["r2", "failed:a"])
  // the user selected the failure (index 1); another approval arrives and sorts above it
  const selId = before[1]!.id
  s.append(run, { type: "permission.requested", data: { requestId: "r1", title: "Bash(rm -rf /)", options: [] } }, { agentId: "a" })
  const after = attentionItems(st)
  expect(after.map((i) => i.id)).toEqual(["r2", "r1", "failed:a"])
  expect(after[resolveSelection(after, selId, 1)]!.id).toBe("failed:a")
  // the selected item goes away: stay at its old row, clamped
  expect(resolveSelection(after.slice(0, 2), "gone", 5)).toBe(1)
  expect(resolveSelection([], "x", 3)).toBe(0)
  // ids are unique even when two items share kind + agent
  expect(new Set(after.map((i) => i.id)).size).toBe(after.length)
})

test("approve keys are held back right after the list changes; deny is not gated here", () => {
  expect(guardApprove(1000, 1000)).toBe(false)
  expect(guardApprove(1000, 1000 + APPROVE_GUARD_MS - 1)).toBe(false)
  expect(guardApprove(1000, 1000 + APPROVE_GUARD_MS)).toBe(true)
  expect(guardApprove(0, Date.now())).toBe(true)
})

test("questions: open, answered, survive replay into a fresh state, and come first in the inbox", () => {
  const s = new EventStore()
  const run = s.createRun("/p")
  const st = new RunState()
  s.subscribe((e) => st.apply(e))
  s.append(run, { type: "agent.spawned", data: { agentId: "a", name: "claude-1", adapter: "claude", cwd: "/p" } }, { agentId: "a" })
  s.append(run, { type: "permission.requested", data: { requestId: "p1", title: "Bash(ls)", options: [] } }, { agentId: "a" })
  const questions = [
    {
      question: "Which database?",
      header: "DB",
      options: [
        { label: "Postgres", description: "relational" },
        { label: "SQLite", description: "a file" },
      ],
    },
  ]
  s.append(run, { type: "question.requested", data: { requestId: "q1", toolCallId: "t1", questions } }, { agentId: "a" })
  expect(st.questions.get("q1")?.questions[0]?.multiSelect).toBe(false)
  const items = attentionItems(st)
  expect(items.map((i) => i.kind)).toEqual(["question", "approval"])
  expect(items[0]).toMatchObject({ id: "q1", requestId: "q1", title: "claude-1 asks: Which database?", detail: "DB" })
  expect(st.feed("a").index.get("q1")?.kind).toBe("question")

  // a client that connects later rebuilds the same open question from the log
  const replay = new RunState()
  for (const e of s.query({ runId: run })) replay.apply(e)
  expect([...replay.questions.keys()]).toEqual(["q1"])
  expect(replay.snapshot().questions?.[0]?.agentId).toBe("a")
  expect(RunState.fromSnapshot(replay.snapshot()).questions.has("q1")).toBe(true)

  s.append(run, { type: "question.answered", data: { requestId: "q1", answers: { "Which database?": "SQLite" }, by: "user", who: "ana" } }, { agentId: "a" })
  expect(st.questions.size).toBe(0)
  const it = st.feed("a").index.get("q1")
  expect(it?.kind === "question" && it.answers).toEqual({ "Which database?": "SQLite" })
  expect(it?.kind === "question" && it.resolved).toBe("answered by ana")
  expect(attentionItems(st).map((i) => i.kind)).toEqual(["approval"])
})

test("an agent that exits drops its open questions", () => {
  const s = new EventStore()
  const run = s.createRun("/p")
  const st = new RunState()
  s.subscribe((e) => st.apply(e))
  s.append(run, { type: "agent.spawned", data: { agentId: "a", name: "c", adapter: "claude", cwd: "/p" } }, { agentId: "a" })
  s.append(
    run,
    { type: "question.requested", data: { requestId: "q1", questions: [{ question: "Q?", options: [{ label: "x" }, { label: "y" }] }] } },
    { agentId: "a" },
  )
  s.append(run, { type: "agent.exited", data: { code: 0 } }, { agentId: "a" })
  expect(st.questions.size).toBe(0)
  const it = st.feed("a").index.get("q1")
  expect(it?.kind === "question" && it.resolved).toBe("cancelled")
})

test("an agent waiting on its question shows as question, not needs approval", () => {
  const s = new EventStore()
  const run = s.createRun("/p")
  const st = new RunState()
  s.subscribe((e) => st.apply(e))
  s.append(run, { type: "agent.spawned", data: { agentId: "W", name: "w", adapter: "claude", cwd: "/p" } }, { agentId: "W" })
  s.append(run, { type: "agent.status", data: { status: "awaiting_approval" } }, { agentId: "W" })
  s.append(
    run,
    { type: "question.requested", data: { requestId: "q", questions: [{ question: "Which?", header: "H", options: [{ label: "a" }, { label: "b" }] }] } },
    { agentId: "W" },
  )
  expect(displayStatus(st, "W")).toBe("question")
  expect(st.agents.get("W")?.status).toBe("awaiting_approval") // the real status is untouched (watchdog)
  s.append(run, { type: "permission.requested", data: { requestId: "p", title: "Bash(x)", options: [] } }, { agentId: "W" })
  expect(displayStatus(st, "W")).toBe("awaiting_approval")
  s.append(run, { type: "permission.resolved", data: { requestId: "p", optionId: null, kind: null, by: "user" } }, { agentId: "W" })
  s.append(run, { type: "question.answered", data: { requestId: "q", answers: {}, by: "user" } }, { agentId: "W" })
  expect(displayStatus(st, "W")).toBe("awaiting_approval")
  expect(displayStatus(st, "nope")).toBeUndefined()
})
