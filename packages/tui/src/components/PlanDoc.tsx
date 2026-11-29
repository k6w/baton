/**
 * The team's PLAN as an overlay (alt+n, /planmd): the living doc every agent reads, rendered live
 * with who changed which section last. `e` opens it in your $EDITOR and saves it as your edit;
 * when an agent changed it meanwhile, nothing is overwritten: your text is kept for the next `e`.
 */
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { editInEditor } from "../editor.ts"
import { composerConfig } from "../input-history.ts"
import { planDocLines, planHeadline } from "../plan-doc.ts"
import type { UiState } from "../state.ts"
import { Modal } from "../ui/Modal.tsx"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"

/** An author's color: the agent's brand color, you in the accent. */
export function planAuthorColor(ui: UiState): (by: string) => string {
  return (by) => {
    const t = ui.theme()
    if (by === "user" || by.endsWith("(user)")) return t.accent
    if (by === "baton") return t.textMuted
    const a = ui.run.findAgent(by)
    return a ? agentLook(ui, a).color : t.info
  }
}

/** How `e` edits the text (swapped in tests: a test renderer can't hand the terminal to an editor). */
export const planEditor: { edit: typeof editInEditor } = { edit: editInEditor }

export function PlanDocOverlay(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const renderer = useRenderer()
  const [scroll, setScroll] = createSignal(0)
  /** Your edited text the PLAN refused (an agent changed it while you edited), for the next `e`. */
  const [kept, setKept] = createSignal<string | undefined>()
  const W = () => Math.min(dims().width - 4, 110)
  const H = () => Math.max(8, dims().height - 4)
  const view = () => H() - 3

  const lines = createMemo(() => {
    ui.version()
    return planDocLines(ui.run.planDoc, { theme: ui.theme(), width: W() - 4, now: ui.now(), color: planAuthorColor(ui) })
  })
  const maxScroll = () => Math.max(0, lines().length - view())

  let editing = false
  const edit = async () => {
    if (editing || !ui.client) return
    if (ui.replay) return ui.toast("a replay's PLAN is read-only: open the live run", "warn")
    editing = true
    try {
      const doc = ui.run.planDoc ?? (await ui.client.call("plandoc.read", {}))
      const out = await planEditor.edit(kept() ?? doc.text, { renderer, editor: { configured: composerConfig(ui.config.ui).editor || undefined } })
      const r = await ui.client.call("plandoc.edit", { text: out, baseVersion: doc.version })
      if (r.ok) {
        setKept(undefined)
        ui.toast(`PLAN saved (v${r.doc.version})`)
      } else {
        setKept(out)
        ui.toast(`${r.error ?? "the PLAN changed meanwhile"}: nothing overwritten — e reopens your text to merge`, "warn")
      }
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "warn")
    } finally {
      editing = false
    }
  }

  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "q") props.onClose()
    else if (k.name === "e") void edit()
    else if (k.name === "down" || k.name === "j") setScroll((s) => Math.min(maxScroll(), s + 1))
    else if (k.name === "up" || k.name === "k") setScroll((s) => Math.max(0, s - 1))
    else if (k.name === "pagedown" || k.name === "space") setScroll((s) => Math.min(maxScroll(), s + view()))
    else if (k.name === "pageup") setScroll((s) => Math.max(0, s - view()))
    else if (k.name === "g" && !k.shift) setScroll(0)
    else if (k.name === "g" || k.name === "end") setScroll(maxScroll())
  })

  return (
    <Modal
      title="PLAN"
      icon="tasks"
      context={planHeadline(ui.run.planDoc, ui.now())}
      width={W()}
      height={H()}
      hint={`↑↓ scroll · e edit in $EDITOR${kept() ? " (your text is kept)" : ""} · /plan note · /plan export · esc close`}
      scroll={{ top: Math.min(scroll(), maxScroll()), visible: view(), total: lines().length }}
    >
      <Txt value={toStyled(lines().slice(Math.min(scroll(), maxScroll()), Math.min(scroll(), maxScroll()) + view()), W() - 4, view())} />
    </Modal>
  )
}
