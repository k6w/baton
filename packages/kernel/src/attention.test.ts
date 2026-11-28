import { expect, test } from "bun:test"
import { APPROVE_GUARD_MS, attentionItems, EventStore, guardApprove, RunState, resolveSelection, urgentCount } from "./index.ts"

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
