/**
 * Skills that ship with Baton. The SKILL.md files are imported as text, so `bun build --compile`
 * embeds them in the single-file binary; nothing is read from disk at run time. A skill folder with
 * the same name (project, personal, .claude, config dirs) replaces the built-in one.
 */
import designTaste from "./skills/design-taste/SKILL.md" with { type: "text" }
import uiEvidence from "./skills/ui-evidence/SKILL.md" with { type: "text" }
import visualQa from "./skills/visual-qa/SKILL.md" with { type: "text" }

/** name → raw SKILL.md (frontmatter + body). */
export const BUILTIN_SKILLS: Record<string, string> = {
  "design-taste": designTaste,
  "visual-qa": visualQa,
  "ui-evidence": uiEvidence,
}
