/**
 * Approval policy engine. Every native permission request (Codex approvals, Claude
 * canUseTool, ACP request_permission, OpenCode permissions) lands here first; rules may
 * auto-allow or auto-deny, everything else goes to the user's approval inbox.
 */
import type { PolicyRule } from "@batonsh/kernel"
import type { PermissionOption, ToolKind } from "@batonsh/protocol"
import { inputInjection } from "./injection.ts"

export type Decision = "allow" | "deny" | "ask"

export interface PolicyRequest {
  agentId: string
  agentName: string
  adapter: string
  title: string
  kind?: ToolKind
  detail?: string
}

/** Baton's own coordination tools (spawn_agent, send_message, …) never need a human. */
// Anchored + kind-restricted so a shell command that merely *mentions* baton can't slip through.
const BUILTIN_RULES: PolicyRule[] = [
  {
    kinds: ["other", "delegate", "think", "fetch"],
    // tool titles differ per agent: mcp__baton__x (Claude, older), "baton - x (MCP)" (Claude Code 2.x),
    // baton.x / baton_x (OpenCode, ACP), and codex's elicitation prompt
    match: '^(mcp__baton__\\w+|baton[._]\\w+|baton - \\w+ \\(MCP\\)|baton: Allow the baton MCP server to run tool "\\w+"\\??)(\\(|\\s*$|\\n)',
    action: "allow",
  },
]

const PRESETS: Record<"strict" | "balanced" | "yolo", PolicyRule[]> = {
  strict: [{ kinds: ["read", "search", "think"], action: "allow" }],
  balanced: [
    { kinds: ["read", "search", "think", "switch_mode"], action: "allow" },
    // destructive / outward-facing commands always ask
    {
      kinds: ["execute"],
      match: "\\b(rm\\s+-rf|git\\s+push|git\\s+reset\\s+--hard|sudo|curl[^|]*\\|\\s*(ba)?sh|npm\\s+publish|docker\\s+push|kubectl\\s+(apply|delete))\\b",
      action: "ask",
    },
    { kinds: ["edit"], action: "allow" },
  ],
  yolo: [{ action: "allow" }],
}

export type Autonomy = "normal" | "ask" | "auto" | "yolo"

/** The preset an autonomy level implies (normal = whatever is configured). */
const AUTONOMY_PRESET: Record<Exclude<Autonomy, "normal">, "strict" | "balanced" | "yolo"> = { ask: "strict", auto: "balanced", yolo: "yolo" }

export class PolicyEngine {
  /** "agentId|toolName-or-kind" → remembered decision from allow_always / reject_always. */
  private remembered = new Map<string, "allow" | "deny">()
  private autonomy: Autonomy = "normal"
  /** Agents that may not edit files (read-only roles: reviewers, researchers, auditors). */
  private readOnly = new Set<string>()
  /** Agents in plan mode: read and think only until the user approves their plan (planmode.ts). */
  private planning = new Set<string>()
  /** Rules added for this session only (/permissions add, "always allow"): they come before the config's. */
  private session: PolicyRule[] = []

  constructor(
    private preset: "strict" | "balanced" | "yolo",
    private rules: PolicyRule[],
  ) {}

  configure(preset: "strict" | "balanced" | "yolo", rules: PolicyRule[]) {
    this.preset = preset
    this.rules = rules
  }

  /**
   * Remembered decisions are scoped narrowly: shell commands by their full command line
   * (so "always allow `npm test`" never covers `npm publish`), other tools by tool + target.
   */
  private key(r: PolicyRequest): string {
    const kind = r.kind ?? "other"
    const subject = kind === "execute" ? normalize(`${r.title}\n${r.detail ?? ""}`) : `${verb(r.title)}|${normalize(r.title)}`
    return `${r.agentId}|${kind}|${subject}`
  }

  private match(rule: PolicyRule, r: PolicyRequest): boolean {
    if (rule.kinds?.length && !rule.kinds.includes(r.kind ?? "other")) return false
    if (rule.agents?.length && !rule.agents.includes(r.agentName) && !rule.agents.includes(r.adapter)) return false
    if (rule.match) {
      let re: RegExp
      try {
        re = new RegExp(rule.match, "i")
      } catch {
        return false
      }
      if (!re.test(`${r.title}\n${r.detail ?? ""}`)) return false
    }
    return true
  }

  /** Run-wide autonomy override: ask → strict, auto → balanced, yolo → allow everything your deny rules don't stop. */
  setAutonomy(mode: Autonomy) {
    this.autonomy = mode
  }

  setAccess(agentId: string, access: "read-only" | "write") {
    if (access === "read-only") this.readOnly.add(agentId)
    else this.readOnly.delete(agentId)
  }

  setPlanMode(agentId: string, on: boolean) {
    if (on) this.planning.add(agentId)
    else this.planning.delete(agentId)
  }

  inPlanMode(agentId: string): boolean {
    return this.planning.has(agentId)
  }

  /** The config's rules (user, then project files), as currently applied. */
  configRules(): readonly PolicyRule[] {
    return this.rules
  }

  /** Every rule in the order decide() tries them: config deny rules, session rules, the rest of the config's. */
  ordered(): PolicyRule[] {
    return [...this.rules.filter((r) => r.action === "deny"), ...this.session, ...this.rules.filter((r) => r.action !== "deny")]
  }

  sessionRules(): readonly PolicyRule[] {
    return this.session
  }

  /** Add a session rule (after the other session rules); an identical one is not added twice. */
  addSessionRule(rule: PolicyRule): number {
    const at = this.session.findIndex((r) => JSON.stringify(r) === JSON.stringify(rule))
    if (at >= 0) return at
    this.session.push(rule)
    return this.session.length - 1
  }

  removeSessionRule(index: number): PolicyRule | undefined {
    return this.session.splice(index, 1)[0]
  }

  /**
   * Why this request always needs the user, whatever the autonomy (yolo included) or past clicks:
   * a shell command that injects keystrokes / clicks into real windows. Undefined = nothing special.
   */
  forcedAsk(r: PolicyRequest): string | undefined {
    if (r.kind !== "execute") return undefined
    return inputInjection(`${r.title}
${r.detail ?? ""}`)
  }

  /** `autonomy`: decide as if the run were at that level (previews); default the current one. */
  decide(r: PolicyRequest, autonomy: Autonomy = this.autonomy): Decision {
    // read-only agents never edit, whatever the autonomy or their remembered answers
    if (this.readOnly.has(r.agentId) && (r.kind === "edit" || r.kind === "delete" || r.kind === "move")) return "deny"
    // plan mode: nothing that changes anything until the plan is approved; leaving it is the user's call
    if (this.planning.has(r.agentId)) {
      const d = planDecision(r)
      if (d) return d
    }
    // global input injection: the user's deny rules still deny, everything else asks (even yolo)
    if (this.forcedAsk(r)) {
      for (const rule of [...this.session, ...this.rules]) if (rule.action === "deny" && this.match(rule, r)) return "deny"
      return "ask"
    }
    // the user's explicit rules win over anything remembered from a past click; in yolo only deny
    // rules still count (nothing asks). A config file's deny rules come before session rules, so a
    // broad "always allow" from a prompt never overrides a deny you wrote down.
    for (const rule of this.ordered()) {
      if (autonomy === "yolo" && rule.action !== "deny") continue
      if (this.match(rule, r)) return rule.action
    }
    if (autonomy === "yolo") return "allow"
    const mem = this.remembered.get(this.key(r))
    if (mem) return mem
    const preset = autonomy === "normal" ? this.preset : AUTONOMY_PRESET[autonomy]
    for (const rule of [...BUILTIN_RULES, ...PRESETS[preset]]) if (this.match(rule, r)) return rule.action
    return "ask"
  }

  remember(r: PolicyRequest, kind: "allow_always" | "reject_always") {
    this.remembered.set(this.key(r), kind === "allow_always" ? "allow" : "deny")
  }

  forgetAgent(agentId: string) {
    this.readOnly.delete(agentId)
    this.planning.delete(agentId)
    for (const k of [...this.remembered.keys()]) if (k.startsWith(`${agentId}|`)) this.remembered.delete(k)
  }
}

function normalize(s: string): string {
  return s.trim().replace(/\s+/g, " ").slice(0, 500)
}

/** First word of a tool title: "Bash(make lint)" → "Bash", "Ran git diff" → "Ran git". */
function verb(title: string): string {
  const m = /^([\w.-]+)\(/.exec(title)
  if (m) return m[1] as string
  return title.split(/\s+/).slice(0, 2).join(" ")
}

export function pickOption(options: PermissionOption[], decision: "allow" | "deny"): PermissionOption | undefined {
  const want = decision === "allow" ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"]
  for (const k of want) {
    const o = options.find((x) => x.kind === k)
    if (o) return o
  }
  return undefined
}

/**
 * Shell commands that only look: in plan mode they go on to the normal rules instead of being denied.
 * Each entry is a command and the arguments it may take; anything with redirection, chaining,
 * substitution, a cut-off tail, or a flag that writes / runs something is not one of them.
 */
/**
 * Commands that only look, each with the ONLY flags it may carry (an allowlist: an unknown flag —
 * `--pager`, `--pre`, `--hostname-bin`, `-o file`, `-exec` … — makes the command not "looking").
 * `short`: single-letter flags (combinable, digits and punctuation values like `-n5`, `-d,` pass);
 * `long`: `--name` or `--name=value`. No rg / ag / find / tree: each can run a program or write a file.
 */
interface Looking {
  re: RegExp
  short?: string
  long?: string[]
}
const GIT_VIEW = [
  "--stat",
  "--shortstat",
  "--numstat",
  "--name-only",
  "--name-status",
  "--oneline",
  "--graph",
  "--decorate",
  "--all",
  "--cached",
  "--staged",
  "--patch",
  "--unified",
  "--format",
  "--pretty",
  "--since",
  "--until",
  "--after",
  "--before",
  "--author",
  "--grep",
  "--no-color",
  "--color",
  "--abbrev-commit",
  "--reverse",
  "--follow",
  "--max-count",
  "--word-diff",
  "--no-ext-diff",
  "--no-textconv",
  "--merges",
  "--no-merges",
  "--first-parent",
  "--date",
  "--relative",
  "--summary",
  "--ignore-all-space",
  "--ignore-space-change",
  "--diff-filter",
  "--no-patch",
  "--check",
  "--name-rev",
  "--left-right",
  "--cherry-pick",
  "--branches",
  "--tags",
  "--remotes",
  "--abbrev",
  "--short",
  "--long",
  "--porcelain",
  "--branch",
  "--untracked-files",
  "--ignored",
  "--show-toplevel",
  "--abbrev-ref",
  "--show-prefix",
  "--count",
  "--line-number",
  "--ignore-case",
  "--files-with-matches",
  "--word-regexp",
  "--extended-regexp",
  "--fixed-strings",
  "--others",
  "--modified",
  "--deleted",
  "--stage",
  "--exclude-standard",
  "--always",
  "--dirty",
  "--numbered",
  "--email",
]
const LOOKING: Looking[] = [
  { re: /^ls(\s|$)/, short: "aAlhRtrSs1dFGipnc", long: ["--all", "--almost-all", "--human-readable", "--color", "--recursive"] },
  { re: /^cat(\s|$)/, short: "nbsAETv", long: ["--number", "--show-all"] },
  { re: /^(head|tail)(\s|$)/, short: "ncqv", long: ["--lines", "--bytes", "--quiet"] },
  { re: /^wc(\s|$)/, short: "lwcmL", long: ["--lines", "--words", "--bytes", "--chars"] },
  {
    re: /^grep(\s|$)/,
    short: "rRniIlLcvwxEFPhHsqeoABC",
    long: [
      "--include",
      "--exclude",
      "--exclude-dir",
      "--color",
      "--line-number",
      "--ignore-case",
      "--recursive",
      "--count",
      "--files-with-matches",
      "--word-regexp",
      "--fixed-strings",
      "--extended-regexp",
      "--context",
      "--after-context",
      "--before-context",
      "--only-matching",
      "--invert-match",
    ],
  },
  { re: /^(pwd|printenv|whoami|dirname|basename|realpath)(\s|$)/, short: "LPsaze" },
  { re: /^which(\s|$)/, short: "a" },
  { re: /^echo(\s|$)/, short: "ne" },
  { re: /^stat(\s|$)/, short: "cfLx", long: ["--format"] },
  { re: /^(du|df)(\s|$)/, short: "shacdkmiT", long: ["--human-readable", "--summarize", "--max-depth"] },
  { re: /^diff(\s|$)/, short: "urqNywbBiU", long: ["--unified", "--recursive", "--brief", "--color", "--side-by-side"] },
  { re: /^cut(\s|$)/, short: "dfcbs", long: ["--delimiter", "--fields"] },
  { re: /^jq(\s|$)/, short: "rcsenSja", long: ["--raw-output", "--compact-output", "--slurp", "--sort-keys", "--arg", "--argjson"] },
  { re: /^nl(\s|$)/, short: "bnwsv" },
  { re: /^uname(\s|$)/, short: "asrmnvpo" },
  { re: /^git\s+(status|diff|log|show|blame|grep|ls-files|rev-parse|describe|shortlog)(\s|$)/, short: "spnuUbwSGLMcdeiIlEFvz", long: GIT_VIEW },
  { re: /^git\s+branch(\s+(-a|-r|-v|-vv|--all|--remotes|--list|--show-current))*\s*$/, short: "arv", long: ["--all", "--remotes", "--list", "--show-current"] },
  { re: /^git\s+remote(\s+-v|\s+show(\s+[\w.-]+)?)?\s*$/, short: "v" },
  { re: /^git\s+config\s+--get(-all|-regexp)?\s+[\w.-]+\s*$/, long: ["--get", "--get-all", "--get-regexp"] },
  { re: /^(npm|pnpm|yarn|bun)\s+(ls|list|outdated|why|view|info)(\s|$)/, short: "a", long: ["--depth", "--all", "--json", "--long", "--global"] },
]

/** Every flag in `part` is on its command's allowlist (quotes are what the shell strips). */
function flagsAllowed(part: string, l: Looking): boolean {
  const toks = part.split(/\s+/).map((t) => t.replace(/['"]/g, ""))
  for (const t of toks.slice(1)) {
    if (t === "--") break
    if (!t.startsWith("-") || t === "-") continue
    if (t.startsWith("--")) {
      if (!l.long?.includes(t.split("=")[0] as string)) return false
    } else if (![...t.slice(1)].every((ch) => !/[a-zA-Z]/.test(ch) || l.short?.includes(ch))) return false
  }
  return true
}

export function readOnlyCommand(cmd: string): boolean {
  const c = cmd
    .trim()
    .replace(/^Bash\((.*)\)$/s, "$1")
    .replace(/^(Ran|Run|Running|\$)\s+/, "")
  // a cut-off or multi-line command can hide anything after the part shown
  if (!c || /\n|…|\(\+\d+ (chars|lines?)\)/.test(c)) return false
  // no redirection, chaining, substitution, background jobs or escapes
  if (/[;&<>`$\\]/.test(c)) return false
  // a pipeline of looking commands looks too ("git log | head")
  return c.split(/\s*\|\s*/).every((raw) => {
    const part = raw.trim()
    const l = LOOKING.find((x) => x.re.test(part))
    return !!l && flagsAllowed(part, l)
  })
}

const BATON_CHANGING_TOOL =
  /(mcp__baton__|baton[._]|baton - |run tool ")(spawn_agent|kill_agent|interrupt_agent|merge|sync|answer_approval|ship|pr_update|pr_merge|train|propose_rule|propose_spec|plan_tasks|plan_edit|update_task|request_review|check_spec)\b/

/** Plan mode's say on a request; undefined = the normal rules decide. */
function planDecision(r: PolicyRequest): Decision | undefined {
  switch (r.kind) {
    case "edit":
    case "delete":
    case "move":
      return "deny"
    case "execute":
      return readOnlyCommand(r.title) ? undefined : "deny"
    case "switch_mode":
      // leaving plan mode (Claude's ExitPlanMode) is the plan approval: always the user's
      return "ask"
    default:
      // Baton's own tools that start, merge or ship work, or answer approvals, wait for the plan too
      return BATON_CHANGING_TOOL.test(r.title) ? "deny" : undefined
  }
}
