import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect } from "@batonsh/sdk"

// `baton ps --root --json` and `baton run --root --detach`: what editor integrations (packages/zed) call
const root = mkdtempSync(join(tmpdir(), "baton-ps-"))
const env = {
  ...(process.env as Record<string, string>),
  BATON_CONFIG_DIR: mkdtempSync(join(tmpdir(), "baton-cfg-")),
  BATON_STATE_DIR: mkdtempSync(join(tmpdir(), "baton-state-")),
}
Bun.spawnSync(["git", "init", "-q"], { cwd: root })
mkdirSync(join(root, ".baton"))
writeFileSync(join(root, ".baton", "config.toml"), `[orchestrator]\nagent = "mock"\n[bus]\nheartbeat_s = 0\n[workspace]\nisolation = "shared"\n`)

// run from somewhere else: --root must be what picks the project
const elsewhere = mkdtempSync(join(tmpdir(), "baton-cwd-"))
const baton = (...args: string[]) => {
  const p = Bun.spawnSync([process.execPath, join(import.meta.dir, "main.ts"), ...args], { cwd: elsewhere, env, stdout: "pipe", stderr: "pipe" })
  return { code: p.exitCode, out: p.stdout.toString().trim(), err: p.stderr.toString() }
}

afterAll(async () => {
  const saved = { ...process.env }
  Object.assign(process.env, env)
  try {
    const c = await connect({ cwd: root, autostart: false })
    await c.shutdown().catch(() => {})
    c.close()
  } catch {}
  process.env = saved
})

test("baton ps --json says when nothing runs", () => {
  const r = baton("ps", "--root", root, "--json")
  expect(r.code).toBe(0)
  const j = JSON.parse(r.out)
  expect(j.running).toBe(false)
  expect(j.root).toBe(root)
})

test("baton run --detach hands the task over and returns; ps --json then shows the team", async () => {
  const r = baton("run", "--root", root, "--detach", "--", "say hello")
  expect(r.err).toBe("")
  expect(r.code).toBe(0)
  expect(r.out).toBe("task sent to the lead")
  const j = JSON.parse(baton("ps", "--root", root, "--json").out)
  expect(j.running).toBe(true)
  expect(typeof j.pid).toBe("number")
  expect(j.autonomy).toBe("normal")
  expect(Array.isArray(j.attention)).toBe(true)
  const lead = j.agents.find((a: { lead: boolean }) => a.lead)
  expect(lead?.adapter).toBe("mock")
  // plain ps still prints the human view
  expect(baton("ps", "--root", root).out).toContain("batond pid")
}, 60_000)

test("baton mcp refuses to set Baton up in a folder that isn't a project or a git repo", () => {
  const plain = mkdtempSync(join(tmpdir(), "baton-plain-"))
  const r = baton("mcp", "--root", plain)
  expect(r.code).toBe(2)
  expect(r.err).toContain("is not a Baton project or a git repository")
  expect(existsSync(join(plain, ".baton"))).toBe(false)
})
