import { describe, expect, test } from "bun:test"
import { BUILTIN_SKILL_FILES, BUILTIN_SKILLS } from "./builtin-skills.ts"
import { builtinSkills, readSkill, readSkillFile, type Skill, suggestSkills } from "./catalog.ts"

// The UI / motion / testing / security skills. Generic loader behaviour (file listing, folder skills,
// path escaping) is covered in catalog.test.ts; this file checks the content these skills ship.
const UI = ["design-taste", "motion", "ui-testing", "security-audit"]
const catalog = () => new Map(builtinSkills().map((s) => [s.name, s]))

describe("built-in UI and security skills", () => {
  test("load with a name, a short description, keywords and a substantial body", () => {
    const skills = catalog()
    for (const name of UI) {
      const s = skills.get(name)
      expect(s, name).toBeDefined()
      expect(s?.source).toBe("builtin")
      expect(s?.description.length).toBeGreaterThan(60)
      expect(s?.description.length).toBeLessThanOrEqual(300)
      expect(s?.keywords?.length).toBeGreaterThan(5)
      expect(BUILTIN_SKILLS[name]).toContain(`name: ${name}\n`)
      const text = readSkill(s as Skill)
      expect(text.startsWith(`# Skill: ${name}\n\n`)).toBe(true)
      expect(text).not.toContain("description:")
      expect(text.length).toBeGreaterThan(3000)
    }
  })

  test("every reference a skill mentions ships with it, and every shipped file is mentioned", () => {
    const skills = catalog()
    for (const name of UI) {
      const body = BUILTIN_SKILLS[name] ?? ""
      const files = BUILTIN_SKILL_FILES[name] ?? {}
      const shipped = Object.keys(files)
      expect(shipped.length, name).toBeGreaterThan(0)
      // written as `references/x.md`, or as `x.md` next to a load_skill("<skill>", "references/<file>") hint
      const mentioned = new Set([...body.matchAll(/`(?:references\/)?([a-z0-9-]+\.md)`/g)].map((m) => `references/${m[1]}`))
      for (const ref of mentioned) expect(shipped, `${name} mentions ${ref}`).toContain(ref)
      for (const file of shipped) {
        expect(mentioned.has(file), `${name} never mentions ${file}`).toBe(true)
        expect((files[file] ?? "").trim().length).toBeGreaterThan(500)
        expect(readSkillFile(skills.get(name) as Skill, file)).toBe(files[file])
      }
    }
  })

  test("skills they point at exist", () => {
    const names = new Set(Object.keys(BUILTIN_SKILLS))
    for (const name of UI) {
      const all = [BUILTIN_SKILLS[name] ?? "", ...Object.values(BUILTIN_SKILL_FILES[name] ?? {})].join("\n")
      for (const other of ["motion", "ui-testing", "visual-qa", "ui-evidence", "design-taste", "security-audit"])
        if (all.includes(`\`${other}\``)) expect(names.has(other), other).toBe(true)
    }
  })

  test("key content is where workers expect it", () => {
    const skills = catalog()
    const file = (name: string, f: string) => readSkillFile(skills.get(name) as Skill, f) ?? ""
    expect(file("motion", "references/recipes.md")).toContain("@starting-style")
    expect(file("ui-testing", "references/harness.md")).toContain("taskkill")
    expect(file("security-audit", "references/cicd.md")).toContain("pull_request_target")
    expect(file("security-audit", "references/jwt.md")).toContain('"alg":"none"')
    const sec = BUILTIN_SKILLS["security-audit"] ?? ""
    expect(sec).toContain("No proof, no finding")
    expect(sec).toContain("Never probe production")
    expect(sec).toContain("submit_review")
    expect(BUILTIN_SKILLS.motion).toContain("prefers-reduced-motion")
  })

  test("suggestSkills picks them for their tasks", () => {
    const top = (task: string) => suggestSkills(task, builtinSkills(), 3).map((s) => s.name)
    expect(top("Add a drag-to-dismiss sheet with a spring animation and reduced motion")[0]).toBe("motion")
    expect(top("Write a Playwright e2e test of the signup flow and check console errors")).toContain("ui-testing")
    expect(top("Audit the OAuth login and JWT handling for vulnerabilities")[0]).toBe("security-audit")
    expect(top("Redesign the landing page typography and palette")[0]).toBe("design-taste")
  })
})

describe("UI skills point at the screen tools", () => {
  test("and forbid driving real windows", () => {
    for (const name of ["ui-testing", "visual-qa", "ui-evidence"]) {
      const body = BUILTIN_SKILLS[name] ?? ""
      expect(body, name).toMatch(/browser_screenshot|browser_open/)
      expect(body, name).toContain("SendKeys")
      expect(body, name).toMatch(/xdotool/)
    }
    expect(BUILTIN_SKILLS["ui-testing"]).toContain("term_run")
  })
})
