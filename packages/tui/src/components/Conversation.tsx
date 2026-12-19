/**
 * Conversation view (/talk): bus traffic as conversations between pairs. Left: the
 * conversations (open requests first). Right: a two-column chat with reply latency. Requests
 * nobody answered yet are pinned on top. `r` writes into the thread as you.
 */
import type { RunState } from "@batonsh/kernel"
import type { InputRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, Show } from "solid-js"
import { useUi } from "../context.ts"
import type { Line } from "../lines.ts"
import { clip } from "../lines.ts"
import { type Conversation, chatRows, conversations, unansweredAll } from "../threads.ts"
import { shortMs } from "../timeline.ts"
import { maskRef } from "../ui/mask-input.ts"
import { segs, toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

const LIST = 26

export interface ConversationViewProps {
  onClose: () => void
  /** A replay's state (read-only); default the live run. */
  state?: RunState
  /** Open on the conversation with this agent (id or name). */
  agent?: string
  now?: number
}

export function ConversationView(props: ConversationViewProps) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const run = () => props.state ?? ui.run
  const [sel, setSel] = createSignal(0)
  const [scroll, setScroll] = createSignal(0)
  const [composing, setComposing] = createSignal(false)
  let input: InputRenderable | undefined
  const now = () => props.now ?? ui.now()

  const name = (id: string) => (id === "user" ? "you" : id === "baton" ? "baton" : (run().agents.get(id)?.name ?? id))
  const convs = createMemo<Conversation[]>(() => {
    ui.version()
    return conversations(run().bus)
  })
  // open on the asked-for agent's conversation
  if (props.agent) {
    const ref = props.agent.toLowerCase()
    const i = convs().findIndex((c) => [c.a, c.b].some((p) => p.toLowerCase() === ref || name(p).toLowerCase() === ref))
    if (i >= 0) setSel(i)
  }
  const current = () => convs()[Math.min(sel(), Math.max(0, convs().length - 1))]

  const W = () => Math.min(dims().width - 4, 150)
  const H = () => Math.max(12, dims().height - 4)
  const chatW = () => W() - 4 - LIST - 2
  const colW = () => Math.max(12, Math.floor(chatW() * 0.62))

  const send = async (text: string) => {
    setComposing(false)
    const c = current()
    const body = text.trim()
    if (!c || !body || !ui.client || props.state) return
    const to = [c.a, c.b].filter((p) => p !== "user" && p !== "baton" && run().agents.has(p))
    try {
      for (const id of to) await ui.client.call("bus.send", { to: id, body, kind: "chat", delivery: "queue" })
      ui.toast(`sent to ${to.map(name).join(" and ")}`)
    } catch (e) {
      ui.toast(`couldn't send: ${e instanceof Error ? e.message : String(e)}`, "error")
    }
  }

  useKeyboard((k) => {
    if (composing()) {
      if (k.name === "escape") setComposing(false)
      return
    }
    if (k.name === "escape" || k.name === "q") props.onClose()
    else if (k.name === "up" || k.name === "k") {
      setSel((i) => Math.max(0, i - 1))
      setScroll(0)
    } else if (k.name === "down" || k.name === "j") {
      setSel((i) => Math.min(Math.max(0, convs().length - 1), i + 1))
      setScroll(0)
    } else if (k.name === "pageup") setScroll((s) => s + 10)
    else if (k.name === "pagedown") setScroll((s) => Math.max(0, s - 10))
    // next tick: the key that opens the line must not land in it
    else if ((k.name === "r" || k.name === "i") && !props.state && ui.client && current()) setTimeout(() => setComposing(true), 0)
  })

  const pinned = createMemo(() => unansweredAll(convs()))

  const listLines = createMemo<Line[]>(() => {
    const t = ui.theme()
    const out: Line[] = [{ segs: [{ text: "Conversations", fg: t.primary, bold: true }] }]
    convs().forEach((c, i) => {
      const on = i === sel()
      out.push({
        segs: [
          { text: on ? "▸ " : "  ", fg: t.primary },
          { text: clip(`${name(c.a)} ↔ ${name(c.b)}`, LIST - 6).padEnd(LIST - 5), fg: on ? t.text : t.textMuted, bold: on },
          { text: c.unanswered.length ? `?${c.unanswered.length}` : "", fg: t.warning },
        ],
      })
      const meta = `${c.messages.length} msg${c.messages.length === 1 ? "" : "s"}${c.medianLatencyMs !== undefined ? ` · ~${shortMs(c.medianLatencyMs)}` : ""}`
      out.push({ segs: [{ text: `    ${meta}`, fg: t.textSubtle }] })
    })
    if (!convs().length) out.push({ segs: [{ text: "  No agent-to-agent", fg: t.textSubtle }] }, { segs: [{ text: "  messages yet.", fg: t.textSubtle }] })
    return out
  })

  const chatLines = createMemo<Line[]>(() => {
    ui.version()
    const t = ui.theme()
    const out: Line[] = []
    const pins = pinned()
    if (pins.length) {
      out.push({ segs: [{ text: `Waiting for an answer (${pins.length})`, fg: t.warning, bold: true }] })
      for (const m of pins.slice(0, 4))
        out.push({
          segs: [
            { text: "  ? ", fg: t.warning },
            { text: `${name(m.from)} → ${name(m.to)} `, fg: t.text },
            { text: `${shortMs(now() - m.ts)} ago  `, fg: t.textSubtle },
            { text: clip(m.body.replace(/\s+/g, " "), Math.max(10, chatW() - 30)), fg: t.textMuted },
          ],
        })
      out.push({ segs: [{ text: "─".repeat(chatW()), fg: t.borderSubtle }] })
    }
    const c = current()
    if (!c) return out
    out.push({
      segs: [
        { text: name(c.a), fg: t.text, bold: true },
        { text: " ".repeat(Math.max(1, chatW() - name(c.a).length - name(c.b).length)) },
        { text: name(c.b), fg: t.text, bold: true },
      ],
    })
    const body: Line[] = []
    for (const r of chatRows(c, colW() - 2)) {
      const indent = r.side === "left" ? 0 : chatW() - colW()
      if (r.head) {
        const h = r.head
        const head = `${new Date(h.ts).toTimeString().slice(0, 8)} ${h.kind}${h.latencyMs !== undefined ? ` ↩ ${shortMs(h.latencyMs)}` : ""}${h.unanswered ? " · unanswered" : ""}`
        body.push({ segs: [{ text: " ".repeat(indent) }, { text: head, fg: h.unanswered ? t.warning : t.textSubtle }] })
      }
      body.push({
        segs: [
          { text: " ".repeat(indent) },
          { text: r.side === "left" ? "│ " : "┃ ", fg: r.side === "left" ? t.accent : t.primary },
          { text: r.text, fg: t.text },
        ],
      })
    }
    // newest at the bottom; pageup scrolls back
    const room = Math.max(3, H() - 4 - out.length - (composing() ? 1 : 0))
    const end = Math.max(0, body.length - Math.min(scroll(), Math.max(0, body.length - room)))
    out.push(...body.slice(Math.max(0, end - room), end))
    return out
  })

  return (
    <Modal
      title="Conversations"
      icon="talk"
      width={W()}
      height={H()}
      hint={composing() ? "enter send · esc cancel" : `↑/↓ conversation · pgup/pgdn scroll${props.state || !ui.client ? "" : " · r write"} · esc close`}
    >
      <box flexDirection="row" flexGrow={1}>
        <box width={LIST} flexDirection="column">
          <Txt value={toStyled(listLines(), LIST)} />
        </box>
        <box width={1} />
        <box flexGrow={1} flexDirection="column">
          <Txt value={toStyled(chatLines(), chatW())} />
        </box>
      </box>
      <Show when={composing()}>
        <box height={1} flexDirection="row">
          <Txt wrapMode="none" value={segs({ text: "you ▸ ", fg: ui.theme().primary, bold: true })} />
          <input
            ref={(el: InputRenderable) => {
              input = el
              maskRef(el, () => ui.theme().textSubtle)
            }}
            flexGrow={1}
            focused
            placeholder={`to ${
              current()
                ? [current()!.a, current()!.b]
                    .filter((p) => p !== "user")
                    .map(name)
                    .join(" and ")
                : ""
            }`}
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={ui.theme().text}
            focusedTextColor={ui.theme().text}
            placeholderColor={ui.theme().textSubtle}
            onSubmit={((v: unknown) => void send(typeof v === "string" ? v : (input?.value ?? ""))) as never}
          />
        </box>
      </Show>
    </Modal>
  )
}
