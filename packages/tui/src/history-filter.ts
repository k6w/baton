/** History search: match runs against a typed query (task text, run name, agent names, adapters, date). Pure. */

export interface SearchableRun {
  runId: string
  startedAt: number
  title: string
  name?: string
  pinned?: boolean
  adapters: string[]
  agentNames?: string[]
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]

/** Every date spelling a query might use: 2026-11-28, 28/11/2026, 11/28, nov, november, the weekday. */
export function dateTerms(ts: number): string[] {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = d.getMonth() + 1
  const day = d.getDate()
  const p2 = (n: number) => String(n).padStart(2, "0")
  const month = MONTHS[m - 1] as string
  const weekday = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][d.getDay()] as string
  return [
    `${y}-${p2(m)}-${p2(day)}`,
    `${day}/${m}/${y}`,
    `${m}/${day}/${y}`,
    `${p2(day)}.${p2(m)}.${y}`,
    month,
    `${month} ${day}`,
    `${day} ${month}`,
    weekday,
    d.toLocaleDateString().toLowerCase(),
  ]
}

/** The text a run is searched in, lower-cased. */
export function haystack(r: SearchableRun): string {
  return [r.name ?? "", r.title, r.runId, ...(r.agentNames ?? []), ...r.adapters, ...dateTerms(r.startedAt)].join("\n").toLowerCase()
}

/**
 * Runs matching every whitespace-separated word of `query` (case-insensitive substrings; a word
 * may match any field). Pinned runs stay first; otherwise the given order is kept.
 */
export function filterRuns<T extends SearchableRun>(runs: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const hit = words.length ? runs.filter((r) => words.every((w) => haystack(r).includes(w))) : [...runs]
  return [...hit.filter((r) => r.pinned), ...hit.filter((r) => !r.pinned)]
}
