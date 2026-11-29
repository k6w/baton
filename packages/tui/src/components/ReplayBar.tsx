/**
 * Replay timeline: play/pause, speed, position, and markers for the moments that matter
 * (agents starting, merges, failures, approvals, reviews, plans). Keys: space play/pause,
 * [ ] ±10s, , . previous/next moment, - + speed, 0 start, f fork the team from here, esc leave.
 */
import { formatDuration } from "@batonsh/kernel"
import { useKeyboard } from "@opentui/solid"
import { createSignal, onCleanup } from "solid-js"
import { useUi } from "../context.ts"
import { keyString } from "../keymap.ts"
import type { Seg } from "../lines.ts"
import type { Replay } from "../replay.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { keycap } from "../ui/widgets.ts"

const MARK: Record<string, { ch: string; token: "success" | "error" | "warning" | "info" | "accent" | "primary" }> = {
  spawn: { ch: "+", token: "info" },
  merge: { ch: "✓", token: "success" },
  fail: { ch: "✗", token: "error" },
  ask: { ch: "?", token: "warning" },
  review: { ch: "✎", token: "accent" },
  task: { ch: "◆", token: "primary" },
}

/** The event a fork at the replay's position branches from (the last one applied). */
export function forkPoint(r: Pick<Replay, "events" | "index">): { runId: string; seq: number } | undefined {
  const e = r.events[Math.max(0, r.index - 1)]
  return e ? { runId: e.runId, seq: e.seq } : undefined
}

export function ReplayBar(props: { replay: Replay; width: number; onExit: () => void }) {
  const ui = useUi()
  const [tick, setTick] = createSignal(0)
  let forking = false
  const fork = async () => {
    const at = forkPoint(props.replay)
    const forkRun = ui.forkRun ?? (ui.client ? (p: { runId: string; seq: number }) => ui.client!.call("run.fork", p) : undefined)
    if (!at || !forkRun || forking) return
    forking = true
    try {
      const r = await forkRun(at)
      ui.toast(
        `forked at #${at.seq}: ${r.agents.map((a) => `${a.name} (${a.mode === "native" ? "session fork" : "from a summary"})`).join(", ")}; they run in the live team`,
      )
    } catch (e) {
      ui.toast(`fork failed: ${e instanceof Error ? e.message : String(e)}`, "error")
    } finally {
      forking = false
    }
  }
  const off = props.replay.onChange(() => {
    setTick((t) => t + 1)
    ui.bump()
  })
  onCleanup(off)
  useKeyboard((k) => {
    if (ui.overlay()) return
    const ks = keyString(k)
    const r = props.replay
    if (ks === "space") r.toggle()
    else if (ks === "]") r.seekTime(10_000)
    else if (ks === "[") r.seekTime(-10_000)
    else if (ks === ".") r.seekMarker(1)
    else if (ks === ",") r.seekMarker(-1)
    else if (ks === "+" || ks === "=") r.faster(1)
    else if (ks === "-") r.faster(-1)
    else if (ks === "0") r.seek(0)
    else if (ks === "f") void fork()
    else if (k.name === "escape" && !ui.zoomed()) props.onExit()
  })
  const lines = () => {
    tick()
    const t = ui.theme()
    const r = props.replay
    const total = Math.max(1, r.endTs - r.startTs)
    const pos = r.nowTs - r.startTs
    const head: Seg[] = [
      { text: " ", bg: t.backgroundElement === "transparent" ? undefined : t.backgroundElement },
      { text: r.playing ? "► " : "‖ ", fg: r.playing ? t.success : t.warning, bold: true },
      { text: `REPLAY ${r.speed}× `, fg: t.text, bold: true },
    ]
    const time = ` ${formatDuration(pos)} / ${formatDuration(total)} `
    const barW = Math.max(10, props.width - 30 - time.length)
    const cells: Seg[] = Array.from({ length: barW }, () => ({ text: "─", fg: t.borderSubtle }))
    for (const m of r.markers) {
      const e = r.events[m.index]
      if (!e) continue
      const x = Math.min(barW - 1, Math.floor(((e.ts - r.startTs) / total) * barW))
      const mk = MARK[m.kind]!
      cells[x] = { text: mk.ch, fg: t[mk.token] }
    }
    const cur = Math.min(barW - 1, Math.floor((pos / total) * barW))
    for (let i = 0; i < cur; i++) if (cells[i]!.text === "─") cells[i] = { text: "━", fg: t.accent }
    cells[cur] = { text: "●", fg: t.text, bold: true }
    const keys: Seg[] = [
      keycap(t, "space"),
      { text: " ", fg: t.textMuted },
      keycap(t, ", ."),
      { text: " moments ", fg: t.textMuted },
      keycap(t, "f"),
      { text: " fork ", fg: t.textMuted },
      keycap(t, "esc"),
    ]
    return toStyled(
      [
        { segs: [...head, ...cells, { text: time, fg: t.textMuted }] },
        {
          segs: [
            { text: ` ${props.replay.title}`.slice(0, Math.max(0, props.width - 44)), fg: t.textSubtle },
            { text: "   " },
            ...keys,
            { text: "  [ ] ±10s  - + speed", fg: t.textSubtle },
          ],
        },
      ],
      props.width,
      2,
    )
  }
  return (
    <box height={2} width={props.width}>
      <Txt height={2} value={lines()} />
    </box>
  )
}
