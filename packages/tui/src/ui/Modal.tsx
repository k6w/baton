/**
 * The one overlay frame every modal uses: the screen behind is dimmed, then a raised surface with
 *
 *   ╭─ ◆ Inbox  2 waiting ─────────────────────────────╮   title bar: icon · title · context
 *   │                                                  │   one row of air
 *   │ body (width − 4, height − 3 rows)                │
 *   ╰─ ↑↓ select  enter open  esc close ──── 1–9 of 30 ─╯   key hints · scroll position
 *
 * The outer size contract is the same for every overlay: `width` × `height`, the body gets
 * `width − 4` columns and `height − 3` rows. Small terminals: the frame shrinks to the screen
 * (one cell of margin), hints that don't fit are dropped from the end.
 */
import { BORDERS, mix } from "@batonsh/themes"
import { RGBA } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import type { JSX } from "solid-js"
import { Show } from "solid-js"
import { useUi } from "../context.ts"
import { keyText } from "../keymap.ts"
import { clip, type Line, type Seg, width as sw } from "../lines.ts"
import { type UiGlyph, uiGlyph } from "./glyphs.ts"
import { segs, toStyled } from "./styled.ts"
import { Txt } from "./Txt.tsx"

export interface ModalProps {
  title: string
  width: number
  height: number
  children: JSX.Element
  /** Footer key hints: `"↑↓ select · enter run · esc close"` (each part: key, then what it does). */
  hint?: string
  /** Footer key hints as pairs; wins over `hint`. */
  keys?: readonly (readonly [key: string, label: string])[]
  /** Glyph before the title (follows the icon mode: unicode, nerd, ascii). */
  icon?: UiGlyph
  /** Quiet text after the title: a count, a scope, whose it is. Split from the title when it has " · ", " — " or "(n)". */
  context?: string
  /** Where the body is scrolled to, shown at the right of the footer. */
  scroll?: { top: number; visible: number; total: number }
  /** Dim the screen behind (default on; pickers that preview live behind turn it off). */
  scrim?: boolean
  /** Ring color: attention for things that wait on you, danger for destructive confirms. */
  tone?: "default" | "attention" | "danger"
}

/** "Doctor · 2 to look at" → title + context; "Inbox (3)" → "Inbox" + "3". */
export function splitTitle(title: string): { title: string; context?: string } {
  const paren = /^(.*\S)\s*\(([^()]+)\)$/.exec(title)
  if (paren) return { title: paren[1]!, context: paren[2]! }
  for (const sep of [" · ", " — ", " - "]) {
    const i = title.indexOf(sep)
    if (i > 0) return { title: title.slice(0, i), context: title.slice(i + sep.length) }
  }
  return { title }
}

/** Key names that start a hint part: `esc close`, `ctrl+t themes`, `1-9 jump`, `↑↓ select`, `enter: answer`. */
const KEYISH =
  /^(?:(?:ctrl|alt|option|shift|meta|cmd|opt)\+\S+|esc|escape|enter|return|tab|space|backspace|del|delete|home|end|pgup|pgdn|pageup|pagedown|f\d{1,2}|[↑↓←→⏎↵⇥]+|\d-\d|[a-zA-Z0-9/?!@#.,<>[\]{}=+-]|[a-zA-Z]\/[a-zA-Z]|[↑↓←→]\/[↑↓←→])$/

/** Hint text → (key, label) pairs; a part that doesn't start with a key is kept as plain text (key ""). */
export function parseHints(hint: string): [string, string][] {
  return hint
    .split(/\s+·\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((part) => {
      const colon = /^([^:\s]+(?:\s[^:\s]+)?):\s+(.+)$/.exec(part)
      if (colon && KEYISH.test(colon[1]!.split(" ")[0]!)) return [colon[1]!, colon[2]!] as [string, string]
      const sp = part.indexOf(" ")
      const head = sp < 0 ? part : part.slice(0, sp)
      if (KEYISH.test(head)) return [head, sp < 0 ? "" : part.slice(sp + 1)] as [string, string]
      return ["", part] as [string, string]
    })
}

/** Sizing for small terminals: the frame never leaves the screen and keeps a cell of margin. */
export function modalBox(want: { width: number; height: number }, screen: { width: number; height: number }) {
  const w = Math.max(10, Math.min(want.width, screen.width - (screen.width < 90 ? 2 : 4)))
  const h = Math.max(5, Math.min(want.height, screen.height - 2))
  const left = Math.max(0, Math.floor((screen.width - w) / 2))
  // a third of the way down looks centered to the eye; on short screens, right under the top
  const top = screen.height < 30 ? Math.max(0, Math.floor((screen.height - h) / 2)) : Math.max(0, Math.floor((screen.height - h) / 3))
  return { w, h, left, top }
}

const scrims = new Map<string, RGBA>()
function scrimColor(hex: string, dark: boolean): RGBA {
  const key = `${hex}|${dark}`
  let c = scrims.get(key)
  if (!c) {
    const base = RGBA.fromHex(hex.startsWith("#") ? hex : "#000000")
    c = RGBA.fromValues(base.r, base.g, base.b, dark ? 0.55 : 0.28)
    scrims.set(key, c)
  }
  return c
}

export function Modal(props: ModalProps) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const t = () => ui.theme()
  const box = () => modalBox(props, dims())
  const ascii = () => ui.prefs.icons === "ascii"
  const chars = () => (ui.prefs.border === "ascii" ? BORDERS.ascii : ui.prefs.border === "none" ? BORDERS.rounded : BORDERS[ui.prefs.border])
  // the neutral ring sits between the pane borders and the muted text: visible on the raised surface, not loud
  const ring = () =>
    props.tone === "attention"
      ? t().attention
      : props.tone === "danger"
        ? t().error
        : t().border.startsWith("#") && t().textSubtle.startsWith("#")
          ? mix(t().border, t().textSubtle, 0.45)
          : t().border
  const surface = () => (t().backgroundOverlay === "transparent" ? t().background : t().backgroundOverlay)
  const parts = () => (props.context !== undefined ? { title: props.title, context: props.context } : splitTitle(props.title))

  const top = (): Line => {
    const th = t()
    const c = chars()
    const w = box().w
    const icon = props.icon ? uiGlyph(props.icon, ui.prefs.icons) : ""
    const p = parts()
    const room = w - 6
    const head: Seg[] = [
      ...(icon ? [{ text: `${icon} `, fg: props.tone === "danger" ? th.error : props.tone === "attention" ? th.attention : th.primary, bold: true }] : []),
      { text: clip(p.title, Math.max(4, room - sw(icon) - 1)), fg: th.text, bold: true },
    ]
    const used = head.reduce((n, s) => n + sw(s.text), 0)
    if (p.context && room - used > 6) head.push({ text: `  ${clip(p.context, room - used - 2)}`, fg: th.textMuted })
    const headW = head.reduce((n, s) => n + sw(s.text), 0)
    return {
      segs: [
        { text: `${c.tl}${c.h} `, fg: ring() },
        ...head,
        { text: ` ${c.h.repeat(Math.max(0, w - headW - 6))}`, fg: ring() },
        { text: `${c.h}${c.tr}`, fg: ring() },
      ],
      bg: surface(),
    }
  }

  const bottom = (): Line => {
    const th = t()
    const c = chars()
    const w = box().w
    const pairs = props.keys ?? (props.hint ? parseHints(keyText(props.hint)) : [])
    const sc = props.scroll
    const pos =
      sc && sc.total > sc.visible
        ? `${sc.top > 0 ? "↑ " : ""}${sc.top + 1}–${Math.min(sc.total, sc.top + sc.visible)} of ${sc.total}${sc.top + sc.visible < sc.total ? " ↓" : ""}`
        : ""
    const posText = ascii() ? pos.replace(/↑/g, "^").replace(/↓/g, "v").replace(/–/g, "-") : pos
    const room = w - 6 - (posText ? sw(posText) + 3 : 0)
    const hints: Seg[] = []
    let used = 0
    for (const [k, label] of pairs) {
      const add = (used ? 2 : 0) + sw(k) + (k && label ? 1 : 0) + sw(label)
      if (used + add > room) break
      if (used) hints.push({ text: "  " })
      if (k) hints.push({ text: k, fg: th.text, bold: true })
      if (label) hints.push({ text: `${k ? " " : ""}${label}`, fg: th.textMuted })
      used += add
    }
    const fill = Math.max(0, w - 4 - (used ? used + 2 : 0) - (posText ? sw(posText) + 2 : 0))
    return {
      segs: [
        { text: `${c.bl}${c.h}${used ? " " : ""}`, fg: ring() },
        ...hints,
        { text: `${used ? " " : ""}${c.h.repeat(fill)}`, fg: ring() },
        ...(posText ? [{ text: ` ${posText} `, fg: th.textSubtle }] : []),
        { text: `${c.h}${c.br}`, fg: ring() },
      ],
      bg: surface(),
    }
  }

  return (
    <>
      <Show when={props.scrim !== false}>
        <box
          position="absolute"
          left={0}
          top={0}
          width={dims().width}
          height={dims().height}
          zIndex={99}
          backgroundColor={scrimColor(t().scrim, t().appearance === "dark")}
        />
      </Show>
      <box
        position="absolute"
        left={box().left}
        top={box().top}
        width={box().w}
        height={box().h}
        zIndex={100}
        flexDirection="column"
        backgroundColor={surface()}
      >
        <Txt height={1} wrapMode="none" value={toStyled([top()], box().w, 1)} />
        <box
          height={box().h - 2}
          border={["left", "right"]}
          borderStyle="single"
          customBorderChars={{
            topLeft: chars().tl,
            topRight: chars().tr,
            bottomLeft: chars().bl,
            bottomRight: chars().br,
            horizontal: chars().h,
            vertical: chars().v,
            topT: chars().h,
            bottomT: chars().h,
            leftT: chars().v,
            rightT: chars().v,
            cross: chars().h,
          }}
          borderColor={ring()}
          backgroundColor={surface()}
          paddingLeft={1}
          paddingRight={1}
          paddingTop={1}
          flexDirection="column"
          overflow="hidden"
        >
          {props.children}
        </box>
        <Txt height={1} wrapMode="none" value={toStyled([bottom()], box().w, 1)} />
      </box>
    </>
  )
}

/**
 * An empty state: what belongs here, then what to do about it. Two to four lines, left-aligned to
 * the body like everything else in a modal.
 */
export function emptyState(
  t: ReturnType<ReturnType<typeof useUi>["theme"]>,
  o: { title: string; body?: string; action?: [key: string, label: string] },
): Line[] {
  const out: Line[] = [{ segs: [{ text: o.title, fg: t.text, bold: true }] }]
  if (o.body) out.push({ segs: [{ text: o.body, fg: t.textMuted }] })
  if (o.action)
    out.push(
      { segs: [] },
      {
        segs: [
          { text: o.action[0], fg: t.text, bold: true },
          { text: ` ${o.action[1]}`, fg: t.textMuted },
        ],
      },
    )
  return out
}

/** The empty state as a text node (wraps at the body width). */
export function EmptyState(props: { title: string; body?: string; action?: [string, string] }) {
  const ui = useUi()
  return <Txt wrapMode="word" value={segs(...emptyState(ui.theme(), props).flatMap((l, i) => [...(i ? [{ text: "\n" }] : []), ...l.segs]))} />
}

/**
 * One list row with the shared selection style: a bar in the focus color at the left edge, the
 * selection background across the row, the label bold. `width` is the row's full width.
 */
export function selectRow(
  t: ReturnType<ReturnType<typeof useUi>["theme"]>,
  o: { label: Seg[]; detail?: string; right?: string; active: boolean; width: number; ascii?: boolean },
): Line {
  const bg = o.active ? t.selection : undefined
  const labelW = o.label.reduce((n, s) => n + sw(s.text), 0)
  const right = o.right ? clip(o.right, Math.max(0, Math.floor(o.width / 3))) : ""
  const detail = o.detail ? clip(`  ${o.detail}`, Math.max(0, o.width - labelW - sw(right) - 4)) : ""
  const gap = Math.max(1, o.width - 2 - labelW - sw(detail) - sw(right))
  return {
    bg,
    segs: [
      { text: o.active ? (o.ascii ? "> " : "▌ ") : "  ", fg: t.focus, bg },
      ...o.label.map((s) => ({ ...s, ...(o.active ? { fg: s.fg === t.text || !s.fg ? t.selectionText : s.fg } : {}), bg, bold: o.active || s.bold })),
      { text: detail, fg: t.textMuted, bg },
      { text: " ".repeat(gap), bg },
      { text: right, fg: o.active ? t.textMuted : t.textSubtle, bg },
    ],
  }
}
