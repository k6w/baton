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
    // global input injection: the user's deny rules still deny, everything else asks (even yolo)
    if (this.forcedAsk(r)) {
      for (const rule of this.rules) if (rule.action === "deny" && this.match(rule, r)) return "deny"
      return "ask"
    }
    // the user's explicit rules win over anything remembered from a past click;
    // in yolo only deny rules still count (nothing asks)
    for (const rule of this.rules) {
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
