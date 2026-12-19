/** Convert our pure `Line`s into OpenTUI StyledText (one text node per pane = fast). */
import { RGBA, StyledText, TextAttributes, type TextChunk } from "@opentui/core"
import { CONTROL_RE, clipLine, type Line, lineWidth, type Seg, sanitize, stripControls } from "../lines.ts"
import { maskGen, maskText, streamerOn } from "./mask.ts"

const cache = new Map<string, RGBA>()

export function rgba(hex: string | undefined): RGBA | undefined {
  if (!hex || hex === "transparent") return undefined
  let c = cache.get(hex)
  if (!c) {
    c = RGBA.fromHex(hex)
    cache.set(hex, c)
  }
  return c
}

function attrs(s: Seg): number {
  let a = 0
  if (s.bold) a |= TextAttributes.BOLD
  if (s.italic) a |= TextAttributes.ITALIC
  if (s.dim) a |= TextAttributes.DIM
  if (s.underline) a |= TextAttributes.UNDERLINE
  return a
}

function chunk(text: string, s: Partial<Seg> = {}): TextChunk {
  return { __isChunk: true, text, fg: rgba(s.fg), bg: rgba(s.bg), attributes: attrs(s as Seg) }
}

/**
 * Chunks for one row at one width, cached per Line object: feed lines are shared across frames
 * (the per-item line caches), so an unchanged row is never re-clipped or re-measured. Lines must
 * not be mutated once styled (none are: they are built, then only read).
 */
const rowCache = new WeakMap<Line, { width: number; gen: number; chunks: TextChunk[] }>()
const EMPTY: Line = { segs: [] }
const NEWLINE: TextChunk = chunk("\n")

function rowChunks(raw: Line, width: number, gen: number): TextChunk[] {
  const hit = rowCache.get(raw)
  if (hit && hit.width === width && hit.gen === gen) return hit.chunks
  const chunks: TextChunk[] = []
  // streamer mode: secrets, emails, addresses, home paths masked (before measuring and clipping)
  const masked = streamerOn() ? { ...raw, segs: raw.segs.map((s) => ({ ...s, text: maskText(s.text) })) } : raw
  // never draw past the pane: overflow corrupts neighbouring panes
  const clean = masked.segs.some((s) => CONTROL_RE.test(s.text)) ? { ...masked, segs: masked.segs.map((s) => ({ ...s, text: sanitize(s.text) })) } : masked
  const l = width > 0 && lineWidth(clean) > width ? clipLine(clean, width) : clean
  for (const s of l.segs) if (s.text) chunks.push(chunk(s.text, s))
  // Pad every row to the full width: text nodes only repaint cells they cover, so a
  // shorter line would otherwise leave the previous frame's characters behind.
  const pad = width - lineWidth(l)
  if (pad > 0) chunks.push(chunk(" ".repeat(pad), { bg: l.bg }))
  rowCache.set(raw, { width, gen, chunks })
  return chunks
}

/**
 * The last result per lines array. The same rows at the same size give the same StyledText
 * object, and TextRenderable skips assigning content it already has — so a memo that returns its
 * cached lines costs no re-encode when something else (a spinner) re-runs the expression.
 */
const lastStyled = new WeakMap<readonly Line[], { rows: Line[]; width: number; height?: number; gen: number; styled: StyledText }>()

export function sameRows(a: readonly Line[], b: readonly Line[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** Lines → StyledText, every row padded to `width` (with the row background, if any). */
export function toStyled(lines: readonly Line[], width: number, height?: number): StyledText {
  // read on every call: the expression re-runs when streamer mode flips
  const gen = maskGen()
  const prev = lastStyled.get(lines)
  if (prev && prev.width === width && prev.height === height && prev.gen === gen && sameRows(prev.rows, lines)) return prev.styled
  const chunks: TextChunk[] = []
  // Pad to `height` rows too, for the same reason as the width padding.
  const n = height !== undefined && lines.length < height ? height : lines.length
  for (let i = 0; i < n; i++) {
    for (const c of rowChunks(lines[i] ?? EMPTY, width, gen)) chunks.push(c)
    if (i < n - 1) chunks.push(NEWLINE)
  }
  const styled = new StyledText(chunks)
  lastStyled.set(lines, { rows: lines.slice(), width, height, gen, styled })
  return styled
}

/** Segments → StyledText. Agent-chosen names, labels and errors go through here: escape codes are stripped. */
export function segs(...parts: Seg[]): StyledText {
  return new StyledText(parts.filter((p) => p.text).map((p) => chunk(stripControls(maskText(p.text)), p)))
}
