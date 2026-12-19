import { expect, test } from "bun:test"
import type { FeedItem } from "@batonsh/kernel"
import { ctx } from "./lines.test.ts"
import { FeedRenderer, renderFeed } from "./lines.ts"
import { foldWaits, hasLiveWait, liveWaitLast, WAIT_SERIES } from "./waits.ts"

type Tool = Extract<FeedItem, { kind: "tool" }>
const tool = (id: string, ts: number, over: Partial<Tool> = {}): Tool => ({
  kind: "tool",
  id,
  toolKind: "other",
  name: "mcp__baton__wait_for_results",
  title: "baton wait_for_results",
  status: "completed",
  diffs: [],
  ts,
  ...over,
})
const empty = (id: string, ts: number) =>
  tool(id, ts, { output: "(no results yet)\n\nstill waiting after 120s (of timeout_s 120): 2 agent(s) not done: claude-2 (busy)" })
const running = (id: string, ts: number, agents = ["claude-2", "claude-3"]) => tool(id, ts, { status: "in_progress", input: { agents } })
const results = (id: string, ts: number) => tool(id, ts, { output: "from claude-2 [result]:\nall done" })
const said = (id: string, ts: number): FeedItem => ({ kind: "message", id, role: "assistant", text: "Still waiting on claude-2", done: true, ts })
const text = (items: FeedItem[], c = ctx()) => renderFeed(items, c).map((l) => l.segs.map((s) => s.text).join(""))

test("five empty waits and one running: one live row counting from the first call", () => {
  const items = [...[0, 1, 2, 3, 4].map((i) => empty(`e${i}`, 1000 + i * 120_000)), running("r", 1000 + 5 * 120_000)]
  const out = foldWaits(items)
  expect(out).toHaveLength(1)
  expect(out[0]).toMatchObject({ name: WAIT_SERIES, input: { since: 1000, agents: ["claude-2", "claude-3"] } })
  expect(hasLiveWait(out)).toBe(true)
  const rows = text(out, ctx({ now: 1000 + 372_000 }))
  expect(rows).toEqual(["● Waiting for claude-2, claude-3 · 6m 12s"])
})

test("the live row's id does not change from call to call, and it names 'results' without an agents input", () => {
  const a = foldWaits([empty("e0", 1), running("r1", 2, [])])
  const b = foldWaits([empty("e0", 1), empty("r1", 2), running("r2", 3, [])])
  expect(a[0]!.id).toBe(b[0]!.id)
  expect(text(a, ctx({ now: 61_000 }))).toEqual(["● Waiting for results · 1m 0s"])
})

test("empty waits with the lead's text between: finished ones vanish, the one live row sits at the end", () => {
  const out = foldWaits([empty("e0", 1), said("m1", 2), empty("e1", 3), said("m2", 4), running("r", 5)])
  expect(out.map((i) => i.id)).toEqual(["m1", "m2", "e0~waiting"])
})

test("a wait with results is kept and names who reported; it ends the series", () => {
  const out = foldWaits([empty("e0", 1000), results("w", 2000), empty("e1", 3000), running("r", 4000)])
  expect(out.map((i) => i.id)).toEqual(["w", "e1~waiting"])
  expect(text([out[0]!], ctx())).toEqual(["● Results from claude-2"])
  expect((out[1] as Tool).input).toMatchObject({ since: 3000 })
})

test("a message from the user ends a wait with news", () => {
  const w = tool("u", 1, { output: "[baton] The user sent you a message while you waited.\n\nfrom the user:\nhi" })
  expect(foldWaits([w])).toHaveLength(1)
  expect(text([w], ctx())).toEqual(["● Message from the user"])
})

test("verbose keeps every call as it is", () => {
  const items = [empty("e0", 1), empty("e1", 2), running("r", 3)]
  expect(foldWaits(items, true)).toEqual(items)
  expect(text(items, ctx({ verbose: true }))[0]).toContain("Wait")
})

test("a failed wait is kept and shown as a normal tool row", () => {
  const failed = tool("f", 2, { status: "failed", output: "boom" })
  const out = foldWaits([empty("e0", 1), failed, running("r", 3)])
  expect(out.map((i) => i.id)).toEqual(["f", "r~waiting"])
  expect(text([failed], ctx()).join("\n")).toContain("boom")
})

test("read_inbox only counts as a wait with wait_s; other tools are untouched", () => {
  const inbox = tool("i", 1, { name: "mcp__baton__read_inbox", title: "baton read_inbox", output: "(inbox empty)" })
  const waitingInbox = { ...inbox, id: "i2", input: { wait_s: 60 } }
  const bash = tool("b", 2, { name: "Bash", title: "Bash(ls)", output: "(no results yet)" })
  expect(foldWaits([inbox, waitingInbox, bash]).map((i) => i.id)).toEqual(["i", "b"])
})

test("liveWaitLast moves the live row below a message that arrived during the wait", () => {
  const items = foldWaits([running("r", 1)])
  const bus: FeedItem = { kind: "bus", id: "b", from: "claude-2", to: "me", body: "hi", direction: "in", ts: 2 }
  expect(liveWaitLast([...items, bus]).map((i) => i.id)).toEqual(["b", "r~waiting"])
})

test("the clock re-renders the live row once a second and nothing else", () => {
  const items = foldWaits([said("m", 1), running("r", 2)])
  const r = new FeedRenderer()
  r.render(items, ctx({ now: 10_000 }), "k")
  expect(r.rendered).toBe(2)
  r.render(items, ctx({ now: 10_400 }), "k")
  expect(r.rendered).toBe(0)
  r.render(items, ctx({ now: 11_000 }), "k")
  expect(r.rendered).toBe(1)
})

test("a running wait of an idle agent is stale: dropped, no live row", () => {
  expect(foldWaits([said("m", 1), running("r", 2)], false, false).map((i) => i.id)).toEqual(["m"])
  expect(hasLiveWait(foldWaits([running("r", 2)], false, false))).toBe(false)
})

test("only the last running wait can be live; an older one followed by later items is stale", () => {
  const out = foldWaits([running("r1", 1), said("m", 2), running("r2", 3)])
  expect(out.map((i) => i.id)).toEqual(["m", "r1~waiting"])
  expect(foldWaits([running("r1", 1), said("m", 2)]).map((i) => i.id)).toEqual(["m"])
})

test("(cancelled) and (nothing pending) are empty waits: dropped", () => {
  const cancelled = tool("c", 1, { output: "(cancelled)" })
  const idle = tool("n", 2, { output: "(nothing pending: no agent is working for you)" })
  expect(foldWaits([cancelled, idle])).toEqual([])
})
