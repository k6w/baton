/**
 * Permission rules (`[[policy.rules]]`) in the config files, for /permissions: read them per file
 * with where they come from, add one, remove one — editing the TOML in place so comments and
 * formatting stay (like the settings screen's writes). Rules from every file apply, the user's
 * own (~/.config/baton/config.toml) first, then the project's; session rules (kept by the daemon,
 * never written) come before them, except the files' deny rules, which come first of all. The first
 * rule that matches decides.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { ToolKind } from "@batonsh/protocol"
import { parse } from "smol-toml"
import { configDir, PolicyRule, projectBatonDir } from "./config.ts"
import { setTomlValue } from "./toml-edit.ts"
import { trustEntries, trustedIds, trustSurface } from "./trust.ts"

export type RuleSource = "session" | "user" | "project" | "local"
export const RULE_SOURCES: readonly RuleSource[] = ["session", "user", "project", "local"]

export interface RuleFile {
  source: Exclude<RuleSource, "session">
  path: string
}

/** One rule with where it lives (`index` is its position in that file's / the session's list). */
export interface ListedRule {
  source: RuleSource
  index: number
  rule: PolicyRule
  path?: string
  /** A project allow rule that waits for `baton trust` (it doesn't apply until then). */
  untrusted?: boolean
}

export function ruleFiles(projectRoot: string): RuleFile[] {
  return [
    { source: "user", path: join(configDir(), "config.toml") },
    { source: "project", path: join(projectBatonDir(projectRoot), "config.toml") },
    { source: "local", path: join(projectBatonDir(projectRoot), "config.local.toml") },
  ]
}

export function ruleFile(projectRoot: string, source: Exclude<RuleSource, "session">): string {
  return (ruleFiles(projectRoot).find((f) => f.source === source) as RuleFile).path
}

function parseDoc(text: string): Record<string, unknown> {
  return (text.trim() ? parse(text) : {}) as Record<string, unknown>
}

function rulesOf(doc: Record<string, unknown>): unknown[] {
  const p = doc.policy as { rules?: unknown } | undefined
  return Array.isArray(p?.rules) ? p.rules : []
}

/** The rules each config file holds (invalid entries are skipped; unreadable files are empty). */
export function readFileRules(projectRoot: string): ListedRule[] {
  const out: ListedRule[] = []
  const trusted = trustedIds(projectRoot)
  for (const f of ruleFiles(projectRoot)) {
    if (!existsSync(f.path)) continue
    let doc: Record<string, unknown>
    try {
      doc = parseDoc(readFileSync(f.path, "utf8"))
    } catch {
      continue
    }
    const held =
      f.source === "user"
        ? new Set<string>()
        : new Set(
            trustSurface(projectRoot, doc)
              .filter((e) => !trusted.has(e.id))
              .map((e) => e.path),
          )
    rulesOf(doc).forEach((r, index) => {
      const p = PolicyRule.safeParse(r)
      if (!p.success) return
      out.push({ source: f.source, index, rule: p.data, path: f.path, ...(held.has(`policy.rules[${index}]`) ? { untrusted: true } : {}) })
    })
  }
  return out
}

/** A rule as TOML lines for a `[[policy.rules]]` block (key order: kinds, match, agents, action). */
function ruleBlock(rule: PolicyRule): string[] {
  const lines = ["[[policy.rules]]"]
  if (rule.kinds?.length) lines.push(`kinds = [${rule.kinds.map((k) => JSON.stringify(k)).join(", ")}]`)
  if (rule.match) lines.push(`match = ${JSON.stringify(rule.match)}`)
  if (rule.agents?.length) lines.push(`agents = [${rule.agents.map((a) => JSON.stringify(a)).join(", ")}]`)
  lines.push(`action = ${JSON.stringify(rule.action)}`)
  return lines
}

function clean(rule: PolicyRule): PolicyRule {
  return {
    ...(rule.kinds?.length ? { kinds: rule.kinds } : {}),
    ...(rule.match ? { match: rule.match } : {}),
    ...(rule.agents?.length ? { agents: rule.agents } : {}),
    action: rule.action,
  }
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function withRules(doc: Record<string, unknown>, rules: unknown[]): Record<string, unknown> {
  const copy = structuredClone(doc)
  const policy = (typeof copy.policy === "object" && copy.policy !== null ? copy.policy : {}) as Record<string, unknown>
  if (rules.length) policy.rules = rules
  else delete policy.rules
  copy.policy = policy
  if (!Object.keys(policy).length) delete copy.policy
  return copy
}

/** Compare documents ignoring an empty `[policy]` table left behind. */
function sameDoc(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const norm = (d: Record<string, unknown>) => {
    const c = structuredClone(d)
    if (c.policy && typeof c.policy === "object" && !Object.keys(c.policy).length) delete c.policy
    return c
  }
  return same(norm(a), norm(b))
}

/**
 * Append a rule to a config file's text. Adds a `[[policy.rules]]` block at the end (comments and
 * everything else stay as they are); a file that keeps its rules in an inline `rules = [...]` gets
 * that value rewritten in place instead.
 */
export function appendRuleText(text: string, rule: PolicyRule): string {
  const doc = parseDoc(text)
  const r = clean(rule)
  const expected = withRules(doc, [...rulesOf(doc), r])
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const body = text.replace(/(\r?\n)+$/, "")
  const edited = `${body ? `${body}${eol}${eol}` : ""}${ruleBlock(r).join(eol)}${eol}`
  try {
    if (sameDoc(parseDoc(edited), expected)) return edited
  } catch {}
  return inlineRules(text, [...rulesOf(doc), r], expected) ?? setTomlValue(text, "policy.rules", [...rulesOf(doc), r])
}

function inlineTable(rule: unknown): string {
  const r = rule as Record<string, unknown>
  const parts = Object.entries(r).map(([k, v]) => `${k} = ${Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v)}`)
  return `{ ${parts.join(", ")} }`
}

/**
 * A file that keeps its rules inline (`[policy]` … `rules = [...]`): rewrite just that value, one
 * rule per line. Undefined when there is no such value or the result isn't exactly `expected`.
 */
function inlineRules(text: string, rules: unknown[], expected: Record<string, unknown>): string | undefined {
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = text.split(/\r?\n/)
  let inPolicy = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    if (ANY_HEADER.test(line)) inPolicy = /^\s*\[\s*(policy|"policy")\s*\]/.test(line)
    const m = inPolicy ? /^(\s*)rules\s*=/.exec(line) : /^(\s*)policy\s*\.\s*rules\s*=/.exec(line)
    if (!m) continue
    // the value ends at the first line where `rules = …` parses on its own
    for (let j = i; j < lines.length; j++) {
      try {
        parse(
          lines
            .slice(i, j + 1)
            .join("\n")
            .replace(/^\s*policy\s*\.\s*/, ""),
        )
      } catch {
        continue
      }
      const key = inPolicy ? "rules" : "policy.rules"
      const value = rules.length ? `[${eol}${rules.map((r) => `${m[1]}  ${inlineTable(r)},`).join(eol)}${eol}${m[1]}]` : "[]"
      const out = [...lines.slice(0, i), `${m[1]}${key} = ${value}`, ...lines.slice(j + 1)].join(eol)
      try {
        if (sameDoc(parseDoc(out), rules.length ? expected : withRules(expected, []))) return out
      } catch {}
      return undefined
    }
  }
  return undefined
}

const RULES_HEADER = /^\s*\[\[\s*(?:policy|"policy")\s*\.\s*(?:rules|"rules")\s*\]\]\s*(#.*)?$/
const ANY_HEADER = /^\s*\[/

/**
 * Remove the rule at `index` from a config file's text. A `[[policy.rules]]` block is cut out
 * (with comment lines written right above it); the rest of the file stays as it is.
 */
export function removeRuleText(text: string, index: number): string {
  const doc = parseDoc(text)
  const rules = rulesOf(doc)
  if (index < 0 || index >= rules.length) throw new Error(`no rule #${index + 1} in this file (it has ${rules.length})`)
  const expected = withRules(
    doc,
    rules.filter((_, i) => i !== index),
  )
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = text.split(/\r?\n/)
  let seen = -1
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    if (RULES_HEADER.test(lines[i] as string) && ++seen === index) {
      start = i
      break
    }
  }
  if (start >= 0) {
    let end = start + 1
    while (end < lines.length && !ANY_HEADER.test(lines[end] as string)) end++
    // comment lines just above the next table describe that table: they stay
    let keepFrom = end
    while (keepFrom - 1 > start && /^\s*#/.test(lines[keepFrom - 1] as string)) keepFrom--
    // comment lines right above this block (no blank line between) describe it: they go
    let from = start
    while (from > 0 && /^\s*#/.test(lines[from - 1] as string)) from--
    const out = [...lines.slice(0, from), ...lines.slice(keepFrom)]
    // no doubled blank lines where the block was
    const at = from
    while (at < out.length && at > 0 && (out[at] as string).trim() === "" && (out[at - 1] as string).trim() === "") out.splice(at, 1)
    const edited = out.join(eol)
    try {
      if (sameDoc(parseDoc(edited), expected)) return edited
    } catch {}
  }
  const left = rules.filter((_, i) => i !== index)
  return inlineRules(text, left, expected) ?? setTomlValue(text, "policy.rules", left.length ? left : undefined)
}

/** Add a rule to the user's or the project's config file. A project allow rule you add is trusted (you wrote it). */
export function addRuleToFile(projectRoot: string, source: Exclude<RuleSource, "session">, rule: PolicyRule): { path: string; index: number } {
  const path = ruleFile(projectRoot, source)
  const before = existsSync(path) ? readFileSync(path, "utf8") : ""
  const after = appendRuleText(before, rule)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, after)
  const index = rulesOf(parseDoc(after)).length - 1
  if (source !== "user") {
    const entry = trustSurface(projectRoot, parseDoc(after)).find((e) => e.path === `policy.rules[${index}]`)
    if (entry) trustEntries(projectRoot, [entry])
  }
  return { path, index }
}

/** Remove a rule from a config file; project rules after it that were trusted stay trusted. */
export function removeRuleFromFile(projectRoot: string, source: Exclude<RuleSource, "session">, index: number): PolicyRule {
  const path = ruleFile(projectRoot, source)
  if (!existsSync(path)) throw new Error(`${path} has no rules`)
  const before = readFileSync(path, "utf8")
  const doc = parseDoc(before)
  const rules = rulesOf(doc)
  const removed = PolicyRule.safeParse(rules[index])
  const trusted = source === "user" ? undefined : trustedIds(projectRoot)
  const wasTrusted = new Set(
    trusted
      ? trustSurface(projectRoot, doc)
          .filter((e) => trusted.has(e.id))
          .map((e) => e.path)
      : [],
  )
  const after = removeRuleText(before, index)
  writeFileSync(path, after)
  if (trusted) {
    // trust is keyed by position: the rules that moved up keep theirs
    const moved = trustSurface(projectRoot, parseDoc(after)).filter((e) => {
      const m = /^policy\.rules\[(\d+)\]$/.exec(e.path)
      return m && Number(m[1]) >= index && wasTrusted.has(`policy.rules[${Number(m[1]) + 1}]`)
    })
    if (moved.length) trustEntries(projectRoot, moved)
  }
  if (!removed.success) throw new Error(`rule #${index + 1} wasn't a valid rule (removed anyway)`)
  return removed.data
}

/** "allow execute ~ ^npm test\b · agents claude" */
export function formatRule(rule: PolicyRule): string {
  const parts: string[] = [rule.action.padEnd(5), rule.kinds?.length ? rule.kinds.join(",") : "any"]
  if (rule.match) parts.push(`~ ${rule.match}`)
  if (rule.agents?.length) parts.push(`· agents ${rule.agents.join(",")}`)
  return parts.join(" ")
}

const KINDS = new Set<string>(ToolKind.options)

/**
 * `/permissions add` arguments → a rule and where it goes:
 *   [--session|--user|--project] <allow|deny|ask> [kind[,kind…]] [@agent[,agent…]] [regex…]
 * The regex is everything after the kinds / agents (spaces kept). Default destination: session.
 */
export function parseRuleSpec(text: string): { rule: PolicyRule; source: RuleSource } {
  let rest = text.trim()
  let source: RuleSource = "session"
  const take = () => {
    const m = /^(\S+)\s*/.exec(rest)
    if (!m) return undefined
    rest = rest.slice(m[0].length)
    return m[1] as string
  }
  const peek = () => /^(\S+)/.exec(rest)?.[1]
  for (let p = peek(); p && /^--(session|user|project|local)$/.test(p); p = peek()) source = (take() as string).slice(2) as RuleSource
  const action = take()?.toLowerCase()
  if (action !== "allow" && action !== "deny" && action !== "ask") throw new Error("a rule starts with allow, deny or ask")
  const rule: PolicyRule = { action }
  const k = peek()
  if (k?.split(",").every((x) => KINDS.has(x.toLowerCase()))) rule.kinds = (take() as string).toLowerCase().split(",")
  const a = peek()
  if (a?.startsWith("@")) {
    const names = (take() as string)
      .split(",")
      .map((x) => x.replace(/^@/, ""))
      .filter(Boolean)
    if (names.length) rule.agents = names
  }
  // trailing flags may come after the regex too
  const tail = /\s+--(session|user|project|local)\s*$/.exec(rest)
  if (tail) {
    source = tail[1] as RuleSource
    rest = rest.slice(0, tail.index)
  }
  const match = rest.trim()
  if (match) {
    try {
      new RegExp(match, "i")
    } catch (e) {
      throw new Error(`bad regex: ${e instanceof Error ? e.message : String(e)}`)
    }
    rule.match = match
  }
  if (!rule.kinds && !rule.match && !rule.agents && action === "allow")
    throw new Error("an allow rule needs a kind, an @agent or a regex (allowing everything is /autonomy yolo)")
  return { rule, source }
}

/** Escape text for a regex that matches it literally. */
export function regexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** What an approval request offers "always allow" for (PendingApproval's fields it needs). */
export interface AlwaysAllowRequest {
  title: string
  kind?: string
  rule?: { kinds?: string[]; match?: string }
}

/**
 * The rule "always allow" (A, p, `/permissions allow`) saves for a request — the agent's own
 * suggestion when it made one, otherwise exactly this request (its kind and full title) — and
 * whether it allows more than this exact request (`Bash(git:*)` for one git command): the
 * approval card shows the rule, and a broader one is confirmed once more before it's saved.
 * No rule when the title was cut (a rule from part of a command could allow more than you saw).
 */
export function alwaysAllowRule(p: AlwaysAllowRequest): { rule?: PolicyRule; broader: boolean } {
  const exact = /…\(\+\d+ chars\)|\(\+\d+ lines?\)/.test(p.title)
    ? undefined
    : ({ kinds: [p.kind ?? "other"], match: `^${regexLiteral(p.title)}(\\n|$)`, action: "allow" } as PolicyRule)
  if (p.rule?.match || p.rule?.kinds?.length) {
    const rule = {
      ...(p.rule.kinds?.length ? { kinds: p.rule.kinds } : {}),
      ...(p.rule.match ? { match: p.rule.match } : {}),
      action: "allow",
    } as PolicyRule
    return { rule, broader: !exact || JSON.stringify(rule) !== JSON.stringify(exact) }
  }
  return exact ? { rule: exact, broader: false } : { broader: false }
}
