import { describe, expect, test } from "bun:test"
import { RunState } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { coalesceDeltas, eventLine } from "./event-batch.ts"

let seq = 0
const ev = (type: string, data: unknown, agentId = "a", extra: Partial<BatonEvent> = {}): BatonEvent =>
  ({ id: `e${++seq}`, seq, ts: 1000 + seq * 7, runId: "r", agentId, type, data, ...extra }) as BatonEvent
const delta = (messageId: string, text: string, agentId = "a", role = "assistant") => ev("message.delta", { messageId, role, text }, agentId)

/** What a client's projection shows after these events (everything but the change counters). */
function project(events: BatonEvent[]) {
  const st = new RunState()
  for (const e of events) st.apply(e)
  const { version: _v, agentVersions: _av, ...rest } = st as unknown as Record<string, unknown>
  return JSON.parse(JSON.stringify(rest, (_k, v) => (v instanceof Map ? [...v.entries()] : v instanceof Set ? [...v] : v)))
}

describe("coalesceDeltas", () => {
  test("a client's projection is the same with merged deltas as with every delta", () => {
    seq = 0
    const events: BatonEvent[] = [
      ev("agent.spawned", { agentId: "a", name: "w", adapter: "mock", cwd: "/" }),
      ev("agent.spawned", { agentId: "b", name: "v", adapter: "mock", cwd: "/" }, "b"),
      ev("agent.attention", { reason: "stalled" }),
      ev("turn.started", { turnId: "t" }),
      // starts a message: its first delta keeps its timestamp
      ...["Hel", "lo", ", ", "wor", "ld"].map((t) => delta("m1", t)),
      delta("m1", " (b)", "b"),
      delta("m1", "!"),
      ...["th", "in", "k"].map((t) => delta("m2", t, "a", "thought")),
      ...["x", "y"].map((t) => delta("m3", t)),
      ...["u", "v", "w"].map((t) => delta("m4", t, "a", "user")),
      ev("message.completed", { messageId: "m1", role: "assistant", text: "Hello, world!" }),
      ...["a", "b", "c"].map((t) => delta("m5", t)),
    ]
    const items = events.map((event) => ({ sub: "s", event }))
    const merged = coalesceDeltas(items)
    expect(merged.length).toBeLessThan(events.length)
    expect(project(merged.map((o) => o.event))).toEqual(project(events))
  })

  test("merges only consecutive deltas of one message in one subscription; keeps where each merge started", () => {
    seq = 0
    const a = ["1", "2", "3", "4"].map((t) => delta("m", t))
    const items = [
      ...a.map((event) => ({ sub: "s", event })),
      { sub: "other", event: delta("m", "5") },
      { sub: "s", event: delta("m", "6") },
      { sub: "s", event: { ...delta("m", "7"), live: true } as BatonEvent },
    ]
    const out = coalesceDeltas(items)
    expect(out.map((o) => [o.sub, (o.event.data as { text: string }).text, o.event.seq, o.firstSeq])).toEqual([
      ["s", "1", 1, 1],
      ["s", "234", 4, 2],
      ["other", "5", 5, 5],
      ["s", "6", 6, 6],
      ["s", "7", 7, 7],
    ])
    // the originals aren't touched (other clients share them)
    expect((a[3]!.data as { text: string }).text).toBe("4")
  })

  test("eventLine is the notification JSON.stringify would make", () => {
    const e = delta("m", 'hi "there"\n')
    const line = eventLine("sub_1", e)
    expect(line).toBe(`${JSON.stringify({ method: "event", params: { subscriptionId: "sub_1", event: e } })}\n`)
    expect(eventLine("sub_2", e)).toBe(`${JSON.stringify({ method: "event", params: { subscriptionId: "sub_2", event: e } })}\n`)
  })
})
