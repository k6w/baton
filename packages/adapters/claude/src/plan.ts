/**
 * Plan mode and "always allow" rules for the Claude adapter. Baton's plan mode maps to Claude
 * Code's own permissionMode "plan": the CLI keeps the session read-only and asks to leave it with
 * ExitPlanMode, whose input carries the plan — that request is the user's plan approval. Claude's
 * permission suggestions (e.g. `Bash(npm test:*)`) become the rule "always allow" proposes.
 */
import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk"
import type { PermissionOption } from "@batonsh/protocol"

export const PLAN_TOOL = "ExitPlanMode"

export const PLAN_OPTIONS: PermissionOption[] = [
  { optionId: "allow_once", name: "Approve plan", kind: "allow_once" },
  { optionId: "reject_once", name: "Ask for changes", kind: "reject_once" },
]

export const PLAN_CHANGES_MESSAGE = "The user wants changes to the plan before you start; their notes follow. Stay in plan mode and revise it."

/** The plan text of an ExitPlanMode call. */
export function planText(input: Record<string, unknown>): string {
  return typeof input.plan === "string" ? input.plan.trim() : ""
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
/**
 * One shell command's arguments: no chaining, redirection, substitution or new lines — and no
 * "(" or "…", so a title whose hidden tail Baton cut ("(+1 line)", "…(+300 chars)") never matches.
 */
const ARGS = "(\\s[^;&|<>`$\\n(…]*)?"

/**
 * Claude's suggestions → the rule Baton saves for "always allow", matched against Baton's request
 * title (`Bash(npm test …)`). Only shell-command suggestions map cleanly; others propose nothing
 * (Baton then saves a rule for exactly that request).
 */
export function ruleFromSuggestions(suggestions: readonly PermissionUpdate[] | undefined): { kinds: string[]; match: string } | undefined {
  for (const s of suggestions ?? []) {
    if (s.type !== "addRules" || s.behavior !== "allow") continue
    for (const r of s.rules) {
      if (r.toolName !== "Bash" || !r.ruleContent) continue
      const c = r.ruleContent.trim()
      const prefix = /^(.*?)(?::\*| \*)$/.exec(c)
      if (prefix?.[1]?.trim()) return { kinds: ["execute"], match: `^Bash\\(${esc(prefix[1].trim())}${ARGS}\\)(\\n|$)` }
      if (!/[*\n]/.test(c)) return { kinds: ["execute"], match: `^Bash\\(${esc(c)}\\)(\\n|$)` }
    }
  }
  return undefined
}
