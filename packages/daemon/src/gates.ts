/**
 * Quality gates around a worker's result: the "Done means" brief it starts with, the UI evidence
 * check (screenshot paths that exist), and spotting a result that claims checks passed when
 * Baton's own acceptance run says otherwise.
 */
import { existsSync, statSync } from "node:fs"
import { isAbsolute, join } from "node:path"

/** Roles whose result must carry UI evidence (when [features] ui_evidence is on). */
export const EVIDENCE_ROLES = new Set(["frontend", "visual-qa"])

/** Whether a worker's result must show UI evidence: its role draws UI, or its task asks for screenshots ("none" opts out). */
export function needsEvidence(role: string | undefined, evidence: "screenshots" | "none" | undefined): boolean {
  if (evidence === "none") return false
  return evidence === "screenshots" || (!!role && EVIDENCE_ROLES.has(role.toLowerCase()))
}

/** The "Done means" block of a worker's prompt: conditions, the acceptance check, boundaries and evidence. */
export function doneMeansBlock(o: { acceptance?: string; doneWhen?: string[]; boundaries?: string[]; evidence?: boolean }): string | undefined {
  const lines: string[] = []
  for (const d of o.doneWhen ?? []) if (d.trim()) lines.push(`- ${d.trim()}`)
  if (o.acceptance)
    lines.push(`- Baton runs \`${o.acceptance}\` in your workspace when you finish; your result counts only if it passes. Run it yourself before you report.`)
  if (o.evidence)
    lines.push(
      "- Your result includes an **Evidence** section listing the screenshots you took (paths that exist, relative to your worktree or absolute, e.g. `.baton/shots/<label>/home-390-after.png`). Baton checks the files exist.",
    )
  const bounds = (o.boundaries ?? []).map((b) => b.trim()).filter(Boolean)
  if (!lines.length && !bounds.length) return undefined
  const out = ["\n## Done means", ...lines]
  if (bounds.length) out.push("", "Boundaries — do not touch:", ...bounds.map((b) => `- ${b}`))
  return out.join("\n")
}

const IMAGE = /(?:!\[[^\]]*\]\(([^)\s]+)\)|`([^`\n]+\.(?:png|jpe?g|webp|gif))`|(?<![\w.~/\\:-])((?:[A-Za-z]:)?[\w.~/\\-]*\.(?:png|jpe?g|webp|gif))\b)/gi

/** Screenshot paths mentioned in a result (markdown images, `code` spans, bare paths). */
export function screenshotPaths(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(IMAGE)) {
    const p = (m[1] ?? m[2] ?? m[3] ?? "").trim()
    if (/\.(png|jpe?g|webp|gif)$/i.test(p) && !/^https?:/i.test(p)) out.add(p)
  }
  return [...out]
}

export interface EvidenceCheck {
  ok: boolean
  found: string[]
  missing: string[]
  /** What is wrong, for the worker and the lead. */
  problem?: string
}

/** A result passes when it names at least one screenshot that exists on disk (relative to cwd, or absolute). */
export function checkEvidence(text: string, cwd: string): EvidenceCheck {
  const paths = screenshotPaths(text)
  const exists = (p: string) => {
    try {
      const abs = isAbsolute(p) ? p : join(cwd, p)
      return existsSync(abs) && statSync(abs).isFile()
    } catch {
      return false
    }
  }
  const found = paths.filter(exists)
  const missing = paths.filter((p) => !found.includes(p))
  if (found.length) return { ok: true, found, missing }
  return {
    ok: false,
    found,
    missing,
    problem: paths.length
      ? `none of the screenshots it lists exist (${missing.slice(0, 6).join(", ")}${missing.length > 6 ? ", …" : ""})`
      : "no screenshot paths (an Evidence section listing the screenshots you took)",
  }
}

/** Does a summary claim its tests / checks passed? ("all tests pass", "acceptance ✓", "bun test → 41 pass, 0 fail") */
export function claimsPassed(text: string): boolean {
  return (
    /\b(tests?|specs?|checks?|acceptance|typecheck|lint|build|suite|ci)\b[^\n.]{0,60}\b(pass(es|ed|ing)?|green|succeed(s|ed)?|ok)\b/i.test(text) ||
    /\b(all|everything)\b[^\n.]{0,20}\b(pass(es|ed|ing)?|green)\b/i.test(text) ||
    /\b\d+\s+pass(ed)?\b[^\n]{0,20}\b0\s+fail/i.test(text) ||
    /(acceptance|tests?)\s*[✓✔]/i.test(text)
  )
}
