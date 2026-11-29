/**
 * The spec-first approval card in the inbox: the spec (SPEC.md, rendered Markdown), the test
 * files (collapsed to one line each; expanded: syntax-highlighted), the red run and the keys.
 * One decision covers spec and tests. Pure: no OpenTUI, unit-tested.
 */
import { RED_LABEL, type SpecView } from "@batonsh/kernel"
import type { ResolvedTheme } from "@batonsh/themes"
import { highlightCode, langFromPath } from "./highlight.ts"
import { type Seg, wrap } from "./lines.ts"
import { renderMarkdown } from "./markdown.ts"

export interface SpecCardOpts {
  width: number
  theme: ResolvedTheme
  /** Test files shown expanded (by index); the rest is one line each. */
  open: ReadonlySet<number>
  /** Most rows of the rendered spec (the rest: "e to read it all in your editor"). */
  specRows?: number
  /** Most rows per expanded test file. */
  testRows?: number
}

export const SPEC_KEYS = "a approve · r request changes · e edit SPEC.md · t tests · 1-9 one test"

export function specCard(s: SpecView, o: SpecCardOpts): Seg[][] {
  const t = o.theme
  const w = o.width
  const out: Seg[][] = []
  // the red run first: "they already pass" is the thing to notice before reading anything
  if (s.red) {
    const tone = s.red.status === "red" ? t.success : s.red.status === "skipped" ? t.textMuted : t.warning
    out.push([
      { text: "Red run  ", fg: t.textMuted },
      { text: RED_LABEL[s.red.status], fg: tone, bold: s.red.status !== "red" },
    ])
    if (s.red.note && s.red.status !== "red") for (const l of wrap(s.red.note, w - 2)) out.push([{ text: `  ${l}`, fg: t.textMuted }])
    const tail = (s.red.output ?? "")
      .split("\n")
      .filter((l) => l.trim())
      .slice(-3)
    for (const l of tail) out.push([{ text: `  │ ${l.slice(0, w - 6)}`, fg: t.textSubtle }])
  }
  out.push([
    { text: "Acceptance  ", fg: t.textMuted },
    { text: s.command, fg: t.text, bold: true },
  ])
  out.push([])
  // the spec, as Markdown
  const md = renderMarkdown(s.markdown, w, t)
  const rows = o.specRows ?? 18
  for (const l of md.slice(0, rows)) out.push(l.segs)
  if (md.length > rows) out.push([{ text: `… ${md.length - rows} more lines of SPEC.md — e opens it in your editor`, fg: t.textSubtle, italic: true }])
  out.push([])
  // the tests: collapsible, highlighted
  out.push([{ text: `Tests (${s.tests.length})`, fg: t.text, bold: true }])
  s.tests.forEach((f, i) => {
    const lines = f.content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n")
    const open = o.open.has(i)
    out.push([
      { text: open ? "▾ " : "▸ ", fg: t.accent },
      { text: i < 9 ? `${i + 1} ` : "  ", fg: t.textSubtle },
      { text: f.path, fg: t.text },
      { text: `  ${lines.length} line${lines.length === 1 ? "" : "s"}`, fg: t.textMuted },
    ])
    if (!open) return
    const max = o.testRows ?? 14
    const hl = highlightCode(lines.join("\n"), langFromPath(f.path), t)
    lines.slice(0, max).forEach((raw, k) => {
      const code = hl?.[k] ?? [{ text: raw, fg: t.text }]
      out.push([{ text: `    ${String(k + 1).padStart(3)} │ `, fg: t.borderSubtle }, ...clipSegs(code, w - 10)])
    })
    if (lines.length > max) out.push([{ text: `    … ${lines.length - max} more lines`, fg: t.textSubtle, italic: true }])
  })
  return out
}

/** Cut styled segments to `w` columns (code rows stay one row each). */
function clipSegs(segs: Seg[], w: number): Seg[] {
  const out: Seg[] = []
  let used = 0
  for (const s of segs) {
    if (used >= w) break
    const room = w - used
    const text = s.text.length > room ? `${s.text.slice(0, Math.max(0, room - 1))}…` : s.text
    out.push({ ...s, text })
    used += text.length
  }
  return out
}
