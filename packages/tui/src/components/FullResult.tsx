/**
 * Full result: a worker's whole result (or any message the bus clipped), fetched from the daemon
 * (`bus.full`) and shown in a scrollable modal — the card only shows its head and tail.
 */
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createResource, createSignal } from "solid-js"
import { copyText } from "../clipboard.ts"
import { useUi } from "../context.ts"
import { keyString } from "../keymap.ts"
import type { Line } from "../lines.ts"
import { renderMarkdown } from "../markdown.ts"
import type { FullResultRef } from "../state.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

export function FullResultOverlay(props: { target: FullResultRef; onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const renderer = useRenderer()
  const W = () => Math.min(120, dims().width - 4)
  const H = () => Math.max(8, dims().height - 4)
  const bodyH = () => H() - 3
  const [full] = createResource(
    () => props.target,
    async (t) => {
      if (!ui.client) throw new Error("not connected to the daemon")
      return ui.client.call("bus.full", { ...(t.messageId ? { messageId: t.messageId } : {}), ...(t.resultId ? { resultId: t.resultId } : {}) })
    },
  )
  const [top, setTop] = createSignal(0)
  const lines = createMemo<Line[]>(() => {
    const t = ui.theme()
    if (full.error)
      return [{ segs: [{ text: `couldn't load the full text: ${full.error instanceof Error ? full.error.message : String(full.error)}`, fg: t.error }] }]
    const r = full()
    if (!r) return [{ segs: [{ text: "loading…", fg: t.textMuted }] }]
    return ui.prefs.markdown === false
      ? r.text.split("\n").map((l): Line => ({ segs: [{ text: l, fg: t.text }] }))
      : renderMarkdown(r.text, W() - 4, t, { fg: t.text })
  })
  const maxTop = () => Math.max(0, lines().length - bodyH())
  const scroll = (d: number) => setTop((v) => Math.max(0, Math.min(maxTop(), v + d)))
  useKeyboard((k) => {
    const ks = keyString(k)
    if (k.name === "escape" || ks === "q") return props.onClose()
    if (k.name === "down" || ks === "j") scroll(1)
    else if (k.name === "up" || ks === "k") scroll(-1)
    else if (k.name === "pagedown" || k.name === "space") scroll(bodyH() - 1)
    else if (k.name === "pageup") scroll(-(bodyH() - 1))
    else if (k.name === "home" || ks === "g") setTop(0)
    else if (k.name === "end" || ks === "shift+g") setTop(maxTop())
    else if (ks === "y") {
      const r = full()
      if (r) ui.toast(copyText(renderer, r.text))
    }
  })
  const who = () => ui.run.agents.get(props.target.from)?.name ?? props.target.from
  const title = () => {
    const r = full()
    const size = r ? ` · ${r.text.length.toLocaleString("en-US")} chars` : ""
    return `${props.target.resultId ? "full result" : "full message"} — ${who()}${props.target.resultId ? ` (${props.target.resultId})` : ""}${size}`
  }
  const hint = () =>
    `${Math.min(lines().length, top() + 1)}–${Math.min(lines().length, top() + bodyH())} of ${lines().length} · ↑↓ pgup/pgdn scroll · y copy · esc close`
  return (
    <Modal title={title()} width={W()} height={H()} hint={hint()}>
      <Txt value={toStyled(lines().slice(top(), top() + bodyH()), W() - 4)} />
    </Modal>
  )
}
