/** Before the first dictation: what would be downloaded, from where, how big, under which licence. Nothing happens without a yes. */
import type { DictationStatus } from "@batonsh/protocol"
import type { ResolvedTheme } from "@batonsh/themes"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, onMount } from "solid-js"
import { useUi } from "../context.ts"
import { dictationStore, megabytes } from "../dictation/store.ts"
import { type Line, wrap } from "../lines.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

export function setupLines(s: DictationStatus | undefined, sel: number, t: ResolvedTheme, width: number): Line[] {
  const say = (text: string, fg = t.text): Line[] => wrap(text, width).map((l) => ({ segs: [{ text: l, fg }] }))
  const gap: Line = { segs: [{ text: "" }] }
  if (!s) return say("looking…", t.textMuted)
  if (s.progress) return say("The download is running: its progress is shown above the message box.")
  const ready = s.state === "ready"
  const now = `Dictation is set up: recordings are turned into text by ${s.where}${s.model ? ` with ${s.model.title}` : ""}.`
  if (ready && !s.offer) return say(now)
  if (!s.offer) return say(s.error ?? "Dictation is switched off (dictation.enabled in your config).", t.warning)
  const m = s.offer.models[sel]
  const out = [
    ...say(
      ready
        ? now
        : "Speak a message and it appears in the message box, for you to edit and send. It runs on this computer: your voice never leaves it, and it works offline afterwards.",
    ),
    gap,
    ...say(ready ? "Use another model:" : "It needs a one-time download:"),
    ...s.offer.models.map(
      (x, i): Line => ({
        segs: [
          { text: i === sel ? "› " : "  ", fg: t.accent, bold: true },
          { text: x.title.padEnd(15), fg: i === sel ? t.text : t.textMuted, bold: i === sel },
          { text: (x.bytes ? megabytes(x.bytes) : "on disk").padStart(7), fg: t.accent },
          { text: `  ${x.blurb}`, fg: t.textMuted },
        ],
        ...(i === sel ? { bg: t.selection } : {}),
      }),
    ),
    gap,
  ]
  if (m && !m.bytes) out.push(...say("Already downloaded.", t.textMuted))
  else if (m)
    out.push(
      ...say(`From: ${m.hosts.join(", ")} (pinned version, SHA-256 checked)`, t.textMuted),
      ...say(`To: ${s.offer.dir}`, t.textMuted),
      ...say(`Model: ${m.source} · ${m.license}`, t.textMuted),
      ...say(`Engine: ${s.offer.engine.name} · ${s.offer.engine.source} · ${s.offer.engine.license}`, t.textMuted),
    )
  if (s.error) out.push(gap, ...say(`Last attempt: ${s.error}`, t.warning))
  return out
}

export function DictationSetup(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [status, setStatus] = createSignal<DictationStatus>()
  const [sel, setSel] = createSignal(0)
  const W = () => Math.min(dims().width - 4, 92)
  onMount(async () => {
    try {
      const s = await ui.client?.call("dictation.status", {})
      setSel(Math.max(0, s?.offer?.models.findIndex((m) => m.id === s.model?.id) ?? 0))
      setStatus(s)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
      props.onClose()
    }
  })
  const models = () => status()?.offer?.models ?? []
  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "q" || k.name === "n") props.onClose()
    else if (k.name === "up" || k.name === "k") setSel((i) => Math.max(0, i - 1))
    else if (k.name === "down" || k.name === "j") setSel((i) => Math.min(Math.max(0, models().length - 1), i + 1))
    // only y: enter is what one hits by reflex
    else if (k.name === "y") {
      const m = models()[sel()]
      if (!m) return
      props.onClose()
      void dictationStore(ui).setup(m.id)
    }
  })
  const lines = createMemo(() => setupLines(status(), sel(), ui.theme(), W() - 4))
  return (
    <Modal
      title="Dictation"
      width={W()}
      height={Math.min(dims().height - 2, lines().length + 3)}
      hint={
        models().length
          ? `y ${models()[sel()]?.bytes ? "download" : "use"} · ↑/↓ model · esc ${status()?.state === "ready" ? "close" : "not now"}`
          : "esc close"
      }
    >
      <Txt value={toStyled(lines(), W() - 4)} />
    </Modal>
  )
}
