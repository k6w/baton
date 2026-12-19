import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { BatonConfig, EventStore } from "@batonsh/kernel"
import { gcProjectFolders, gcWorktrees, pruneRunHistory, trimArtifacts } from "./gc.ts"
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
    expect(byBranch(dirty.branch)?.action).toBe("save")
    expect(byBranch(committed.branch)?.action).toBe("save")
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
    // unmerged work: the folder goes, the branch (with the work) and its pin stay
    for (const saved of [dirty, committed]) {
      expect(existsSync(saved.path)).toBe(false)
      expect(await branchExists(root, saved.branch as string)).toBe(true)
      expect(await pinOf(saved.branch as string)).toBe(true)
    }
    expect((await git(root, ["show", `${dirty.branch}:a.ts`])).stdout).toBe("export const a = 'unmerged'\n")
    expect((await git(root, ["show", `${committed.branch}:c.ts`])).stdout).toBe("export const c = 3\n")
    expect(existsSync(running.path)).toBe(true)
    expect(await branchExists(root, running.branch as string)).toBe(true)
    // a second sweep keeps the branches with unmerged work
    await gcWorktrees(root, opts)
    expect(await branchExists(root, dirty.branch as string)).toBe(true)
    expect(await branchExists(root, committed.branch as string)).toBe(true)
  })

  test("worktrees outside this project's worktree dir are left alone; ones without a base are saved on their branch", async () => {
    const other = tmp("baton-gc-other-")
    const cfgOther = BatonConfig.parse({ workspace: { dir: other, cleanup: "never" } }).workspace
    const elsewhere = await new WorkspaceManager(root, cfgOther, "run_else33").create("e1", "else", "worktree")
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    const nobase = await new WorkspaceManager(root, cfg, "run_nob444").create("n1", "nobase", "worktree")
    await git(root, ["update-ref", "-d", `refs/baton/bases/${nobase.branch}`])
    const items = await gcWorktrees(root, { worktreeDir: wtDir })
    expect(items.find((i) => i.branch === elsewhere.branch)).toBeUndefined()
    expect(items.find((i) => i.branch === nobase.branch)?.action).toBe("save")
    expect(existsSync(elsewhere.path)).toBe(true)
    expect(existsSync(nobase.path)).toBe(false)
    expect(await branchExists(root, nobase.branch as string)).toBe(true)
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
    // written to meanwhile: saved on its branch instead of thrown away
    expect(items.find((i) => i.branch === written.branch)?.action).toBe("save")
    expect(existsSync(adopted.path)).toBe(true)
    expect(existsSync(written.path)).toBe(false)
    expect((await git(root, ["show", `${written.branch}:late.ts`])).stdout).toBe("export const late = 1\n")
  })
})

const DAY = 24 * 60 * 60 * 1000
const age = (p: string, days: number) => {
  const t = new Date(Date.now() - days * DAY)
  utimesSync(p, t, t)
}
/** Everything inside too (stray folders are judged by their newest file). */
const ageTree = (p: string, days: number) => {
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const q = join(p, e.name)
    if (e.isDirectory() && !e.isSymbolicLink()) ageTree(q, days)
    else if (!e.isSymbolicLink()) age(q, days)
  }
  age(p, days)
}

describe("disk hygiene", () => {
  test("merged and empty branches without a worktree are deleted; one with unmerged work stays", async () => {
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    const mgr = new WorkspaceManager(root, cfg, "run_br1111")
    const merged = await mgr.create("a1", "merged", "worktree")
    const empty = await mgr.create("a2", "empty", "worktree")
    const work = await mgr.create("a3", "work", "worktree")
    writeFileSync(join(merged.path, "m.ts"), "export const m = 1\n")
    expect((await mgr.merge("a1")).status).toBe("merged")
    writeFileSync(join(work.path, "w.ts"), "export const w = 1\n")
    // the folders are gone already (e.g. removed by hand); git still knows the branches
    for (const w of [merged, empty, work]) rmSync(w.path, { recursive: true, force: true })
    await git(root, ["worktree", "prune"])
    // `work` was saved before its folder went (what gc and remove do): simulate with a commit on its branch
    await git(root, [
      "update-ref",
      `refs/heads/${work.branch}`,
      (await git(root, ["commit-tree", "-p", `refs/heads/${work.branch}`, "-m", "wip", await treeWith(root, "w.ts", "export const w = 1\n")])).stdout.trim(),
    ])
    const items = await gcWorktrees(root, { worktreeDir: wtDir })
    expect(items.find((i) => i.branch === merged.branch && !i.path)?.action).toBe("remove")
    expect(items.find((i) => i.branch === empty.branch && !i.path)?.action).toBe("remove")
    expect(items.find((i) => i.branch === work.branch)).toMatchObject({ action: "keep" })
    expect(await branchExists(root, merged.branch as string)).toBe(false)
    expect(await branchExists(root, empty.branch as string)).toBe(false)
    expect(await pinOf(merged.branch as string)).toBe(false)
    expect(await branchExists(root, work.branch as string)).toBe(true)
  })

  test("linked dependency folders, nested ones included, are never taken for work (node_modules/ in .gitignore misses a link)", async () => {
    writeFileSync(join(root, ".gitignore"), "node_modules/\n")
    mkdirSync(join(root, "packages", "app"), { recursive: true })
    writeFileSync(join(root, "packages", "app", "index.ts"), "x\n")
    await git(root, ["add", "-A"])
    await git(root, ["commit", "-q", "-m", "monorepo"])
    const deps = tmp("baton-gc-deps-")
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never", link: [], clone: [] } }).workspace
    const w = await new WorkspaceManager(root, cfg, "run_ln9999").create("a1", "w", "worktree")
    // what provisionDeps leaves on Linux / Windows when it can't clone: links (junctions), at the root and in each package
    symlinkSync(deps, join(w.path, "node_modules"), process.platform === "win32" ? "junction" : "dir")
    symlinkSync(deps, join(w.path, "packages", "app", "node_modules"), process.platform === "win32" ? "junction" : "dir")
    const items = await gcWorktrees(root, { worktreeDir: wtDir, exclude: ["node_modules", ".env"] })
    expect(items.find((i) => i.path && i.branch === w.branch)?.action).toBe("remove")
    expect(existsSync(w.path)).toBe(false)
    expect(await branchExists(root, w.branch as string)).toBe(false)
    expect(existsSync(deps)).toBe(true)
  })

  test("a folder that can't be fully deleted (a locked file): the saved work stays the branch tip through later sweeps", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return // simulated with permissions
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    const w = await new WorkspaceManager(root, cfg, "run_lk4321").create("a1", "locked", "worktree")
    writeFileSync(join(w.path, "n1.ts"), "export const n1 = 1\n")
    writeFileSync(join(w.path, "n2.ts"), "export const n2 = 2\n")
    // like a file a running program holds open on Windows: deleting it (and its folder) fails
    mkdirSync(join(w.path, "node_modules", "locked"), { recursive: true })
    writeFileSync(join(w.path, "node_modules", "locked", "f"), "x")
    chmodSync(join(w.path, "node_modules", "locked"), 0o555)
    const branch = `refs/heads/${w.branch}`
    const show = async (f: string) => (await git(root, ["show", `${w.branch}:${f}`], { allowFail: true })).stdout
    try {
      const opts = { worktreeDir: wtDir, exclude: ["node_modules"] }
      // sweep 1: saved, then the deletion stops at the locked file (n1/n2 and the tracked files are gone)
      const first = await gcWorktrees(root, opts)
      expect(first.find((i) => i.branch === w.branch && i.path)?.action).toBe("keep")
      expect(existsSync(join(w.path, "n1.ts"))).toBe(false)
      const saved = (await git(root, ["rev-parse", branch])).stdout.trim()
      expect(await show("n1.ts")).toBe("export const n1 = 1\n")
      // sweep 2: what's left of the folder is not "the work": no second save on top, the branch is kept
      await gcWorktrees(root, opts)
      expect((await git(root, ["rev-parse", branch])).stdout.trim()).toBe(saved)
      expect(await show("n2.ts")).toBe("export const n2 = 2\n")
      // the lock goes away: the folder goes, the branch with the work stays (sweep after sweep)
      chmodSync(join(w.path, "node_modules", "locked"), 0o755)
      await gcWorktrees(root, opts)
      expect(existsSync(w.path)).toBe(false)
      await gcWorktrees(root, opts)
      expect((await git(root, ["rev-parse", branch])).stdout.trim()).toBe(saved)
      expect(await show("n1.ts")).toBe("export const n1 = 1\n")
    } finally {
      if (existsSync(join(w.path, "node_modules", "locked"))) chmodSync(join(w.path, "node_modules", "locked"), 0o755)
    }
  })

  test("a daemon running this project (registry) that we can't ask: nothing is touched", async () => {
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    const w = await new WorkspaceManager(root, cfg, "run_dm7777").create("a1", "w", "worktree")
    const items = await gcWorktrees(root, { worktreeDir: wtDir, daemons: () => [{ root, pid: process.pid + 1 }] })
    expect(items).toEqual([])
    expect(existsSync(w.path)).toBe(true)
  })

  test("stray folders in the worktree dir: old former worktrees go, other folders are never touched", async () => {
    const stray = join(wtDir, "old-agent")
    mkdirSync(stray)
    writeFileSync(join(stray, ".git"), "gitdir: /nowhere/.git/worktrees/old-agent\n")
    writeFileSync(join(stray, "x.ts"), "x")
    ageTree(stray, 10)
    const fresh = join(wtDir, "new-agent")
    mkdirSync(fresh)
    writeFileSync(join(fresh, ".git"), "gitdir: /nowhere/.git/worktrees/new-agent\n")
    const mine = join(wtDir, "not-a-worktree")
    mkdirSync(mine)
    writeFileSync(join(mine, "notes.txt"), "mine")
    ageTree(mine, 100)
    await gcWorktrees(root, { worktreeDir: wtDir, strayDays: 3 })
    expect(existsSync(stray)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
    expect(existsSync(join(mine, "notes.txt"))).toBe(true)
  })

  test("another repository's worktrees in a shared worktree dir are never touched, however old they look", async () => {
    const other = tmp("baton-gc-other-repo-")
    await git(other, ["init", "-q", "-b", "main"])
    writeFileSync(join(other, "o.ts"), "o\n")
    await git(other, ["add", "-A"])
    await git(other, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init"])
    // a live worktree of the other repo, with uncommitted work, in our worktree dir
    const live = join(wtDir, "their-agent")
    await git(other, ["worktree", "add", "-q", "-b", "baton/zzz999/their", live])
    writeFileSync(join(live, "o.ts"), "their uncommitted work\n")
    ageTree(live, 100)
    // and one the other repo forgot (registration pruned): still not ours to judge
    const forgot = join(wtDir, "their-forgotten")
    await git(other, ["worktree", "add", "-q", "-b", "baton/zzz999/forgot", forgot])
    rmSync(join(other, ".git", "worktrees", "their-forgotten"), { recursive: true, force: true })
    ageTree(forgot, 100)
    await gcWorktrees(root, { worktreeDir: wtDir, strayDays: 3 })
    expect(readFileSync(join(live, "o.ts"), "utf8")).toBe("their uncommitted work\n")
    expect(existsSync(join(forgot, "o.ts"))).toBe(true)
  })

  test("this repository's worktree that git forgot: kept while anything inside is recent, else saved under refs/baton/stray/ and deleted", async () => {
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir, cleanup: "never" } }).workspace
    const mgr = new WorkspaceManager(root, cfg, "run_or1234")
    const busy = await mgr.create("a1", "busy", "worktree")
    const idle = await mgr.create("a2", "idle", "worktree")
    for (const w of [busy, idle]) {
      mkdirSync(join(w.path, "deep", "er"), { recursive: true })
      writeFileSync(join(w.path, "deep", "er", "work.ts"), `work of ${w.agentName}\n`)
      // registration lost (the repo was on a drive that was away; `git worktree prune` ran)
      rmSync(join(root, ".git", "worktrees", basename(w.path)), { recursive: true, force: true })
    }
    ageTree(busy.path, 10)
    writeFileSync(join(busy.path, "deep", "er", "work.ts"), "still being edited\n") // only deep inside: the folder's own mtime stays old
    ageTree(idle.path, 10)
    const items = await gcWorktrees(root, { worktreeDir: wtDir, strayDays: 3 })
    expect(existsSync(join(busy.path, "deep", "er", "work.ts"))).toBe(true)
    const gone = items.find((i) => i.path && basename(i.path) === basename(idle.path))
    expect(gone?.action).toBe("remove")
    expect(existsSync(idle.path)).toBe(false)
    expect(gone?.saved).toMatch(/^refs\/baton\/stray\/idle-\d+$/)
    expect((await git(root, ["show", `${gone?.saved}:deep/er/work.ts`])).stdout).toBe("work of idle\n")
  })

  test("project folders under the state dir whose repository is gone (after a few days), and empty ones", async () => {
    const state = tmp("baton-gc-state-")
    const gone = join(state, "deleted-project-12345678")
    mkdirSync(join(gone, "claude-1"), { recursive: true })
    writeFileSync(join(gone, "claude-1", ".git"), `gitdir: ${join(state, "nope", ".git", "worktrees", "claude-1")}\n`)
    ageTree(gone, 10)
    const empty = join(state, "empty-00000000")
    mkdirSync(empty)
    // a live project's worktree folder
    const cfg = BatonConfig.parse({ workspace: { dir: join(state, "live-aaaaaaaa"), cleanup: "never" } }).workspace
    const live = await new WorkspaceManager(root, cfg, "run_lv8888").create("a1", "w", "worktree")
    const items = await gcProjectFolders({ root: state, strayDays: 3 })
    expect(items.find((i) => i.path === gone)?.action).toBe("remove")
    expect(existsSync(gone)).toBe(false)
    expect(existsSync(empty)).toBe(false)
    expect(existsSync(live.path)).toBe(true)
  })

  test("run artifacts: older than the retention go, then the oldest beyond the size cap; the current run's stay", async () => {
    const p = tmp("baton-gc-art-")
    const full = join(p, ".baton", "full")
    for (const [name, days, bytes] of [
      ["run_old", 30, 10],
      ["run_mid", 5, 600_000],
      ["run_new", 1, 600_000],
      ["run_cur", 40, 10],
    ] as const) {
      mkdirSync(join(full, name), { recursive: true })
      writeFileSync(join(full, name, "r.txt"), "x".repeat(bytes))
      age(join(full, name), days)
    }
    const plan = await trimArtifacts(p, { days: 14, maxMb: 1, keepRuns: ["run_cur"], dryRun: true })
    expect(
      plan
        .filter((i) => i.action === "remove")
        .map((i) => i.path.split(/[\\/]/).at(-1))
        .sort(),
    ).toEqual(["run_mid", "run_old"])
    expect(existsSync(join(full, "run_old"))).toBe(true)
    await trimArtifacts(p, { days: 14, maxMb: 1, keepRuns: ["run_cur"] })
    expect(existsSync(join(full, "run_old"))).toBe(false)
    expect(existsSync(join(full, "run_mid"))).toBe(false)
    expect(existsSync(join(full, "run_new"))).toBe(true)
    expect(existsSync(join(full, "run_cur"))).toBe(true)
  })

  test("old runs' history leaves the event log; the current run stays", () => {
    const store = new EventStore()
    const a = store.createRun("/x")
    const b = store.createRun("/x")
    store.append(a, { type: "log", data: { level: "info", message: "a" } } as never)
    store.append(b, { type: "log", data: { level: "info", message: "b" } } as never)
    expect(pruneRunHistory(store, { days: 0 })).toEqual([])
    expect(store.pruneRuns(Date.now() + 1000, [b]).sort()).toEqual([a])
    expect(store.query({ runId: a })).toEqual([])
    expect(store.query({ runId: b }).length).toBe(1)
    expect(store.listRuns().map((r) => r.runId)).toEqual([b])
    store.close()
  })
})

async function treeWith(cwd: string, path: string, content: string): Promise<string> {
  const blob = (await git(cwd, ["hash-object", "-w", "--stdin"], { input: content })).stdout.trim()
  const base = (await git(cwd, ["ls-tree", "HEAD"])).stdout
  return (await git(cwd, ["mktree"], { input: `${base}100644 blob ${blob}\t${path}\n` })).stdout.trim()
}
