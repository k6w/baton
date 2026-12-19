import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GIT_TIMEOUT_MS, GIT_WRITE_TIMEOUT_MS, git, headCommit, isGitWrite, notIgnored, seedIndex, snapshotTree } from "./git.ts"

setDefaultTimeout(60_000)

/** The seeded snapshot (real index's stat data) must give exactly the tree the plain read-tree one does. */
async function same(cwd: string, exclude: string[] = []) {
  const fast = await snapshotTree(cwd, exclude)
  const plain = await snapshotTree(cwd, exclude, { seed: false })
  expect(fast).toBe(plain)
  return fast
}

async function seeds(cwd: string): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), "baton-seed-"))
  try {
    return await seedIndex(cwd, (await headCommit(cwd)) as string, join(dir, "index"))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("snapshotTree works when .gitignore lists Baton's runtime files (git rejects excludes for ignored paths)", async () => {
  const d = mkdtempSync(join(tmpdir(), "baton-snap-"))
  try {
    await git(d, ["init", "-q", "-b", "main"])
    await git(d, ["config", "core.autocrlf", "false"])
    writeFileSync(join(d, ".gitignore"), ".baton/run/\n.baton/state.db*\n")
    writeFileSync(join(d, "a.txt"), "a\n")
    await git(d, ["add", "-A"])
    await git(d, ["commit", "-q", "-m", "init"])
    mkdirSync(join(d, ".baton", "run"), { recursive: true })
    mkdirSync(join(d, ".baton", "full"), { recursive: true })
    writeFileSync(join(d, ".baton", "run", "daemon.log"), "x\n")
    writeFileSync(join(d, ".baton", "state.db"), "x\n")
    writeFileSync(join(d, ".baton", "notes.md"), "note\n") // runtime, not ignored: still left out
    writeFileSync(join(d, ".baton", "full", "r.txt"), "x\n")
    writeFileSync(join(d, ".baton", "config.toml"), "# user file\n")
    const tree = await same(d)
    const files = (await git(d, ["ls-tree", "-r", "--name-only", tree])).stdout.trim().split("\n")
    expect(files.sort()).toEqual([".baton/config.toml", ".gitignore", "a.txt"])
    // the whole folder ignored: nothing of it is added, and the add still succeeds
    writeFileSync(join(d, ".gitignore"), ".baton/\n")
    const all = (await git(d, ["ls-tree", "-r", "--name-only", await same(d)])).stdout.trim().split("\n")
    expect(all.sort()).toEqual([".gitignore", "a.txt"])
    // a runtime file that is committed AND ignored: its exclude is refused too; the entry stays as HEAD has it
    writeFileSync(join(d, ".gitignore"), "")
    await git(d, ["add", "-f", ".gitignore", ".baton/notes.md", ".baton/run/daemon.log"])
    await git(d, ["commit", "-q", "-m", "runtime files committed"])
    writeFileSync(join(d, ".gitignore"), ".baton/\n")
    writeFileSync(join(d, ".baton", "notes.md"), "changed\n")
    writeFileSync(join(d, ".baton", "run", "daemon.log"), "changed\n")
    const kept = await same(d)
    expect((await git(d, ["show", `${kept}:.baton/notes.md`])).stdout).toBe("note\n")
    expect((await git(d, ["show", `${kept}:.baton/run/daemon.log`])).stdout).toBe("x\n")
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

describe("snapshotTree seeded from the repository's index", () => {
  test("gives the same tree as a plain read-tree snapshot", async () => {
    const d = mkdtempSync(join(tmpdir(), "baton-snap-"))
    await git(d, ["init", "-q", "-b", "main"])
    await git(d, ["config", "core.autocrlf", "false"]) // this repo's index is made with conversion off
    mkdirSync(join(d, "pkg", "src"), { recursive: true })
    for (const f of ["a.txt", "b.txt", "c.txt", "pkg/src/x.ts", "pkg/y.ts"]) writeFileSync(join(d, f), `${f}\n`)
    writeFileSync(join(d, ".gitignore"), "ignored/\n")
    await git(d, ["add", "-A"])
    await git(d, ["commit", "-q", "-m", "init"])
    await git(d, ["status", "--porcelain"]) // refresh the index's stat data
    expect(await seeds(d)).toBe(true)
    const clean = await same(d)
    expect(clean).toBe((await git(d, ["rev-parse", "HEAD^{tree}"])).stdout.trim())

    writeFileSync(join(d, "a.txt"), "a.txt changed\n") // modified, unstaged
    writeFileSync(join(d, "b.txt"), "staged\n")
    await git(d, ["add", "b.txt"])
    writeFileSync(join(d, "b.txt"), "staged, then edited again\n") // staged ≠ worktree
    writeFileSync(join(d, "staged-gone.txt"), "x\n")
    await git(d, ["add", "staged-gone.txt"])
    rmSync(join(d, "staged-gone.txt")) // staged new file, deleted again
    writeFileSync(join(d, "ita.txt"), "intent\n")
    await git(d, ["add", "-N", "ita.txt"]) // intent-to-add
    rmSync(join(d, "c.txt")) // deleted tracked file
    writeFileSync(join(d, "untracked.txt"), "u\n")
    mkdirSync(join(d, "node_modules", "dep"), { recursive: true })
    writeFileSync(join(d, "node_modules", "dep", "i.js"), "x")
    mkdirSync(join(d, "ignored"), { recursive: true })
    writeFileSync(join(d, "ignored", "i.txt"), "i\n")
    await git(join(d, "pkg"), ["init", "-q", "nested"]) // a repository an agent created
    writeFileSync(join(d, "pkg", "src", "x.ts"), "export const x = 2\n")
    writeFileSync(join(d, "pkg", ".env"), "SECRET=1\n")
    expect(await seeds(d)).toBe(true)
    await same(d)
    await same(join(d, "pkg"), [".env"]) // a project in a subdirectory of its repo, with an excluded copy
    await same(d, ["pkg"])

    // a staged change outside what the snapshot adds must not leak in (seeding resets every path to HEAD)
    await git(d, ["add", "pkg/src/x.ts"])
    await same(join(d, "pkg"), ["src"])

    // entries `add` would skip: not seeded, same result
    await git(d, ["update-index", "--assume-unchanged", "pkg/y.ts"])
    writeFileSync(join(d, "pkg", "y.ts"), "changed behind git's back\n")
    expect(await seeds(d)).toBe(false)
    await same(d)
    await git(d, ["update-index", "--no-assume-unchanged", "pkg/y.ts"])
  })

  test("not seeded when the user's index was made with CRLF conversion on", async () => {
    const d = mkdtempSync(join(tmpdir(), "baton-snap-"))
    await git(d, ["init", "-q", "-b", "main"])
    writeFileSync(join(d, "a.txt"), "one\ntwo\n")
    await git(d, ["add", "-A"])
    await git(d, ["commit", "-q", "-m", "init"])
    await git(d, ["config", "core.autocrlf", "true"])
    writeFileSync(join(d, "a.txt"), "one\r\ntwo\r\n") // clean for the user's git, different bytes for a snapshot
    // the user's own git (autocrlf=true) refreshes the index: the CRLF file counts as unchanged there
    Bun.spawnSync(["git", "status", "--porcelain"], { cwd: d, stdout: "ignore", stderr: "ignore" })
    expect(await seeds(d)).toBe(false)
    await same(d)
  })
})

describe("git call timeouts", () => {
  test("writes into a repository are classified apart from reads", () => {
    expect(GIT_WRITE_TIMEOUT_MS).toBeGreaterThanOrEqual(10 * GIT_TIMEOUT_MS)
    for (const a of [
      ["apply", "--binary", "-"],
      ["reset", "-q", "HEAD"],
      ["worktree", "prune"],
      ["checkout-index", "-f", "--stdin"],
      ["update-ref", "HEAD", "x"],
      ["-c", "x=y", "read-tree", "HEAD"],
    ])
      expect(isGitWrite(a)).toBe(true)
    for (const a of [
      ["apply", "--check", "-"],
      ["rev-parse", "HEAD"],
      ["diff-tree", "-r", "a", "b"],
      ["merge-tree", "--write-tree"],
      ["ls-files", "-z"],
      ["write-tree"],
    ])
      expect(isGitWrite(a)).toBe(false)
  })

  test("a write killed by its timeout reports the index.lock it left behind", async () => {
    const d = mkdtempSync(join(tmpdir(), "baton-lock-"))
    try {
      await git(d, ["init", "-q", "-b", "main"])
      writeFileSync(join(d, "a.txt"), "a\n")
      await git(d, ["add", "a.txt"])
      // with -a, the pre-commit hook runs while commit holds index.lock
      mkdirSync(join(d, ".git", "hooks"), { recursive: true })
      writeFileSync(join(d, ".git", "hooks", "pre-commit"), "#!/bin/sh\nsleep 30\n", { mode: 0o755 })
      const err = await git(d, ["commit", "-a", "-q", "-m", "x"], { timeoutMs: 1500 }).then(
        () => undefined,
        (e: Error) => e,
      )
      expect(err?.message).toContain("timed out after 2s")
      expect(err?.message).toContain("index.lock")
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

describe("seedIndex probes (cached per repository)", () => {
  test("a config change between snapshots is noticed: autocrlf or splitIndex turned on stops seeding", async () => {
    const d = mkdtempSync(join(tmpdir(), "baton-seedcfg-"))
    try {
      await git(d, ["init", "-q", "-b", "main"])
      await git(d, ["config", "core.autocrlf", "false"])
      writeFileSync(join(d, "a.txt"), "one\ntwo\n")
      await git(d, ["add", "-A"])
      await git(d, ["commit", "-q", "-m", "init"])
      expect(await seeds(d)).toBe(true)
      expect(await seeds(d)).toBe(true)
      await git(d, ["config", "core.autocrlf", "true"])
      expect(await seeds(d)).toBe(false)
      await same(d)
      await git(d, ["config", "core.autocrlf", "false"])
      expect(await seeds(d)).toBe(true)
      await git(d, ["config", "core.splitIndex", "true"])
      expect(await seeds(d)).toBe(false)
      await same(d)
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

test("excludes are checked against .gitignore in one call: ignored ones skipped, the rest left out of the snapshot", async () => {
  const d = mkdtempSync(join(tmpdir(), "baton-excl-"))
  try {
    await git(d, ["init", "-q", "-b", "main"])
    writeFileSync(join(d, ".gitignore"), "ignored/\n")
    writeFileSync(join(d, "a.txt"), "a\n")
    await git(d, ["add", "-A"])
    await git(d, ["commit", "-q", "-m", "init"])
    mkdirSync(join(d, "ignored"))
    writeFileSync(join(d, "ignored", "x"), "x\n")
    writeFileSync(join(d, ".env"), "SECRET=1\n")
    mkdirSync(join(d, "deps"))
    writeFileSync(join(d, "deps", "y"), "y\n")
    const tree = await same(d, ["ignored", ".env", "deps"])
    expect(await notIgnored(d, ["ignored", ".env", "deps"])).toEqual([".env", "deps"])
    // a path git can't check fails the batched call: the others are still told apart one by one
    expect(await notIgnored(d, ["ignored", ".env", "../outside", "deps"])).toEqual([".env", "../outside", "deps"])
    const names = (await git(d, ["ls-tree", "-r", "--name-only", tree])).stdout.trim().split("\n")
    expect(names.sort()).toEqual([".gitignore", "a.txt"])
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

describe("seedIndex fallback", () => {
  test("a failing seeded reset disables the fast path for that repository", async () => {
    const d = mkdtempSync(join(tmpdir(), "baton-seedfail-"))
    try {
      await git(d, ["init", "-q", "-b", "main"])
      writeFileSync(join(d, "a.txt"), "a\n")
      await git(d, ["add", "a.txt"])
      await git(d, ["config", "core.autocrlf", "false"]) // a system autocrlf=true disables seeding anyway
      await git(d, ["commit", "-q", "-m", "init"])
      expect(await seeds(d)).toBe(true)
      const tmp = mkdtempSync(join(tmpdir(), "baton-seed-"))
      // a head the reset can't resolve: the reset fails
      expect(await seedIndex(d, "0".repeat(40), join(tmp, "index"))).toBe(false)
      // the good head would seed fine, but the repository is now on the plain path
      expect(await seeds(d)).toBe(false)
      expect(await snapshotTree(d)).toBe(await snapshotTree(d, [], { seed: false }))
      rmSync(tmp, { recursive: true, force: true })
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})
