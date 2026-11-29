import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { loadSkills } from "./catalog.ts"
import { BatonConfig, loadConfig } from "./config.ts"
import {
  applySkillInstall,
  applySkillUpdate,
  describeInstallPlan,
  describeUpdatePlan,
  findInstalledSkill,
  listInstalledSkills,
  parseSkillSource,
  planSkillInstall,
  planSkillUpdate,
  removeInstalledSkill,
} from "./skill-install.ts"
import { readSkillLock, skillLockPath } from "./skill-lock.ts"
import { revokeTrust, trustEntries } from "./trust.ts"

let root = ""
let repo = ""
const dirs: string[] = []
const saved = { cfg: process.env.BATON_CONFIG_DIR, state: process.env.BATON_STATE_DIR }

function tmp(p: string) {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}

function git(args: string[], cwd = repo) {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr))
  return new TextDecoder().decode(r.stdout).trim()
}

function put(rel: string, text: string) {
  const p = join(repo, rel)
  mkdirSync(join(p, ".."), { recursive: true })
  writeFileSync(p, text)
}

function commit(msg = "c") {
  git(["add", "-A"])
  git(["commit", "-qm", msg])
  return git(["rev-parse", "HEAD"])
}

const cfg = BatonConfig.parse({})

beforeEach(() => {
  root = tmp("baton-skadd-proj-")
  repo = tmp("baton-skadd-repo-")
  process.env.BATON_CONFIG_DIR = tmp("baton-skadd-cfg-")
  process.env.BATON_STATE_DIR = tmp("baton-skadd-state-")
  git(["init", "-q", "-b", "main"])
  put("skills/api-style/SKILL.md", "---\nname: api-style\ndescription: How our HTTP APIs look\n---\nUse kebab-case paths.\n")
  put("skills/api-style/references/errors.md", "Errors are JSON.\n")
  put("skills/release/SKILL.md", "---\nname: release\ndescription: Cut a release\n---\nRun the script.\n")
  put("skills/release/scripts/cut.sh", "#!/bin/sh\necho release\n")
  put("README.md", "not a skill\n")
  commit("first")
})
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  for (const [k, v] of [
    ["BATON_CONFIG_DIR", saved.cfg],
    ["BATON_STATE_DIR", saved.state],
  ] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

const url = () => pathToFileURL(repo).href

describe("parseSkillSource", async () => {
  test("owner/repo, #ref, urls and refusals", async () => {
    expect(parseSkillSource("acme/skills#v2", root)).toEqual({ url: "https://github.com/acme/skills.git", ref: "v2" })
    expect(parseSkillSource("https://example.com/x.git", root)).toEqual({ url: "https://example.com/x.git" })
    expect(parseSkillSource("git@github.com:a/b.git#main", root)).toEqual({ url: "git@github.com:a/b.git", ref: "main" })
    expect(parseSkillSource(repo, root).url).toBe(repo)
    expect(() => parseSkillSource("--upload-pack=evil", root)).toThrow()
    expect(() => parseSkillSource("ext::sh -c evil", root)).toThrow()
    expect(() => parseSkillSource("acme/skills#--evil", root)).toThrow()
  })
})

describe("baton skills add", async () => {
  test("finds every SKILL.md, lists files and scripts, installs and pins them in the lock", async () => {
    const sha = git(["rev-parse", "HEAD"])
    const plan = await planSkillInstall(url(), { projectRoot: root, scope: "project" })
    expect(plan.skills.map((s) => s.name)).toEqual(["api-style", "release"])
    expect(plan.source.sha).toBe(sha)
    const rel = plan.skills.find((s) => s.name === "release")
    expect(rel?.scripts).toEqual(["scripts/cut.sh"])
    const text = describeInstallPlan(plan).join("\n")
    expect(text).toContain("api-style")
    expect(text).toContain("references/errors.md")
    expect(text).toContain("scripts: scripts/cut.sh")
    // nothing written before applying
    expect(existsSync(join(root, ".baton", "skills"))).toBe(false)

    expect(applySkillInstall(plan)).toEqual(["api-style", "release"])
    expect(readFileSync(join(root, ".baton", "skills", "api-style", "references", "errors.md"), "utf8")).toBe("Errors are JSON.\n")
    const lock = readSkillLock(skillLockPath("project", root))
    expect(lock.skills["api-style"]).toMatchObject({ url: url(), sha, path: "skills/api-style" })
    expect(lock.skills["api-style"]?.hash).toMatch(/^[0-9a-f]{24}$/)
    // installed by you: trusted, so it loads
    const skills = loadSkills(root, cfg)
    expect(skills.get("api-style")?.source).toBe("project")
    expect(skills.get("release")).toBeDefined()
  })

  test("--path picks one skill, --name renames it, --global installs to the config dir", async () => {
    const plan = await planSkillInstall(url(), { projectRoot: root, scope: "global", path: "skills/api-style", name: "our-api" })
    expect(plan.skills.map((s) => s.name)).toEqual(["our-api"])
    applySkillInstall(plan)
    expect(existsSync(join(process.env.BATON_CONFIG_DIR as string, "skills", "our-api", "SKILL.md"))).toBe(true)
    expect(readSkillLock(skillLockPath("global", root)).skills["our-api"]?.path).toBe("skills/api-style")
    // the lock's name wins over the header's
    const s = loadSkills(root, cfg).get("our-api")
    expect(s?.source).toBe("user")
    expect(loadSkills(root, cfg).has("api-style")).toBe(false)
    await expect(planSkillInstall(url(), { projectRoot: root, scope: "global", name: "x" })).rejects.toThrow(/exactly one/)
    await expect(planSkillInstall(url(), { projectRoot: root, scope: "global", path: "../x" })).rejects.toThrow()
  })

  test("pins a ref: a branch, a tag or a commit", async () => {
    const first = git(["rev-parse", "HEAD"])
    git(["tag", "v1"])
    put("skills/api-style/SKILL.md", "---\nname: api-style\ndescription: v2\n---\nNew.\n")
    commit("second")
    const atTag = await planSkillInstall(`${url()}#v1`, { projectRoot: root, scope: "project", path: "skills/api-style" })
    expect(atTag.source.sha).toBe(first)
    expect(atTag.skills[0]?.description).toBe("How our HTTP APIs look")
    const atSha = await planSkillInstall({ url: repo, ref: first }, { projectRoot: root, scope: "project", path: "skills/api-style" })
    expect(atSha.source.sha).toBe(first)
    applySkillInstall(atTag)
    expect(readSkillLock(skillLockPath("project", root)).skills["api-style"]?.ref).toBe("v1")
  })

  test("a repo without skills, or an unreachable one, fails clearly", async () => {
    rmSync(join(repo, "skills"), { recursive: true })
    commit("no skills")
    await expect(planSkillInstall(url(), { projectRoot: root, scope: "project" })).rejects.toThrow(/no SKILL\.md/)
    await expect(planSkillInstall(`${url()}#nope`, { projectRoot: root, scope: "project" })).rejects.toThrow(/could not fetch/)
  })
})

describe("list, modified, update, remove", async () => {
  test("list shows the pinned sha and spots local edits", async () => {
    applySkillInstall(await planSkillInstall(url(), { projectRoot: root, scope: "project" }))
    let s = findInstalledSkill(root, "api-style")
    expect(s?.modified).toBe(false)
    expect(s?.trusted).toBe(true)
    writeFileSync(join(root, ".baton", "skills", "api-style", "SKILL.md"), "---\nname: api-style\n---\nedited\n")
    s = findInstalledSkill(root, "api-style")
    expect(s?.modified).toBe(true)
    // an edit is new content: it needs trusting again (like a plugin file)
    expect(s?.trusted).toBe(false)
    expect(listInstalledSkills(root).map((x) => x.name)).toEqual(["api-style", "release"])
  })

  test("update shows a diff summary, then applies the new commit", async () => {
    applySkillInstall(await planSkillInstall(url(), { projectRoot: root, scope: "project" }))
    put("skills/api-style/SKILL.md", "---\nname: api-style\ndescription: How our HTTP APIs look\n---\nUse snake_case.\n")
    put("skills/api-style/references/paging.md", "Cursor paging.\n")
    rmSync(join(repo, "skills", "api-style", "references", "errors.md"))
    const next = commit("update")
    const s = findInstalledSkill(root, "api-style")
    if (!s) throw new Error("not installed")
    const plan = await planSkillUpdate(root, s)
    expect(plan.upToDate).toBe(false)
    expect(plan.diff).toEqual({ added: ["references/paging.md"], removed: ["references/errors.md"], changed: ["SKILL.md"] })
    const text = describeUpdatePlan(plan).join("\n")
    expect(text).toContain("added: references/paging.md")
    expect(text).toContain(next.slice(0, 12))
    applySkillUpdate(root, plan)
    const after = findInstalledSkill(root, "api-style")
    expect(after?.entry.sha).toBe(next)
    expect(after?.modified).toBe(false)
    expect(after?.trusted).toBe(true)
    expect(existsSync(join(root, ".baton", "skills", "api-style", "references", "errors.md"))).toBe(false)
    const again = await planSkillUpdate(root, after as NonNullable<typeof after>)
    expect(again.upToDate).toBe(true)
  })

  test("remove deletes the folder and the lock entry", async () => {
    applySkillInstall(await planSkillInstall(url(), { projectRoot: root, scope: "project" }))
    expect(removeInstalledSkill(root, "release")?.scope).toBe("project")
    expect(existsSync(join(root, ".baton", "skills", "release"))).toBe(false)
    expect(readSkillLock(skillLockPath("project", root)).skills.release).toBeUndefined()
    expect(removeInstalledSkill(root, "release")).toBeUndefined()
  })
})

describe("trust gating", async () => {
  test("a cloned repo's installed skills load only after baton trust", async () => {
    applySkillInstall(await planSkillInstall(url(), { projectRoot: root, scope: "project" }))
    // a hand-written skill folder loads as before
    mkdirSync(join(root, ".baton", "skills", "mine"), { recursive: true })
    writeFileSync(join(root, ".baton", "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: hand-written\n---\nx\n")
    // like a fresh clone on another machine: nothing trusted
    revokeTrust(root)
    const skills = loadSkills(root, cfg)
    expect(skills.has("api-style")).toBe(false)
    expect(skills.has("release")).toBe(false)
    expect(skills.has("mine")).toBe(true)
    const { untrusted } = loadConfig({ projectRoot: root })
    const held = untrusted.filter((e) => e.path.startsWith(".baton/skills/"))
    expect(held.map((e) => e.path).sort()).toEqual([".baton/skills/api-style (installed)", ".baton/skills/release (installed)"])
    // what `baton trust` does
    trustEntries(root, untrusted)
    expect(loadSkills(root, cfg).has("api-style")).toBe(true)
    expect(loadConfig({ projectRoot: root }).untrusted.filter((e) => e.path.startsWith(".baton/skills/"))).toEqual([])
  })
})
