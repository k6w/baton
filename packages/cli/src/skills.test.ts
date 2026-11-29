import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { BatonConfig, readSkillLock, skillLockPath } from "@batonsh/kernel"
import { cmdSkillsSub, skillsList } from "./skills.ts"

const dirs: string[] = []
const saved = { cfg: process.env.BATON_CONFIG_DIR, state: process.env.BATON_STATE_DIR }
let root = ""
let repo = ""
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
function git(args: string[]) {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr))
}
function put(rel: string, text: string) {
  mkdirSync(join(repo, rel, ".."), { recursive: true })
  writeFileSync(join(repo, rel), text)
}
// strip colours so the assertions read the text
const plain = (lines: string[]) => lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "")

beforeEach(() => {
  root = tmp("baton-cli-sk-")
  repo = tmp("baton-cli-sk-repo-")
  process.env.BATON_CONFIG_DIR = tmp("baton-cli-sk-cfg-")
  process.env.BATON_STATE_DIR = tmp("baton-cli-sk-state-")
  git(["init", "-q"])
  put("SKILL.md", "---\nname: style-guide\ndescription: House style\n---\nBe brief.\n")
  put("tools/check.py", "print('x')\n")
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

test("skills add asks first (no terminal, no --yes: nothing installed), --yes installs; list shows the pin; remove", async () => {
  const out: string[] = []
  const log = (s: string) => out.push(s)
  const src = pathToFileURL(repo).href
  expect(await cmdSkillsSub(root, { _: ["add", src], flags: {} }, log)).toBe(true)
  expect(plain(out)).toContain("scripts: tools/check.py")
  expect(plain(out)).toContain("not installed")
  expect(existsSync(join(root, ".baton", "skills", "style-guide"))).toBe(false)

  out.length = 0
  await cmdSkillsSub(root, { _: ["add", src], flags: { yes: true } }, log)
  expect(plain(out)).toContain("installed style-guide")
  const sha = readSkillLock(skillLockPath("project", root)).skills["style-guide"]?.sha ?? ""
  expect(sha).toMatch(/^[0-9a-f]{40}$/)

  out.length = 0
  writeFileSync(join(root, ".baton", "skills", "style-guide", "SKILL.md"), "---\nname: style-guide\ndescription: edited\n---\nx\n")
  skillsList(root, BatonConfig.parse({}), log)
  // edited: no longer the trusted content, so it is listed as held back, modified
  expect(plain(out)).toContain("not trusted (modified locally)")

  out.length = 0
  await cmdSkillsSub(root, { _: ["update", "style-guide"], flags: { yes: true } }, log)
  expect(plain(out)).toContain("changed: SKILL.md")
  expect(plain(out)).toContain("your local edits")
  out.length = 0
  skillsList(root, BatonConfig.parse({}), log)
  expect(plain(out)).toContain(`@ ${sha.slice(0, 7)}`)
  expect(plain(out)).not.toContain("modified locally")

  out.length = 0
  await cmdSkillsSub(root, { _: ["remove", "style-guide"], flags: {} }, log)
  expect(existsSync(join(root, ".baton", "skills", "style-guide"))).toBe(false)
  expect(await cmdSkillsSub(root, { _: ["list"], flags: {} }, log)).toBe(false)
})
