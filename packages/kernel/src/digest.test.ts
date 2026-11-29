import { describe, expect, test } from "bun:test"
import type { AgentEvent, BatonEvent } from "@batonsh/protocol"
import { digest, digestText } from "./digest.ts"

const MIN = 60_000
let seq = 0
function ev(ts: number, e: AgentEvent, agentId?: string): BatonEvent {
  return { id: `e${++seq}`, seq, ts, runId: "r", ...(agentId ? { agentId } : {}), ...e } as BatonEvent
}
const spawn = (ts: number, id: string, name: string, extra: Record<string, unknown> = {}) =>
  ev(ts, { type: "agent.spawned", data: { agentId: id, name, adapter: "codex", cwd: "/", approval: "auto", ...extra } }, id)
const result = (ts: number, from: string, body: string) =>
  ev(ts, { type: "bus.message", data: { messageId: `m${ts}`, from, to: "lead", kind: "result", body } }, "lead")
const usage = (ts: number, id: string, costUsd: number) => ev(ts, { type: "usage.updated", data: { input: 1, output: 1, costUsd } }, id)

function run(): BatonEvent[] {
  return [
    spawn(0, "lead", "orchestrator", { isOrchestrator: true }),
    spawn(0, "a", "codex-1"),
    usage(1 * MIN, "a", 0.4),
    // asked before you left, still open
    ev(2 * MIN, { type: "question.requested", data: { requestId: "q1", questions: [{ question: "Which DB?", options: [] }] } }, "a"),
    // asked and answered before you left
    ev(3 * MIN, { type: "permission.requested", data: { requestId: "p0", title: "Bash(rm -rf dist)", options: [] } }, "a"),
    ev(4 * MIN, { type: "permission.resolved", data: { requestId: "p0", optionId: "y", kind: "allow_once", by: "user" } }, "a"),
    // ── you leave at 5 min ──
    spawn(6 * MIN, "b", "codex-2", { label: "tests" }),
    usage(8 * MIN, "a", 0.9),
    usage(9 * MIN, "b", 0.34),
    ev(10 * MIN, { type: "workspace.merge", data: { status: "merged", files: ["a.ts", "b.ts"] } }, "a"),
    result(11 * MIN, "a", "result ok (+3 −1)\nAdded the parser."),
    result(15 * MIN, "b", "result failed\nRan the suite.\nacceptance ✗ `bun test` still failing (exit 1):"),
    ev(16 * MIN, { type: "review.verdict", data: { reviewId: "r1", author: "a", reviewer: "b", verdict: "approve", notes: "fine" } }, "a"),
    ev(17 * MIN, { type: "permission.requested", data: { requestId: "p1", title: "Bash(git push)", options: [] } }, "b"),
    ev(18 * MIN, { type: "task.plan", data: { planId: "pl", status: "proposed" } }),
    ev(23 * MIN, { type: "agent.exited", data: { code: 1, reason: "crashed" } }, "b"),
  ]
}

describe("digest", () => {
  test("what happened since you left, and what waits on you now", () => {
    const g = digest(run(), 5 * MIN, 23 * MIN)
    expect(g.durationMs).toBe(18 * MIN)
    expect(g.merged).toEqual([{ agentId: "a", agent: "codex-1", files: 2, ts: 10 * MIN }])
    expect(g.completed.map((c) => [c.agent, c.detail])).toEqual([["codex-1", "Added the parser."]])
    expect(g.failed.map((f) => [f.agent, f.detail])).toEqual([["codex-2", "acceptance ✗ `bun test` still failing (exit 1):"]])
    expect(g.reviews[0]).toMatchObject({ agent: "codex-1", reviewer: "codex-2", verdict: "approve" })
    expect(g.spawned.map((s) => s.agent)).toEqual(["codex-2"])
    expect(g.exited.map((s) => s.detail)).toEqual(["crashed"])
    // $0.50 more from codex-1, $0.34 from codex-2
    expect(g.costUsd).toBeCloseTo(0.84)
    expect(g.questionsWaiting.map((q) => q.detail)).toEqual(["Which DB?"])
    expect(g.approvalsWaiting.map((a) => a.detail)).toEqual(["Bash(git push)"])
    expect(g.planWaiting).toBe(true)
    expect(g.headline).toBe(
      "In 18 min: 1 merged · 1 done · 1 failed (codex-2: acceptance ✗ `bun test` still…) · 1 review (1 approved) · $0.84 · 1 question waiting · 1 approval waiting · plan waiting for you",
    )
    const text = digestText(g)
    expect(text).toContain("⎇ codex-1 merged 2 files")
    expect(text).toContain("? codex-1 asks: Which DB?")
  })

  test("nothing new", () => {
    const g = digest([spawn(0, "lead", "orchestrator", { isOrchestrator: true })], 1000, 1000 + 30_000)
    expect(g.empty).toBe(true)
    expect(g.headline).toBe("In <1 min: nothing new")
  })

  test("events after `until` are ignored; delta usage adds up", () => {
    const events = [
      spawn(0, "a", "w"),
      ev(MIN, { type: "usage.updated", data: { input: 0, output: 0, costUsd: 0.1, mode: "delta" } }, "a"),
      ev(2 * MIN, { type: "usage.updated", data: { input: 0, output: 0, costUsd: 0.2, mode: "delta" } }, "a"),
      ev(9 * MIN, { type: "workspace.merge", data: { status: "merged", files: [] } }, "a"),
    ]
    const g = digest(events, 90_000, 5 * MIN)
    expect(g.costUsd).toBeCloseTo(0.2)
    expect(g.merged.length).toBe(0)
  })
})
