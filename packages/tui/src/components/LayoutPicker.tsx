/** Layout preset picker (/layout, Settings › Layout › Layout preset): the presets with a drawing of each. */
import { BUILTIN_LAYOUT_PRESETS, presetPreview, resolveLayoutPreset } from "@batonsh/kernel"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal } from "solid-js"
import { useUi } from "../context.ts"
import { currentPreset, presetNames } from "../layout-presets.ts"
import { clip, type Line, wrap } from "../lines.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

export function LayoutPicker(props: { onClose: () => void; onPick: (name: string) => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const names = createMemo(() => presetNames(ui))
  const [sel, setSel] = createSignal(Math.max(0, names().indexOf(currentPreset(ui).name)))

  useKeyboard((k) => {
    const n = names().length
    if (k.name === "escape" || k.name === "q") props.onClose()
    else if (k.name === "down" || k.name === "j" || k.name === "tab") setSel((i) => (i + 1) % n)
    else if (k.name === "up" || k.name === "k") setSel((i) => (i - 1 + n) % n)
    else if (k.name === "return" || k.name === "enter") {
      const name = names()[sel()]
      if (name) props.onPick(name)
      props.onClose()
    }
  })

  const W = () => Math.min(84, dims().width - 4)
  const H = () => Math.min(20, dims().height - 2)
  const listW = 24
  const previewW = () => Math.max(0, W() - 4 - listW - 2)
  const showPreview = () => previewW() >= 20 && H() >= 10

  const lines = createMemo<Line[]>(() => {
    const t = ui.theme()
    const active = currentPreset(ui).name
    const list: Line[] = names().map((name, i) => {
      const on = i === sel()
      const bg = on ? t.selection : undefined
      const yours = Object.hasOwn(ui.config.ui.layouts, name)
      return {
        bg,
        segs: [
          { text: on ? "▸ " : "  ", fg: t.primary, bg },
          { text: name === active ? "● " : "  ", fg: t.accent, bg },
          { text: clip(name, listW - 11).padEnd(listW - 11), fg: on ? t.text : t.textMuted, bold: on, bg },
          { text: (yours ? (name in BUILTIN_LAYOUT_PRESETS ? "yours*" : "yours") : "").padStart(7), fg: t.textSubtle, bg },
        ],
      }
    })
    const bodyH = H() - 3
    if (!showPreview()) return list.slice(0, bodyH)
    const name = names()[sel()] ?? "default"
    const r = resolveLayoutPreset(name, ui.config.ui.layouts)
    const pw = previewW()
    const art = r ? presetPreview(r.preset, pw, Math.max(4, bodyH - 3), ui.prefs.layout) : []
    const desc = r?.preset.description ?? (r ? describe(r.preset) : "invalid preset")
    const right: Line[] = [
      ...art.map((a) => ({ segs: [{ text: a, fg: t.border }] })),
      ...wrap(desc, pw)
        .slice(0, 3)
        .map((l) => ({ segs: [{ text: l, fg: t.textMuted }] })),
    ]
    const rows = Math.max(list.length, right.length)
    const out: Line[] = []
    for (let i = 0; i < Math.min(rows, bodyH); i++) {
      const l = list[i] ?? { segs: [{ text: "" }] }
      const used = l.segs.reduce((n, s) => n + Bun.stringWidth(s.text), 0)
      out.push({ segs: [...l.segs, { text: " ".repeat(Math.max(0, listW - used + 2)) }, ...(right[i]?.segs ?? [])] })
    }
    return out
  })

  return (
    <Modal title="Layout presets" icon="layout" width={W()} height={H()} hint="↑↓ choose · enter use · esc close · /layout save <name> saves yours">
      <Txt value={toStyled(lines(), W() - 4)} />
    </Modal>
  )
}

function describe(p: { lead: string; body: string; dock: string; dock_side: string; base?: string }): string {
  const parts = [`lead ${p.lead}`, p.body === "cards" ? `cards${p.base ? ` (${p.base})` : ""}` : p.body === "none" ? "lead only" : `${p.body} pane`]
  if (p.dock !== "none") parts.push(`${p.dock} docked ${p.dock_side}`)
  return parts.join(" · ")
}
