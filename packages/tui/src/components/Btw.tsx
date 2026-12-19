/**
 * `/btw` panel: the side answer, streamed, from an agent's context (or Baton's summary of it).
 * Only you see it: the agent never does. esc hides it (alt+b brings it back; another /btw to the
 * same agent continues the thread), x closes the thread, y copies the latest answer.
 */
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal } from "solid-js"
import { type BtwStore, btwLabel, btwMarkdown } from "../btw-state.ts"
import { copyText } from "../clipboard.ts"
import { useUi } from "../context.ts"
import { keyString } from "../keymap.ts"
import type { Line } from "../lines.ts"
import { renderMarkdown } from "../markdown.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

export function BtwOverlay(props: { store: BtwStore; onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const renderer = useRenderer()
  const W = () => Math.min(110, dims().width - 4)
  const H = () => Math.max(8, Math.min(40, dims().height - 4))
  const bodyH = () => H() - 3
  const thread = () => {
    props.store.version()
    return props.store.thread()
  }
  const lines = createMemo<Line[]>(() => {
    const t = thread()
    const th = ui.theme()
    if (!t) return [{ segs: [{ text: "no side question yet — /btw [@agent] <question>", fg: th.textMuted }] }]
    const md = btwMarkdown(t)
    return ui.prefs.markdown === false
      ? md.split("\n").map((l): Line => ({ segs: [{ text: l, fg: th.text }] }))
      : renderMarkdown(md, W() - 4, th, { fg: th.text })
  })
  const maxTop = () => Math.max(0, lines().length - bodyH())
  const [top, setTop] = createSignal(0)
  // follow the stream while you're at the bottom
  const [follow, setFollow] = createSignal(true)
  createEffect(() => {
    const m = maxTop()
    if (follow()) setTop(m)
  })
  const scroll = (d: number) => {
    const v = Math.max(0, Math.min(maxTop(), top() + d))
    setTop(v)
    setFollow(v >= maxTop())
  }
  useKeyboard((k) => {
    const ks = keyString(k)
    if (k.name === "escape" || ks === "q") return props.onClose()
    if (ks === "x") {
      const t = thread()
      if (t && !t.closed) void ui.client?.call("btw.close", { threadId: t.threadId }).catch(() => {})
      return props.onClose()
    }
    if (k.name === "down" || ks === "j") scroll(1)
    else if (k.name === "up" || ks === "k") scroll(-1)
    else if (k.name === "pagedown" || k.name === "space") scroll(bodyH() - 1)
    else if (k.name === "pageup") scroll(-(bodyH() - 1))
    else if (k.name === "home" || ks === "g") scroll(-lines().length)
    else if (k.name === "end" || ks === "shift+g") scroll(lines().length)
    else if (ks === "y") {
      const a = thread()?.items.at(-1)?.answer
      if (a) ui.toast(copyText(renderer, a))
    }
  })
  const context = () => {
    const t = thread()
    if (!t) return ""
    const cost = t.items.reduce((n, i) => n + (i.costUsd ?? 0), 0)
    return `${btwLabel(t)}${cost >= 0.005 ? ` · $${cost.toFixed(2)}` : ""}${t.closed ? " · closed" : ""}`
  }
  return (
    <Modal
      title="By the way"
      context={context()}
      icon="result"
      width={W()}
      height={H()}
      hint="esc hide (alt+b reopens) · /btw again to follow up · x close thread · y copy · ↑↓ scroll"
      scroll={{ top: top(), visible: bodyH(), total: lines().length }}
    >
      <Txt value={toStyled(lines().slice(top(), top() + bodyH()), W() - 4)} />
    </Modal>
  )
}
