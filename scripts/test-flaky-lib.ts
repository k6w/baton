/** Pure helpers for scripts/test-flaky.ts: parse a test run's output, classify failures, render reports. */

export interface Failure {
  /** test file as printed by the runner (may be relative to the cwd); undefined if the runner did not say */
  file?: string
  name: string
}

export type Verdict = "FLAKY" | "FAILING"

export interface Classified extends Failure {
  verdict: Verdict
}

const FILE_HEADER = /^(.+?\.(?:test|spec)\.[cm]?[jt]sx?|.+?_test\.(?:py|go)|test_.+?\.py):\s*$/
const BUN_FAIL = /^\(fail\)\s+(.+?)(?:\s+\[[\d.]+m?s\])?\s*$/
const TAP_FAIL = /^\s*not ok\s+\d+\s*(?:-\s*)?(.+?)(?:\s+#.*)?$/
const ESC = String.fromCharCode(27)
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, "g")

/** Failed tests in a run's output. Understands bun's `(fail) name [ms]` lines and TAP `not ok N - name`. */
export function parseFailures(output: string): Failure[] {
  const out: Failure[] = []
  const seen = new Set<string>()
  const names = new Map<string, string>()
  let file: string | undefined
  let recap = false
  for (const raw of output.replace(ANSI, "").split(/\r?\n/)) {
    // on GitHub Actions bun wraps each file in `::group::<file>:` … `::endgroup::`
    const line = raw.trimEnd().replace(/^::(?:end)?group::/, "")
    // bun's recap at the end of a run repeats every failure after the last file's header: those belong
    // to files already seen, so never credit them to whichever file happened to come last
    if (/^\d+ tests? failed:?$/.test(line.trim())) {
      recap = true
      file = undefined
      continue
    }
    const header = FILE_HEADER.exec(line)
    if (header) {
      file = header[1]
      recap = false
      continue
    }
    const name = BUN_FAIL.exec(line)?.[1] ?? TAP_FAIL.exec(line)?.[1]
    if (!name) continue
    // a name already recorded under another file is a recap repeat printed after a later file's header
    const first = names.get(name)
    if (first !== undefined && (recap || first !== (file ?? ""))) continue
    const key = `${file ?? ""}\0${name}`
    if (seen.has(key)) continue
    seen.add(key)
    names.set(name, file ?? "")
    out.push(file ? { file, name } : { name })
  }
  return out
}

/** Distinct files of the failures, in first-seen order. */
export function failingFiles(failures: Failure[]): string[] {
  return [...new Set(failures.flatMap((f) => (f.file ? [f.file] : [])))]
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "")
const sameFile = (a: string, b: string) => {
  const x = norm(a)
  const y = norm(b)
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`)
}

/**
 * A failure is FLAKY when its file was rerun alone and the test passed there, FAILING when it failed again
 * (or was never rerun). `rerunFailures` is what failed in the isolated reruns. The file "" in `rerunFiles`
 * stands for a rerun of the whole command, which judges failures that have no file.
 */
export function classify(initial: Failure[], rerunFailures: Failure[], rerunFiles: string[]): Classified[] {
  const again = new Set(rerunFailures.map((f) => f.name))
  return initial.map((f) => {
    const rerun = f.file ? rerunFiles.some((r) => r !== "" && sameFile(r, f.file as string)) : rerunFiles.includes("")
    const verdict: Verdict = rerun && !again.has(f.name) ? "FLAKY" : "FAILING"
    return { ...f, verdict }
  })
}

export interface HistoryEntry {
  file?: string
  name: string
  count: number
  firstSeen: string
  lastSeen: string
}
export interface History {
  runs: number
  tests: Record<string, HistoryEntry>
}

export const emptyHistory = (): History => ({ runs: 0, tests: {} })

export const historyKey = (f: Failure) => `${f.file ? norm(f.file) : ""}::${f.name}`

/** Record one run: bumps the counter of every FLAKY test. Returns a new history. */
export function recordRun(history: History, results: Classified[], now = new Date().toISOString()): History {
  const tests = { ...history.tests }
  for (const r of results) {
    if (r.verdict !== "FLAKY") continue
    const k = historyKey(r)
    const prev = tests[k]
    tests[k] = prev
      ? { ...prev, count: prev.count + 1, lastSeen: now }
      : { ...(r.file ? { file: r.file } : {}), name: r.name, count: 1, firstSeen: now, lastSeen: now }
  }
  return { runs: history.runs + 1, tests }
}

/** Tests that were flaky in at least `min` runs, most frequent first. */
export function frequentlyFlaky(history: History, min = 2): HistoryEntry[] {
  return Object.values(history.tests)
    .filter((t) => t.count >= min)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

export function parseHistory(text: string): History {
  try {
    const h = JSON.parse(text) as Partial<History>
    if (h && typeof h.runs === "number" && h.tests && typeof h.tests === "object") return h as History
  } catch {}
  return emptyHistory()
}

const where = (f: Failure) => (f.file ? `${f.file} > ` : "")

export function renderSummary(results: Classified[], frequent: HistoryEntry[]): string {
  const flaky = results.filter((r) => r.verdict === "FLAKY")
  const failing = results.filter((r) => r.verdict === "FAILING")
  const lines = ["", "== test summary =="]
  if (results.length === 0) lines.push("no failures")
  for (const r of failing) lines.push(`FAILING  ${where(r)}${r.name}  (fails alone too)`)
  for (const r of flaky) lines.push(`FLAKY    ${where(r)}${r.name}  (passed alone)`)
  if (results.length) lines.push(`${failing.length} failing, ${flaky.length} flaky`)
  if (frequent.length) {
    lines.push("", "frequently flaky (history):")
    for (const t of frequent) lines.push(`  ${String(t.count).padStart(3)}x  ${where(t)}${t.name}  (last ${t.lastSeen.slice(0, 10)})`)
  }
  return lines.join("\n")
}

export function renderMarkdown(results: Classified[], frequent: HistoryEntry[]): string {
  const flaky = results.filter((r) => r.verdict === "FLAKY")
  const failing = results.filter((r) => r.verdict === "FAILING")
  const esc = (s: string) => s.replace(/\|/g, "\\|")
  const lines = ["### Test results", ""]
  if (results.length === 0) lines.push("No failures.")
  else {
    lines.push(
      `${failing.length} failing, ${flaky.length} flaky (failed in the full run, passed when rerun alone).`,
      "",
      "| Verdict | File | Test |",
      "|---|---|---|",
    )
    for (const r of [...failing, ...flaky]) lines.push(`| ${r.verdict} | ${esc(r.file ?? "")} | ${esc(r.name)} |`)
  }
  if (frequent.length) {
    lines.push("", "Frequently flaky:", "")
    for (const t of frequent) lines.push(`- ${t.count}x ${esc(t.name)}`)
  }
  return `${lines.join("\n")}\n`
}
