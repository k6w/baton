/**
 * Inline diff review: comments on lines of a worker's diff, sent to it as one compact block.
 *
 * Shared by the TUI and the web view. The web page embeds each function with toString(), so
 * every exported function here is self-contained: no imports, no module-level constants, no
 * calls to the other functions in this file.
 */

/** One line of a unified diff: its file, kind and number (new side; old side for removals). */
export interface ReviewDiffLine {
  path: string
  kind: "add" | "del" | "ctx"
  n: number
  text: string
}

/** A quoted line of a comment (what the reviewer saw when commenting). */
export interface ReviewQuote {
  kind: "add" | "del" | "ctx"
  n: number
  text: string
}

export interface ReviewComment {
  id: string
  path: string
  /** The commented line(s), in diff order: one for a line comment, more for a range. */
  lines: ReviewQuote[]
  text: string
  /** Set once sent: who it went to and when. */
  sentTo?: string
  sentAt?: number
  /** The patch the comment was sent against (to tell when the worker's next diff changes the lines). */
  base?: string
}

/**
 * The display lines of a unified diff (`git diff` output), per file. Header lines (`diff --git`,
 * `---`, `+++`, `@@`) are not included; `\ No newline` markers are skipped.
 */
export function reviewDiffLines(patch: string): ReviewDiffLine[] {
  const out: ReviewDiffLine[] = []
  let path = "?"
  let o = 0
  let nn = 0
  let inHunk = false
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const m = / b\/(.+)$/.exec(raw)
      path = m ? (m[1] as string) : "?"
      inHunk = false
      continue
    }
    if (!inHunk && raw.startsWith("+++ ")) {
      const p = raw.slice(4).trim()
      if (p !== "/dev/null") path = p.startsWith("b/") ? p.slice(2) : p
      continue
    }
    if (!inHunk && raw.startsWith("--- ")) {
      const p = raw.slice(4).trim()
      if (p !== "/dev/null" && path === "?") path = p.startsWith("a/") ? p.slice(2) : p
      continue
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (h) {
      o = Number(h[1])
      nn = Number(h[2])
      inHunk = true
      continue
    }
    if (!inHunk) continue
    const c = raw[0]
    if (c === "\\") continue
    if (c === "+") out.push({ path, kind: "add", n: nn++, text: raw.slice(1) })
    else if (c === "-") out.push({ path, kind: "del", n: o++, text: raw.slice(1) })
    else if (raw === "") continue
    else if (c === " ") {
      out.push({ path, kind: "ctx", n: nn, text: raw.slice(1) })
      o++
      nn++
    } else inHunk = false
  }
  return out
}

/** Where a comment points: `path:12`, `path:12-14`, with "(removed)" when every line is a removal. */
export function reviewLocation(c: { path: string; lines: { kind: string; n: number }[] }): string {
  const ns = c.lines.map((l) => l.n).filter((n) => n > 0)
  const lo = ns.length ? Math.min(...ns) : 0
  const hi = ns.length ? Math.max(...ns) : 0
  const at = !lo ? c.path : lo === hi ? `${c.path}:${lo}` : `${c.path}:${lo}-${hi}`
  return c.lines.length && c.lines.every((l) => l.kind === "del") ? `${at} (removed)` : at
}

/**
 * The review as one message for the worker: per comment its file:line (or range), the quoted
 * line(s) with their diff sign, and the comment; then the overall note. Long lines are cut at
 * 160 columns and long ranges show their first and last lines.
 */
export function formatReviewBlock(comments: { path: string; lines: { kind: string; n: number; text: string }[]; text: string }[], note?: string): string {
  const MAX = 160
  const cut = (s: string) => {
    const t = s.replace(/\t/g, "  ").replace(/\s+$/, "")
    return t.length > MAX ? `${t.slice(0, MAX - 1)}…` : t
  }
  const where = (c: { path: string; lines: { kind: string; n: number }[] }) => {
    const ns = c.lines.map((l) => l.n).filter((n) => n > 0)
    const lo = ns.length ? Math.min(...ns) : 0
    const hi = ns.length ? Math.max(...ns) : 0
    const at = !lo ? c.path : lo === hi ? `${c.path}:${lo}` : `${c.path}:${lo}-${hi}`
    return c.lines.length && c.lines.every((l) => l.kind === "del") ? `${at} (removed)` : at
  }
  const quote = (lines: { kind: string; text: string }[]) => {
    const q = (l: { kind: string; text: string }) => `  > ${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "} ${cut(l.text)}`.replace(/\s+$/, "")
    if (lines.length <= 8) return lines.map(q)
    return [...lines.slice(0, 4).map(q), `  > … ${lines.length - 6} more lines`, ...lines.slice(-2).map(q)]
  }
  const list = comments.filter((c) => c.text.trim())
  const n = list.length
  const out = [`Review of your changes (${n} comment${n === 1 ? "" : "s"}) — address each one, then reply with what you changed:`]
  // in file order, then by line, so the worker can walk the files once
  const sorted = list
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (a.c.path === b.c.path ? (a.c.lines[0]?.n ?? 0) - (b.c.lines[0]?.n ?? 0) || a.i - b.i : a.c.path < b.c.path ? -1 : 1))
  for (const { c } of sorted) {
    out.push("", where(c), ...quote(c.lines))
    for (const l of c.text.trim().split("\n")) out.push(`  ${l}`.replace(/\s+$/, ""))
  }
  const overall = (note ?? "").trim()
  if (overall) out.push("", `Overall: ${overall}`)
  return out.join("\n")
}

/**
 * Whether the worker's new diff changed the commented lines: a quoted line that is no longer in
 * the file's diff with the same text (added/context lines as added or context, removals as
 * removals) counts as changed. Line numbers are ignored, so edits elsewhere that only shift the
 * lines don't count.
 */
export function reviewAddressed(c: { path: string; lines: { kind: string; text: string }[] }, now: { path: string; kind: string; text: string }[]): boolean {
  const file = now.filter((l) => l.path === c.path)
  if (!file.length) return true
  return c.lines.some((q) => !file.some((l) => l.text === q.text && (q.kind === "del" ? l.kind === "del" : l.kind !== "del")))
}

/**
 * A tap on line `tapped` (an index into `lines`): with nothing selected, or on a line of another
 * file, it selects that line; with a selection in the same file it extends it to the tapped line;
 * tapping the only selected line clears the selection.
 */
export function reviewSelect(lines: { path: string }[], sel: { a: number; b: number } | null, tapped: number): { a: number; b: number } | null {
  const at = lines[tapped]
  if (!at) return sel
  if (sel && sel.a === tapped && sel.b === tapped) return null
  if (!sel || lines[sel.a]?.path !== at.path) return { a: tapped, b: tapped }
  return { a: Math.min(sel.a, tapped), b: Math.max(sel.a, tapped) }
}

/** A short fingerprint of a patch (to tell whether the diff changed since comments were sent). */
export function reviewHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return `${s.length.toString(36)}.${(h >>> 0).toString(36)}`
}
