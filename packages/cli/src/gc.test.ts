import { expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

setDefaultTimeout(120_000)

const git = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", "-c", "core.autocrlf=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" })

test("baton gc --dry-run lists a leftover worktree; baton gc removes it", async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-cli-gc-"))
  const wt = mkdtempSync(join(tmpdir(), "baton-cli-gc-wt-"))
  const cfgDir = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  // the worktree dir comes from the user config (a project's own config is held back until trusted)
  writeFileSync(
    join(cfgDir, "config.toml"),
    `[workspace]
dir = ${JSON.stringify(wt)}
`,
  )
  const env = { ...process.env, BATON_STATE_DIR: mkdtempSync(join(tmpdir(), "baton-state-")), BATON_CONFIG_DIR: cfgDir }
  git(root, "init", "-q", "-b", "main")
  writeFileSync(join(root, "a.ts"), "x\n")
  git(root, "add", "-A")
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init")
  // what a finished run leaves behind: a worktree on baton/<run>/<agent> with its base pinned at HEAD
  const path = join(wt, "w1")
  git(root, "worktree", "add", "-q", "-b", "baton/abc123/w1", path, "HEAD")
  git(root, "update-ref", "refs/baton/bases/baton/abc123/w1", "HEAD")
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "main.ts"), ...args], { cwd: root, env, stdout: "pipe", stderr: "pipe" })
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }
  }
  const dry = run("gc", "--dry-run")
  expect(dry.code).toBe(0)
  expect(dry.out).toContain("would remove")
  expect(dry.out).toContain("baton/abc123/w1")
  expect(existsSync(path)).toBe(true)
  const real = run("gc")
  expect(real.code).toBe(0)
  expect(real.out).toContain("removed 1")
  expect(existsSync(path)).toBe(false)
  expect(git(root, "show-ref", "--verify", "-q", "refs/baton/bases/baton/abc123/w1").exitCode).not.toBe(0)
})
