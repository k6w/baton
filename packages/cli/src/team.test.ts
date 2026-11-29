import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "@batonsh/kernel"
import { cmdTeam } from "./team.ts"

const dirs: string[] = []
const saved = { cfg: process.env.BATON_CONFIG_DIR, state: process.env.BATON_STATE_DIR }
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
let src = ""
let dst = ""
beforeEach(() => {
  src = tmp("baton-cli-team-src-")
  dst = tmp("baton-cli-team-dst-")
  process.env.BATON_CONFIG_DIR = tmp("baton-cli-team-cfg-")
  process.env.BATON_STATE_DIR = tmp("baton-cli-team-state-")
  mkdirSync(join(src, ".baton"), { recursive: true })
  writeFileSync(
    join(src, ".baton", "config.toml"),
    '[agents.qa]\nadapter = "codex"\nenv = { OPENAI_API_KEY = "sk-proj-secretsecretsecret" }\n\n[teams]\nqa = [{ role = "tester", adapter = "qa", count = 2 }]\n',
  )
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

test("baton team export -o, then import asks (refused without a terminal) and --yes writes it", async () => {
  const out: string[] = []
  const log = (s: string) => out.push(s)
  const file = join(src, "qa.team.json")
  await cmdTeam(src, { _: ["export", "qa"], flags: { output: file } }, log)
  expect(readFileSync(file, "utf8")).not.toContain("sk-proj")
  await cmdTeam(dst, { _: ["import", file], flags: {} }, log)
  expect(out.join("\n")).toContain("not imported")
  expect(existsSync(join(dst, ".baton", "config.toml"))).toBe(false)
  await cmdTeam(dst, { _: ["import", file], flags: { yes: true } }, log)
  expect(loadConfig({ projectRoot: dst }).config.teams.qa).toEqual([{ role: "tester", adapter: "qa", count: 2 }])
  await expect(cmdTeam(dst, { _: ["nope"], flags: {} }, log)).rejects.toThrow(/usage/)
})
