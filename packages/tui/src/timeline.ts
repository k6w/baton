/**
 * Team timeline: one lane per agent, folded from a run's events. Turns become bars coloured by
 * how they ended, tool calls ticks, approvals waited on `◆` (with the wait), merges `⎇`, and bus
 * messages connectors between lanes. Pure: the view lays the result out on a character grid.
 */
import type { BatonEvent, ToolKind } from "@batonsh/protocol"

export type TurnEnd = "ok" | "interrupted" | "failed" | "running"

export interface TimelineTurn {
  start: number
  end?: number
  status: TurnEnd
  /** Event index of `turn.started` (replay opens there). */
  index: number
  prompt?: string
}

export interface TimelineTick {
  ts: number
  index: number
  kind: ToolKind
  title: string
  failed?: boolean
}

export interface TimelineApproval {
  ts: number
  index: number
  /** When it was answered (undefined = still waiting). */
  end?: number
  title: string
  by?: string
}

export interface TimelineMerge {
  ts: number
  index: number
  status: "merged" | "failed" | "conflict" | "undone"
}

export interface TimelineMessage {
  ts: number
  index: number
  /** agentId, "user" or "baton". */
  from: string
  /** agentId, or a broadcast / topic / role address. */
  to: string
  kind: string
  body: string
}

export interface Lane {
  agentId: string
  name: string
  adapter: string
  isOrchestrator: boolean
  spawned: number
  exited?: number
  turns: TimelineTurn[]
  ticks: TimelineTick[]
  approvals: TimelineApproval[]
  merges: TimelineMerge[]
}

export interface Timeline {
  start: number
  end: number
  lanes: Lane[]
  messages: TimelineMessage[]
}

/** Messages that are noise on a timeline (keep-alives, progress pings). */
const QUIET_BUS = new Set(["heartbeat", "progress", "lease"])

/** Fold events (in order) into lanes. `now` closes what is still open (live runs). */
export function buildTimeline(events: readonly BatonEvent[], now?: number): Timeline {
  const lanes = new Map<string, Lane>()
  const messages: TimelineMessage[] = []
  const openTurn = new Map<string, TimelineTurn>()
  const openAsk = new Map<string, TimelineApproval>()
  const ticks = new Map<string, TimelineTick>()
  const lane = (id: string | undefined, ts: number): Lane | undefined => {
    if (!id) return undefined
    let l = lanes.get(id)
    if (!l) {
      // events from an agent whose spawn we did not see (a page of a longer run)
      l = { agentId: id, name: id, adapter: "", isOrchestrator: false, spawned: ts, turns: [], ticks: [], approvals: [], merges: [] }
      lanes.set(id, l)
    }
    return l
  }
  events.forEach((e, index) => {
    const id = e.agentId
    switch (e.type) {
      case "agent.spawned": {
        const l = lane(e.data.agentId ?? id, e.ts)
        if (!l) break
        l.name = e.data.name
        l.adapter = e.data.adapter
        l.isOrchestrator = !!e.data.isOrchestrator
        l.spawned = Math.min(l.spawned, e.ts)
        break
      }
      case "agent.updated": {
        const l = lane(id, e.ts)
        if (l && e.data.name) l.name = e.data.name
        break
      }
      case "agent.exited": {
        const l = lane(id, e.ts)
        if (!l) break
        l.exited = e.ts
        const t = openTurn.get(l.agentId)
        if (t) {
          t.end = e.ts
          t.status = t.status === "failed" ? "failed" : "interrupted"
          openTurn.delete(l.agentId)
        }
        break
      }
      case "turn.started": {
        const l = lane(id, e.ts)
        if (!l) break
        const prev = openTurn.get(l.agentId)
        if (prev) {
          prev.end = e.ts
          if (prev.status === "running") prev.status = "ok"
        }
        const t: TimelineTurn = { start: e.ts, status: "running", index, prompt: e.data.prompt }
        l.turns.push(t)
        openTurn.set(l.agentId, t)
        break
      }
      case "turn.completed":
      case "turn.interrupted": {
        const l = lane(id, e.ts)
        const t = l && openTurn.get(l.agentId)
        if (!l || !t) break
        t.end = e.ts
        if (t.status !== "failed") {
          const stop = e.type === "turn.completed" ? e.data.stopReason : undefined
          t.status = e.type === "turn.interrupted" ? "interrupted" : stop === "error" || stop === "failed" ? "failed" : "ok"
        }
        openTurn.delete(l.agentId)
        break
      }
      case "error": {
        const t = id ? openTurn.get(id) : undefined
        if (t) t.status = "failed"
        break
      }
      case "tool.call": {
        const l = lane(id, e.ts)
        if (!l) break
        const tick: TimelineTick = { ts: e.ts, index, kind: e.data.kind, title: e.data.title, failed: e.data.status === "failed" }
        l.ticks.push(tick)
        ticks.set(e.data.toolCallId, tick)
        break
      }
      case "tool.update": {
        const tick = ticks.get(e.data.toolCallId)
        if (tick && e.data.status === "failed") tick.failed = true
        break
      }
      case "permission.requested":
      case "question.requested": {
        const l = lane(id, e.ts)
        if (!l) break
        const title = e.type === "permission.requested" ? e.data.title : (e.data.questions[0]?.question ?? "question")
        const a: TimelineApproval = { ts: e.ts, index, title }
        l.approvals.push(a)
        openAsk.set(e.data.requestId, a)
        break
      }
      case "permission.resolved":
      case "question.answered": {
        const a = openAsk.get(e.data.requestId)
        if (!a) break
        a.end = e.ts
        a.by = e.data.who ?? e.data.by
        openAsk.delete(e.data.requestId)
        break
      }
      case "workspace.merge": {
        const s = e.data.status
        if (s !== "merged" && s !== "failed" && s !== "conflict" && s !== "undone") break
        lane(id, e.ts)?.merges.push({ ts: e.ts, index, status: s })
        break
      }
      case "bus.message": {
        if (QUIET_BUS.has(e.data.kind)) break
        messages.push({ ts: e.ts, index, from: e.data.from, to: e.data.to, kind: e.data.kind, body: e.data.body })
        break
      }
    }
  })
  const start = events[0]?.ts ?? 0
  const end = Math.max(now ?? 0, events.at(-1)?.ts ?? start)
  // the lead first, then by spawn time
  const ordered = [...lanes.values()].sort((a, b) => Number(b.isOrchestrator) - Number(a.isOrchestrator) || a.spawned - b.spawned)
  return { start, end, lanes: ordered, messages }
}

/** Approval wait in ms (`now` for ones still open). */
export function waitMs(a: TimelineApproval, now: number): number {
  return Math.max(0, (a.end ?? now) - a.ts)
}

/** What a cell of a lane shows; the view maps it to a colour. */
export type CellKind =
  | "none" // before spawn / after exit
  | "idle"
  | "turn-ok"
  | "turn-running"
  | "turn-interrupted"
  | "turn-failed"
  | "tool"
  | "tool-failed"
  | "approval"
  | "approval-open"
  | "merge"
  | "merge-failed"
  | "msg-out"
  | "msg-in"
  | "link"

export interface Cell {
  ch: string
  kind: CellKind
}

export interface Window {
  /** Visible time range. */
  from: number
  to: number
  width: number
}

/** Column of `ts` in the window (may fall outside 0..width-1). */
export function colOf(ts: number, w: Window): number {
  const span = Math.max(1, w.to - w.from)
  return Math.floor(((ts - w.from) / span) * w.width)
}

/** Time at the middle of column `col`. */
export function tsOf(col: number, w: Window): number {
  const span = Math.max(1, w.to - w.from)
  return w.from + ((col + 0.5) / w.width) * span
}

const TURN_KIND: Record<TurnEnd, CellKind> = { ok: "turn-ok", running: "turn-running", interrupted: "turn-interrupted", failed: "turn-failed" }

/** Lay one lane out on `w.width` cells. Later layers win: bars, then ticks, approvals, merges. */
export function layoutLane(l: Lane, w: Window, now: number): Cell[] {
  const cells: Cell[] = Array.from({ length: w.width }, () => ({ ch: " ", kind: "none" as CellKind }))
  const put = (col: number, c: Cell) => {
    if (col >= 0 && col < w.width) cells[col] = c
  }
  const life0 = Math.max(0, colOf(l.spawned, w))
  const life1 = Math.min(w.width - 1, l.exited !== undefined ? colOf(l.exited, w) : w.width - 1)
  for (let c = life0; c <= life1; c++) cells[c] = { ch: "·", kind: "idle" }
  for (const t of l.turns) {
    const c0 = Math.max(0, colOf(t.start, w))
    const c1 = Math.min(w.width - 1, colOf(t.end ?? now, w))
    for (let c = c0; c <= c1; c++) cells[c] = { ch: "━", kind: TURN_KIND[t.status] }
  }
  for (const k of l.ticks) put(colOf(k.ts, w), { ch: "┿", kind: k.failed ? "tool-failed" : "tool" })
  for (const a of l.approvals) put(colOf(a.ts, w), { ch: "◆", kind: a.end === undefined ? "approval-open" : "approval" })
  for (const m of l.merges) put(colOf(m.ts, w), { ch: "⎇", kind: m.status === "merged" ? "merge" : "merge-failed" })
  return cells
}

/** One row per lane plus a connector row under each; messages draw ↓/↑ at both ends and │ between. */
export function layoutTimeline(tl: Timeline, w: Window, now: number): { lanes: Cell[][]; gaps: Cell[][] } {
  const lanes = tl.lanes.map((l) => layoutLane(l, w, now))
  const gaps: Cell[][] = tl.lanes.map(() => Array.from({ length: w.width }, () => ({ ch: " ", kind: "none" as CellKind })))
  const row = new Map(tl.lanes.map((l, i) => [l.agentId, i]))
  for (const m of tl.messages) {
    const col = colOf(m.ts, w)
    if (col < 0 || col >= w.width) continue
    const a = row.get(m.from)
    const b = row.get(m.to)
    if (a !== undefined && b !== undefined && a !== b) {
      const down = b > a
      lanes[a]![col] = { ch: down ? "↓" : "↑", kind: "msg-out" }
      lanes[b]![col] = { ch: down ? "▼" : "▲", kind: "msg-in" }
      for (let r = Math.min(a, b); r < Math.max(a, b); r++) {
        gaps[r]![col] = { ch: "│", kind: "link" }
        if (r > Math.min(a, b)) lanes[r]![col] = { ch: "┼", kind: "link" }
      }
    } else if (a !== undefined) {
      // broadcast / user / topic: an outgoing mark only
      lanes[a]![col] = { ch: "»", kind: "msg-out" }
    } else if (b !== undefined) {
      lanes[b]![col] = { ch: "«", kind: "msg-in" }
    }
  }
  return { lanes, gaps }
}

/** Everything in lane `l` that falls in column `col` (the detail line under the cursor). */
export function itemsAt(tl: Timeline, laneIndex: number, col: number, w: Window, now: number): string[] {
  const l = tl.lanes[laneIndex]
  if (!l) return []
  const out: string[] = []
  const at = (ts: number) => colOf(ts, w) === col
  const t0 = tsOf(col, w)
  const turn = l.turns.find((t) => t.start <= t0 && (t.end ?? now) >= t0) ?? l.turns.find((t) => at(t.start))
  if (turn) out.push(`turn ${turn.status}${turn.prompt ? `: ${oneLine(turn.prompt)}` : ""}`)
  for (const k of l.ticks) if (at(k.ts)) out.push(`${k.failed ? "✗ " : ""}${k.title}`)
  for (const a of l.approvals)
    if (at(a.ts)) out.push(`◆ ${a.title} (${a.end === undefined ? "waiting" : "waited"} ${shortMs(waitMs(a, now))}${a.by ? `, ${a.by}` : ""})`)
  for (const m of l.merges) if (at(m.ts)) out.push(`⎇ merge ${m.status}`)
  const names = new Map(tl.lanes.map((x) => [x.agentId, x.name]))
  for (const m of tl.messages)
    if (at(m.ts) && (m.from === l.agentId || m.to === l.agentId))
      out.push(`${m.from === l.agentId ? `→ ${names.get(m.to) ?? m.to}` : `← ${names.get(m.from) ?? m.from}`}: ${oneLine(m.body)}`)
  return out
}

/**
 * Event index replay should open for column `col` of lane `laneIndex`: the latest event at or
 * before that moment (the first event of the lane's item in the column when there is one).
 */
export function eventIndexAt(events: readonly BatonEvent[], tl: Timeline, laneIndex: number, col: number, w: Window): number {
  const l = tl.lanes[laneIndex]
  const hits: number[] = []
  if (l) {
    for (const k of l.ticks) if (colOf(k.ts, w) === col) hits.push(k.index)
    for (const a of l.approvals) if (colOf(a.ts, w) === col) hits.push(a.index)
    for (const m of l.merges) if (colOf(m.ts, w) === col) hits.push(m.index)
    for (const t of l.turns) if (colOf(t.start, w) === col) hits.push(t.index)
  }
  if (hits.length) return Math.min(...hits) + 1
  const t = tsOf(col, w)
  let i = 0
  while (i < events.length && events[i]!.ts <= t) i++
  return Math.max(1, i)
}

/** Labels for the time axis: a `|` with the offset from the run's start every `every` columns. */
export function axis(tl: Timeline, w: Window, every = 16): string {
  const out = Array.from({ length: w.width }, () => " ")
  for (let c = 0; c < w.width; c += every) {
    const label = `|${shortMs(w.from + (c / w.width) * (w.to - w.from) - tl.start)}`
    for (let i = 0; i < label.length && c + i < w.width; i++) out[c + i] = label[i]!
  }
  return out.join("")
}

export function shortMs(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${s % 60 ? `${String(s % 60).padStart(2, "0")}` : ""}`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`
}

const oneLine = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim()
  return t.length > 80 ? `${t.slice(0, 79)}…` : t
}

/** The event types the timeline reads (an `events.query` filter: no token deltas). */
export const TIMELINE_TYPES = [
  "run.started",
  "agent.spawned",
  "agent.updated",
  "agent.exited",
  "turn.started",
  "turn.completed",
  "turn.interrupted",
  "error",
  "tool.call",
  "tool.update",
  "permission.requested",
  "permission.resolved",
  "question.requested",
  "question.answered",
  "workspace.merge",
  "bus.message",
]

/** Events per `events.query` page when the timeline polls a live run. */
export const TIMELINE_PAGE = 2000
/** Pages per poll at most (the rest comes with the next poll). */
const TIMELINE_PAGES = 5

type TimelineQuery = (p: { types: string[]; fromSeq?: number; limit: number }) => Promise<{ events: BatonEvent[] }>

/**
 * Polls a live run's timeline events incrementally: each call asks only for what's newer than
 * the last event it has, in pages, instead of the whole run again. Calls while one is in flight
 * are skipped. A different run (after /new or a resume) starts the list over.
 */
export function timelinePoller(query: TimelineQuery, onEvents: (events: BatonEvent[]) => void): () => Promise<void> {
  let all: BatonEvent[] = []
  let last: number | undefined
  let busy = false
  return async () => {
    if (busy) return
    busy = true
    try {
      for (let page = 0; page < TIMELINE_PAGES; page++) {
        const r = await query({ types: TIMELINE_TYPES, limit: TIMELINE_PAGE, ...(last !== undefined ? { fromSeq: last } : {}) })
        if (!r.events.length) break
        const runId = r.events[0]!.runId
        all = all.length && all[0]!.runId !== runId ? r.events : all.concat(r.events)
        last = r.events.at(-1)!.seq
        onEvents(all)
        if (r.events.length < TIMELINE_PAGE) break
      }
    } finally {
      busy = false
    }
  }
}

export const ZOOMS = [1, 2, 4, 8, 16, 32]

/** The visible window at `zoom` (1 = whole run), centred on `focusTs` and kept inside the run. */
export function viewWindow(tl: Timeline, width: number, zoom: number, focusTs: number): Window {
  const total = Math.max(1000, tl.end - tl.start)
  const span = total / Math.max(1, zoom)
  let from = focusTs - span / 2
  from = Math.max(tl.start, Math.min(tl.start + total - span, from))
  return { from, to: from + span, width: Math.max(1, width) }
}
