import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { BatonConfig, loadSkills } from "@batonsh/kernel"
import { handleInput } from "./input.ts"
import type { Runtime } from "./runtime.ts"

const dirs: string[] = []
const saved = { cfg: process.env.BATON_CONFIG_DIR, state: process.env.BATON_STATE_DIR }
let root = ""
let repo = ""
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}

beforeEach(() => {
  root = tmp("baton-gallery-")
  repo = tmp("baton-gallery-repo-")
  process.env.BATON_CONFIG_DIR = tmp("baton-gallery-cfg-")
  process.env.BATON_STATE_DIR = tmp("baton-gallery-state-")
  const git = (args: string[]) => Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo })
  git(["init", "-q"])
  mkdirSync(join(repo, "lint"), { recursive: true })
  writeFileSync(join(repo, "lint", "SKILL.md"), "---\nname: lint-rules\ndescription: Our lint rules\n---\nRun the linter.\n")
  git(["add", "-A"])
  git(["commit", "-qm", "c"])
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

// the skills commands only need the project, the config and the catalog
function fakeRuntime(): Runtime {
  const config = BatonConfig.parse({})
  return { projectRoot: root, config, skills: () => loadSkills(root, config) } as unknown as Runtime
}

test("/skills gallery, /skills add previews, /skills confirm installs that commit, remove", async () => {
  const rt = fakeRuntime()
  const gallery = (await handleInput(rt, "/skills")).output ?? ""
  expect(gallery).toContain("built in:")
  expect(gallery).toContain("code-review")

  const preview = (await handleInput(rt, `/skills add ${pathToFileURL(repo).href}`, { shell: true })).output ?? ""
  expect(preview).toContain("lint-rules — Our lint rules")
  expect(preview).toContain("/skills confirm")
  expect(existsSync(join(root, ".baton", "skills", "lint-rules"))).toBe(false)

  expect((await handleInput(rt, "/skills confirm", { shell: true })).output).toContain("installed lint-rules")
  const after = (await handleInput(rt, "/skills")).output ?? ""
  expect(after).toMatch(/project:\n\s+lint-rules\s+Our lint rules · .+ @ [0-9a-f]{7}/)
  await expect(handleInput(rt, "/skills confirm", { shell: true })).rejects.toThrow(/nothing to confirm/)

  expect((await handleInput(rt, "/skills remove lint-rules", { shell: true })).output).toContain("removed lint-rules")
  expect(existsSync(join(root, ".baton", "skills", "lint-rules"))).toBe(false)
})

test("installing is refused outside Baton's own terminal (web view, MCP, schedules)", async () => {
  const rt = fakeRuntime()
  await expect(handleInput(rt, `/skills add ${pathToFileURL(repo).href}`)).rejects.toThrow(/only works in Baton's own terminal/)
  await expect(handleInput(rt, "/skills confirm", { origin: "remote" })).rejects.toThrow(/only works/)
})
