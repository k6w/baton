/**
 * The Baton wordmark: a geometric lowercase "baton" drawn with full and half blocks, in four sizes.
 *
 *   xl  12 rows × 94   the lg drawing at twice the size (big terminals)
 *   lg   6 rows × 47   rounded bowls, a double-story a, the t's foot turning into the stroke
 *   md   3 rows × 24   single-story a, for 80-column terminals
 *   sm   1 row        `━━● baton`, the baton handed on
 *
 * `pickLogo` chooses the largest that fits a box; `logoLines` centers it there in one color (the
 * welcome screen paints it in the brand color, the empty lead in the faint watermark tone).
 */
import type { Line, Seg } from "../lines.ts"
import { width as sw } from "../lines.ts"

export type LogoSize = "xl" | "lg" | "md" | "sm"

const join = (letters: string[][], gap: number): string[] => letters[0]!.map((_, r) => letters.map((l) => l[r]).join(" ".repeat(gap)))

const LG = join(
  [
    ["██       ", "██       ", "██▀▀▀▀▀█▄", "██     ██", "██     ██", "██▄▄▄▄▄█▀"],
    ["       ", "       ", "▀▀▀▀▀█▄", "▄▄▄▄▄██", "██   ██", "▀█▄▄▄██"],
    ["  ██   ", "  ██   ", "▀▀██▀▀▀", "  ██   ", "  ██   ", "  ▀█▄▄▄"],
    ["        ", "        ", "▄█▀▀▀▀█▄", "██    ██", "██    ██", "▀█▄▄▄▄█▀"],
    ["        ", "        ", "██▀▀▀▀█▄", "██    ██", "██    ██", "██    ██"],
  ],
  2,
)

const MD = join(
  [
    ["█   ", "█▀▀▄", "█▄▄▀"],
    ["    ", "▄▀▀█", "▀▄▄█"],
    [" █  ", "▀█▀▀", " ▀▄▄"],
    ["    ", "▄▀▀▄", "▀▄▄▀"],
    ["    ", "█▀▀▄", "█  █"],
  ],
  1,
)

/** Block art → pixels (two per row) → scaled → block art again. */
function scale(rows: readonly string[], k: number): string[] {
  const px: boolean[][] = []
  for (const row of rows) {
    const top: boolean[] = []
    const bottom: boolean[] = []
    for (const ch of row) {
      top.push(ch === "█" || ch === "▀")
      bottom.push(ch === "█" || ch === "▄")
    }
    px.push(top, bottom)
  }
  const big = px.flatMap((r) => Array.from({ length: k }, () => r.flatMap((p) => Array.from({ length: k }, () => p))))
  const out: string[] = []
  for (let r = 0; r < big.length; r += 2) {
    const a = big[r]!
    const b = big[r + 1] ?? a.map(() => false)
    out.push(a.map((p, i) => (p ? (b[i] ? "█" : "▀") : b[i] ? "▄" : " ")).join(""))
  }
  return out
}

const XL = scale(LG, 2)

export const LOGOS: Record<LogoSize, readonly string[]> = {
  xl: XL,
  lg: LG,
  md: MD,
  sm: ["━━● baton"],
}

export function logoSize(size: LogoSize): { width: number; height: number } {
  const rows = LOGOS[size]
  return { width: Math.max(...rows.map((r) => sw(r))), height: rows.length }
}

/** The largest wordmark that fits `width` × `height` with a cell of margin each side (undefined: none fits). */
export function pickLogo(width: number, height: number, max: LogoSize = "xl"): LogoSize | undefined {
  const order: LogoSize[] = ["xl", "lg", "md", "sm"]
  for (const s of order.slice(order.indexOf(max))) {
    const d = logoSize(s)
    if (d.width + 2 <= width && d.height <= height) return s
  }
  return undefined
}

/**
 * The wordmark as lines centered in `width`. `color` paints the letters (per row: a function lets the
 * welcome screen shade it top to bottom); `sm` gets its baton in `accent`.
 */
export function logoLines(size: LogoSize, width: number, color: string | ((row: number, rows: number) => string), accent?: string): Line[] {
  const rows = LOGOS[size]
  const w = logoSize(size).width
  const pad = " ".repeat(Math.max(0, Math.floor((width - w) / 2)))
  const fg = (r: number) => (typeof color === "function" ? color(r, rows.length) : color)
  if (size === "sm") {
    const segs: Seg[] = [{ text: pad }, { text: "━━●", fg: accent ?? fg(0) }, { text: " baton", fg: fg(0), bold: true }]
    return [{ segs }]
  }
  return rows.map((row, r) => ({ segs: [{ text: pad }, { text: row.trimEnd(), fg: fg(r) }] }))
}

/**
 * The faint wordmark behind an empty conversation: centered in the `free` rows left under the
 * opening lines, with the tagline under it when there is room. Nothing when nothing fits.
 */
export function watermark(t: { textFaint: string; textSubtle: string }, width: number, free: number): Line[] {
  const room = free - 2 // a row of air above and below
  const size = pickLogo(width, room - 2) ?? pickLogo(width, room)
  if (!size || size === "sm") return []
  const art = logoLines(size, width, t.textFaint)
  const tagline = "one terminal · every coding agent"
  const withTag = room - art.length >= 2 && width >= sw(tagline) + 2
  const block: Line[] = withTag
    ? [...art, { segs: [] }, { segs: [{ text: " ".repeat(Math.max(0, Math.floor((width - sw(tagline)) / 2))) }, { text: tagline, fg: t.textFaint }] }]
    : art
  const above = Math.max(1, Math.floor((free - block.length) / 2))
  return [...Array.from({ length: above }, () => ({ segs: [] }) as Line), ...block]
}
