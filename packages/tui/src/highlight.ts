/**
 * Syntax highlighting for code fences and diffs: code → one segment list per source line.
 *
 * A small built-in scanner covers the common languages (ts/js, json, python, shell, go, rust,
 * css, html, markdown, diff, …) synchronously, so rendering stays pure and testable. For
 * TypeScript/JavaScript, OpenTUI's tree-sitter worker can refine the result: call
 * `enableTreeSitter()` once; while a block's parse is pending the built-in scanner is used,
 * and `highlightVersion()` changes when better results arrive (views include it in their
 * cache keys). Only the grammars bundled with OpenTUI are used (nothing is downloaded).
 */
import type { ResolvedTheme } from "@batonsh/themes"
import type { Seg } from "./lines.ts"

export type TokenKind = "plain" | "keyword" | "string" | "comment" | "function" | "number" | "type" | "operator" | "punct" | "added" | "removed" | "meta"

export interface Token {
  start: number
  end: number
  kind: TokenKind
}

export type SyntaxColors = Record<TokenKind, string>

/** Theme colours per token kind (the theme's `syntax*` tokens). */
export function syntaxColors(t: ResolvedTheme): SyntaxColors {
  return {
    plain: t.text,
    keyword: t.syntaxKeyword,
    string: t.syntaxString,
    comment: t.syntaxComment,
    function: t.syntaxFunction,
    number: t.syntaxNumber,
    type: t.syntaxType,
    operator: t.syntaxOperator,
    punct: t.textMuted,
    added: t.diffAdded,
    removed: t.diffRemoved,
    meta: t.info,
  }
}

// ───────────────────────────── languages ─────────────────────────────

const ALIASES: Record<string, string> = {
  ts: "ts",
  typescript: "ts",
  tsx: "ts",
  mts: "ts",
  cts: "ts",
  js: "js",
  javascript: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  node: "js",
  json: "json",
  jsonc: "json",
  json5: "json",
  py: "py",
  python: "py",
  python3: "py",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  shell: "sh",
  console: "sh",
  shellsession: "sh",
  ps1: "sh",
  powershell: "sh",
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
  md: "md",
  markdown: "md",
  diff: "diff",
  patch: "diff",
  toml: "toml",
  ini: "toml",
  yaml: "yaml",
  yml: "yaml",
  c: "c",
  h: "c",
  cpp: "c",
  "c++": "c",
  cc: "c",
  hpp: "c",
  java: "c",
  kt: "c",
  kotlin: "c",
  cs: "c",
  csharp: "c",
  swift: "c",
  zig: "c",
  sql: "sql",
  rb: "py",
  ruby: "py",
  lua: "sql",
}

/** Canonical language for a fence tag (`typescript`, `tsx` → `ts`), or undefined when unknown. */
export function normalizeLang(lang: string | undefined): string | undefined {
  if (!lang) return undefined
  return ALIASES[
    lang
      .toLowerCase()
      .replace(/^\{?\.?/, "")
      .replace(/\}$/, "")
  ]
}

/** Language from a file path's extension (diffs). */
export function langFromPath(path: string): string | undefined {
  const base = path.split(/[\\/]/).pop() ?? ""
  if (/^(Dockerfile|Makefile)$/i.test(base)) return "sh"
  const m = /\.([\w+-]+)$/.exec(base)
  return m ? normalizeLang(m[1]) : undefined
}

interface Spec {
  line?: string[]
  block?: [string, string][]
  /** Quote delimiters, longest first; `multi` ones may span lines. */
  quotes: string[]
  multi?: string[]
  keywords: Set<string>
  types?: Set<string>
  constants?: Set<string>
  /** Capitalised identifiers are types. */
  capsTypes?: boolean
  /** `$var` / `${var}` are variables (shell). */
  dollarVars?: boolean
  /** `name!` is a macro call (rust). */
  macros?: boolean
  /** `@decorator`. */
  decorators?: boolean
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean))

const JS_KW =
  "break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield async await as get set"
const SPECS: Record<string, Spec> = {
  js: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ["`", '"', "'"],
    multi: ["`"],
    keywords: words(JS_KW),
    constants: words("true false null undefined NaN Infinity"),
    capsTypes: true,
    decorators: true,
  },
  ts: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ["`", '"', "'"],
    multi: ["`"],
    keywords: words(
      `${JS_KW} interface type enum implements private protected public readonly declare namespace abstract keyof satisfies infer is asserts override`,
    ),
    types: words("string number boolean any unknown never void object bigint symbol"),
    constants: words("true false null undefined NaN Infinity"),
    capsTypes: true,
    decorators: true,
  },
  py: {
    line: ["#"],
    quotes: ['"""', "'''", '"', "'"],
    multi: ['"""', "'''"],
    keywords: words(
      "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case end begin module require then unless until do",
    ),
    types: words("int float str bool list dict set tuple bytes object type"),
    constants: words("True False None nil true false self"),
    capsTypes: true,
    decorators: true,
  },
  sh: {
    line: ["#"],
    quotes: ['"', "'"],
    multi: ['"', "'"],
    keywords: words(
      "if then else elif fi for while until do done case esac function in return export local readonly declare unset shift exit source alias set trap break continue select time",
    ),
    types: words("echo cd ls cat grep sed awk git bun npm npx pnpm yarn node rm cp mv mkdir curl make docker sudo printf test"),
    constants: words("true false"),
    dollarVars: true,
  },
  go: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ["`", '"', "'"],
    multi: ["`"],
    keywords: words(
      "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
    ),
    types: words("int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 byte rune string bool error any"),
    constants: words("true false nil iota"),
    capsTypes: false,
  },
  rust: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"'],
    keywords: words(
      "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
    ),
    types: words("i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box"),
    constants: words("true false None Some Ok Err"),
    capsTypes: true,
    macros: true,
  },
  c: {
    line: ["//"],
    block: [["/*", "*/"]],
    quotes: ['"', "'"],
    keywords: words(
      "auto break case catch class const constexpr continue default delete do else enum extern final for fun goto if import inline namespace new operator override package private protected public return sizeof static struct switch template this throw try typedef union using val var virtual void volatile while when fn pub comptime defer",
    ),
    types: words("int char float double long short signed unsigned bool size_t string String auto void"),
    constants: words("true false null nullptr NULL"),
    capsTypes: true,
    decorators: true,
  },
  sql: {
    line: ["--"],
    block: [["/*", "*/"]],
    quotes: ["'", '"'],
    keywords: words(
      "select from where insert into values update set delete create table drop alter add index join left right inner outer on group by order having limit offset as and or not null is in like distinct union all primary key foreign references default local function end then else elseif if for while do return",
    ),
    types: words("int integer text varchar boolean real date timestamp serial"),
    constants: words("true false nil"),
  },
  toml: {
    line: ["#", ";"],
    quotes: ['"""', '"', "'"],
    multi: ['"""'],
    keywords: new Set(),
    constants: words("true false"),
  },
  yaml: {
    line: ["#"],
    quotes: ['"', "'"],
    keywords: new Set(),
    constants: words("true false null yes no on off"),
  },
}

// ───────────────────────────── scanners ─────────────────────────────

const ID_START = /[A-Za-z_$\p{L}]/u
const ID = /[\w$\p{L}]/u
const NUM = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z%]*/
const OPS = "+-*/%=<>!&|^~?:"
const PUNCT = "()[]{},;."

function scanGeneric(code: string, spec: Spec, lang: string): Token[] {
  const out: Token[] = []
  const push = (start: number, end: number, kind: TokenKind) => {
    if (end <= start) return
    const last = out[out.length - 1]
    if (last && last.kind === kind && last.end === start) last.end = end
    else out.push({ start, end, kind })
  }
  const n = code.length
  let i = 0
  // `key =` / `key:` at the start of a line is a key in config languages
  const keyed = lang === "toml" || lang === "yaml"
  let lineStart = true
  while (i < n) {
    const ch = code[i] as string
    if (ch === "\n") {
      push(i, i + 1, "plain")
      i++
      lineStart = true
      continue
    }
    if (lineStart && keyed) {
      const rest = code.slice(i, code.indexOf("\n", i) < 0 ? n : code.indexOf("\n", i))
      const sec = /^\s*\[[^\]]*\]/.exec(rest)
      if (sec && lang === "toml") {
        push(i, i + sec[0].length, "type")
        i += sec[0].length
        lineStart = false
        continue
      }
      const key = /^(\s*-?\s*)([\w.\-"' ]+?)(\s*[=:])(?=\s|$)/.exec(rest)
      if (key) {
        push(i, i + (key[1]?.length ?? 0), "plain")
        const ks = i + (key[1]?.length ?? 0)
        push(ks, ks + (key[2]?.length ?? 0), "function")
        push(ks + (key[2]?.length ?? 0), i + key[0].length, "operator")
        i += key[0].length
        lineStart = false
        continue
      }
    }
    lineStart = false
    // comments
    const lc = spec.line?.find((p) => code.startsWith(p, i) && (p !== "#" || lang !== "sh" || i === 0 || /\s/.test(code[i - 1] as string)))
    if (lc) {
      const e = code.indexOf("\n", i)
      const end = e < 0 ? n : e
      push(i, end, "comment")
      i = end
      continue
    }
    const bc = spec.block?.find(([s]) => code.startsWith(s, i))
    if (bc) {
      const e = code.indexOf(bc[1], i + bc[0].length)
      const end = e < 0 ? n : e + bc[1].length
      push(i, end, "comment")
      i = end
      continue
    }
    // strings
    const q = spec.quotes.find((p) => code.startsWith(p, i))
    if (q) {
      const multi = spec.multi?.includes(q) ?? false
      let j = i + q.length
      while (j < n) {
        const c = code[j] as string
        if (c === "\\" && !(lang === "sh" && q === "'")) {
          j += 2
          continue
        }
        if (code.startsWith(q, j)) {
          j += q.length
          break
        }
        if (c === "\n" && !multi) break
        j++
      }
      const end = Math.min(j, n)
      // JSON-ish keys: "name": …
      const isKey = lang === "json" && /^\s*:/.test(code.slice(end, end + 8))
      push(i, end, isKey ? "function" : "string")
      i = end
      continue
    }
    if (spec.dollarVars && ch === "$") {
      const m = /^\$(?:\{[^}\n]*\}|\w+|[@#?$!*-])/.exec(code.slice(i, i + 64))
      if (m) {
        push(i, i + m[0].length, "type")
        i += m[0].length
        continue
      }
    }
    if (spec.decorators && ch === "@" && ID_START.test(code[i + 1] ?? "")) {
      let j = i + 1
      while (j < n && (ID.test(code[j] as string) || code[j] === ".")) j++
      push(i, j, "function")
      i = j
      continue
    }
    // numbers (not inside identifiers)
    if (/\d/.test(ch) || (ch === "." && /\d/.test(code[i + 1] ?? ""))) {
      const prev = code[i - 1] ?? ""
      if (!ID.test(prev)) {
        const m = NUM.exec(code.slice(i, i + 64))
        const len = m?.[0].length ?? 1
        push(i, i + len, "number")
        i += len
        continue
      }
    }
    if (ID_START.test(ch)) {
      let j = i + 1
      while (j < n && ID.test(code[j] as string)) j++
      // shell words may contain dashes (git-log, my-script)
      if (lang === "sh") while (j < n && /[\w-]/.test(code[j] as string)) j++
      const word = code.slice(i, j)
      let k = j
      while (k < n && (code[k] === " " || code[k] === "\t")) k++
      let kind: TokenKind = "plain"
      if (spec.keywords.has(word)) kind = "keyword"
      else if (spec.constants?.has(word)) kind = "number"
      else if (spec.types?.has(word)) kind = lang === "sh" ? "function" : "type"
      else if (spec.macros && code[j] === "!") {
        kind = "function"
        j++
      } else if (code[k] === "(") kind = "function"
      else if (spec.capsTypes && /^[A-Z][a-z0-9]/.test(word)) kind = "type"
      push(i, j, kind)
      i = j
      continue
    }
    if (lang === "sh" && ch === "-" && /\s/.test(code[i - 1] ?? " ")) {
      const m = /^--?[\w-]+/.exec(code.slice(i, i + 64))
      if (m) {
        push(i, i + m[0].length, "operator")
        i += m[0].length
        continue
      }
    }
    if (OPS.includes(ch)) {
      push(i, i + 1, "operator")
      i++
      continue
    }
    if (PUNCT.includes(ch)) {
      push(i, i + 1, "punct")
      i++
      continue
    }
    push(i, i + 1, "plain")
    i++
  }
  return out
}

function scanJson(code: string): Token[] {
  return scanGeneric(code, { quotes: ['"'], keywords: new Set(), constants: words("true false null") }, "json")
}

function scanHtml(code: string): Token[] {
  const out: Token[] = []
  const push = (start: number, end: number, kind: TokenKind) => {
    if (end > start) out.push({ start, end, kind })
  }
  const re = /<!--[\s\S]*?(?:-->|$)|<\/?[A-Za-z][\w:.-]*|\/?>|[\w:-]+(?==)|"[^"]*"|'[^']*'|&\w+;/g
  let last = 0
  let inTag = false
  for (const m of code.matchAll(re)) {
    const i = m.index ?? 0
    const s = m[0]
    // attributes and quoted values only mean something inside a tag
    if (!inTag && (s.startsWith('"') || s.startsWith("'") || /^[\w:-]+$/.test(s))) continue
    push(last, i, "plain")
    if (s.startsWith("<!--")) push(i, i + s.length, "comment")
    else if (s.startsWith("<")) {
      push(i, i + (s[1] === "/" ? 2 : 1), "punct")
      push(i + (s[1] === "/" ? 2 : 1), i + s.length, "keyword")
      inTag = true
    } else if (s.endsWith(">")) {
      push(i, i + s.length, "punct")
      inTag = false
    } else if (s.startsWith('"') || s.startsWith("'")) push(i, i + s.length, "string")
    else if (s.startsWith("&")) push(i, i + s.length, "number")
    else push(i, i + s.length, "function")
    last = i + s.length
  }
  push(last, code.length, "plain")
  return out
}

function scanCss(code: string): Token[] {
  const out: Token[] = []
  const push = (start: number, end: number, kind: TokenKind) => {
    if (end > start) out.push({ start, end, kind })
  }
  const re =
    /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"[^"\n]*"?|'[^'\n]*'?|@[\w-]+|#[\da-fA-F]{3,8}\b|-?\d*\.?\d+(?:[a-z]+|%)?|[\w-]+(?=\s*:[^:])|[.#][\w-]+|[\w-]+(?=\()|!important|[{}();:,]/g
  let last = 0
  let depth = 0
  for (const m of code.matchAll(re)) {
    const i = m.index ?? 0
    const s = m[0]
    push(last, i, "plain")
    let kind: TokenKind = "plain"
    if (s.startsWith("/*") || s.startsWith("//")) kind = "comment"
    else if (s.startsWith('"') || s.startsWith("'")) kind = "string"
    else if (s.startsWith("@") || s === "!important") kind = "keyword"
    else if (/^#[\da-fA-F]{3,8}$/.test(s) && depth > 0) kind = "number"
    else if (/^-?\d*\.?\d/.test(s)) kind = "number"
    else if (/^[.#]/.test(s)) kind = "type"
    else if (s === "{") {
      depth++
      kind = "punct"
    } else if (s === "}") {
      depth = Math.max(0, depth - 1)
      kind = "punct"
    } else if (/^[();:,]$/.test(s)) kind = "punct"
    else if (code[i + s.length] === "(") kind = "function"
    else kind = depth > 0 ? "function" : "keyword"
    push(i, i + s.length, kind)
    last = i + s.length
  }
  push(last, code.length, "plain")
  return out
}

function scanLines(code: string, classify: (line: string) => Token[]): Token[] {
  const out: Token[] = []
  let off = 0
  for (const line of code.split("\n")) {
    // the text between the classified spans stays, as plain text
    let at = 0
    for (const t of classify(line)) {
      if (t.start > at) out.push({ start: at + off, end: t.start + off, kind: "plain" })
      out.push({ start: t.start + off, end: t.end + off, kind: t.kind })
      at = Math.max(at, t.end)
    }
    // …and so does the line break (it starts the next line of segments)
    const end = off + line.length < code.length ? line.length + 1 : line.length
    if (end > at) out.push({ start: at + off, end: end + off, kind: "plain" })
    off += line.length + 1
  }
  return out
}

function scanDiff(code: string): Token[] {
  return scanLines(code, (l) => {
    const kind: TokenKind = /^(\+\+\+|---)\s/.test(l)
      ? "keyword"
      : l.startsWith("+")
        ? "added"
        : l.startsWith("-")
          ? "removed"
          : l.startsWith("@@")
            ? "meta"
            : /^(diff|index) /.test(l)
              ? "comment"
              : "plain"
    return [{ start: 0, end: l.length, kind }]
  })
}

function scanMarkdown(code: string): Token[] {
  return scanLines(code, (l) => {
    if (/^\s{0,3}#{1,6}\s/.test(l)) return [{ start: 0, end: l.length, kind: "keyword" }]
    if (/^\s{0,3}>/.test(l)) return [{ start: 0, end: l.length, kind: "comment" }]
    const out: Token[] = []
    const bullet = /^(\s*)([-*+]|\d+[.)])\s/.exec(l)
    let from = 0
    if (bullet) {
      out.push({ start: bullet[1]?.length ?? 0, end: (bullet[1]?.length ?? 0) + (bullet[2]?.length ?? 0), kind: "operator" })
      from = bullet[0].length
    }
    for (const m of l.slice(from).matchAll(/`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/g)) {
      const s = from + (m.index ?? 0)
      out.push({ start: s, end: s + m[0].length, kind: m[0].startsWith("`") ? "string" : m[0].startsWith("[") ? "function" : "type" })
    }
    return out
  })
}

/** Tokens for `code` in a canonical language (see `normalizeLang`), or undefined when it isn't known. */
export function tokenize(code: string, lang: string): Token[] | undefined {
  switch (lang) {
    case "json":
      return scanJson(code)
    case "html":
      return scanHtml(code)
    case "css":
      return scanCss(code)
    case "diff":
      return scanDiff(code)
    case "md":
      return scanMarkdown(code)
  }
  const spec = SPECS[lang]
  return spec ? scanGeneric(code, spec, lang) : undefined
}

// ───────────────────────────── tree-sitter (ts / js) ─────────────────────────────

const TS_FILETYPE: Record<string, string> = { ts: "typescript", js: "javascript" }
type Highlight = [number, number, string]
/** A cache bounded by entries and by (estimated) bytes; the oldest entries go first. */
export class BoundedCache<V> {
  private map = new Map<string, { v: V; bytes: number }>()
  bytes = 0
  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
  ) {}
  get size(): number {
    return this.map.size
  }
  get(key: string): V | undefined {
    return this.map.get(key)?.v
  }
  has(key: string): boolean {
    return this.map.has(key)
  }
  set(key: string, v: V, bytes: number): void {
    const old = this.map.get(key)
    if (old) {
      this.bytes -= old.bytes
      this.map.delete(key)
    }
    this.map.set(key, { v, bytes })
    this.bytes += bytes
    while (this.map.size > this.maxEntries || (this.bytes > this.maxBytes && this.map.size > 1)) {
      const [k, e] = this.map.entries().next().value as [string, { v: V; bytes: number }]
      this.map.delete(k)
      this.bytes -= e.bytes
    }
  }
  clear(): void {
    this.map.clear()
    this.bytes = 0
  }
}

/** Rough memory of a token list (each token is a small object). */
const tokenBytes = (toks: readonly Token[] | null | undefined) => 64 + (toks?.length ?? 0) * 48
/** Cache key: language, length and a hash of the code (the code itself would keep up to 64 KB per key alive). */
const codeKey = (code: string, lang: string) => `${lang}:${code.length}:${Bun.hash(code).toString(36)}`

const tsResults = new BoundedCache<Token[]>(500, 8 * 1024 * 1024)
/**
 * Code already sent to tree-sitter (keys). Each is parsed once: with more code on show than
 * `tsResults` holds, asking again for evicted results would re-render the views, which evicts
 * others, and so on without end. Full: new code keeps the built-in colours.
 */
const tsAsked = new Set<string>()
const MAX_ASKED = 20_000
/** Tree-sitter parses started (tests). */
let tsRequests = 0
let notifyTimer: ReturnType<typeof setTimeout> | undefined

/** Results arriving close together re-render the views once. */
function notifySoon() {
  if (notifyTimer) return
  notifyTimer = setTimeout(() => {
    notifyTimer = undefined
    version++
    for (const l of listeners) l()
  }, 200)
}

/** Cache sizes and tree-sitter parses started (tests, diagnostics). */
export function highlightStats(): { entries: number; bytes: number; tsEntries: number; tsBytes: number; tsRequests: number } {
  return { entries: cache.size, bytes: cache.bytes, tsEntries: tsResults.size, tsBytes: tsResults.bytes, tsRequests }
}
let tsEnabled = false
let tsClient: { highlightOnce(c: string, ft: string): Promise<{ highlights?: Highlight[] }>; destroy(): Promise<void> } | undefined
let version = 0
const listeners = new Set<() => void>()

/** Bumped whenever asynchronous highlighting results arrive (include it in render cache keys). */
export function highlightVersion(): number {
  return version
}

/** Turn on tree-sitter refinement for ts/js; `onUpdate` runs when new results arrive. Returns an unsubscribe. */
export function enableTreeSitter(onUpdate?: () => void): () => void {
  tsEnabled = true
  if (onUpdate) listeners.add(onUpdate)
  return () => {
    if (onUpdate) listeners.delete(onUpdate)
  }
}

/** Stop the parser worker (tests, shutdown). */
export async function disableTreeSitter(): Promise<void> {
  tsEnabled = false
  listeners.clear()
  const c = tsClient
  tsClient = undefined
  await c?.destroy().catch(() => {})
}

function captureKind(name: string): TokenKind | undefined {
  const head = name.split(".")[0] ?? ""
  if (head === "keyword" || name === "conditional" || name === "repeat" || name === "include" || name === "exception") return "keyword"
  if (head === "string" || head === "character" || name === "escape") return "string"
  if (head === "comment") return "comment"
  if (head === "function" || head === "method" || name === "constructor") return "function"
  if (head === "number" || head === "float" || head === "boolean" || name === "constant.builtin") return "number"
  if (head === "type" || name === "variable.builtin") return "type"
  if (head === "operator") return "operator"
  if (head === "punctuation") return "punct"
  if (head === "variable" || head === "property" || head === "constant") return "plain"
  return undefined
}

/** Tree-sitter highlights → non-overlapping tokens (later, more specific captures win). */
export function fromHighlights(code: string, hl: readonly Highlight[]): Token[] {
  const kinds = new Array<TokenKind>(code.length).fill("plain")
  for (const [s, e, name] of hl) {
    const k = captureKind(name)
    if (!k) continue
    for (let i = Math.max(0, s); i < Math.min(e, code.length); i++) kinds[i] = k
  }
  const out: Token[] = []
  for (let i = 0; i < kinds.length; i++) {
    const k = kinds[i] as TokenKind
    const last = out[out.length - 1]
    if (last && last.kind === k && last.end === i) last.end = i + 1
    else out.push({ start: i, end: i + 1, kind: k })
  }
  return out
}

function requestTreeSitter(key: string, code: string, lang: string) {
  const ft = TS_FILETYPE[lang]
  if (!ft || tsAsked.has(key) || tsAsked.size >= MAX_ASKED) return
  tsAsked.add(key)
  tsRequests++
  void (async () => {
    try {
      if (!tsClient) {
        const core = await import("@opentui/core")
        tsClient = core.getTreeSitterClient() as unknown as typeof tsClient
        await (tsClient as unknown as { initialize(): Promise<void> }).initialize()
      }
      const r = await tsClient!.highlightOnce(code, ft)
      if (!r.highlights?.length) return
      const toks = fromHighlights(code, r.highlights)
      tsResults.set(key, toks, tokenBytes(toks))
      notifySoon()
    } catch {
      // keep the built-in highlighting
    }
  })()
}

// ───────────────────────────── to lines ─────────────────────────────

const cache = new BoundedCache<Token[] | null>(800, 8 * 1024 * 1024)
/** Above this size a block is shown plain (scanning it isn't worth it on every frame). */
const MAX_CODE = 64 * 1024

/**
 * `partial`: a code block still being written (no closing fence yet): changes every delta, so no tree-sitter and no caching.
 * `refine: false`: never tree-sitter (a line on its own, like a diff's: a parser has nothing to add there).
 */
function tokensFor(code: string, lang: string, partial = false, refine = true): Token[] | undefined {
  if (partial) return tokenize(code, lang)
  const key = codeKey(code, lang)
  if (refine && tsEnabled && TS_FILETYPE[lang]) {
    const ts = tsResults.get(key)
    if (ts) return ts
    requestTreeSitter(key, code, lang)
  }
  const hit = cache.get(key)
  if (hit !== undefined) return hit ?? undefined
  const toks = tokenize(code, lang)
  cache.set(key, toks ?? null, tokenBytes(toks))
  return toks
}

/**
 * Highlight `code` (lang: a fence tag or canonical name). Returns one segment list per source
 * line, or undefined when the language isn't known (callers render plain text then).
 */
export function highlightCode(
  code: string,
  lang: string | undefined,
  t: ResolvedTheme,
  base: Omit<Seg, "text"> = {},
  opts: { partial?: boolean; refine?: boolean } = {},
): Seg[][] | undefined {
  const l = normalizeLang(lang) ?? (lang && SPECS[lang] ? lang : undefined)
  if (!l || code.length > MAX_CODE) return undefined
  const toks = tokensFor(code, l, opts.partial, opts.refine)
  if (!toks) return undefined
  const colors = syntaxColors(t)
  const lines: Seg[][] = [[]]
  for (const tok of toks) {
    const text = code.slice(tok.start, tok.end)
    const parts = text.split("\n")
    parts.forEach((p, i) => {
      if (i > 0) lines.push([])
      if (!p) return
      const cur = lines[lines.length - 1] as Seg[]
      const seg: Seg = { ...base, text: p, fg: colors[tok.kind] }
      if (tok.kind === "comment") seg.italic = true
      if (tok.kind === "keyword" && l === "md") seg.bold = true
      const prev = cur[cur.length - 1]
      if (prev && prev.fg === seg.fg && prev.italic === seg.italic && prev.bold === seg.bold) prev.text += p
      else cur.push(seg)
    })
  }
  return lines
}
