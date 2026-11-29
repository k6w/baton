import { expect, test } from "bun:test"
import type { BusMessageView } from "@batonsh/protocol"
import { chatRows, conversations, pairKey, unansweredAll, wrap } from "./threads.ts"

const msg = (id: string, sec: number, from: string, to: string, kind: BusMessageView["kind"], body: string, replyTo?: string): BusMessageView => ({
  messageId: id,
  ts: sec * 1000,
  from,
  to,
  kind,
  body,
  delivery: "queue",
  ...(replyTo ? { replyTo } : {}),
})

const bus = [
  msg("m1", 20, "a1", "a2", "request", "what is the login endpoint?"),
  msg("hb", 21, "a1", "a2", "heartbeat", "alive"),
  msg("m2", 28, "a2", "a1", "reply", "POST /api/login", "m1"),
  msg("m3", 30, "a1", "lead", "request", "may I touch src/api?"),
  msg("m4", 32, "lead", "*", "chat", "status please"),
  msg("m5", 40, "a2", "a1", "request", "ship it?"),
  // no replyTo: the recipient's next message back answers the oldest open request
  msg("m6", 45, "a1", "a2", "chat", "yes"),
]

test("pairs, heartbeats and broadcasts dropped", () => {
  const cs = conversations(bus)
  expect(cs.map((c) => c.key).sort()).toEqual([pairKey("a1", "a2"), pairKey("a1", "lead")].sort())
  const ab = cs.find((c) => c.key === pairKey("a1", "a2"))!
  expect(ab.messages.map((m) => m.messageId)).toEqual(["m1", "m2", "m5", "m6"])
})

test("latency from replyTo and from the implicit reply", () => {
  const ab = conversations(bus).find((c) => c.key === pairKey("a1", "a2"))!
  expect(ab.messages.find((m) => m.messageId === "m2")!.latencyMs).toBe(8000)
  expect(ab.messages.find((m) => m.messageId === "m6")!.answers).toBe("m5")
  expect(ab.messages.find((m) => m.messageId === "m6")!.latencyMs).toBe(5000)
  expect(ab.unanswered).toEqual([])
  expect(ab.medianLatencyMs).toBe(5000)
})

test("unanswered requests: conversation sorted first and pinned", () => {
  const cs = conversations(bus)
  expect(cs[0]!.key).toBe(pairKey("a1", "lead"))
  expect(unansweredAll(cs).map((m) => m.messageId)).toEqual(["m3"])
})

test("a message from the asker is not its own reply", () => {
  const cs = conversations([msg("r", 1, "x", "y", "request", "q?"), msg("c", 2, "x", "y", "chat", "anyone?")])
  expect(cs[0]!.unanswered.map((m) => m.messageId)).toEqual(["r"])
})

test("chatRows: sides, heads, wrapping", () => {
  const ab = conversations(bus).find((c) => c.key === pairKey("a1", "a2"))!
  const rows = chatRows(ab, 12)
  expect(rows[0]).toMatchObject({ side: "left", text: "what is the", head: { from: "a1", kind: "request" } })
  expect(rows[1]).toEqual({ side: "left", text: "login" })
  expect(rows.find((r) => r.head?.from === "a2")?.head?.latencyMs).toBe(8000)
  expect(rows.map((r) => `${r.side === "left" ? "" : "      "}${r.text}`).join("\n")).toMatchSnapshot()
})

test("wrap", () => {
  expect(wrap("a bb ccc dddd", 6)).toEqual(["a bb", "ccc", "dddd"])
  expect(wrap("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"])
  expect(wrap("one\n\ntwo", 10)).toEqual(["one", "", "two"])
})
