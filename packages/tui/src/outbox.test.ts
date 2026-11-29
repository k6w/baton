import { expect, test } from "bun:test"
import { RunState } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { loadTheme } from "@batonsh/themes"
import { busyTargets, directMessages, lastQueued, mentionsOf, pendingSends, sentLines } from "./outbox.ts"

let seq = 0
const ev = (type: string, data: unknown, agentId?: string): BatonEvent =>
  ({ id: `e${++seq}`, seq, ts: 1000 + seq, runId: "r", type, data, ...(agentId ? { agentId } : {}) }) as BatonEvent

function run() {
  const s = new RunState()
  s.apply(ev("agent.spawned", { agentId: "lead", name: "orchestrator", adapter: "claude", cwd: "/", isOrchestrator: true }))
  s.apply(ev("agent.spawned", { agentId: "w1", name: "codex-1", adapter: "codex", cwd: "/" }))
  return s
}
const pending = (s: RunState, agentId: string, inputId: string, text: string, mode: "steer" | "queue") =>
  s.apply(ev("input.pending", { inputId, text, mode }, agentId))

test("pending inputs come from daemon events: marker, queue order, who they're for, which can be cancelled", () => {
  const s = run()
  pending(s, "lead", "a", "steer this", "steer")
  pending(s, "lead", "b", "first queued", "queue")
  pending(s, "w1", "c", "for the worker", "queue")
  pending(s, "lead", "d", "second queued", "queue")
  const v = pendingSends(s)
  expect(v.map((x) => [x.input.text, x.marker, x.order, x.to, x.cancellable])).toEqual([
    ["steer this", "steering", undefined, undefined, false],
    ["first queued", "queued", 1, undefined, true],
    ["for the worker", "queued", 1, "codex-1", true],
    ["second queued", "queued", 2, undefined, true],
  ])
  expect(lastQueued(v)?.input.inputId).toBe("d")
  s.apply(ev("input.updated", { inputId: "d", text: "second, edited" }, "lead"))
  s.apply(ev("input.cancelled", { inputId: "b" }, "lead"))
  expect(pendingSends(s).map((x) => [x.input.text, x.order])).toEqual([
    ["steer this", undefined],
    ["for the worker", 1],
    ["second, edited", 1],
  ])
})

test("delivered: it leaves the pending list and becomes a plain user line where the agent got it; the turn's echo isn't doubled", () => {
  const s = run()
  s.apply(ev("message.completed", { messageId: "m1", role: "assistant", text: "working on it" }, "lead"))
  pending(s, "lead", "a", "one", "queue")
  pending(s, "lead", "b", "two", "queue")
  s.apply(ev("turn.completed", { turnId: "t1" }, "lead"))
  s.apply(ev("input.delivered", { inputId: "a", via: "prompt" }, "lead"))
  s.apply(ev("input.delivered", { inputId: "b", via: "prompt" }, "lead"))
  s.apply(ev("turn.started", { turnId: "t2", prompt: "one\n\ntwo" }, "lead"))
  expect(pendingSends(s)).toEqual([])
  const items = s.feed("lead").items.map((i) => (i.kind === "user" ? `user:${i.text}` : i.kind))
  expect(items).toEqual(["message", "user:one", "user:two"])
  // a later turn with some other prompt still shows
  s.apply(ev("turn.started", { turnId: "t3", prompt: "something else" }, "lead"))
  expect(s.feed("lead").items.at(-1)).toMatchObject({ kind: "user", text: "something else" })
})

test("direct @messages other agents received show in the lead's thread, marked with who got them", () => {
  const s = run()
  pending(s, "w1", "c", "use tabs", "steer")
  expect(directMessages(s)).toEqual([])
  s.apply(ev("input.delivered", { inputId: "c", via: "steer" }, "w1"))
  expect(directMessages(s)).toMatchObject([{ kind: "user", text: "use tabs", to: "codex-1", inputId: "c" }])
})

test("sentLines: dimmed text with the marker; keys only on the newest queued one", () => {
  const s = run()
  pending(s, "lead", "a", "steer this", "steer")
  pending(s, "lead", "b", "q1", "queue")
  pending(s, "lead", "d", "q2", "queue")
  const t = loadTheme("baton", { appearance: "dark" })
  const text = (lines: ReturnType<typeof sentLines>) => lines.map((l) => l.segs.map((x) => x.text).join("")).join("\n")
  const [a, b, d] = pendingSends(s)
  expect(text(sentLines(a!, 80, t))).toContain("↳ steering · read at the agent's next step")
  expect(text(sentLines(b!, 80, t))).toContain("◌ queued · sent when the turn ends")
  expect(text(sentLines(b!, 80, t))).not.toContain("ctrl+x")
  expect(text(sentLines(d!, 80, t, { last: true }))).toContain("◌ queued #2 · sent when the turn ends · ↑ edit · ctrl+x cancel")
  expect(sentLines(b!, 80, t)[0]?.segs.at(-1)?.fg).toBe(t.textMuted)
})

test("an agent that exits drops its pending inputs", () => {
  const s = run()
  pending(s, "w1", "c", "later", "queue")
  s.apply(ev("agent.exited", { code: 0 }, "w1"))
  expect(pendingSends(s)).toEqual([])
})

test("mentionsOf", () => {
  expect(mentionsOf("@a @b hi")).toEqual(["a", "b"])
  expect(mentionsOf("hi @a")).toBeUndefined()
})

test("busyTargets: the lead or the @mentioned agents that are working; commands reach nobody", () => {
  const s = run()
  expect(busyTargets("hello", s)).toEqual([])
  s.apply(ev("turn.started", { turnId: "t1" }, "lead"))
  expect(busyTargets("hello", s)).toEqual(["orchestrator"])
  expect(busyTargets("@codex-1 hi", s)).toEqual([])
  s.apply(ev("turn.started", { turnId: "t2" }, "w1"))
  expect(busyTargets("@codex-1 hi", s)).toEqual(["codex-1"])
  expect(busyTargets("@codex* hi", s)).toEqual(["codex-1"])
  expect(busyTargets("/spawn codex", s)).toEqual([])
  expect(busyTargets("!! ls", s)).toEqual([])
  expect(busyTargets("", s)).toEqual([])
})
