import { expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

setDefaultTimeout(120_000)

const git = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", "-c", "core.autocrlf=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" })

test("baton gc (the old name of baton clean): --dry-run lists a leftover worktree, --yes removes it", async () => {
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
  expect(dry.out).toContain("dry run")
  expect(dry.out).toContain("baton/abc123/w1")
  expect(existsSync(path)).toBe(true)
  // without a terminal to ask, nothing goes unless --yes says so
  expect(run("gc").code).toBe(0)
  expect(existsSync(path)).toBe(true)
  const real = run("gc", "--yes")
  expect(real.code).toBe(0)
  expect(real.out).toContain("removed 1 worktree folder")
  expect(existsSync(path)).toBe(false)
  expect(git(root, "show-ref", "--verify", "-q", "refs/baton/bases/baton/abc123/w1").exitCode).not.toBe(0)
})

test("baton clean: shows disk use and the plan; --dry-run changes nothing; --yes removes leftovers and old artifacts", async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-cli-clean-"))
  const wt = mkdtempSync(join(tmpdir(), "baton-cli-clean-wt-"))
  const cfgDir = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  writeFileSync(join(cfgDir, "config.toml"), `[workspace]\ndir = ${JSON.stringify(wt)}\n`)
  const env = { ...process.env, BATON_STATE_DIR: mkdtempSync(join(tmpdir(), "baton-state-")), BATON_CONFIG_DIR: cfgDir }
  git(root, "init", "-q", "-b", "main")
  writeFileSync(join(root, "a.ts"), "x\n")
  git(root, "add", "-A")
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init")
  // a finished run's worktree with nothing unmerged, and a 30-day-old run artifact
  const path = join(wt, "w1")
  git(root, "worktree", "add", "-q", "-b", "baton/abc123/w1", path, "HEAD")
  git(root, "update-ref", "refs/baton/bases/baton/abc123/w1", "HEAD")
  const old = join(root, ".baton", "full", "run_old")
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, "r.txt"), "x")
  const t = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  utimesSync(old, t, t)
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "main.ts"), ...args], { cwd: root, env, stdout: "pipe", stderr: "pipe" })
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() }
  }
  const dry = run("clean", "--dry-run")
  expect(dry.code).toBe(0)
  expect(dry.out).toContain("worktrees")
  expect(dry.out).toContain("baton/abc123/w1")
  expect(dry.out).toContain("old artifact")
  expect(existsSync(path)).toBe(true)
  expect(existsSync(old)).toBe(true)
  const real = run("clean", "--yes")
  expect(real.code).toBe(0)
  expect(existsSync(path)).toBe(false)
  expect(existsSync(old)).toBe(false)
  expect(git(root, "show-ref", "--verify", "-q", "refs/heads/baton/abc123/w1").exitCode).not.toBe(0)
})
