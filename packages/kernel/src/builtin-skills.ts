/**
 * Skills that ship with Baton. The SKILL.md files (and their reference files) are imported as text,
 * so `bun build --compile` embeds them in the single-file binary; nothing is read from disk at run
 * time. A skill folder with the same name (project, personal, .claude, config dirs) replaces the
 * built-in one.
 */

import codeReviewAudit from "./skills/code-review/references/architecture-audit.md" with { type: "text" }
import codeReview from "./skills/code-review/SKILL.md" with { type: "text" }
import debuggingLoops from "./skills/debugging/references/feedback-loops.md" with { type: "text" }
import debugging from "./skills/debugging/SKILL.md" with { type: "text" }
import designTasteRefAiTells from "./skills/design-taste/references/ai-tells.md" with { type: "text" }
import designTasteRefLearningFromCorrections from "./skills/design-taste/references/learning-from-corrections.md" with { type: "text" }
import designTasteRefUiCopy from "./skills/design-taste/references/ui-copy.md" with { type: "text" }
import designTasteRefUiStack from "./skills/design-taste/references/ui-stack.md" with { type: "text" }
import designTaste from "./skills/design-taste/SKILL.md" with { type: "text" }
import leanCodeTwice from "./skills/lean-code/references/design-it-twice.md" with { type: "text" }
import leanCode from "./skills/lean-code/SKILL.md" with { type: "text" }
import motionRefGestures from "./skills/motion/references/gestures.md" with { type: "text" }
import motionRefMobileNative from "./skills/motion/references/mobile-native.md" with { type: "text" }
import motionRefPerformance from "./skills/motion/references/performance.md" with { type: "text" }
import motionRefRecipes from "./skills/motion/references/recipes.md" with { type: "text" }
import motion from "./skills/motion/SKILL.md" with { type: "text" }
import planningRetro from "./skills/planning/references/retro.md" with { type: "text" }
import planningTemplates from "./skills/planning/references/spec-and-tasks.md" with { type: "text" }
import planning from "./skills/planning/SKILL.md" with { type: "text" }
import prototyping from "./skills/prototyping/SKILL.md" with { type: "text" }
import securityAuditRefAuthn from "./skills/security-audit/references/authn.md" with { type: "text" }
import securityAuditRefAuthz from "./skills/security-audit/references/authz.md" with { type: "text" }
import securityAuditRefCicd from "./skills/security-audit/references/cicd.md" with { type: "text" }
import securityAuditRefJwt from "./skills/security-audit/references/jwt.md" with { type: "text" }
import securityAuditRefLlmAgents from "./skills/security-audit/references/llm-agents.md" with { type: "text" }
import securityAuditRefSecretsDeps from "./skills/security-audit/references/secrets-deps.md" with { type: "text" }
import securityAuditRefSmartContracts from "./skills/security-audit/references/smart-contracts.md" with { type: "text" }
import securityAudit from "./skills/security-audit/SKILL.md" with { type: "text" }
import shipping from "./skills/shipping/SKILL.md" with { type: "text" }
import testDrivenFlaky from "./skills/test-driven/references/flaky-tests.md" with { type: "text" }
import testDrivenMocking from "./skills/test-driven/references/mocking.md" with { type: "text" }
import testDriven from "./skills/test-driven/SKILL.md" with { type: "text" }
import uiEvidence from "./skills/ui-evidence/SKILL.md" with { type: "text" }
import uiTestingRefAssertions from "./skills/ui-testing/references/assertions.md" with { type: "text" }
import uiTestingRefBreakUi from "./skills/ui-testing/references/break-ui.md" with { type: "text" }
import uiTestingRefHarness from "./skills/ui-testing/references/harness.md" with { type: "text" }
import uiTesting from "./skills/ui-testing/SKILL.md" with { type: "text" }
import visualQa from "./skills/visual-qa/SKILL.md" with { type: "text" }
import writingSkillsChecklist from "./skills/writing-skills/references/checklist.md" with { type: "text" }
import writingSkills from "./skills/writing-skills/SKILL.md" with { type: "text" }

/** name → raw SKILL.md (frontmatter + body). */
export const BUILTIN_SKILLS: Record<string, string> = {
  "design-taste": designTaste,
  "visual-qa": visualQa,
  "ui-evidence": uiEvidence,
  debugging,
  "test-driven": testDriven,
  "code-review": codeReview,
  "lean-code": leanCode,
  planning,
  shipping,
  prototyping,
  "writing-skills": writingSkills,
  motion,
  "ui-testing": uiTesting,
  "security-audit": securityAudit,
}

/** name → { relative path → text }: the extra files that ship next to a built-in SKILL.md. */
export const BUILTIN_SKILL_FILES: Record<string, Record<string, string>> = {
  debugging: { "references/feedback-loops.md": debuggingLoops },
  "test-driven": { "references/mocking.md": testDrivenMocking, "references/flaky-tests.md": testDrivenFlaky },
  "code-review": { "references/architecture-audit.md": codeReviewAudit },
  "lean-code": { "references/design-it-twice.md": leanCodeTwice },
  planning: { "references/spec-and-tasks.md": planningTemplates, "references/retro.md": planningRetro },
  "writing-skills": { "references/checklist.md": writingSkillsChecklist },
  "design-taste": {
    "references/ai-tells.md": designTasteRefAiTells,
    "references/learning-from-corrections.md": designTasteRefLearningFromCorrections,
    "references/ui-copy.md": designTasteRefUiCopy,
    "references/ui-stack.md": designTasteRefUiStack,
  },
  motion: {
    "references/gestures.md": motionRefGestures,
    "references/mobile-native.md": motionRefMobileNative,
    "references/performance.md": motionRefPerformance,
    "references/recipes.md": motionRefRecipes,
  },
  "ui-testing": {
    "references/assertions.md": uiTestingRefAssertions,
    "references/break-ui.md": uiTestingRefBreakUi,
    "references/harness.md": uiTestingRefHarness,
  },
  "security-audit": {
    "references/authn.md": securityAuditRefAuthn,
    "references/authz.md": securityAuditRefAuthz,
    "references/cicd.md": securityAuditRefCicd,
    "references/jwt.md": securityAuditRefJwt,
    "references/llm-agents.md": securityAuditRefLlmAgents,
    "references/secrets-deps.md": securityAuditRefSecretsDeps,
    "references/smart-contracts.md": securityAuditRefSmartContracts,
  },
}
