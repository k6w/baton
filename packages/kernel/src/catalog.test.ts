import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BUILTIN_SKILL_FILES } from "./builtin-skills.ts"
import { BUILTIN_ROLES, builtinSkills, loadRoles, loadSkills, readSkill, readSkillFile, type Skill, skillFiles, suggestSkills } from "./catalog.ts"
import { BatonConfig } from "./config.ts"

const ENGINEERING = ["debugging", "test-driven", "code-review", "lean-code", "planning", "shipping", "prototyping", "writing-skills"]

let root = ""
let cfgDir = ""
const prevCfg = process.env.BATON_CONFIG_DIR
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "baton-catalog-"))
  cfgDir = mkdtempSync(join(tmpdir(), "baton-catalog-cfg-"))
  process.env.BATON_CONFIG_DIR = cfgDir
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(cfgDir, { recursive: true, force: true })
  if (prevCfg === undefined) delete process.env.BATON_CONFIG_DIR
  else process.env.BATON_CONFIG_DIR = prevCfg
})

function writeSkill(name: string, header: string, body: string, extra: Record<string, string> = {}) {
  const dir = join(root, ".baton", "skills", name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "SKILL.md"), `---\n${header}\n---\n${body}\n`)
  for (const [f, c] of Object.entries(extra)) {
    mkdirSync(join(dir, f, ".."), { recursive: true })
    writeFileSync(join(dir, f), c)
  }
  return dir
}

describe("built-in engineering skills", () => {
  test("ship embedded with a when-to-use description, keywords and no leftover frontmatter", () => {
    const skills = new Map(builtinSkills().map((s) => [s.name, s]))
    for (const name of ENGINEERING) {
      const s = skills.get(name)
      expect(s, name).toBeDefined()
      expect(s?.dir).toBe(`builtin:${name}`)
      expect(s?.description.length).toBeGreaterThan(60)
      expect(s?.description.length).toBeLessThanOrEqual(300)
      expect(s?.keywords?.length).toBeGreaterThan(3)
      const text = readSkill(s as Skill)
      expect(text.startsWith(`# Skill: ${name}\n\n`)).toBe(true)
      expect(text).not.toContain(`name: ${name}\n`)
    }
    expect(readSkill(skills.get("code-review") as Skill)).toContain("submit_review")
    expect(readSkill(skills.get("planning") as Skill)).toContain("plan_tasks")
    expect(readSkill(skills.get("debugging") as Skill)).toContain("regression test")
  })

  test("reference files are embedded, listed by readSkill and readable by path", () => {
    const skills = new Map(builtinSkills().map((s) => [s.name, s]))
    for (const [name, files] of Object.entries(BUILTIN_SKILL_FILES)) {
      const s = skills.get(name) as Skill
      expect(skillFiles(s)).toEqual(Object.keys(files).sort())
      const text = readSkill(s)
      expect(text).toContain(`load_skill("${name}", "<file>")`)
      for (const [f, body] of Object.entries(files)) {
        expect(text).toContain(`- ${f}`)
        expect(body.length).toBeGreaterThan(200)
        expect(readSkillFile(s, f)).toBe(body)
        // the skill body points workers at its reference files by their real path
        expect(readSkill(s)).toContain(f)
      }
    }
    const tdd = skills.get("test-driven") as Skill
    expect(readSkillFile(tdd, "./references\\mocking.md")).toContain("Fake")
    expect(readSkillFile(tdd, "references/nope.md")).toBeUndefined()
    expect(readSkillFile(tdd, "SKILL.md")).toBe(readSkill(tdd))
    // a skill without extra files lists none
    expect(readSkill(skills.get("shipping") as Skill)).not.toContain("Files in this skill")
  })

  test("every load_skill(name, file) pointer in a built-in skill resolves", () => {
    const skills = new Map(builtinSkills().map((s) => [s.name, s]))
    let pointers = 0
    for (const s of skills.values())
      for (const m of readSkill(s).matchAll(/load_skill\("([a-z-]+)", "([^"<]+)"\)/g)) {
        pointers++
        expect(readSkillFile(skills.get(m[1] as string) as Skill, m[2] as string), m[0]).toBeDefined()
      }
    expect(pointers).toBeGreaterThanOrEqual(7)
  })
})

describe("folder skills with supporting files", () => {
  test("keywords from the header; references listed and readable; no escaping the folder", () => {
    const dir = writeSkill("deploy", "description: Ship to prod\nkeywords: [release, rollout]", "Run make deploy.", {
      "references/rollback.md": "Run make rollback.",
      "examples/ok.txt": "ok",
    })
    writeFileSync(join(root, "secret.txt"), "nope")
    const s = loadSkills(root, BatonConfig.parse({})).get("deploy") as Skill
    expect(s.keywords).toEqual(["release", "rollout"])
    expect(skillFiles(s)).toEqual(["examples/ok.txt", "references/rollback.md"])
    const text = readSkill(s)
    expect(text).toContain("Run make deploy.")
    expect(text).toContain("- references/rollback.md")
    expect(text).toContain(dir)
    expect(readSkillFile(s, "references/rollback.md")).toBe("Run make rollback.")
    expect(readSkillFile(s, "references")).toBeUndefined()
    expect(readSkillFile(s, "../../../secret.txt")).toBeUndefined()
    expect(readSkillFile(s, join(root, "secret.txt"))).toBeUndefined()
    expect(readSkillFile(s, "missing.md")).toBeUndefined()
  })

  test("a folder skill replaces a built-in one, files and all", () => {
    writeSkill("debugging", "description: Our way", "Ask in #oncall first.")
    const s = loadSkills(root, BatonConfig.parse({})).get("debugging") as Skill
    expect(s.source).toBe("project")
    expect(skillFiles(s)).toEqual([])
    expect(readSkillFile(s, "references/feedback-loops.md")).toBeUndefined()
  })
})

describe("suggestSkills", () => {
  const all = builtinSkills()
  const top = (task: string, n = 3) => suggestSkills(task, all, n).map((s) => s.name)

  test("picks the skill whose job the task describes", () => {
    expect(top("The parser crashes on empty input; find the root cause and fix it")[0]).toBe("debugging")
    expect(top("Add unit tests for the tokenizer, mock the HTTP client")[0]).toBe("test-driven")
    expect(top("Review the diff in claude-2's worktree and submit_review")[0]).toBe("code-review")
    expect(top("Refactor the config loader, remove dead code and simplify it")[0]).toBe("lean-code")
    expect(top("Write the commit message, PR description and changelog entry")[0]).toBe("shipping")
    expect(top("Spike a quick prototype of streaming uploads")[0]).toBe("prototyping")
    expect(top("Create a new SKILL.md for our deploy process")[0]).toBe("writing-skills")
    expect(top("Split this request into tasks with dependencies for parallel workers")[0]).toBe("planning")
    expect(top("Restyle the landing page hero")).not.toContain("debugging")
  })

  test("pure: no match → nothing, limit respected, ties keep input order, custom keywords count", () => {
    expect(suggestSkills("", all)).toEqual([])
    expect(suggestSkills("zzz qqq", all)).toEqual([])
    expect(suggestSkills("fix the flaky test and the crash bug, then refactor", all, 1)).toHaveLength(1)
    const a: Skill = { name: "alpha", description: "", dir: "x", source: "project", keywords: ["kafka"] }
    const b: Skill = { name: "beta", description: "", dir: "x", source: "project", keywords: ["kafka"] }
    expect(suggestSkills("Kafka consumer lag", [a, b]).map((s) => s.name)).toEqual(["alpha", "beta"])
    expect(suggestSkills("Kafka consumer lag", [b, a]).map((s) => s.name)).toEqual(["beta", "alpha"])
    const c: Skill = { name: "gamma", description: "", dir: "x", source: "project", keywords: ["consumer lag"] }
    expect(suggestSkills("why is consumer lag growing", [a, c]).map((s) => s.name)).toEqual(["gamma"])
  })
})

describe("role wiring", () => {
  test("built-in roles start with their skills and tell the worker to load them", () => {
    const want: Record<string, string[]> = {
      debugger: ["debugging"],
      tester: ["test-driven", "ui-testing"],
      reviewer: ["code-review"],
      refactorer: ["lean-code"],
      security: ["security-audit"],
      frontend: ["design-taste", "motion", "ui-testing", "visual-qa", "ui-evidence"],
    }
    const roles = loadRoles(root, BatonConfig.parse({}))
    for (const [role, skills] of Object.entries(want)) {
      expect(roles.get(role)?.skills, role).toEqual(skills)
      expect(BUILTIN_ROLES[role]?.prompt).toContain(`${skills[0]} skill`)
    }
  })
})
