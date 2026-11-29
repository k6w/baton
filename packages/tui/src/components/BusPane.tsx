/** The inter-agent message bus, as a grid cell: threads of who asked whom, answers under them (bus-view.ts). */
import { createMemo } from "solid-js"
import { whoFn } from "../agent-style.ts"
import { busViewLines, freshCount } from "../bus-view.ts"
import { useUi } from "../context.ts"
import { alivePeers, busThreads, type Line, wrap } from "../lines.ts"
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
    const frames = ui.spinnerFrames()
    // ages and the "new" mark move with the clock
    const all = busViewLines(rows(), {
      theme: t,
      width,
      who: whoFn(ui),
      now: ui.now(),
      frame: frames[ui.frame() % frames.length] ?? "◐",
      ascii: ui.prefs.icons === "ascii",
    })
    if (!all.length) {
      const msg = "Nothing yet. Agents talk here when they ask each other, answer and hand off work."
      return wrap(msg, width).map((l) => ({ segs: [{ text: l, fg: t.textSubtle }] }))
    }
    return all.slice(-Math.max(0, height - 1))
  })
  const fresh = createMemo(() => freshCount(rows(), ui.now()))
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
    const heart = ui.prefs.icons === "ascii" ? "<3" : "♥"
    return [
      {
        segs: [
          { text: `${heart} `, fg: alive ? t.success : t.textSubtle },
          { text: `${alive} alive`, fg: alive ? t.textMuted : t.textSubtle },
          { text: `  ·  ${peers.size} peers  ·  ${ui.run.busChatCount} msgs`, fg: t.textSubtle },
        ],
      },
    ]
  })
  return (
    <Frame
      width={props.width}
      height={props.height}
      border={ui.prefs.border}
      borderColor={props.focused ? ui.theme().focus : ui.theme().border}
      focused={props.focused}
      accent={ui.theme().accent}
      icon={{ text: "⇄", fg: ui.theme().text, bold: true }}
      title={[{ text: "bus", fg: ui.theme().text, bold: true }]}
      right={fresh() ? [{ text: `${fresh()} new`, fg: ui.theme().accent, bold: true }] : [{ text: "agent to agent", fg: ui.theme().textSubtle }]}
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
