import { expect, test } from "bun:test"
import type { FeedItem } from "@batonsh/kernel"
import type { AgentView } from "@batonsh/protocol"
import { loadTheme } from "@batonsh/themes"
import {
  alivePeers,
  type BusRow,
  busThreadLine,
  busThreads,
  checkpointAge,
  checkpointSegs,
  contextGauge,
  FeedRenderer,
  overlayBg,
  type RenderCtx,
  renderFeed,
  rulesBadge,
  statusLine,
  todoSubtitle,
} from "./lines.ts"

const t = loadTheme("github-dark")
export const ctx = (over: Partial<RenderCtx> = {}): RenderCtx => ({
  theme: t,
  width: 60,
  look: "claude",
  showThoughts: false,
  maxDiffLines: Number.POSITIVE_INFINITY,
  maxOutputLines: 40,
  who: (n: string) => ({ name: n, color: t.text }),
  ...over,
})
export const rows = (items: FeedItem[], over: Partial<RenderCtx> = {}) => renderFeed(items, ctx(over)).map((l) => l.segs.map((s) => s.text).join(""))

const entries = [
  { content: "Read config", status: "completed" as const },
  { content: "Fix redirect", status: "in_progress" as const },
  { content: "Add test", status: "pending" as const },
]
const todo: FeedItem = { kind: "todo", id: "td", entries, ts: 0 }

test("todo lists render like the agent's CLI: checkboxes, the current one bold", () => {
  expect(rows([todo])).toEqual(["● Update Todos 1/3", "  ⎿  ☒ Read config", "     ☐ Fix redirect", "     ☐ Add test"])
  const lines = renderFeed([todo], ctx())
  expect(lines[2]?.segs.find((s) => s.text === "Fix redirect")?.bold).toBe(true)
  expect(rows([todo], { look: "codex" })[0]).toBe("• Updated Plan 1/3")
  // the TodoWrite tool call itself isn't drawn twice
  const call: FeedItem = { kind: "tool", id: "c", toolKind: "think", name: "TodoWrite", title: "Update Todos", status: "completed", diffs: [], ts: 0 }
  expect(rows([call, todo])).toHaveLength(4)
})

test("compact todo lists show a window around the current entry", () => {
  const many: FeedItem = {
    kind: "todo",
    id: "td",
    entries: ["a", "b", "c", "d", "e"].map((c, i) => ({ content: c, status: i < 3 ? ("completed" as const) : ("pending" as const) })),
    ts: 0,
  }
  expect(rows([many], { compact: true })).toEqual(["● Update Todos 3/5", "  ⎿  ☒ c", "     ☐ d", "     ☐ e"])
})

test("card subtitle: the current entry and the count", () => {
  expect(todoSubtitle(entries)).toBe("▸ Fix redirect · 1/3")
  expect(todoSubtitle(entries.map((e) => ({ ...e, status: "completed" as const })))).toBe("✓ 3/3")
  expect(todoSubtitle(undefined)).toBeUndefined()
})

const bash = (over: Partial<Extract<FeedItem, { kind: "tool" }>> = {}): FeedItem => ({
  kind: "tool",
  id: "b1",
  toolKind: "execute",
  name: "Bash",
  title: "Bash(bun test)",
  status: "completed",
  input: { command: "bun test" },
  output: Array.from({ length: 6 }, (_, i) => `line ${i}`).join("\n"),
  exitCode: 0,
  diffs: [],
  ts: 0,
  ...over,
})

test("zoom: tool calls collapse to one row with how much is folded; expanded shows everything", () => {
  const z = { collapsible: true }
  expect(rows([bash()], z)).toEqual(["● Bash(bun test)", "  ⎿  line 0 (+5 lines, enter)"])
  expect(rows([bash({ summary: "6 pass" })], z)).toEqual(["● Bash(bun test)", "  ⎿  6 pass (+6 lines, enter)"])
  const open = rows([bash()], { ...z, expanded: new Set(["b1"]) })
  expect(open).toHaveLength(7)
  expect(open[6]).toContain("line 5")
  // cards (not collapsible) keep today's truncation
  expect(rows([bash()], { maxOutputLines: 2, compact: true })).toEqual(["● Bash(bun test)", "  ⎿  line 0", "  ⎿  line 1"])
})

test("verbose: raw input, long output, diff context lines", () => {
  const v = rows([bash()], { collapsible: true, verbose: true })
  expect(v.some((r) => r.includes('"command": "bun test"'))).toBe(true)
  expect(v.filter((r) => r.includes("line ")).length).toBe(6)
  const edit: FeedItem = {
    kind: "tool",
    id: "e1",
    toolKind: "edit",
    name: "Edit",
    title: "Edit(a.ts)",
    status: "completed",
    diffs: [
      {
        path: "a.ts",
        added: 1,
        removed: 0,
        lines: [
          { kind: "ctx", text: "const a = 1", oldLine: 1, newLine: 1 },
          { kind: "add", text: "const b = 2", newLine: 2 },
        ],
      },
    ],
    ts: 0,
  }
  const card = { maxDiffLines: 4, compact: true }
  expect(rows([edit], card).some((r) => r.includes("const a"))).toBe(false)
  expect(rows([edit], { ...card, verbose: true }).some((r) => r.includes("const a"))).toBe(true)
})

test("thoughts: one row in zoom (duration, or the latest line while streaming); full in verbose", () => {
  const th = (done: boolean): FeedItem => ({ kind: "message", id: "t", role: "thought", text: "first idea\nsecond idea", done, ts: 1000 })
  const next: FeedItem = { kind: "note", id: "n", text: "x", ts: 13_000 }
  expect(rows([th(true), next], { collapsible: true, showThoughts: true })[0]).toBe("✻ Thought for 12s (ctrl+o)")
  expect(rows([th(false)], { collapsible: true, showThoughts: true })[0]).toBe("✻ Thinking… second idea")
  expect(rows([th(true)], { collapsible: true, showThoughts: true, verbose: true })).toEqual(["✻ first idea", "  second idea"])
  // cards: hidden unless thoughts are on or verbose
  expect(rows([th(true)])).toEqual([])
  expect(rows([th(true)], { verbose: true })).toHaveLength(2)
})

test("FeedRenderer re-renders only items that changed", () => {
  const r = new FeedRenderer()
  const msg: Extract<FeedItem, { kind: "message" }> = { kind: "message", id: "m", role: "assistant", text: "hello", done: false, ts: 0 }
  const items: FeedItem[] = [bash(), { kind: "note", id: "n", text: "note", ts: 1 }, msg]
  const c = ctx({ collapsible: true })
  const first = r.render(items, c, "k")
  expect(r.rendered).toBe(3)
  expect(first.starts.get("m")).toBe(3)
  msg.text += " world"
  const second = r.render(items, c, "k")
  expect(r.rendered).toBe(1)
  expect(
    second.lines
      .at(-1)
      ?.segs.map((s) => s.text)
      .join(""),
  ).toBe("● hello world")
  // a different context (width, theme, …) renders everything again
  r.render(items, c, "k2")
  expect(r.rendered).toBe(3)
  // a marker per item (zoom's tool cursor) prefixes its lines
  const marked = r.render(items, c, "k2", (it) => ({ text: it.id === "b1" ? "▌" : " " }))
  expect(marked.lines[0]?.segs[0]?.text).toBe("▌")
  expect(marked.lines[2]?.segs[0]?.text).toBe(" ")
})

test("FeedRenderer: an edit that keeps the length still re-renders (the stamp hashes the content)", () => {
  const r = new FeedRenderer()
  const msg: Extract<FeedItem, { kind: "message" }> = { kind: "message", id: "m", role: "assistant", text: "hello", done: true, ts: 0 }
  const c = ctx({ collapsible: true })
  r.render([msg], c, "k")
  msg.text = "jello"
  const out = r.render([msg], c, "k")
  expect(r.rendered).toBe(1)
  expect(
    out.lines
      .at(-1)
      ?.segs.map((s) => s.text)
      .join(""),
  ).toBe("● jello")
  r.render([msg], c, "k")
  expect(r.rendered).toBe(0)
})

test("spinner line: time, tokens and cost always; the lead adds subagents; quiet hint; shimmer", () => {
  const agent = {
    agentId: "o",
    name: "lead",
    adapter: "claude",
    cwd: "/",
    status: "busy",
    startedAt: 0,
    turnStartedAt: 1000,
    lastEventAt: 73_000,
    usage: { input: 18_000, cachedInput: 0, output: 200, reasoning: 0, costUsd: 0.41 },
    toolCalls: 0,
    diff: { added: 0, removed: 0 },
  } as AgentView
  const base = { theme: t, look: "claude" as const, frame: "✻", verbs: ["Working"], now: 73_000 }
  const text = (l: { segs: { text: string }[] }) => l.segs.map((s) => s.text).join("")
  expect(text(statusLine(agent, { ...base, orchestrator: true, subagents: 3 }))).toBe(
    "✻ Orchestrating… (1m 12s · ↓ 18k · $0.41 · 3 subagents · esc to interrupt)",
  )
  // quiet for more than half the stall time
  const quiet = statusLine(agent, { ...base, now: 200_000, stallMs: 240_000 })
  expect(text(quiet)).toContain("· quiet 2m 7s)")
  expect(quiet.segs.find((s) => s.text.includes("quiet"))?.fg).toBe(t.warning)
  expect(text(statusLine(agent, { ...base, now: 80_000, stallMs: 240_000 }))).not.toContain("quiet")
  // the shimmer splits the verb but keeps its text
  const sh = statusLine(agent, { ...base, shimmer: true })
  expect(text(sh)).toBe(text(statusLine(agent, base)))
  expect(sh.segs.length).toBeGreaterThan(3)
})

test("context gauge: ▰ cells, warning from 80%, error from 95%", () => {
  const g = (p?: number) => contextGauge(p, t)
  expect(
    g(62)
      .map((s) => s.text)
      .join(""),
  ).toBe("ctx ▰▰▰▱▱ 62%")
  expect(g(62).at(-1)?.fg).toBe(t.textMuted)
  expect(g(85).at(-1)?.fg).toBe(t.warning)
  expect(g(97).at(-1)?.fg).toBe(t.error)
  expect(
    g(140)
      .map((s) => s.text)
      .join(""),
  ).toBe("ctx ▰▰▰▰▰ 100%")
  expect(g(undefined)).toEqual([])
})

test("diffs: a header per file, line-number backgrounds, changed words on a stronger background", () => {
  const edit: FeedItem = {
    kind: "tool",
    id: "e2",
    toolKind: "edit",
    name: "Edit",
    title: "Edit(src/app.ts)",
    status: "completed",
    diffs: [
      {
        path: "src/app.ts",
        added: 1,
        removed: 1,
        lines: [
          { kind: "del", text: "const port = 3000", oldLine: 4 },
          { kind: "add", text: "const port = 8080", newLine: 4 },
        ],
      },
    ],
    ts: 0,
  }
  const lines = renderFeed([edit], ctx())
  const text = lines.map((l) => l.segs.map((s) => s.text).join(""))
  expect(text[1]).toBe("± src/app.ts +1 −1")
  expect(text[2]).toBe("  4 - const port = 3000")
  expect(lines[2]?.segs[0]?.bg).toBe(t.diffRemovedLineNumberBg)
  expect(lines[3]?.segs[0]?.bg).toBe(t.diffAddedLineNumberBg)
  const strong = lines[3]?.segs.find((s) => s.text === "8080")
  expect(strong?.bg).not.toBe(t.diffAddedBg)
  expect(lines[3]?.segs.find((s) => s.text === "const")?.bg).toBe(t.diffAddedBg)
  // cards with one file: no header row
  expect(rows([edit], { compact: true, maxDiffLines: 4 })[1]).toBe("  4 - const port = 3000")
})

test("overlayBg splits segments at span edges", () => {
  const out = overlayBg(
    [{ text: "abc" }, { text: "def" }],
    [
      { text: "ab", changed: false },
      { text: "cd", changed: true },
      { text: "ef", changed: false },
    ],
    "#ff0000",
  )
  expect(out.map((s) => `${s.text}${s.bg ? "*" : ""}`)).toEqual(["ab", "c*", "d*", "ef"])
})

test("bus threads: a request and its answer share a row with the latency; open ones spin; heartbeats are counted, not shown", () => {
  const m = (id: string, from: string, to: string, kind: string, body: string, ts: number, replyTo?: string) => ({
    messageId: id,
    from,
    to,
    kind,
    body,
    ts,
    ...(replyTo ? { replyTo } : {}),
  })
  const msgs = [
    m("1", "lead", "c1", "chat", "fix the typo", 0),
    m("h", "c1", "*", "heartbeat", "", 1000),
    m("2", "lead", "c2", "request", "review it", 2000),
    m("3", "c1", "lead", "result", "result ok (+1 −1)", 14_000),
    m("4", "c2", "lead", "chat", "looking", 15_000),
  ]
  const rows = busThreads(msgs)
  expect(rows.map((r) => r.kind)).toEqual(["thread", "thread", "single"])
  const base = { theme: t, width: 60, who: (n: string) => ({ name: n, color: t.text }), clock: "relative" as const, now: 20_000, frame: "◐" }
  const done = busThreadLine(rows[0] as Extract<BusRow, { kind: "thread" }>, base)
    .segs.map((s) => s.text)
    .join("")
  expect(done).toMatch(/c1→lead ✓ result ok \(\+1 −1\) \(14s\)$/)
  const open = busThreadLine(rows[1] as Extract<BusRow, { kind: "thread" }>, base)
    .segs.map((s) => s.text)
    .join("")
  expect(open).toMatch(/lead→c2 ◐ review it \(18s\)$/)
  // an explicit replyTo wins over the guess
  const r2 = busThreads([m("a", "x", "y", "request", "q1", 0), m("b", "x", "y", "request", "q2", 1), m("c", "y", "x", "reply", "a2", 2, "b")])
  expect(r2.map((r) => (r.kind === "thread" ? `${r.req.body}:${r.res?.body ?? "-"}` : "s"))).toEqual(["q1:-", "q2:a2"])
  expect(alivePeers(msgs, 20_000, 45_000)).toBe(1)
  expect(alivePeers(msgs, 100_000, 45_000)).toBe(0)
})

test("FeedRenderer.renderTail renders only as many of the newest items as the rows need", () => {
  const r = new FeedRenderer()
  const items: FeedItem[] = Array.from({ length: 50 }, (_, i) => ({ kind: "note", id: `n${i}`, text: `note ${i}`, ts: i }))
  const c = ctx({ compact: true })
  const tail = r.renderTail(items, c, "k", 3)
  expect(tail.map((l) => l.segs.map((s) => s.text).join(""))).toEqual(["· note 47", "· note 48", "· note 49"])
  expect(r.rendered).toBe(3)
  items.push({ kind: "note", id: "n50", text: "note 50", ts: 50 })
  r.renderTail(items, c, "k", 3)
  expect(r.rendered).toBe(1)
})

test("a result's house-rules line shows as a rules ✓/✗ badge on its bus row", () => {
  expect(rulesBadge("result ok\ndone\nhouse rules ✓ format")).toBe("ok")
  expect(rulesBadge("result failed\ndone\nhouse rules failed: check `x` exited 1")).toBe("failed")
  expect(rulesBadge("result ok\nhouse rules are great")).toBeUndefined()
  const req = { messageId: "1", from: "lead", to: "c1", kind: "chat", body: "fix it", ts: 0 }
  const res = { messageId: "2", from: "c1", to: "lead", kind: "result", body: "result failed\nhouse rules failed: lint", ts: 1000 }
  const row = busThreads([req, res])[0] as Extract<BusRow, { kind: "thread" }>
  const line = busThreadLine(row, { theme: t, width: 80, who: (n: string) => ({ name: n, color: t.text }), clock: "relative", now: 2000, frame: "◐" })
    .segs.map((x) => x.text)
    .join("")
  expect(line).toMatch(/c1→lead ✗ result failed rules ✗ \(1s\)$/)
})

test("checkpoint age on cards: nothing before the first one, then a short age (auto marked)", () => {
  const now = 10_000_000
  expect(checkpointSegs(undefined, now, t)).toEqual([])
  expect(checkpointAge(now - 5_000, now)).toBe("now")
  expect(checkpointAge(now - 4 * 60_000 - 5_000, now)).toBe("4m")
  expect(checkpointAge(now - 2 * 3_600_000, now)).toBe("2h")
  expect(
    checkpointSegs({ at: now - 4 * 60_000, note: "x" }, now, t)
      .map((s) => s.text)
      .join(""),
  ).toBe("ckpt 4m")
  expect(
    checkpointSegs({ at: now - 60_000, note: "x", auto: true }, now, t)
      .map((s) => s.text)
      .join(""),
  ).toBe("ckpt 1m auto")
})

test("FeedRenderer gives the same lines as uncached renderFeed across mutations, theme and width changes", () => {
  const r = new FeedRenderer()
  const msg: Extract<FeedItem, { kind: "message" }> = { kind: "message", id: "m", role: "assistant", text: "## Plan\n\nI'll **fix** it", done: false, ts: 0 }
  const tool = bash() as Extract<FeedItem, { kind: "tool" }>
  const dm: Extract<FeedItem, { kind: "user" }> = { kind: "user", id: "u", text: "hi there", to: "w1", ts: 2 }
  const bus: FeedItem = { kind: "bus", id: "b", from: "w1", to: "lead", body: "done", direction: "in", ts: 3 }
  const relay: FeedItem = { kind: "user", id: "r", text: "[baton] Message from w2:\nready", ts: 4 }
  const items: FeedItem[] = [msg, tool, dm, bus, relay]
  const light = loadTheme("github-light")
  let names: Record<string, string> = { w1: "alice", w2: "bob" }
  const check = (over: Partial<RenderCtx>, key: string) => {
    const c = ctx({ who: (n: string) => ({ name: names[n] ?? n, color: t.text }), ...over })
    expect(r.render(items, c, key).lines).toEqual(renderFeed(items, c))
  }
  check({}, "a")
  msg.text += "\n\n- one\n- two"
  check({}, "a")
  tool.status = "completed"
  tool.output = "line 1\nline 2"
  check({}, "a")
  dm.to = "w9"
  check({}, "a")
  ;(bus as { body: string }).body = "done, merged"
  check({}, "a")
  // contexts: the caller's key changes with them
  check({ theme: light }, "light")
  check({ width: 30 }, "w30")
  check({ width: 30, look: "codex" }, "w30codex")
  // names feed bus lines: the caller keys on them too
  names = { w1: "carol", w2: "dave" }
  check({}, "renamed")
})
