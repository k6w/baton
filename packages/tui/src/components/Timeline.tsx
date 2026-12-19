/**
 * Team timeline (/timeline): one lane per agent — turn bars by how they ended, tool ticks, ◆
 * approvals with their wait, ↓▼ bus messages between lanes, ⎇ merges. ←/→ scrub, ↑/↓ pick a
 * lane, +/- zoom, enter opens replay at that moment.
 */
import { formatEta, formatForecast } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import type { ResolvedTheme } from "@batonsh/themes"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { useUi } from "../context.ts"
import type { Line, Seg } from "../lines.ts"
import { clip } from "../lines.ts"
import {
  axis,
  buildTimeline,
  type Cell,
  type CellKind,
  colOf,
  eventIndexAt,
  itemsAt,
  layoutTimeline,
  shortMs,
  type Timeline,
  timelinePoller,
  tsOf,
  viewWindow,
  ZOOMS,
} from "../timeline.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

const LABEL = 14

export function cellColor(t: ResolvedTheme, k: CellKind): string {
  switch (k) {
    case "turn-ok":
      return t.success
    case "turn-running":
      return t.stateBusy
    case "turn-interrupted":
      return t.warning
    case "turn-failed":
    case "tool-failed":
    case "merge-failed":
      return t.error
    case "tool":
      return t.text
    case "approval":
      return t.stateWaiting
    case "approval-open":
      return t.warning
    case "merge":
      return t.primary
    case "msg-out":
    case "msg-in":
    case "link":
      return t.accent
    case "idle":
      return t.textSubtle
    default:
      return t.textSubtle
  }
}

/** Cells → segments, merging runs of one kind; `cursor` gets the selection background. */
export function cellSegs(t: ResolvedTheme, cells: readonly Cell[], cursor?: number): Seg[] {
  const segs: Seg[] = []
  cells.forEach((c, i) => {
    const fg = cellColor(t, c.kind)
    const bg = i === cursor ? t.selection : undefined
    const last = segs.at(-1)
    if (last && last.fg === fg && last.bg === bg) last.text += c.ch
    else segs.push({ text: c.ch, fg, ...(bg ? { bg } : {}) })
  })
  return segs
}

export interface TimelineViewProps {
  /** The run's events (a replay's); omitted = the live run, fetched from the daemon. */
  events?: BatonEvent[]
  /** Open replay at this event (seq). */
  onOpen?: (seq: number) => void
  onClose: () => void
  /** Fixed "now" (tests); default the clock. */
  now?: number
}

export function TimelineView(props: TimelineViewProps) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [fetched, setFetched] = createSignal<BatonEvent[]>([])
  const [lane, setLane] = createSignal(0)
  /** The moment under the cursor (undefined = follow the end). */
  const [focus, setFocus] = createSignal<number | undefined>(undefined)
  const [zoom, setZoom] = createSignal(0)
  const [error, setError] = createSignal<string>()

  // only what's new since the last poll (the whole run once)
  const poll = timelinePoller(
    (p) => ui.client!.call("events.query", p),
    (evs) => setFetched(evs),
  )
  const load = async () => {
    if (props.events || !ui.client) return
    try {
      await poll()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  onMount(() => {
    void load()
    if (props.events) return
    const timer = setInterval(() => void load(), 3000)
    onCleanup(() => clearInterval(timer))
  })

  const events = () => props.events ?? fetched()
  const now = () => props.now ?? (props.events ? (props.events.at(-1)?.ts ?? 0) : ui.now())
  const tl = createMemo<Timeline>(() => buildTimeline(events(), props.events ? undefined : now()))
  const W = () => Math.min(dims().width - 4, 200)
  const gridW = () => Math.max(10, W() - 4 - LABEL)
  const focusTs = () => Math.max(tl().start, Math.min(tl().end, focus() ?? tl().end))
  const win = createMemo(() => viewWindow(tl(), gridW(), ZOOMS[zoom()] ?? 1, focusTs()))
  /** Move the cursor by `cols` columns of the current window. */
  const scrub = (cols: number) => {
    const w = win()
    const colMs = (w.to - w.from) / w.width
    setFocus(Math.max(tl().start, Math.min(tl().end, tsOf(cursorInWin(), w) + cols * colMs)))
  }

  useKeyboard((k) => {
    const n = tl().lanes.length
    const step = k.shift ? 8 : 1
    if (k.name === "escape" || k.name === "q") props.onClose()
    else if (k.name === "left" || k.name === "h") scrub(-step)
    else if (k.name === "right" || k.name === "l") scrub(step)
    else if (k.name === "home") setFocus(tl().start)
    else if (k.name === "end") setFocus(undefined)
    else if (k.name === "up" || k.name === "k") setLane((i) => Math.max(0, i - 1))
    else if (k.name === "down" || k.name === "j") setLane((i) => Math.min(Math.max(0, n - 1), i + 1))
    else if (k.sequence === "+" || k.sequence === "=") setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))
    else if (k.sequence === "-") setZoom((z) => Math.max(0, z - 1))
    else if ((k.name === "return" || k.name === "enter") && props.onOpen && events().length) {
      const i = eventIndexAt(events(), tl(), lane(), cursorInWin(), win())
      const ev = events()[Math.max(0, i - 1)]
      if (ev) props.onOpen(ev.seq)
    }
  })

  /** The cursor's column in the (zoomed) window. */
  const cursorInWin = () => Math.max(0, Math.min(gridW() - 1, colOf(focusTs(), win())))

  const lines = createMemo<Line[]>(() => {
    ui.version()
    const t = ui.theme()
    const data = tl()
    const w = win()
    const out: Line[] = []
    if (!data.lanes.length) {
      out.push({ segs: [{ text: error() ? `couldn't load the run: ${error()}` : "No agents yet: the timeline fills in as the team works.", fg: t.textMuted }] })
      return out
    }
    const c = cursorInWin()
    out.push({
      segs: [
        { text: " ".repeat(LABEL), fg: t.textSubtle },
        { text: axis(data, w), fg: t.textSubtle },
      ],
    })
    const grid = layoutTimeline(data, w, now())
    data.lanes.forEach((l, i) => {
      const sel = i === lane()
      const look = agentLook(ui, { adapter: l.adapter || "mock", name: l.name, isOrchestrator: l.isOrchestrator })
      // the label is exactly LABEL columns, whatever the glyph's width
      const nameW = Math.max(3, LABEL - 3 - Bun.stringWidth(look.glyph))
      out.push({
        segs: [
          { text: sel ? "▸" : " ", fg: t.primary },
          { text: `${look.glyph} `, fg: look.color },
          { text: `${clip(l.name, nameW).padEnd(nameW)} `, fg: sel ? t.text : t.textMuted, bold: sel },
          ...cellSegs(t, grid.lanes[i]!, sel ? c : undefined),
        ],
      })
      out.push({ segs: [{ text: " ".repeat(LABEL) }, ...cellSegs(t, grid.gaps[i]!)] })
    })
    const at = tsOf(c, w)
    const items = itemsAt(data, lane(), c, w, now())
    // live runs: the lane's ETA and the run's spend forecast (kernel forecast)
    const selId = data.lanes[lane()]?.agentId
    const eta = !props.events && selId && ui.run.agents.has(selId) ? formatEta(ui.run.etaOf(selId, now())) : ""
    const fc = !props.events && ui.run.totals.costUsd > 0 ? formatForecast(ui.run.forecast) : ""
    out.push({
      segs: [
        { text: `${shortMs(at - data.start)} `, fg: t.primary, bold: true },
        { text: `${data.lanes[lane()]?.name ?? ""}`, fg: t.text },
        { text: eta ? `  ETA ${eta}` : "", fg: t.accent },
        { text: `   zoom ×${ZOOMS[zoom()]}`, fg: t.textSubtle },
        { text: fc ? `   ${fc}` : "", fg: t.textSubtle },
      ],
    })
    for (const it of items.slice(0, 4)) out.push({ segs: [{ text: `  ${clip(it, W() - 8)}`, fg: t.textMuted }] })
    if (!items.length) out.push({ segs: [{ text: "  (nothing here)", fg: t.textSubtle }] })
    out.push({ segs: [] })
    out.push({
      segs: [
        { text: "━", fg: t.success },
        { text: " done  ", fg: t.textSubtle },
        { text: "━", fg: t.stateBusy },
        { text: " running  ", fg: t.textSubtle },
        { text: "━", fg: t.error },
        { text: " failed  ", fg: t.textSubtle },
        { text: "┿", fg: t.text },
        { text: " tool  ", fg: t.textSubtle },
        { text: "◆", fg: t.stateWaiting },
        { text: " approval  ", fg: t.textSubtle },
        { text: "↓▼", fg: t.accent },
        { text: " message  ", fg: t.textSubtle },
        { text: "⎇", fg: t.primary },
        { text: " merge", fg: t.textSubtle },
      ],
    })
    return out
  })

  return (
    <Modal
      title="Timeline"
      icon="timeline"
      width={W()}
      height={Math.min(dims().height - 2, lines().length + 3)}
      hint={`←/→ scrub · ↑/↓ lane · +/- zoom${props.onOpen ? " · enter replay here" : ""} · esc close`}
    >
      <Txt value={toStyled(lines(), W() - 4)} />
    </Modal>
  )
}
