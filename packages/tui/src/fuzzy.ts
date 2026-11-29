/**
 * Fuzzy matching for completion popups: the query's characters must appear in order
 * (case-insensitive). Matches at word starts, consecutive runs and prefixes score higher.
 * `/mrg` finds `/merge`, `@src/ap` finds `src/app.tsx`.
 */

export interface FuzzyMatch {
  score: number
  /** Indexes into the candidate of the matched characters (for bolding them). */
  positions: number[]
}

const SEPARATORS = new Set(["/", "\\", ".", "-", "_", " ", ":", "@"])

function isWordStart(s: string, i: number): boolean {
  if (i === 0) return true
  const prev = s[i - 1]!
  if (SEPARATORS.has(prev)) return true
  const c = s[i]!
  // camelCase boundary
  return prev === prev.toLowerCase() && c !== c.toLowerCase()
}

/**
 * Score `candidate` against `query`, or undefined when it doesn't match. Greedy per character
 * but prefers a later word-start position over an earlier mid-word one when both are available.
 */
export function fuzzyMatch(query: string, candidate: string): FuzzyMatch | undefined {
  if (!query) return { score: 0, positions: [] }
  const q = query.toLowerCase()
  const c = candidate.toLowerCase()
  if (q.length > c.length) return undefined
  const positions: number[] = []
  let from = 0
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]!
    let at = c.indexOf(ch, from)
    if (at < 0) return undefined
    // continuing a run beats jumping; otherwise prefer a word start before the next query char is needed
    const prev = positions.at(-1)
    if (prev === undefined || at !== prev + 1) {
      for (let j = at; j < c.length; j++) {
        if (c[j] !== ch) continue
        if (isWordStart(candidate, j)) {
          // only take the later word start if the rest of the query still fits after it
          if (j === at || subsequence(q, qi + 1, c, j + 1)) at = j
          break
        }
      }
    }
    positions.push(at)
    from = at + 1
  }
  let score = 0
  for (let k = 0; k < positions.length; k++) {
    const p = positions[k]!
    score += 1
    if (k > 0 && p === positions[k - 1]! + 1) score += 5
    if (isWordStart(candidate, p)) score += 8
    if (k === 0) score -= Math.min(p, 10) * 0.5
  }
  if (c.startsWith(q)) score += 20
  if (c === q) score += 30
  // shorter candidates win ties; a basename match beats a deep path
  score -= candidate.length * 0.05
  return { score, positions }
}

function subsequence(q: string, qi: number, c: string, from: number): boolean {
  let at = from
  for (let i = qi; i < q.length; i++) {
    at = c.indexOf(q[i]!, at)
    if (at < 0) return false
    at++
  }
  return true
}

/** Items matching `query`, best first (ties keep their input order). */
export function fuzzyFilter<T>(items: T[], query: string, key: (t: T) => string): { item: T; match: FuzzyMatch }[] {
  const out: { item: T; match: FuzzyMatch; i: number }[] = []
  items.forEach((item, i) => {
    const match = fuzzyMatch(query, key(item))
    if (match) out.push({ item, match, i })
  })
  if (query) out.sort((a, b) => b.match.score - a.match.score || a.i - b.i)
  return out.map(({ item, match }) => ({ item, match }))
}

/** Split `text` into runs for display: `[{text, hit}]`, hit = a matched character. */
export function highlightRuns(text: string, positions: number[], offset = 0): { text: string; hit: boolean }[] {
  const hits = new Set(positions.map((p) => p + offset))
  const out: { text: string; hit: boolean }[] = []
  for (let i = 0; i < text.length; i++) {
    const hit = hits.has(i)
    const last = out.at(-1)
    if (last && last.hit === hit) last.text += text[i]
    else out.push({ text: text[i]!, hit })
  }
  return out
}
