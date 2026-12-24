/**
 * Pure helpers the web page uses for the composer and the conversation: fuzzy matching for
 * completions, a small syntax highlighter for code blocks, and collapsed pastes.
 *
 * Each function is embedded in the page with toString() (like the Markdown renderer), so each
 * must be self-contained: no imports, no module-level constants, nothing from outside itself.
 * They are also imported here on the daemon (the files API ranks with fuzzyMatch) and in tests.
 */

export interface FuzzyHit {
  score: number
  /** Indexes into the candidate of the matched characters (for bolding them). */
  positions: number[]
}

/**
 * Score `candidate` against `query`, or null when it doesn't match. The query's characters must
 * appear in order (case-insensitive); word starts, runs, prefixes and short candidates score
 * higher. `/mrg` finds `/merge`, `src/ap` finds `src/app.tsx`.
 */
export function fuzzyMatch(query: string, candidate: string): FuzzyHit | null {
  if (!query) return { score: 0, positions: [] }
  const q = query.toLowerCase()
  const c = candidate.toLowerCase()
  if (q.length > c.length) return null
  const sep = "/\\.-_ :@"
  const wordStart = (i: number) => {
    if (i === 0) return true
    const p = candidate[i - 1] as string
    if (sep.indexOf(p) >= 0) return true
    const ch = candidate[i] as string
    return p === p.toLowerCase() && ch !== ch.toLowerCase()
  }
  const fits = (qi: number, from: number) => {
    let at = from
    for (let i = qi; i < q.length; i++) {
      at = c.indexOf(q[i] as string, at)
      if (at < 0) return false
      at++
    }
    return true
  }
  const positions: number[] = []
  let from = 0
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi] as string
    let at = c.indexOf(ch, from)
    if (at < 0) return null
    const prev = positions.length ? (positions[positions.length - 1] as number) : -2
    // continuing a run beats jumping; otherwise prefer a later word start if the rest still fits
    if (at !== prev + 1) {
      for (let j = at; j < c.length; j++) {
        if (c[j] !== ch || !wordStart(j)) continue
        if (j === at || fits(qi + 1, j + 1)) at = j
        break
      }
    }
    positions.push(at)
    from = at + 1
  }
  let score = 0
  for (let k = 0; k < positions.length; k++) {
    const p = positions[k] as number
    score += 1
    if (k > 0 && p === (positions[k - 1] as number) + 1) score += 5
    if (wordStart(p)) score += 8
    if (k === 0) score -= Math.min(p, 10) * 0.5
  }
  if (c.indexOf(q) === 0) score += 20
  if (c === q) score += 30
  // a basename match beats a deep path; shorter candidates win ties
  const slash = c.lastIndexOf("/")
  if (slash >= 0 && (positions[0] as number) > slash) score += 6
  score -= candidate.length * 0.05
  return { score, positions }
}

/**
 * Code as highlighted HTML (escaped; tokens in <span class="hl-…">): comments (c), strings (s),
 * numbers (n), keywords (k), literals (l), function names (f), properties and attributes (p),
 * variables (v); diffs by line (da / dd / dh / dm). Languages: ts/js, json, py, sh, go, rust,
 * css, html, diff. Anything else comes back escaped and unhighlighted.
 */
export function highlight(code: string, lang: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] as string)
  const span = (cls: string, s: string) => `<span class="hl-${cls}">${esc(s)}</span>`
  const ALIAS: Record<string, string> = {
    ts: "js",
    tsx: "js",
    typescript: "js",
    js: "js",
    jsx: "js",
    mjs: "js",
    cjs: "js",
    javascript: "js",
    json: "json",
    jsonc: "json",
    json5: "json",
    py: "py",
    python: "py",
    sh: "sh",
    bash: "sh",
    shell: "sh",
    zsh: "sh",
    console: "sh",
    shellsession: "sh",
    go: "go",
    golang: "go",
    rs: "rust",
    rust: "rust",
    css: "css",
    scss: "css",
    less: "css",
    html: "html",
    htm: "html",
    xml: "html",
    svg: "html",
    vue: "html",
    diff: "diff",
    patch: "diff",
  }
  const kind = ALIAS[String(lang || "").toLowerCase()]
  if (!kind) return esc(code)
  if (kind === "diff")
    return code
      .split("\n")
      .map((line) => {
        if (/^(\+\+\+|---|diff |index )/.test(line)) return span("dm", line)
        if (line[0] === "+") return span("da", line)
        if (line[0] === "-") return span("dd", line)
        if (line.indexOf("@@") === 0) return span("dh", line)
        return esc(line)
      })
      .join("\n")
  const words = (s: string) => {
    const o: Record<string, 1> = {}
    for (const w of s.split(" ")) o[w] = 1
    return o
  }
  const DQ = '"(?:[^"\\\\\\n]|\\\\.)*"?'
  const SQ = "'(?:[^'\\\\\\n]|\\\\.)*'?"
  const NUM = "\\b(?:0[xXbBoO][\\da-fA-F_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)[a-zA-Z]*\\b"
  const WORD = "[A-Za-z_$][\\w$]*"
  const C_LINE = "\\/\\/[^\\n]*"
  const C_BLOCK = "\\/\\*[\\s\\S]*?(?:\\*\\/|$)"
  let rules: [string, string][] = []
  let kw: Record<string, 1> = {}
  let lit: Record<string, 1> = {}
  if (kind === "js") {
    rules = [
      ["c", C_LINE],
      ["c", C_BLOCK],
      ["s", DQ],
      ["s", SQ],
      ["s", "`(?:[^`\\\\]|\\\\[\\s\\S])*`?"],
      ["n", NUM],
      ["w", WORD],
    ]
    kw = words(
      "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield",
    )
    lit = words("true false null undefined NaN Infinity")
  } else if (kind === "json") {
    rules = [
      ["c", C_LINE],
      ["c", C_BLOCK],
      ["p", `${DQ}(?=\\s*:)`],
      ["s", DQ],
      ["n", "-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?"],
      ["w", WORD],
    ]
    lit = words("true false null")
  } else if (kind === "py") {
    rules = [
      ["c", "#[^\\n]*"],
      ["s", '"""[\\s\\S]*?(?:"""|$)'],
      ["s", "'''[\\s\\S]*?(?:'''|$)"],
      ["s", DQ],
      ["s", SQ],
      ["f", "@[\\w.]+"],
      ["n", NUM],
      ["w", WORD],
    ]
    kw = words(
      "and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield self",
    )
    lit = words("True False None")
  } else if (kind === "sh") {
    rules = [
      ["c", "(?:^|(?<=\\s))#[^\\n]*"],
      ["s", DQ],
      ["s", "'[^']*'?"],
      ["v", "\\$\\{[^}\\n]*\\}?|\\$[\\w@#?$!*-]"],
      ["p", "(?:^|(?<=\\s))--?[\\w-]+"],
      ["n", "\\b\\d+\\b"],
      ["w", "[A-Za-z_][\\w-]*"],
    ]
    kw = words("if then else elif fi for while until do done case esac in function return export local set unset source exit sudo")
    lit = words("true false")
  } else if (kind === "go") {
    rules = [
      ["c", C_LINE],
      ["c", C_BLOCK],
      ["s", DQ],
      ["s", "`[^`]*`?"],
      ["s", "'(?:[^'\\\\\\n]|\\\\.)+'"],
      ["n", NUM],
      ["w", WORD],
    ]
    kw = words(
      "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
    )
    lit = words("true false nil iota")
  } else if (kind === "rust") {
    rules = [
      ["c", C_LINE],
      ["c", C_BLOCK],
      ["s", DQ],
      ["s", "'(?:[^'\\\\\\n]|\\\\.)'"],
      ["f", "[a-z_]\\w*!"],
      ["n", NUM],
      ["w", WORD],
    ]
    kw = words(
      "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
    )
    lit = words("true false None Some Ok Err")
  } else if (kind === "css") {
    rules = [
      ["c", C_BLOCK],
      ["s", DQ],
      ["s", SQ],
      ["k", "@[\\w-]+"],
      ["n", "#[\\da-fA-F]{3,8}\\b"],
      ["p", "--?[\\w-]+(?=\\s*:)|\\b[a-z-]+(?=\\s*:[^:{]*[;}])"],
      ["n", "-?\\d*\\.?\\d+(?:%|[a-z]+)?"],
      ["l", "!important"],
    ]
  } else if (kind === "html") {
    rules = [
      ["c", "<!--[\\s\\S]*?(?:-->|$)"],
      ["k", "<\\/?[\\w-]+|\\/?>"],
      ["p", "[\\w:-]+(?==)"],
      ["s", DQ],
      ["s", SQ],
    ]
  }
  const re = new RegExp(rules.map((r) => `(${r[1]})`).join("|"), "gm")
  let out = ""
  let last = 0
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (!m[0]) {
      re.lastIndex++
      continue
    }
    out += esc(code.slice(last, m.index))
    let i = 1
    while (m[i] === undefined) i++
    const cls = (rules[i - 1] as [string, string])[0]
    const tok = m[0]
    if (cls === "w") {
      if (kw[tok]) out += span("k", tok)
      else if (lit[tok]) out += span("l", tok)
      else if (/^\s*\(/.test(code.slice(m.index + tok.length, m.index + tok.length + 2))) out += span("f", tok)
      else out += esc(tok)
    } else out += span(cls, tok)
    last = m.index + tok.length
  }
  return out + esc(code.slice(last))
}

/** A paste this big becomes a chip: more than 10 lines, or 800 characters over several lines. One line stays text unless it's huge. */
export function isLongPaste(text: string): boolean {
  const lines = text.replace(/\r?\n$/, "").split("\n").length
  return lines > 10 || text.length > (lines > 1 ? 800 : 4000)
}

/** The name of a long paste's chip: `Pasted text #1 · 214 lines`. */
export function pasteLabel(n: number, text: string): string {
  const lines = text.replace(/\r?\n$/, "").split("\n").length
  return `Pasted text #${n} · ${lines} ${lines === 1 ? "line" : "lines"}`
}

/** The message as it's sent: what you typed, then every paste beside it, whole. */
export function withPastes(text: string, pastes: { text: string }[]): string {
  const all = pastes.map((p) => p.text).join("\n\n")
  if (!all) return text
  // a paste on its own is never a command or an agent's name
  if (!text) return /^\s*[/@]/.test(all) ? `Pasted text:\n\n${all}` : all
  return `${text}${/^(\/.*|@\S+)$/.test(text) ? " " : "\n\n"}${all}`
}

/**
 * Which tab of the phone's tab bar is lit for a route: an agent's page and the live view sit under Agents, a
 * diff review under Changes, and Activity, the Plan and the usage (and the open run sheet) under Run, which holds them.
 */
export function tabFor(route: string, menu: boolean): string {
  if (menu) return "run"
  if (route === "agent" || route === "live") return "agents"
  if (route === "diff") return "changes"
  if (route === "activity" || route === "plan" || route === "usage") return "run"
  return route
}

/**
 * What the spend meter shows. A resumed run's budget counts from the resume while its total is the whole run's, so
 * with a budget everything comes from the forecast's shares of it; `whole` is the run's total when that differs.
 */
export function spending(
  total: number,
  f?: { projectedUsd?: number; budgetUsd?: number; budgetUsed?: number; budgetProjected?: number },
): { spent: number; end: number; limit?: number; used?: number; whole?: number } {
  const limit = f?.budgetUsd
  if (!limit || f?.budgetUsed === undefined) return { spent: total, end: f?.projectedUsd ?? 0 }
  const spent = f.budgetUsed * limit
  const same = Math.abs(total - spent) < 0.01
  return { spent, end: (f.budgetProjected ?? 0) * limit, limit, used: f.budgetUsed, ...(same ? {} : { whole: total }) }
}
