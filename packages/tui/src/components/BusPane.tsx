/** The inter-agent message bus, as a grid cell: `⇄ bus ───── a2a`. */
import { createMemo } from "solid-js"
import { whoFn } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { alivePeers, busLine, busThreadLine, busThreads, type Line } from "../lines.ts"
import { Frame, innerSize } from "../ui/Frame.tsx"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"

export function BusPane(props: { width: number; height: number; focused?: boolean }) {
  const ui = useUi()
  const inner = () => innerSize(props.width, props.height, ui.prefs.border, 1, ui.prefs.frame)
  const busVer = createMemo(() => {
    ui.version()
    return ui.run.busVersion
  })
  // open threads tick (spinner, elapsed): re-render with the frame only while one is open
  const rows = createMemo(() => {
    busVer()
    return busThreads(ui.run.bus)
  })
  const open = createMemo(() => rows().some((r) => r.kind === "thread" && !r.res))
  const lines = createMemo<Line[]>(() => {
    if (open()) ui.frame()
    const t = ui.theme()
    const { width, height } = inner()
    const who = whoFn(ui)
    const short = (ref: string) => {
      const w = who(ref)
      // c1 / cx2 style short names keep the log dense, like the screenshots
      const m = /^([a-z]+)-(\d+)$/.exec(w.name)
      return { ...w, name: m ? `${m[1]![0]}${m[2]}` : w.name }
    }
    // requests and their answers share a row; heartbeats only count in the footer
    const frames = ui.spinnerFrames()
    const base = { theme: t, width, who: short, clock: ui.config.ui.timestamp_format, now: ui.now() }
    return rows()
      .slice(-Math.max(0, height - 1))
      .map((r) => (r.kind === "thread" ? busThreadLine(r, { ...base, frame: frames[ui.frame() % frames.length] ?? "◐" }) : busLine(r.m, base)))
  })
  const footer = createMemo<Line[]>(() => {
    busVer()
    const t = ui.theme()
    const peers = new Set<string>()
    for (const m of ui.run.bus) {
      peers.add(m.from)
      if (!m.to.startsWith("#") && m.to !== "*") peers.add(m.to)
    }
    const beat = Math.max(1, ui.config.bus.heartbeat_s) * 1000
    const alive = alivePeers(ui.run.bus, ui.now(), beat * 3)
    return [
      {
        segs: [
          { text: "● ", fg: ui.run.running().length ? t.success : t.textMuted },
          { text: `${ui.run.busChatCount} msgs · ${peers.size} peers`, fg: t.textMuted },
          ...(alive ? [{ text: ` · ${alive} alive`, fg: t.textSubtle }] : []),
        ],
      },
    ]
  })
  return (
    <Frame
      width={props.width}
      height={props.height}
      border={ui.prefs.border}
      borderColor={props.focused ? ui.theme().borderActive : ui.theme().border}
      focused={props.focused}
      accent={ui.theme().accent}
      icon={{ text: "⇄", fg: ui.theme().text, bold: true }}
      title={[{ text: "bus", fg: ui.theme().text, bold: true }]}
      right={[{ text: "a2a", fg: ui.theme().textMuted }]}
    >
      <box flexGrow={1} overflow="hidden">
        <Txt wrapMode="none" value={toStyled(lines(), inner().width, Math.max(0, inner().height - 1))} />
      </box>
      <box height={1}>
        <Txt wrapMode="none" value={toStyled(footer(), inner().width)} />
      </box>
    </Frame>
  )
}
