import { describe, expect, test } from "bun:test"
import type { BatonEvent } from "@batonsh/protocol"
import { T0, teamRun } from "./team-fixture.ts"
import {
  axis,
  buildTimeline,
  colOf,
  eventIndexAt,
  itemsAt,
  layoutLane,
  layoutTimeline,
  shortMs,
  TIMELINE_PAGE,
  timelinePoller,
  tsOf,
  waitMs,
} from "./timeline.ts"

const events = teamRun()
const tl = buildTimeline(events)
const lane = (name: string) => tl.lanes.find((l) => l.name === name)!

test("lanes: lead first, then by spawn; heartbeats dropped", () => {
  expect(tl.lanes.map((l) => l.name)).toEqual(["lead", "codex-1", "claude-2"])
  expect(tl.messages.map((m) => m.kind)).toEqual(["request", "reply", "request"])
  expect(tl.start).toBe(T0)
  expect(tl.end).toBe(T0 + 60_000)
})

test("turn status: ok, failed (error during the turn), running", () => {
  expect(lane("codex-1").turns.map((t) => t.status)).toEqual(["ok"])
  expect(lane("claude-2").turns.map((t) => t.status)).toEqual(["failed", "running"])
  expect(lane("claude-2").ticks[0]!.failed).toBe(true)
})

test("approvals keep their wait and who answered", () => {
  const a = lane("claude-2").approvals[0]!
  expect(waitMs(a, T0 + 99_000)).toBe(30_000)
  expect(a.by).toBe("ana")
  const q = lane("lead").approvals[0]!
  expect(q.end).toBeUndefined()
  expect(waitMs(q, T0 + 60_000)).toBe(2_000)
})

test("window maths round-trips", () => {
  const w = { from: T0, to: T0 + 60_000, width: 60 }
  expect(colOf(T0 + 30_000, w)).toBe(30)
  expect(colOf(tsOf(17, w), w)).toBe(17)
})

test("layoutLane draws bars, ticks, approvals and merges", () => {
  const w = { from: T0, to: T0 + 60_000, width: 60 }
  const cells = layoutLane(lane("claude-2"), w, T0 + 60_000)
  const row = cells.map((c) => c.ch).join("")
  expect(row.slice(0, 6)).toBe("      ") // before spawn
  expect(cells[13]!.kind).toBe("turn-failed")
  expect(cells[14]).toEqual({ ch: "┿", kind: "tool-failed" })
  expect(cells[16]).toEqual({ ch: "◆", kind: "approval" })
  expect(cells[56]).toEqual({ ch: "⎇", kind: "merge-failed" })
  expect(cells[53]!.kind).toBe("idle")
  expect(row).toMatchSnapshot()
})

test("layoutTimeline: arrows between lanes with a connector", () => {
  const w = { from: T0, to: T0 + 60_000, width: 60 }
  const { lanes, gaps } = layoutTimeline(tl, w, T0 + 60_000)
  // m1 codex-1 (row 1) → claude-2 (row 2) at 20s
  expect(lanes[1]![20]!.ch).toBe("↓")
  expect(lanes[2]![20]!.ch).toBe("▼")
  expect(gaps[1]![20]!.ch).toBe("│")
  // m3 codex-1 → lead (row 0) at 30s
  expect(lanes[1]![30]!.ch).toBe("↑")
  expect(lanes[0]![30]!.ch).toBe("▲")
  const grid = lanes.map((r, i) => `${r.map((c) => c.ch).join("")}\n${gaps[i]!.map((c) => c.ch).join("")}`).join("\n")
  expect(grid).toMatchSnapshot()
})

test("itemsAt describes what is under the cursor", () => {
  const w = { from: T0, to: T0 + 60_000, width: 60 }
  expect(itemsAt(tl, 2, 16, w, T0 + 60_000)).toEqual(["turn failed: write the API", "◆ Run rm -rf dist (waited 30s, ana)"])
  expect(itemsAt(tl, 1, 20, w, T0 + 60_000)).toContain("→ claude-2: what is the login endpoint?")
})

test("eventIndexAt opens replay just after the item in the column", () => {
  const w = { from: T0, to: T0 + 60_000, width: 60 }
  const i = eventIndexAt(events, tl, 2, 16, w)
  expect(events[i - 1]!.type).toBe("permission.requested")
  // an empty column: the latest event at or before it
  const j = eventIndexAt(events, tl, 0, 3, w)
  expect(events[j - 1]!.ts).toBeLessThanOrEqual(T0 + 3_500)
})

test("axis and short durations", () => {
  expect(axis(tl, { from: T0, to: T0 + 60_000, width: 40 }, 20)).toMatch(/^\|0s +\|30s/)
  expect(shortMs(59_000)).toBe("59s")
  expect(shortMs(125_000)).toBe("2m05")
  expect(shortMs(3_720_000)).toBe("1h02")
})

describe("timelinePoller", () => {
  const evt = (seq: number, runId = "r1") => ({ id: `e${seq}`, seq, ts: seq, runId, type: "tool.call", data: {} }) as unknown as BatonEvent
  test("asks only for events after the last one it has, in pages, and starts over for a new run", async () => {
    let store = Array.from({ length: TIMELINE_PAGE + 5 }, (_, i) => evt(i + 1))
    const asked: { fromSeq?: number; limit: number }[] = []
    let shown: BatonEvent[] = []
    const poll = timelinePoller(
      async (p) => {
        asked.push({ fromSeq: p.fromSeq, limit: p.limit })
        return { events: store.filter((e) => e.seq > (p.fromSeq ?? 0)).slice(0, p.limit) }
      },
      (evs) => (shown = evs),
    )
    await poll()
    expect(asked).toEqual([
      { fromSeq: undefined, limit: TIMELINE_PAGE },
      { fromSeq: TIMELINE_PAGE, limit: TIMELINE_PAGE },
    ])
    expect(shown.length).toBe(TIMELINE_PAGE + 5)
    asked.length = 0
    await poll()
    expect(asked).toEqual([{ fromSeq: TIMELINE_PAGE + 5, limit: TIMELINE_PAGE }])
    expect(shown.length).toBe(TIMELINE_PAGE + 5)
    // /new: the next events belong to another run
    store = [...store, evt(TIMELINE_PAGE + 6, "r2")]
    await poll()
    expect(shown.map((e) => e.seq)).toEqual([TIMELINE_PAGE + 6])
  })
})
