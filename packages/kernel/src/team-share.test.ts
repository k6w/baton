import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { loadRoles, loadSkills } from "./catalog.ts"
import { loadConfig } from "./config.ts"
import { REDACTED } from "./redact.ts"
import { applySkillInstall, findInstalledSkill, planSkillInstall } from "./skill-install.ts"
import { applyTeamImport, describeTeamImport, exportTeam, parseTeamFile, redactConfigValue, serializeTeamFile } from "./team-share.ts"

const dirs: string[] = []
const saved = { cfg: process.env.BATON_CONFIG_DIR, state: process.env.BATON_STATE_DIR }
let src = ""
let dst = ""
let repo = ""
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
function write(root: string, rel: string, text: string) {
  mkdirSync(join(root, rel, ".."), { recursive: true })
  writeFileSync(join(root, rel), text)
}

beforeEach(() => {
  src = tmp("baton-team-src-")
  dst = tmp("baton-team-dst-")
  repo = tmp("baton-team-repo-")
  process.env.BATON_CONFIG_DIR = tmp("baton-team-cfg-")
  process.env.BATON_STATE_DIR = tmp("baton-team-state-")
  const git = (args: string[]) => Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo })
  git(["init", "-q"])
  write(repo, "pay/SKILL.md", "---\nname: payments\ndescription: How payments work\n---\nUse the ledger.\n")
  git(["add", "-A"])
  git(["commit", "-qm", "c"])
  write(
    src,
    ".baton/config.toml",
    `[agents.fast]
adapter = "claude"
model = "haiku"
env = { ANTHROPIC_API_KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", REGION = "eu" }
args = ["--verbose"]

[agents.fast.options]
api_key = "hunter2"
token_file = "cmd:op read op://x"

[teams]
pay = [{ role = "payments-dev", adapter = "fast", count = 2, skills = ["house-style"] }, { role = "reviewer", adapter = "fast" }]
`,
  )
  write(src, ".baton/roles/payments-dev.md", "---\ndescription: Builds payment flows\ntier: large\nskills: [payments]\n---\nYou build payment flows.\n")
  write(src, ".baton/skills/house-style/SKILL.md", "---\nname: house-style\ndescription: Our style\n---\nShort functions.\n")
  write(src, ".baton/skills/house-style/examples.md", "good.ts\n")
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

describe("redactConfigValue", () => {
  test("env values, secret keys, cmd: references and token shapes go; the rest stays", () => {
    const r = redactConfigValue({
      command: "my-agent",
      env: { A: "1", B: "2" },
      options: { api_key: "x", model: "m", nested: { password: "p", count: 3 } },
      args: ["--key", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
      token_cmd: "keychain:baton",
    }) as Record<string, unknown>
    expect(r.command).toBe("my-agent")
    expect(r.env).toEqual({ A: REDACTED, B: REDACTED })
    expect(r.options).toEqual({ api_key: REDACTED, model: "m", nested: { password: REDACTED, count: 3 } })
    expect(JSON.stringify(r.args)).not.toContain("ghp_")
    expect(r.token_cmd).toBe(REDACTED)
  })
})

describe("team export → import", () => {
  test("round trip: members, roles, skills (git-pinned and embedded), profiles without secrets", async () => {
    // payments comes from git (pinned), house-style is hand-written (embedded)
    applySkillInstall(await planSkillInstall(pathToFileURL(repo).href, { projectRoot: src, scope: "project" }))
    const sha = findInstalledSkill(src, "payments")?.entry.sha
    const file = exportTeam(src, "pay")
    const text = serializeTeamFile(file)
    // no secret survives the export
    for (const secret of ["sk-ant-api03", "hunter2", "op read", "REGION = "]) expect(text).not.toContain(secret)
    expect(file.members).toEqual([
      { role: "payments-dev", adapter: "fast", skills: ["house-style"], count: 2 },
      { role: "reviewer", adapter: "fast" },
    ])
    // built-in roles and skills aren't copied: the reviewer and code-review ship with Baton
    expect(Object.keys(file.roles)).toEqual(["payments-dev"])
    expect(file.skills.map((s) => s.name)).toEqual(["house-style", "payments"])
    const pay = file.skills.find((s) => s.name === "payments")
    expect(pay && "git" in pay ? pay.git : undefined).toMatchObject({ sha, path: "pay" })
    const house = file.skills.find((s) => s.name === "house-style")
    expect(house && "files" in house ? Object.keys(house.files).sort() : []).toEqual(["SKILL.md", "examples.md"])
    expect(file.config.agents?.fast?.env).toEqual({ ANTHROPIC_API_KEY: REDACTED, REGION: REDACTED })

    const back = parseTeamFile(text)
    const preview = describeTeamImport(back, dst).join("\n")
    expect(preview).toContain("team pay: 2× payments-dev, reviewer")
    expect(preview).toContain("skill payments ←")
    expect(preview).toContain("secrets were redacted")
    expect(existsSync(join(dst, ".baton"))).toBe(false)

    const done = await applyTeamImport(back, dst, join(src, "pay.team.json"))
    expect(done).toContain("team pay")
    const loaded = loadConfig({ projectRoot: dst })
    const cfg = loaded.config
    expect(cfg.teams.pay?.map((m) => m.role)).toEqual(["payments-dev", "reviewer"])
    expect(cfg.agents.fast).toMatchObject({ adapter: "claude", model: "haiku" })
    // a profile's args (like its command and env) still wait for `baton trust`
    expect(cfg.agents.fast?.args).toBeUndefined()
    expect(loaded.untrusted.map((e) => e.path)).toContain("agents.fast.args")
    expect(loadConfig({ projectRoot: dst, trustAll: true }).config.agents.fast?.args).toEqual(["--verbose"])
    // redacted values are left out, not written as "[REDACTED]"
    expect(readFileSync(join(dst, ".baton", "config.toml"), "utf8")).not.toContain(REDACTED)
    expect(loadRoles(dst, cfg).get("payments-dev")).toMatchObject({ description: "Builds payment flows", tier: "large", skills: ["payments"] })
    // skills went through the install path: locked, trusted, loading
    const skills = loadSkills(dst, cfg)
    expect(skills.get("payments")?.description).toBe("How payments work")
    expect(skills.get("house-style")?.description).toBe("Our style")
    expect(findInstalledSkill(dst, "payments")?.entry).toMatchObject({ sha, path: "pay" })
    expect(findInstalledSkill(dst, "house-style")?.entry.url).toBe("team:pay.team.json")
    expect(findInstalledSkill(dst, "house-style")?.trusted).toBe(true)

    // and exporting again from the imported project gives the same team
    const again = exportTeam(dst, "pay")
    expect(again.members).toEqual(file.members)
    expect(again.roles).toEqual(file.roles)
    expect(again.skills.map((s) => s.name)).toEqual(file.skills.map((s) => s.name))
  })

  test("unknown team, bad files", () => {
    expect(() => exportTeam(src, "nope")).toThrow(/saved teams: pay/)
    expect(() => parseTeamFile("{}")).toThrow(/baton_team/)
    expect(() => parseTeamFile("nope")).toThrow(/not a Baton team file/)
    expect(() => parseTeamFile(JSON.stringify({ baton_team: 1, name: "x", members: [{ role: "a" }], skills: [{ name: "../x", files: {} }] }))).toThrow()
    expect(() => parseTeamFile(JSON.stringify({ baton_team: 9, name: "x", members: [{}] }))).toThrow(/newer/)
  })
})
