/**
 * /permissions: see the approval rules in effect, with where each comes from (session · user ·
 * project · local), add and remove them; and "always allow" on a permission prompt saving a rule
 * (a session rule; `/permissions allow <request> --project` saves it in .baton/config.toml).
 *
 *   /permissions [list] [--json]
 *   /permissions add [--session|--user|--project] <allow|deny|ask> [kind[,kind]] [@agent[,agent]] [regex…]
 *   /permissions remove <id>          ids as listed: s1 (session), u2 (user), p1 (project), l1 (local)
 *   /permissions allow <requestId> [--project]   approve a waiting request and keep allowing ones like it
 *
 * Config files are edited in place (comments and formatting stay); the running policy picks the
 * change up at once.
 */
import {
  addRuleToFile,
  formatRule,
  type ListedRule,
  loadConfig,
  type PolicyRule,
  parseRuleSpec,
  type RuleSource,
  readFileRules,
  regexLiteral,
  removeRuleFromFile,
} from "@batonsh/kernel"
import type { PendingApproval } from "@batonsh/protocol"
import type { AgentRuntime, Runtime } from "./runtime.ts"

const PREFIX: Record<RuleSource, string> = { session: "s", user: "u", project: "p", local: "l" }

export const PERMISSIONS_USAGE =
  "/permissions [list] · /permissions add [--session|--user|--project] <allow|deny|ask> [kind[,kind]] [@agent] [regex] · /permissions remove <id> · /permissions allow <request> [--project]"

export interface ListedRuleView extends ListedRule {
  /** s1, u2, p1, … (what /permissions remove takes). */
  id: string
  text: string
}

/**
 * Every rule in the order the policy tries them: deny rules from the files first (a broad session
 * "always allow" never beats a deny you wrote down), then session rules, then the files' others.
 */
export function listRules(rt: Runtime): ListedRuleView[] {
  const session: ListedRule[] = rt.policy.sessionRules().map((rule, index) => ({ source: "session", index, rule }))
  const files = readFileRules(rt.projectRoot)
  const ordered = [...files.filter((r) => r.rule.action === "deny"), ...session, ...files.filter((r) => r.rule.action !== "deny")]
  return ordered.map((r) => ({ ...r, id: `${PREFIX[r.source]}${r.index + 1}`, text: formatRule(r.rule) }))
}

/** Re-read the files' rules into the running policy. */
export function reloadRules(rt: Runtime): void {
  const fresh = loadConfig({ projectRoot: rt.projectRoot })
  if (fresh.failed.length) throw new Error(`config not reloaded: ${fresh.errors.join("; ")}`)
  rt.config.policy.rules = fresh.config.policy.rules
  rt.policy.configure(rt.config.policy.preset, fresh.config.policy.rules)
}

/** Add a rule (session: in memory only; otherwise to that config file). Returns its id. */
export function addRule(rt: Runtime, rule: PolicyRule, source: RuleSource): string {
  if (source === "session") return `s${rt.policy.addSessionRule(rule) + 1}`
  const { index } = addRuleToFile(rt.projectRoot, source, rule)
  reloadRules(rt)
  return `${PREFIX[source]}${index + 1}`
}

export function removeRule(rt: Runtime, id: string): PolicyRule {
  const m = /^([supl])(\d+)$/i.exec(id.trim())
  if (!m) throw new Error(`no rule "${id}" (ids look like s1, u2, p1: see /permissions)`)
  const source = (Object.entries(PREFIX).find(([, p]) => p === (m[1] as string).toLowerCase()) as [RuleSource, string])[0]
  const index = Number(m[2]) - 1
  if (source === "session") {
    const r = rt.policy.removeSessionRule(index)
    if (!r) throw new Error(`no session rule ${id}`)
    return r
  }
  const removed = removeRuleFromFile(rt.projectRoot, source, index)
  reloadRules(rt)
  return removed
}

/**
 * The rule "always allow" saves for a request: the agent's own suggestion when it made one,
 * otherwise exactly this request (its kind and full title). Undefined when the title was cut
 * (a rule from part of a command could allow more than you saw).
 */
export function proposeRule(p: Pick<PendingApproval, "title" | "kind" | "rule">): PolicyRule | undefined {
  if (p.rule?.match || p.rule?.kinds?.length)
    return { ...(p.rule.kinds?.length ? { kinds: p.rule.kinds } : {}), ...(p.rule.match ? { match: p.rule.match } : {}), action: "allow" }
  if (/…\(\+\d+ chars\)|\(\+\d+ lines?\)/.test(p.title)) return undefined
  return { kinds: [p.kind ?? "other"], match: `^${regexLiteral(p.title)}(\\n|$)`, action: "allow" }
}

/** "Always allow" on a prompt: save the proposed rule (session, or the project's config file). */
export function saveAlwaysAllow(rt: Runtime, a: AgentRuntime, pending: PendingApproval, scope: "session" | "project"): string | undefined {
  const rule = proposeRule(pending)
  if (!rule) return undefined
  try {
    const id = addRule(rt, rule, scope)
    rt.emit({ type: "log", data: { level: "info", message: `always allow (${scope}): ${formatRule(rule)} · /permissions lists it as ${id}` } }, a.info.agentId)
    return id
  } catch (e) {
    rt.emit({ type: "log", data: { level: "warn", message: `couldn't save the rule: ${e instanceof Error ? e.message : String(e)}` } }, a.info.agentId)
    return undefined
  }
}

function formatList(rows: ListedRuleView[]): string {
  if (!rows.length) return `no rules yet (the preset decides) · ${PERMISSIONS_USAGE}`
  const lines = rows.map((r) => `${r.id.padEnd(4)} ${r.source.padEnd(8)} ${r.text}${r.untrusted ? "  (not trusted yet: baton trust)" : ""}`)
  return `${lines.join("\n")}\ntried top to bottom, the first match decides (deny rules from files come first) · /permissions remove <id> · /permissions add …`
}

/** `/permissions …` (registered in input.ts). */
export async function permissionsCommand(rt: Runtime, rest: string, who?: string): Promise<string> {
  const m = /^(\S*)\s*([\s\S]*)$/.exec(rest.trim()) as RegExpExecArray
  const sub = (m[1] ?? "").toLowerCase()
  const tail = (m[2] ?? "").trim()
  if (!sub || sub === "list" || sub === "--json") {
    const rows = listRules(rt)
    return sub === "--json" || tail === "--json" ? JSON.stringify(rows) : formatList(rows)
  }
  if (sub === "add") {
    const { rule, source } = parseRuleSpec(tail)
    const id = addRule(rt, rule, source)
    return `added ${id} (${source}): ${formatRule(rule)}`
  }
  if (sub === "remove" || sub === "rm" || sub === "delete" || sub === "del") {
    if (!tail) throw new Error("usage: /permissions remove <id> (ids are in /permissions)")
    const r = removeRule(rt, tail)
    return `removed ${tail}: ${formatRule(r)}`
  }
  if (sub === "allow") {
    const project = /(^|\s)--project(\s|$)/.test(tail)
    const reqId = tail.replace(/(^|\s)--project(\s|$)/, " ").trim()
    const pending = reqId ? rt.state.approvals.get(reqId) : [...rt.state.approvals.values()].sort((x, y) => x.ts - y.ts)[0]
    if (!pending) throw new Error(reqId ? `no waiting request ${reqId}` : "nothing is waiting for approval")
    if (pending.plan) throw new Error("that's a plan: approve it with /plan <agent> approve")
    const a = rt.agents.get(pending.agentId)
    if (!a) throw new Error("its agent is gone")
    const find = (k: string) => pending.options.find((o) => o.kind === k)
    // the project rule covers the next ones; "always" for the session is saved by the answer itself
    const id = project ? saveAlwaysAllow(rt, a, pending, "project") : undefined
    const opt = project ? (find("allow_once") ?? find("allow_always")) : (find("allow_always") ?? find("allow_once"))
    await rt.resolvePermission(pending.agentId, pending.requestId, opt?.optionId ?? null, "user", who)
    if (!project && !find("allow_always")) saveAlwaysAllow(rt, a, pending, "session")
    const saved = project ? id : listRules(rt).find((r) => r.source === "session" && JSON.stringify(r.rule) === JSON.stringify(proposeRule(pending)))?.id
    return `allowed "${pending.title}"${saved ? ` and saved rule ${saved}${project ? " in .baton/config.toml" : " (this session)"}` : " (no rule saved: the request was cut short)"}`
  }
  throw new Error(PERMISSIONS_USAGE)
}
