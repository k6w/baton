/**
 * /learned: the rules the team learned from your corrections in this project (.baton/learned.json),
 * newest first, each with where it went and the correction it came from. `u` undoes one (asks first).
 */
import type { LearnedRuleView } from "@batonsh/protocol"
import type { ResolvedTheme } from "@batonsh/themes"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, onMount } from "solid-js"
import { useUi } from "../context.ts"
import { clip, type Line, wrap } from "../lines.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

/** The list's lines: one row per rule, the selected one opened up with its source. */
export function learnedLines(
  rules: readonly LearnedRuleView[],
  o: { theme: ResolvedTheme; sel: number; width: number; confirm?: string; loading?: boolean },
): Line[] {
  const t = o.theme
  if (o.loading) return [{ segs: [{ text: "loading…", fg: t.textMuted }] }]
  if (!rules.length)
    return [
      { segs: [{ text: "Nothing learned yet.", fg: t.text }] },
      { segs: [{ text: "When you correct the team, Baton offers to save it as a rule: it shows up in the inbox (ctrl+a).", fg: t.textMuted }] },
    ]
  const out: Line[] = []
  rules.forEach((r, i) => {
    const active = i === o.sel
    const bg = active ? t.selection : undefined
    const tag = r.target === "rule" ? "rule " : r.target === "skill" ? "skill" : "note "
    out.push({
      segs: [
        { text: active ? "› " : "  ", fg: t.accent, bg },
        { text: `${r.date} `, fg: t.textMuted, bg },
        { text: `${tag} `, fg: r.target === "rule" ? t.warning : r.target === "skill" ? t.accent : t.info, bg },
        { text: clip(r.text, Math.max(10, o.width - 24)), fg: t.text, bg, bold: active },
      ],
    })
    if (active) {
      out.push({ segs: [{ text: `    → ${r.where}`, fg: t.textSubtle }] })
      for (const l of wrap(`${r.source.context ?? r.source.kind}: "${r.source.quote}"`, o.width - 6).slice(0, 3))
        out.push({ segs: [{ text: `    ${l}`, fg: t.textMuted }] })
    }
  })
  if (o.confirm) out.push({ segs: [{ text: "" }] }, { segs: [{ text: `${o.confirm}  y undo · any other key keep`, fg: t.warning, bold: true }] })
  return out
}

export function LearnedView(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [rules, setRules] = createSignal<LearnedRuleView[]>([])
  const [loading, setLoading] = createSignal(true)
  const [sel, setSel] = createSignal(0)
  const [confirm, setConfirm] = createSignal<LearnedRuleView | undefined>()
  const W = () => Math.min(dims().width - 4, 110)

  const load = async () => {
    try {
      const r = await ui.client?.call("learn.list", {})
      setRules([...(r?.learned ?? [])].reverse())
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    setLoading(false)
  }
  onMount(() => void load())

  const undo = async (r: LearnedRuleView) => {
    try {
      await ui.client?.call("learn.undo", { id: r.id })
      ui.toast(`unlearned: ${r.text}`)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    await load()
    setSel((i) => Math.max(0, Math.min(i, rules().length - 1)))
  }

  useKeyboard((k) => {
    const c = confirm()
    if (c) {
      setConfirm(undefined)
      if (k.name === "y") void undo(c)
      return
    }
    if (k.name === "escape" || k.name === "q") props.onClose()
    else if (k.name === "up" || k.name === "k") setSel((i) => Math.max(0, i - 1))
    else if (k.name === "down" || k.name === "j") setSel((i) => Math.min(Math.max(0, rules().length - 1), i + 1))
    else if (k.name === "u" && rules()[sel()]) setConfirm(rules()[sel()])
  })

  const lines = createMemo(() =>
    learnedLines(rules(), {
      theme: ui.theme(),
      sel: sel(),
      width: W() - 4,
      loading: loading(),
      ...(confirm() ? { confirm: `Undo "${clip(confirm()!.text, 50)}"? It comes out of ${confirm()!.where}.` } : {}),
    }),
  )

  return (
    <Modal
      title="Learned from your corrections"
      icon="learned"
      context={`${rules().length}`}
      width={W()}
      height={Math.min(dims().height - 4, Math.max(8, lines().length + 3))}
      hint="↑/↓ select · u undo · esc close"
    >
      <Txt value={toStyled(lines(), W() - 4)} />
    </Modal>
  )
}
