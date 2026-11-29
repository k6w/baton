/**
 * Word-level highlighting for a diff: a removed line and the added line that replaced it are
 * compared token by token (words, runs of whitespace, single punctuation), so the changed words
 * can be drawn on a stronger background than the rest of the line. Pure functions.
 */

export interface WordSpan {
  text: string
  changed: boolean
}

const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu

export function tokenize(s: string): string[] {
  return s.match(TOKEN) ?? []
}

/** Beyond this many tokens on either side the lines are treated as fully rewritten (the DP is O(n·m)). */
const MAX_TOKENS = 400

/**
 * Spans for the old (`del`) and new (`add`) side of a changed line. When the two lines share
 * almost nothing, everything is marked changed on both sides (no confetti highlighting).
 */
export function wordDiff(oldText: string, newText: string): { del: WordSpan[]; add: WordSpan[] } {
  const a = tokenize(oldText)
  const b = tokenize(newText)
  const all = (t: string[]): WordSpan[] => (t.length ? [{ text: t.join(""), changed: true }] : [])
  if (!a.length || !b.length || a.length > MAX_TOKENS || b.length > MAX_TOKENS) return { del: all(a), add: all(b) }
  // LCS table over tokens
  const n = a.length
  const m = b.length
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i] as Uint16Array
    const next = dp[i + 1] as Uint16Array
    for (let j = m - 1; j >= 0; j--) row[j] = a[i] === b[j] ? (next[j + 1] as number) + 1 : Math.max(next[j] as number, row[j + 1] as number)
  }
  const keepA = new Array<boolean>(n).fill(false)
  const keepB = new Array<boolean>(m).fill(false)
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      keepA[i++] = true
      keepB[j++] = true
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) i++
    else j++
  }
  // only whitespace in common: not a meaningful pairing
  const common = a.filter((t, k) => keepA[k] && /\S/.test(t)).join("").length
  const longest = Math.max(oldText.replace(/\s/g, "").length, newText.replace(/\s/g, "").length)
  if (longest > 0 && common / longest < 0.25) return { del: all(a), add: all(b) }
  return { del: spans(a, keepA), add: spans(b, keepB) }
}

function spans(tokens: string[], keep: boolean[]): WordSpan[] {
  const out: WordSpan[] = []
  tokens.forEach((t, k) => {
    // whitespace between two changed tokens joins the change (one highlight, not two)
    const changed = !keep[k] || (/^\s+$/.test(t) && !keep[k - 1] && k > 0 && !keep[k + 1] && k < tokens.length - 1)
    const last = out[out.length - 1]
    if (last && last.changed === changed) last.text += t
    else out.push({ text: t, changed })
  })
  return out
}

/**
 * Pair removed and added lines for word highlighting: inside each run of `del` lines directly
 * followed by a run of `add` lines, the i-th removed line pairs with the i-th added line.
 * Returns, per index, the index of its partner (or -1).
 */
export function pairChangedLines(kinds: ("add" | "del" | "ctx")[]): number[] {
  const partner = new Array<number>(kinds.length).fill(-1)
  let k = 0
  while (k < kinds.length) {
    if (kinds[k] !== "del") {
      k++
      continue
    }
    const delStart = k
    while (kinds[k] === "del") k++
    const addStart = k
    while (kinds[k] === "add") k++
    const pairs = Math.min(addStart - delStart, k - addStart)
    for (let p = 0; p < pairs; p++) {
      partner[delStart + p] = addStart + p
      partner[addStart + p] = delStart + p
    }
  }
  return partner
}

/** Blend two `#rrggbb` colours (`t` = share of `b`); undefined when either isn't a hex colour. */
export function mixHex(a: string | undefined, b: string | undefined, t: number): string | undefined {
  const parse = (c: string | undefined) => (c && /^#[0-9a-f]{6}$/i.test(c) ? [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16)) : undefined)
  const x = parse(a)
  const y = parse(b)
  if (!x || !y) return undefined
  return `#${x
    .map((v, i) =>
      Math.round(v + ((y[i] as number) - v) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`
}
