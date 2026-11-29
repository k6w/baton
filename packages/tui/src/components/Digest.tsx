/** "While you were away" card: the run digest's headline and numbered lines; number keys jump. */
import type { RunDigest } from "@batonsh/protocol"
import { useKeyboard } from "@opentui/solid"
import { createMemo } from "solid-js"
import { useUi } from "../context.ts"
import { type DigestJump, digestLines } from "../digest.ts"
import type { Line } from "../lines.ts"
import { clip } from "../lines.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

export interface DigestCardProps {
  digest: RunDigest
  onJump: (j: DigestJump) => void
  onClose: () => void
}

export function DigestCard(props: DigestCardProps) {
  const ui = useUi()
  const W = 100
  const items = createMemo(() => digestLines(props.digest))
  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "return" || k.name === "enter" || k.name === "q") return props.onClose()
    const item = items().find((i) => i.key === k.sequence)
    if (item) {
      props.onClose()
      props.onJump(item.jump)
    }
  })
  const lines = createMemo<Line[]>(() => {
    const t = ui.theme()
    const d = props.digest
    const out: Line[] = [{ segs: [{ text: clip(d.headline, W - 4), fg: t.text, bold: true }] }, { segs: [] }]
    const tone = { good: t.success, bad: t.error, warn: t.warning, info: t.textMuted }
    for (const it of items())
      out.push({
        segs: [{ text: ` ${it.key} `, fg: t.background, bg: t.primary, bold: true }, { text: " " }, { text: clip(it.text, W - 10), fg: tone[it.tone] }],
      })
    if (!items().length) out.push({ segs: [{ text: "Nothing needs you.", fg: t.textMuted }] })
    const extra = [
      d.spawned.length ? `${d.spawned.length} agent${d.spawned.length > 1 ? "s" : ""} started` : "",
      d.exited.length ? `${d.exited.length} stopped` : "",
    ].filter(Boolean)
    if (extra.length) out.push({ segs: [] }, { segs: [{ text: extra.join(" · "), fg: t.textSubtle }] })
    return out
  })
  return (
    <Modal title="While you were away" icon="digest" width={W} height={lines().length + 3} hint={items().length ? "1-9 jump · enter close" : "enter close"}>
      <Txt value={toStyled(lines(), W - 4)} />
    </Modal>
  )
}
