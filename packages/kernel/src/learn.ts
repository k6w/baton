/**
 * Learning from the user's corrections. When the user corrects the team ("no, don't use tabs",
 * a denied approval with a reason, a reverted hunk, changes requested on a review or plan,
 * "remember …"), Baton offers to turn it into a durable rule: a team note, a line in a project
 * skill, or a house rule when it's mechanical (a forbidden commit-message pattern, a path not
 * to touch). Everything here is deterministic: detection is a set of text heuristics over the
 * event stream, the proposed rule text is derived from the correction itself, and every rule
 * written is recorded in .baton/learned.json so it can be listed and undone.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { BatonEvent } from "@batonsh/protocol"
import { parse } from "smol-toml"
import { addNote, notesPath } from "./notes.ts"
import { projectPaths } from "./project.ts"
import { setTomlValue } from "./toml-edit.ts"

// ───────────────────────────── corrections ─────────────────────────────

export type CorrectionKind =
  /** The user told an agent off in a message ("no, don't …", "never …", "I told you …"). */
  | "message"
  /** The user interrupted an agent and redirected it. */
  | "redirect"
  /** "remember …", "from now on …". */
  | "remember"
  /** The user edited a message they had queued for an agent. */
  | "edit"
  /** The user denied an approval and said why. */
  | "deny"
  /** The user reverted one hunk of an agent's diff. */
  | "hunk"
  /** The user requested changes in a review. */
  | "review"
  /** The user rejected the lead's plan with notes. */
  | "plan"

export interface Correction {
  kind: CorrectionKind
  /** The user's words (the sentences that carry the correction), or the rejected diff lines' summary. */
  quote: string
  agentId?: string
  /** The corrected agent's name. */
  agent?: string
  file?: string
  /** What was rejected: the approval's title, or the hunk's changed lines ("+…" / "-…"). */
  rejected?: string[]
  ts: number
}

export type LearnTarget = "note" | "skill" | "rule"
export type RuleKey = "commit_forbid" | "commit_require" | "forbid_paths"
export const RULE_KEYS: readonly RuleKey[] = ["commit_forbid", "commit_require", "forbid_paths"]

/** A house rule a correction maps to: one value added to a [rules] list. */
export interface RuleEdit {
  key: RuleKey
  value: string
}

const REMEMBER = /^\s*(?:please\s+|pls\s+|and\s+)?remember\b|\bfrom now on\b|\bgoing forward\b|\bin (?:the )?future\b|\bnote (?:that|this)\b|\bkeep in mind\b/i
const STRONG = [
  /\b(?:always|never)\b/i,
  /^\s*(?:no+|nope|wrong|stop|don'?t|do not|not like that|that'?s (?:wrong|not))\b/i,
  /\bstop (?:\w+ing)\b/i,
  /\bi (?:told|asked) you\b/i,
  /\bi (?:already )?said\b/i,
  /\b(?:don'?t|do not) (?:ever|use|add|touch|change|do|write|make|put|commit|create|remove|delete|rename|introduce|edit|modify|run|install|push|leave|mention|call)\b/i,
  /\binstead of\b/i,
  /\bnot what i (?:asked|wanted|meant)\b/i,
]
/** Redirects right after an interrupt ("actually, use X"). */
const WEAK = /^\s*(?:wait|actually|hold on|instead|rather|use|keep|no)\b/i

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * Does `text` (the user's words to an agent) correct it? Returns the sentences that carry the
 * correction, or undefined. `redirect`: the agent was just interrupted, so milder openers count.
 * Long task descriptions and plain questions are not corrections.
 */
export function correctionQuote(text: string, opts: { redirect?: boolean } = {}): { quote: string; remember: boolean } | undefined {
  const t = text.trim()
  if (!t || t.startsWith("/") || t.startsWith("!")) return undefined
  const remember = REMEMBER.test(t)
  const toldYou = /\bi (?:told|asked) you\b/i.test(t)
  if (t.length > 600 && !remember && !toldYou) return undefined
  const hit = (s: string) => REMEMBER.test(s) || STRONG.some((re) => re.test(s)) || (!!opts.redirect && WEAK.test(s))
  const picked = sentences(t).filter((s) => hit(s) && !(s.endsWith("?") && !/\b(?:always|never|don'?t|told you)\b/i.test(s)))
  if (!picked.length) return undefined
  const quote = picked.slice(0, 2).join(" ").slice(0, 300)
  return { quote, remember }
}

/**
 * Corrections in the event stream. Stateful only to know who agents are, which were just
 * interrupted (a message right after is a redirect), and which file an agent last edited.
 */
export class CorrectionDetector {
  private names = new Map<string, string>()
  private interrupted = new Map<string, number>()
  private lastFile = new Map<string, string>()
  private approvals = new Map<string, { title: string; agentId?: string }>()
  private recent: { key: string; ts: number }[] = []
  /** How long after an interrupt a message counts as a redirect. */
  redirectMs = 120_000

  observe(e: BatonEvent): Correction | undefined {
    const aid = e.agentId
    switch (e.type) {
      case "agent.spawned":
        this.names.set(e.data.agentId, e.data.name)
        return undefined
      case "agent.updated":
        if (aid && e.data.name) this.names.set(aid, e.data.name)
        return undefined
      case "turn.interrupted":
        if (aid) this.interrupted.set(aid, e.ts)
        return undefined
      case "tool.call": {
        const p = e.data.locations?.[0]?.path
        if (aid && p && (e.data.kind === "edit" || e.data.kind === "delete" || e.data.kind === "move")) this.lastFile.set(aid, p)
        return undefined
      }
      case "permission.requested":
        this.approvals.set(e.data.requestId, { title: e.data.title, ...(aid ? { agentId: aid } : {}) })
        return undefined
      case "input.pending":
        return this.fromWords(e.data.text, aid, e.ts)
      case "input.updated":
        return e.data.text ? this.fromWords(e.data.text, aid, e.ts, "edit") : undefined
      case "bus.message":
        // the user's own messages (bus.send from a client); agents' and Baton's never count
        if (e.data.from !== "user") return undefined
        return this.fromWords(e.data.body, this.names.has(e.data.to) ? e.data.to : undefined, e.ts)
      case "permission.resolved": {
        const req = this.approvals.get(e.data.requestId)
        this.approvals.delete(e.data.requestId)
        const reason = e.data.reason?.trim()
        if (e.data.by !== "user" || !e.data.kind?.startsWith("reject") || !reason) return undefined
        const who = req?.agentId ?? aid
        return this.make({ kind: "deny", quote: reason.slice(0, 300), rejected: req ? [req.title] : [], ts: e.ts }, who)
      }
      case "workspace.reverted": {
        const lines = e.data.lines.filter((l) => l.startsWith("+") || l.startsWith("-")).slice(0, 8)
        return this.make({ kind: "hunk", quote: summarizeHunk(lines), file: e.data.file, rejected: lines, ts: e.ts }, aid)
      }
      case "review.verdict": {
        if (e.data.reviewer !== "user" || e.data.verdict !== "changes_requested" || !e.data.notes.trim()) return undefined
        const q = correctionQuote(e.data.notes)?.quote ?? sentences(e.data.notes)[0] ?? e.data.notes
        return this.make({ kind: "review", quote: q.slice(0, 300), ts: e.ts }, e.data.author)
      }
      case "task.plan": {
        if (e.data.status !== "rejected" || !e.data.notes?.trim()) return undefined
        const q = correctionQuote(e.data.notes)?.quote ?? sentences(e.data.notes)[0] ?? e.data.notes
        return this.make({ kind: "plan", quote: q.slice(0, 300), ts: e.ts }, aid)
      }
      default:
        return undefined
    }
  }

  private fromWords(text: string, agentId: string | undefined, ts: number, edit?: "edit"): Correction | undefined {
    const at = agentId ? this.interrupted.get(agentId) : undefined
    const redirect = at !== undefined && ts - at < this.redirectMs
    const hit = correctionQuote(text, { redirect })
    if (!hit) return undefined
    const kind: CorrectionKind = edit ?? (hit.remember ? "remember" : redirect ? "redirect" : "message")
    if (redirect && agentId) this.interrupted.delete(agentId)
    return this.make({ kind, quote: hit.quote, ts }, agentId)
  }

  private make(c: Omit<Correction, "agentId" | "agent">, agentId?: string): Correction | undefined {
    // the same words reach us twice (input.pending, then an edit / a bus copy): one offer
    const key = `${agentId ?? ""}|${ruleWords(c.quote).join(" ")}`
    this.recent = this.recent.filter((r) => c.ts - r.ts < 10 * 60_000)
    if (this.recent.some((r) => r.key === key)) return undefined
    this.recent.push({ key, ts: c.ts })
    const name = agentId ? this.names.get(agentId) : undefined
    const file = c.file ?? (agentId ? this.lastFile.get(agentId) : undefined)
    return { ...c, ...(agentId ? { agentId } : {}), ...(name ? { agent: name } : {}), ...(file ? { file } : {}) }
  }
}

function summarizeHunk(lines: string[]): string {
  const add = lines.find((l) => l.startsWith("+"))
  const del = lines.find((l) => l.startsWith("-"))
  return [del, add]
    .filter(Boolean)
    .map((l) => (l as string).slice(0, 120))
    .join(" → ")
}

// ───────────────────────────── the proposed rule ─────────────────────────────

export interface Proposal {
  text: string
  target: LearnTarget
  rule?: RuleEdit
}

const FILLER = /^(?:no+|nope|wrong|wait|actually|hold on|ugh|ok(?:ay)?|hey|so|and|but|please|pls|again|seriously|hmm+)\b[\s,.!:;-]*/i
const NEED_E =
  /(?:us|mak|writ|chang|remov|creat|delet|mov|sav|typ|rais|hav|leav|com|giv|tak|prov|serv|valu|includ|reus|introduc|rewrit|renam|clos|stor|merg|caus|pars|escap|replac|wrap)$/

/** "adding" → "add", "using" → "use", "putting" → "put". */
export function baseVerb(gerund: string): string {
  if (!/ing$/i.test(gerund) || gerund.length < 5) return gerund
  let b = gerund.slice(0, -3)
  // putting → put, stopping → stop; but add, call, pass keep theirs
  if (/([b-df-hj-np-tv-z])\1$/i.test(b) && !/(?:ll|ss|ff|zz)$/i.test(b) && (b.length > 3 || !/^[aeiou]/i.test(b))) b = b.slice(0, -1)
  else if (NEED_E.test(b.toLowerCase())) b += "e"
  return b
}

function sentence(s: string): string {
  const t = s
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s,;:]+$/, "")
  if (!t) return ""
  const cap = t[0]!.toUpperCase() + t.slice(1)
  return /[.!?]$/.test(cap) ? cap.replace(/!+$/, ".") : `${cap}.`
}

/** The user's words as a rule: fillers dropped, "stop adding X" → "Don't add X", "I told you not to X" → "Don't X". */
export function ruleFromWords(quote: string): string {
  let t = quote.replace(/\s+/g, " ").trim()
  for (let i = 0; i < 4; i++) t = t.replace(FILLER, "")
  t = t
    .replace(/^i (?:told|asked) you(?: (?:before|already|twice))?[\s,:;.!-]*/i, "")
    .replace(/^(?:please\s+)?remember(?: that)?[\s,:;-]*/i, "")
    .replace(/^(?:from now on|going forward|in (?:the )?future),?\s*/i, "")
    .replace(/^(?:to\s+)?not to\s+/i, "don't ")
    .replace(/^(?:to|that)\s+/i, "")
    .replace(/^do not\b/i, "don't")
    .replace(/^stop (\w+ing)\b/i, (_m, g: string) => `don't ${baseVerb(g)}`)
    .replace(/^(?:please\s+)/i, "")
  return sentence(t).slice(0, 240)
}

const TOKEN = /`([^`]{1,120})`|"([^"]{1,120})"|'([^'\s][^']{0,119})'|“([^”]{1,120})”/

function firstToken(s: string): string | undefined {
  const m = TOKEN.exec(s)
  return m ? (m[1] ?? m[2] ?? m[3] ?? m[4])?.trim() : undefined
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
}

const PATHISH = /^(?:[\w@.-]*\/[\w@.*/-]*|[\w@*-]+\.[A-Za-z0-9*]{1,8}|\.[\w.-]+)$/

/** A correction that is mechanical: a commit-message pattern, or a path not to touch. */
export function mechanicalRule(words: string): RuleEdit | undefined {
  const s = words.trim()
  if (/\bcommit/i.test(s)) {
    const token = firstToken(s) ?? /\b(co-authored-by|signed-off-by|wip|fixup!?|squash!)\b/i.exec(s)?.[1]
    if (token) {
      const require = /\b(?:must|should|always)\b[^.]*\b(start|begin|include|contain|mention|reference)/i.exec(s)
      const negated = /\b(?:never|no|don'?t|do not|without|not|stop|forbid)\b/i.test(s)
      if (require && !negated) return { key: "commit_require", value: /start|begin/i.test(require[1] ?? "") ? `^${escapeRegex(token)}` : escapeRegex(token) }
      if (negated) return { key: "commit_forbid", value: escapeRegex(token) }
    }
  }
  const m =
    /\b(?:don'?t|do not|never|stop|not)\s+(?:ever\s+)?(?:touch|chang|edit|modif|rewrit|delet|remov|overwrit|reformat)\w*\s+(?:the\s+|any\s+)?(?:files?\s+(?:in|under)\s+)?(`[^`]+`|"[^"]+"|'[^']+'|\S+)/i.exec(
      s,
    )
  if (m) {
    const raw = (m[1] ?? "")
      .replace(/^[`"']|[`"']$/g, "")
      .replace(/[,;:!?)]+$/, "")
      .replace(/\.$/, "")
    if (raw && PATHISH.test(raw) && !/^\.+$/.test(raw)) return { key: "forbid_paths", value: raw }
  }
  return undefined
}

/** The rule Baton proposes for a correction: deterministic, from the user's words and what was rejected. */
export function proposeRule(c: Correction): Proposal {
  let text: string
  if (c.kind === "hunk") {
    const add = c.rejected
      ?.find((l) => l.startsWith("+"))
      ?.slice(1)
      .trim()
    const del = c.rejected
      ?.find((l) => l.startsWith("-"))
      ?.slice(1)
      .trim()
    const where = c.file ? `In ${c.file}` : "Here"
    const q = (s: string) => `\`${s.slice(0, 80)}\``
    text =
      add && del
        ? `${where}, keep ${q(del)}: the user rejected changing it to ${q(add)}.`
        : add
          ? `${where}, don't add ${q(add)}: the user rejected it.`
          : del
            ? `${where}, keep ${q(del)}: the user rejected removing it.`
            : `${where}, don't redo the change the user reverted.`
  } else {
    text = ruleFromWords(c.quote)
    if (c.kind === "deny" && c.rejected?.[0] && text.split(" ").length < 3) text = sentence(`Don't ${c.rejected[0]}: ${c.quote}`)
  }
  const rule = c.kind === "hunk" ? undefined : mechanicalRule(c.quote)
  return { text, target: rule ? "rule" : "note", ...(rule ? { rule } : {}) }
}

/** Where a correction came from, in a few words ("you told codex-1, about src/app.ts"). */
export function correctionContext(c: Pick<Correction, "kind" | "agent" | "file" | "rejected">): string {
  const who = c.agent ?? "the team"
  const what: Record<CorrectionKind, string> = {
    message: `you told ${who}`,
    redirect: `you interrupted ${who}`,
    remember: `you asked ${who} to remember`,
    edit: `you rewrote your message to ${who}`,
    deny: `you denied ${who}${c.rejected?.[0] ? ` "${c.rejected[0].slice(0, 60)}"` : ""}`,
    hunk: `you reverted ${who}'s change`,
    review: `you requested changes from ${who}`,
    plan: "you rejected the plan",
  }
  return `${what[c.kind]}${c.file ? `, in ${c.file}` : ""}`
}

// ───────────────────────────── similarity (dismissals, duplicates) ─────────────────────────────

const STOP = new Set(
  "the a an and or but to of in on for with at by from is are be it this that these those you your we our i me my please just dont don't do not no never always use using any all should must when".split(
    " ",
  ),
)

/** The words that carry a rule's meaning (lowercase, no stop words, sorted). */
export function ruleWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/['’]/g, "")
        .split(/[^a-z0-9_@./-]+/)
        .map((w) => w.replace(/^[./-]+|[./-]+$/g, ""))
        .filter((w) => w.length > 1 && !STOP.has(w)),
    ),
  ].sort()
}

/** Do two rules say much the same? (Jaccard over their meaning words.) */
export function similarRules(a: string, b: string, threshold = 0.6): boolean {
  const x = ruleWords(a)
  const y = new Set(ruleWords(b))
  if (!x.length || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase()
  const inter = x.filter((w) => y.has(w)).length
  return inter / (x.length + y.size - inter) >= threshold
}

// ───────────────────────────── the store: .baton/learned.json ─────────────────────────────

export type LearnUndo =
  | { kind: "note"; text: string }
  | { kind: "skill"; path: string; block: string; created: boolean }
  | { kind: "rule"; key: RuleKey; value: string; file: string; hadKey: boolean }

export interface LearnedRule {
  id: string
  /** YYYY-MM-DD */
  date: string
  text: string
  target: LearnTarget
  /** Where it went: ".baton/notes.md", "skill house-style", "[rules] forbid_paths". */
  where: string
  source: { kind: CorrectionKind; quote: string; agent?: string; file?: string; context?: string }
  rule?: RuleEdit
  undo: LearnUndo
}

export interface Dismissal {
  text: string
  quote?: string
  date: string
}

export interface LearnStore {
  learned: LearnedRule[]
  dismissed: Dismissal[]
}

export const learnedPath = (projectRoot: string) => join(projectRoot, ".baton", "learned.json")

export function readLearnStore(projectRoot: string): LearnStore {
  try {
    const raw = JSON.parse(readFileSync(learnedPath(projectRoot), "utf8")) as Partial<LearnStore>
    return { learned: Array.isArray(raw.learned) ? raw.learned : [], dismissed: Array.isArray(raw.dismissed) ? raw.dismissed : [] }
  } catch {
    return { learned: [], dismissed: [] }
  }
}

function writeLearnStore(projectRoot: string, s: LearnStore) {
  mkdirSync(join(projectRoot, ".baton"), { recursive: true })
  writeFileSync(learnedPath(projectRoot), `${JSON.stringify(s, null, 2)}\n`)
}

/** Already learned, or dismissed as "don't ask again" (something much like it)? Says which. */
export function suppressedBy(projectRoot: string, text: string): "learned" | "dismissed" | undefined {
  const s = readLearnStore(projectRoot)
  if (s.learned.some((l) => similarRules(l.text, text))) return "learned"
  if (s.dismissed.some((d) => similarRules(d.text, text) || (d.quote !== undefined && similarRules(d.quote, text)))) return "dismissed"
  return undefined
}

/** Don't offer this (or anything much like it) again. */
export function dismissRule(projectRoot: string, text: string, quote?: string): void {
  const s = readLearnStore(projectRoot)
  if (s.dismissed.some((d) => d.text === text)) return
  s.dismissed.push({ text, ...(quote ? { quote } : {}), date: today() })
  writeLearnStore(projectRoot, s)
}

const today = () => new Date().toISOString().slice(0, 10)

// ───────────────────────────── applying ─────────────────────────────

export const HOUSE_STYLE = "house-style"
const LEARNED_HEADING = "## Learned from corrections"

function houseStyleTemplate(name: string): string {
  return `---
name: ${name}
description: The user's house style for this project, learned from their corrections. Load it before writing or changing code here.
---

# House style

Rules the user taught the team by correcting it. They win over your defaults.

${LEARNED_HEADING}
`
}

/** Project skills Baton may append to: hand-written folders in .baton/skills (not ones installed from git). */
export function writableSkills(projectRoot: string): string[] {
  const dir = join(projectRoot, ".baton", "skills")
  let locked: string[] = []
  try {
    locked = Object.keys((JSON.parse(readFileSync(join(projectRoot, ".baton", "skills.lock"), "utf8")) as { skills?: object }).skills ?? {})
  } catch {}
  try {
    return readdirSync(dir)
      .filter((e) => existsSync(join(dir, e, "SKILL.md")) && !locked.includes(e))
      .sort()
  } catch {
    return []
  }
}

export interface ApplyInput {
  text: string
  target: LearnTarget
  /** For target "rule": which list, which value (defaults: guessed from the text). */
  rule?: RuleEdit
  /** For target "skill": the folder name (default house-style). */
  skill?: string
  source: LearnedRule["source"]
}

/** Write the rule to its target and record it. Throws (nothing written) when it can't. */
export function applyRule(projectRoot: string, input: ApplyInput): LearnedRule {
  const text = input.text.replace(/\s+/g, " ").trim().slice(0, 500)
  if (!text) throw new Error("the rule is empty")
  const date = today()
  let undo: LearnUndo
  let where: string
  let rule: RuleEdit | undefined
  if (input.target === "note") {
    if (!addNote(projectRoot, "user", text)) throw new Error("that is already a team note")
    undo = { kind: "note", text }
    where = ".baton/notes.md"
  } else if (input.target === "skill") {
    const name = (input.skill ?? HOUSE_STYLE).toLowerCase()
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) throw new Error(`"${name}" is not a skill name`)
    const path = join(projectRoot, ".baton", "skills", name, "SKILL.md")
    const created = !existsSync(path)
    if (!created && !writableSkills(projectRoot).includes(name))
      throw new Error(`skill ${name} was installed from git: Baton won't edit it (pick another skill)`)
    const before = created ? houseStyleTemplate(name) : readFileSync(path, "utf8")
    const eol = before.includes("\r\n") ? "\r\n" : "\n"
    const ctx = input.source.context ? ` (${input.source.context.replace(/--/g, "-")})` : ""
    let block = `- **${text.replace(/\*\*/g, "")}**${eol}  <!-- ${date}: "${input.source.quote.replace(/--/g, "-").replace(/\s+/g, " ").slice(0, 200)}"${ctx} -->${eol}`
    if (!before.includes(LEARNED_HEADING)) block = `${eol}${LEARNED_HEADING}${eol}${block}`
    const sep = before.endsWith("\n") ? "" : eol
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, before + sep + block)
    undo = { kind: "skill", path, block: sep + block, created }
    where = `skill ${name}`
  } else {
    rule = input.rule ?? mechanicalRule(text)
    if (!rule) throw new Error("this isn't a mechanical rule (a commit-message pattern or a path): save it as a note or a skill")
    if (!RULE_KEYS.includes(rule.key)) throw new Error(`unknown house rule ${rule.key}`)
    if (rule.key !== "forbid_paths") {
      try {
        new RegExp(rule.value, "m")
      } catch {
        throw new Error(`/${rule.value}/ is not a valid pattern`)
      }
    }
    const file = projectPaths(projectRoot).config
    const before = existsSync(file) ? readFileSync(file, "utf8") : ""
    const doc = (before.trim() ? parse(before) : {}) as { rules?: Record<string, unknown> }
    const current = Array.isArray(doc.rules?.[rule.key]) ? (doc.rules?.[rule.key] as string[]) : []
    if (current.includes(rule.value)) throw new Error(`[rules] ${rule.key} already has ${rule.value}`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, setTomlValue(before, `rules.${rule.key}`, [...current, rule.value]))
    undo = { kind: "rule", key: rule.key, value: rule.value, file, hadKey: doc.rules?.[rule.key] !== undefined }
    where = `[rules] ${rule.key}`
  }
  const s = readLearnStore(projectRoot)
  const learned: LearnedRule = {
    id: `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    date,
    text,
    target: input.target,
    where,
    source: input.source,
    ...(rule ? { rule } : {}),
    undo,
  }
  s.learned.push(learned)
  writeLearnStore(projectRoot, s)
  return learned
}

/** Take a learned rule back out of where it went (notes.md line, skill block, [rules] value). */
export function undoLearned(projectRoot: string, id: string): LearnedRule {
  const s = readLearnStore(projectRoot)
  const l = s.learned.find((x) => x.id === id || x.id.startsWith(id))
  if (!l) throw new Error(`no learned rule ${id}`)
  const u = l.undo
  if (u.kind === "note") {
    const p = notesPath(projectRoot)
    if (existsSync(p)) {
      const lines = readFileSync(p, "utf8").split("\n")
      const i = lines.findLastIndex((x) => x.trim().endsWith(`: ${u.text}`) || x.trim() === `- ${u.text}`)
      if (i >= 0) lines.splice(i, 1)
      writeFileSync(p, lines.join("\n"))
    }
  } else if (u.kind === "skill") {
    if (existsSync(u.path)) {
      const text = readFileSync(u.path, "utf8")
      const i = text.lastIndexOf(u.block)
      const rest = i >= 0 ? text.slice(0, i) + text.slice(i + u.block.length) : text
      // nothing left but the page Baton started: remove it
      if (rest === houseStyleTemplate(basenameOf(dirname(u.path)))) {
        rmSync(u.path)
        try {
          rmdirSync(dirname(u.path))
        } catch {}
      } else writeFileSync(u.path, rest)
    }
  } else {
    const before = existsSync(u.file) ? readFileSync(u.file, "utf8") : ""
    const doc = (before.trim() ? parse(before) : {}) as { rules?: Record<string, unknown> }
    const current = Array.isArray(doc.rules?.[u.key]) ? (doc.rules?.[u.key] as string[]) : []
    const left = current.filter((v) => v !== u.value)
    if (left.length !== current.length) writeFileSync(u.file, setTomlValue(before, `rules.${u.key}`, left.length || u.hadKey ? left : undefined))
  }
  s.learned = s.learned.filter((x) => x !== l)
  writeLearnStore(projectRoot, s)
  return l
}

function basenameOf(p: string): string {
  return (
    p
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? p
  )
}

/** The learned rules of this project, oldest first. */
export function listLearned(projectRoot: string): LearnedRule[] {
  return readLearnStore(projectRoot).learned
}
