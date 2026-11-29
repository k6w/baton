import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import { gcWorktrees } from "./gc.ts"
import { branchExists, git } from "./git.ts"
import { WorkspaceManager } from "./workspace.ts"

setDefaultTimeout(120_000)

let root: string
let wtDir: string
const dirs: string[] = []
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
const pinOf = async (branch: string) => (await git(root, ["show-ref", "--verify", "-q", `refs/baton/bases/${branch}`], { allowFail: true })).code === 0

beforeEach(async () => {
  root = tmp("baton-gc-")
  wtDir = tmp("baton-gc-wt-")
  await git(root, ["init", "-q", "-b", "main"])
  writeFileSync(join(root, "a.ts"), "export const a = 1\n")
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
})
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe("gcWorktrees", () => {
  test("removes only clean worktrees of ended runs; dry run first changes nothing", async () => {
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    const old = new WorkspaceManager(root, cfg, "run_old111")
    const clean = await old.create("a1", "clean", "worktree")
    const dirty = await old.create("a2", "dirty", "worktree")
    const merged = await old.create("a3", "merged", "worktree")
    const committed = await old.create("a4", "committed", "worktree")
    writeFileSync(join(dirty.path, "a.ts"), "export const a = 'unmerged'\n")
    writeFileSync(join(merged.path, "b.ts"), "export const b = 2\n")
    expect((await old.merge("a3")).status).toBe("merged")
    // committed in the worktree but never merged: still the agent's work
    writeFileSync(join(committed.path, "c.ts"), "export const c = 3\n")
    await git(committed.path, ["add", "-A"])
    await git(committed.path, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "wip"])
    const live = new WorkspaceManager(root, cfg, "run_live22")
    const running = await live.create("b1", "running", "worktree")
    // a base pin whose branch is gone
    await git(root, ["update-ref", "refs/baton/bases/baton/gone00/x", "HEAD"])

    const opts = { activeRuns: ["run_live22"], worktreeDir: wtDir }
    const plan = await gcWorktrees(root, { ...opts, dryRun: true })
    const byBranch = (b?: string) => plan.find((i) => i.branch === b)
    expect(byBranch(clean.branch)?.action).toBe("remove")
    expect(byBranch(merged.branch)?.action).toBe("remove")
    expect(byBranch(dirty.branch)).toMatchObject({ action: "keep", reason: "has uncommitted or unmerged changes" })
    expect(byBranch(committed.branch)?.action).toBe("keep")
    expect(byBranch(running.branch)).toMatchObject({ action: "keep", reason: "its run is still going" })
    expect(byBranch("baton/gone00/x")?.action).toBe("remove")
    expect(existsSync(clean.path)).toBe(true)
    expect(await pinOf("baton/gone00/x")).toBe(true)

    await gcWorktrees(root, opts)
    expect(existsSync(clean.path)).toBe(false)
    expect(existsSync(merged.path)).toBe(false)
    expect(await branchExists(root, clean.branch as string)).toBe(false)
    expect(await pinOf(clean.branch as string)).toBe(false)
    expect(await pinOf("baton/gone00/x")).toBe(false)
    for (const kept of [dirty, committed, running]) {
      expect(existsSync(kept.path)).toBe(true)
      expect(await branchExists(root, kept.branch as string)).toBe(true)
      expect(await pinOf(kept.branch as string)).toBe(true)
    }
  })

  test("worktrees outside this project's worktree dir and ones without a base are left alone", async () => {
    const other = tmp("baton-gc-other-")
    const cfgOther = BatonConfig.parse({ workspace: { dir: other, cleanup: "never" } }).workspace
    const elsewhere = await new WorkspaceManager(root, cfgOther, "run_else33").create("e1", "else", "worktree")
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    const nobase = await new WorkspaceManager(root, cfg, "run_nob444").create("n1", "nobase", "worktree")
    await git(root, ["update-ref", "-d", `refs/baton/bases/${nobase.branch}`])
    const items = await gcWorktrees(root, { worktreeDir: wtDir })
    expect(items.find((i) => i.branch === elsewhere.branch)).toBeUndefined()
    expect(items.find((i) => i.branch === nobase.branch)?.action).toBe("keep")
    expect(existsSync(elsewhere.path)).toBe(true)
    expect(existsSync(nobase.path)).toBe(true)
  })

  test("a resumed run's adopted worktrees (old run's branch) are kept while its agents use them", async () => {
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    // the old run made the worktree; the resumed run (new run id) adopts it under the old branch
    const old = await new WorkspaceManager(root, cfg, "run_oldrun").create("c1", "codex-1", "worktree")
    const resumed = new WorkspaceManager(root, cfg, "run_NEWRUN")
    resumed.adopt("c1b", "codex-1", old.path, old.branch)
    const opts = { activeRuns: ["run_NEWRUN"], worktreeDir: wtDir, inUse: () => resumed.inUse() }
    const plan = await gcWorktrees(root, { ...opts, dryRun: true })
    expect(plan.find((i) => i.branch === old.branch)).toMatchObject({ action: "keep", reason: "a live agent is using it" })
    await gcWorktrees(root, opts)
    expect(existsSync(old.path)).toBe(true)
    expect(await branchExists(root, old.branch as string)).toBe(true)
    expect(await pinOf(old.branch as string)).toBe(true)
  })

  test("looks again right before removing: an agent that adopted it or wrote to it meanwhile keeps it", async () => {
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    const mgr = new WorkspaceManager(root, cfg, "run_old555")
    const adopted = await mgr.create("a1", "adopted", "worktree")
    const written = await mgr.create("a2", "written", "worktree")
    const resumed = new WorkspaceManager(root, cfg, "run_new666")
    let calls = 0
    const items = await gcWorktrees(root, {
      activeRuns: ["run_new666"],
      worktreeDir: wtDir,
      inUse: () => {
        // first call plans (nothing in use, both clean); after that the world moves on
        if (calls++ === 1) {
          resumed.adopt("x1", "adopted", adopted.path, adopted.branch)
          writeFileSync(join(written.path, "late.ts"), "export const late = 1\n")
        }
        return resumed.inUse()
      },
    })
    expect(calls).toBeGreaterThan(1)
    expect(items.find((i) => i.branch === adopted.branch)).toMatchObject({ action: "keep", reason: "a live agent is using it" })
    expect(items.find((i) => i.branch === written.branch)).toMatchObject({ action: "keep", reason: "has uncommitted or unmerged changes" })
    expect(existsSync(adopted.path)).toBe(true)
    expect(existsSync(join(written.path, "late.ts"))).toBe(true)
    expect(await branchExists(root, written.branch as string)).toBe(true)
  })
})
