import { expect, test } from "bun:test"
import { loadTheme } from "@batonsh/themes"
import { age, busViewLines, collapseProgress, freshCount } from "./bus-view.ts"
import { type BusMsg, busThreads, width } from "./lines.ts"

const t = loadTheme("baton", { appearance: "dark" })
const m = (id: string, from: string, to: string, kind: string, body: string, ts: number, replyTo?: string): BusMsg => ({
  messageId: id,
  from,
  to,
  kind,
  body,
  ts,
  ...(replyTo ? { replyTo } : {}),
})
const who = (ref: string) => ({ name: ref, color: ref === "lead" ? "#e0875c" : "#86b0d0" })
const text = (l: { segs: { text: string }[] }) => l.segs.map((s) => s.text).join("")

const msgs = [
  m("1", "lead", "codex-1", "chat", "review the login diff", 0),
  m("h1", "codex-1", "*", "heartbeat", "", 1_000),
  m("p1", "gemini-1", "lead", "progress", "20% done", 2_000),
  m("2", "codex-1", "gemini-1", "request", "can you rebase on main?", 3_000),
  m("p2", "gemini-1", "lead", "progress", "40% done", 9_000),
  m("3", "codex-1", "lead", "result", "result ok (+12 −3)\nhouse rules ✓ lint", 14_000),
]

test("threads: a result hangs under the message it answers, with a chip and how long it took", () => {
  const lines = busViewLines(busThreads(msgs), { theme: t, width: 72, who, now: 60_000, frame: "◐" }).map(text)
  // request row, then its answer
  const i = lines.findIndex((l) => l.includes("review the login diff"))
  expect(lines[i]).toMatch(/^ {2}lead → codex-1 +review the login diff +1m$/)
  expect(lines[i + 1]).toMatch(/└ ✓ done {2}\(\+12 −3\) · rules ✓ +in 14s$/)
  // open request: spinner, and it says how long it has waited
  expect(lines.find((l) => l.includes("rebase"))).toMatch(/codex-1 → gemini-1 +◐ can you rebase on main\? +57s$/)
  // every line is exactly the pane width
  for (const l of lines) expect(width(l)).toBe(72)
})

test("heartbeats never show; a sender's progress updates collapse to the latest", () => {
  const rows = collapseProgress(busThreads(msgs))
  const bodies = rows.map((r) => (r.kind === "thread" ? r.req.body : r.m.body))
  expect(bodies).not.toContain("")
  expect(bodies.filter((b) => b.endsWith("% done"))).toEqual(["40% done"])
  const lines = busViewLines(busThreads(msgs), { theme: t, width: 72, who, now: 60_000, frame: "◐" }).map(text)
  expect(lines.some((l) => l.includes("20% done"))).toBe(false)
  expect(lines.some((l) => l.includes("heartbeat"))).toBe(false)
})

test("from → to sits in one column so the messages line up; names keep their agent color", () => {
  const lines = busViewLines(busThreads(msgs), { theme: t, width: 72, who, now: 60_000, frame: "◐" })
  const at = (needle: string) => {
    const l = text(lines.find((x) => text(x).includes(needle))!)
    return l.indexOf(needle)
  }
  expect(at("review the login")).toBe(at("40% done"))
  expect(at("◐ can you rebase")).toBe(at("40% done"))
  const first = lines.find((l) => text(l).includes("review the login"))!
  expect(first.segs.find((s) => s.text === "lead")!.fg).toBe("#e0875c")
  expect(first.segs.find((s) => s.text === "codex-1")!.fg).toBe("#86b0d0")
  // narrow panes use short names (c1 style)
  const narrow = busViewLines(busThreads(msgs), { theme: t, width: 40, who, now: 60_000, frame: "◐" }).map(text)
  expect(narrow.some((l) => l.includes("c1 → g1"))).toBe(true)
})

test("fresh rows are marked new; ages are relative", () => {
  const lines = busViewLines(busThreads(msgs), { theme: t, width: 72, who, now: 16_000, frame: "◐" })
  const result = lines.findIndex((l) => text(l).includes("review the login"))
  // the thread got its answer 2 s ago: dot, bold names
  expect(text(lines[result]!).startsWith("• ")).toBe(true)
  expect(lines[result]!.segs.find((s) => s.text === "lead")!.bold).toBe(true)
  // the answered thread and the latest progress row
  expect(freshCount(busThreads(msgs), 16_000)).toBe(2)
  expect([age(0), age(8_000), age(3 * 60_000), age(2 * 3_600_000), age(72 * 3_600_000)]).toEqual(["now", "8s", "3m", "2h", "3d"])
})

test("a result with no request on the bus still gets its chip", () => {
  const lines = busViewLines(busThreads([m("r", "gemini-1", "lead", "result", "result failed (tests red)", 0)]), {
    theme: t,
    width: 60,
    who,
    now: 30_000,
    frame: "◐",
  })
  expect(text(lines[0]!)).toMatch(/gemini-1 → lead {2}✗ failed {2}\(tests red\) +30s$/)
})

test("ascii mode: no unicode arrows or marks", () => {
  const lines = busViewLines(busThreads(msgs), { theme: t, width: 72, who, now: 16_000, frame: "|", ascii: true }).map(text)
  for (const l of lines) expect(l).not.toMatch(/[→└✓✗•↩]/)
  expect(lines.some((l) => l.includes("lead -> codex-1"))).toBe(true)
})
