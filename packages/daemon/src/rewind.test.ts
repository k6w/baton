import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig, EventStore } from "@batonsh/kernel"
import { sweep } from "./gc.ts"
import { git } from "./git.ts"
import { pruneRewindRefs, REWIND_PREFIX, Rewinder, rewindBeforeTurn, rewindCommand, rewindRef } from "./rewind.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"
import { WorkspaceManager } from "./workspace.ts"

setDefaultTimeout(120_000)

let root: string
let wtDir: string
const dirs: string[] = []
const open: Rewinder[] = []
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
const read = (p: string) => readFileSync(p, "utf8")
const rewinder = (o: ConstructorParameters<typeof Rewinder>[0]) => {
  const r = new Rewinder(o)
  open.push(r)
  return r
}
/** The file watcher inside a Rewinder: its events can trail a write by far more than a few ms on a busy machine (CI). */
const watcherOf = (r: Rewinder) => (r as unknown as { watcher?: { changed: boolean } }).watcher
/**
 * Wait until the watcher has reported the write just made (instead of guessing how long that takes).
 * False when it never did: file events are dropped on some machines (GitHub's macOS runners), and
 * what the skip-when-unchanged path does then can't be asserted.
 */
async function seen(r: Rewinder): Promise<boolean> {
  const w = watcherOf(r)
  for (let i = 0; w && !w.changed && i < 250; i++) await Bun.sleep(20)
  if (w && !w.changed) console.log("[skip] the file watcher reported nothing for a write in 5 s on this machine")
  return !w || w.changed
}
/** Wait until events for writes that the last snapshot already holds (the repo's setup) have trailed in. */
async function quiet(r: Rewinder) {
  const w = watcherOf(r)
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(150)
    if (!w?.changed) return
    w.changed = false
  }
}
const refs = async (cwd: string, prefix = REWIND_PREFIX) => (await git(cwd, ["for-each-ref", "--format=%(refname)", prefix])).stdout.split("\n").filter(Boolean)
/** Everything a user cares about in their repository: index, branches, HEAD, stash, status. */
const userState = async (cwd: string) => ({
  index: (await git(cwd, ["ls-files", "-s"])).stdout,
  staged: (await git(cwd, ["diff", "--cached"])).stdout,
  heads: (await git(cwd, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags", "refs/stash"])).stdout,
  head: (await git(cwd, ["rev-parse", "HEAD"])).stdout,
  symbolic: (await git(cwd, ["symbolic-ref", "HEAD"])).stdout,
  stash: (await git(cwd, ["stash", "list"], { allowFail: true })).stdout,
})

beforeEach(async () => {
  root = tmp("baton-rewind-")
  wtDir = tmp("baton-rewind-wt-")
  await git(root, ["init", "-q", "-b", "main"])
  writeFileSync(join(root, "a.ts"), "export const a = 1\n")
  writeFileSync(join(root, "b.ts"), "export const b = 1\n")
  writeFileSync(join(root, ".gitignore"), "dist/\n")
  mkdirSync(join(root, ".baton"), { recursive: true })
  writeFileSync(join(root, ".baton", "config.toml"), "# config\n")
  await git(root, ["add", "-A"])
  await git(root, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init"])
})
afterEach(() => {
  for (const r of open.splice(0)) r.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe("Rewinder in a worktree", () => {
  test("restores modified, created and deleted files; undo brings the rewound state back", async () => {
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir } }).workspace
    const wm = new WorkspaceManager(root, cfg, "run_rw0001")
    const ws = await wm.create("ag1", "worker", "worktree")
    const r = rewinder({ runId: "run_rw0001", agentId: "ag1", name: "worker", dir: ws.path, exclude: ws.exclude })
    const before = userState(root)

    const t1 = await r.snapshot("first task\nmore detail")
    expect(t1.turn).toBe(1)
    // turn 1: edit, create (in a new folder), delete
    writeFileSync(join(ws.path, "a.ts"), "export const a = 2\n")
    mkdirSync(join(ws.path, "src", "deep"), { recursive: true })
    writeFileSync(join(ws.path, "src", "deep", "new.ts"), "new\n")
    unlinkSync(join(ws.path, "b.ts"))
    await Bun.sleep(150) // as after a real turn: its last write isn't milliseconds before the next prompt
    const t2 = await r.snapshot("second task")
    expect(t2.turn).toBe(2)
    expect(t2.unchanged).toBe(false)
    writeFileSync(join(ws.path, "a.ts"), "export const a = 3\n")

    const list = await r.list()
    expect(list.turns.map((t) => [t.turn, t.prompt])).toEqual([
      [1, "first task"],
      [2, "second task"],
    ])
    const now = await r.currentTree()
    expect((await r.changedSince(list.turns[0]!.tree, now)).sort()).toEqual(["a.ts", "b.ts", "src/deep/new.ts"])

    const plan = await r.restore(1)
    expect(plan.apply.map((c) => `${c.status} ${c.path}`).sort()).toEqual(["A b.ts", "D src/deep/new.ts", "M a.ts"])
    expect(read(join(ws.path, "a.ts"))).toBe("export const a = 1\n")
    expect(read(join(ws.path, "b.ts"))).toBe("export const b = 1\n")
    expect(existsSync(join(ws.path, "src", "deep", "new.ts"))).toBe(false)
    // emptied folders go too (Windows: a folder the watcher still holds open can outlive its files)
    if (process.platform !== "win32") expect(existsSync(join(ws.path, "src"))).toBe(false)

    // undo: the state right before the rewind
    await r.restore("undo")
    expect(read(join(ws.path, "a.ts"))).toBe("export const a = 3\n")
    expect(existsSync(join(ws.path, "b.ts"))).toBe(false)
    expect(read(join(ws.path, "src", "deep", "new.ts"))).toBe("new\n")
    // and undo again swaps back
    await r.restore("undo")
    expect(read(join(ws.path, "a.ts"))).toBe("export const a = 1\n")

    // the project and the user's repository state never moved
    expect(read(join(root, "a.ts"))).toBe("export const a = 1\n")
    expect(await userState(root)).toEqual(await before)
    // the worktree's own branch and index: untouched (new files untracked, nothing staged)
    expect((await git(ws.path, ["diff", "--cached", "--name-only"])).stdout).toBe("")
  })

  test("nothing changed since the last snapshot: the tree is reused (no re-hash)", async () => {
    const r = rewinder({ runId: "run_rw0002", agentId: "ag", name: "w", dir: root })
    const t1 = await r.snapshot("one")
    await quiet(r) // watcher events for the repo's setup writes trail in
    const t2 = await r.snapshot("two")
    expect(t2.unchanged).toBe(true)
    const t = (await r.list()).turns
    expect(t[1]!.tree).toBe(t[0]!.tree)
    expect(t[1]!.commit).not.toBe(t[0]!.commit) // its own entry (prompt, time)
    // a change after a skip is seen
    writeFileSync(join(root, "a.ts"), "changed\n")
    const noticed = await seen(r) // a write right before a prompt is covered by the settle re-check (next test)
    const t3 = await r.snapshot("three")
    if (noticed) expect(t3.unchanged).toBe(false)
    // without a watcher the tree is computed and compared
    const nw = rewinder({ runId: "run_rw0002", agentId: "ag2", name: "w2", dir: root, watch: false })
    await nw.snapshot("x")
    expect((await nw.snapshot("y")).unchanged).toBe(true)
    console.log(`[timing] snapshot: changed ${t1.ms} ms, unchanged (watcher) ${t2.ms} ms, changed ${t3.ms} ms`)
  })

  test("unchanged: resolves before git writes anything; a change in the settle window drops that turn, never records it", async () => {
    const r = rewinder({ runId: "run_rw0006", agentId: "ag", name: "w", dir: root })
    await r.snapshot("one")
    await quiet(r)
    const fast = await r.snapshot("two")
    expect(fast.unchanged).toBe(true)
    expect(fast.commit).toBe("") // the prompt didn't wait for commit-tree / update-ref
    const settled = await fast.done
    expect(settled?.dropped).toBeFalsy()
    expect(settled?.commit).toBeTruthy()
    const first = (await r.list()).turns[0]!.tree

    // the turn's first edit lands right after the prompt went out
    const racy = await r.snapshot("three")
    writeFileSync(join(root, "a.ts"), "the turn's own edit\n")
    const end = await racy.done
    const turns = (await r.list()).turns
    if (end?.dropped) expect(turns.map((t) => t.turn)).toEqual([1, 2])
    // the event came after the settle window: what was recorded is still the state before the edit
    else expect(turns.find((t) => t.turn === 3)?.tree).toBe(first)
    // either way the next snapshot looks at the files again
    const noticed = await seen(r)
    const next = await r.snapshot("four")
    if (noticed) expect(next.unchanged).toBe(false)
    expect(next.turn).toBe(4)
  })

  test("discard (a snapshot taken too late) deletes its ref and forgets the previous tree", async () => {
    const r = rewinder({ runId: "run_rw0007", agentId: "ag", name: "w", dir: root })
    await r.snapshot("one")
    await Bun.sleep(150)
    const late = await r.snapshot("two")
    await late.done
    await r.discard(late.turn)
    expect((await r.list()).turns.map((t) => t.turn)).toEqual([1])
    // no reuse of a tree that may no longer be trusted: a full snapshot, numbered after the dropped one
    const next = await r.snapshot("three")
    expect(next.done).toBeUndefined()
    expect(next.unchanged).toBe(false)
    expect(next.turn).toBe(3)
  })

  test("keeps rewind_keep turns per agent; snapshots have no parent", async () => {
    const r = rewinder({ runId: "run_rw0003", agentId: "ag", name: "w", dir: root, keep: 2, watch: false })
    for (let i = 0; i < 4; i++) {
      writeFileSync(join(root, "a.ts"), `v${i}\n`)
      await r.snapshot(`p${i}`)
    }
    const t = (await r.list()).turns
    expect(t.map((x) => x.turn)).toEqual([3, 4])
    const parents = (await git(root, ["rev-list", "--parents", "-n", "1", t[0]!.commit])).stdout.trim().split(" ")
    expect(parents.length).toBe(1)
    // a fresh Rewinder (daemon restart) carries on numbering
    const again = rewinder({ runId: "run_rw0003", agentId: "ag", name: "w", dir: root, keep: 2, watch: false })
    expect((await again.snapshot("p4")).turn).toBe(5)
  })

  test("Baton runtime files and ignored files are never snapshotted or restored", async () => {
    writeFileSync(join(root, ".baton", "notes.md"), "note 1\n")
    mkdirSync(join(root, ".baton", "run"), { recursive: true })
    writeFileSync(join(root, ".baton", "run", "log.txt"), "log 1\n")
    const r = rewinder({ runId: "run_rw0004", agentId: "ag", name: "w", dir: root, watch: false })
    await r.snapshot("one")
    const tree = (await r.list()).turns[0]!.tree
    const files = (await git(root, ["ls-tree", "-r", "--name-only", tree])).stdout
    expect(files).not.toContain(".baton/notes.md")
    expect(files).not.toContain(".baton/run/")
    expect(files).toContain(".baton/config.toml") // user-authored: really part of the project

    writeFileSync(join(root, ".baton", "notes.md"), "note 2\n")
    rmSync(join(root, ".baton", "run", "log.txt"))
    writeFileSync(join(root, ".baton", "learned.json"), "{}\n")
    mkdirSync(join(root, "dist"))
    writeFileSync(join(root, "dist", "out.js"), "built\n")
    writeFileSync(join(root, "a.ts"), "edited\n")
    const plan = await r.restore(1)
    expect(plan.apply.map((c) => c.path)).toEqual(["a.ts"])
    expect(read(join(root, "a.ts"))).toBe("export const a = 1\n")
    expect(read(join(root, ".baton", "notes.md"))).toBe("note 2\n")
    expect(existsSync(join(root, ".baton", "run", "log.txt"))).toBe(false)
    expect(existsSync(join(root, ".baton", "learned.json"))).toBe(true)
    expect(read(join(root, "dist", "out.js"))).toBe("built\n")
  })
})

describe("Rewinder in the project itself (shared)", () => {
  test("tracked files restore; untracked ones only when the agent created them; index, branches, stash untouched", async () => {
    // the user's own state: a staged change, an untracked file, a stash, another branch
    writeFileSync(join(root, "b.ts"), "staged by user\n")
    await git(root, ["add", "b.ts"])
    writeFileSync(join(root, "mine.txt"), "user's untracked\n")
    await git(root, ["branch", "feature"])
    writeFileSync(join(root, "stash.ts"), "s\n")
    await git(root, ["add", "stash.ts"])
    await git(root, ["-c", "user.email=t@t", "-c", "user.name=t", "stash", "push", "-q", "-m", "user stash", "--", "stash.ts"])
    const before = await userState(root)

    const r = rewinder({ runId: "run_rw0005", agentId: "lead", name: "lead", dir: root, shared: true })
    await r.snapshot("lead task")
    writeFileSync(join(root, "a.ts"), "lead edit\n")
    writeFileSync(join(root, "lead-new.ts"), "created by lead\n")
    writeFileSync(join(root, "user-new.txt"), "created by user meanwhile\n")
    writeFileSync(join(root, "mine.txt"), "user edited their untracked file\n")

    const created = new Set(["lead-new.ts"])
    const plan = await r.plan(1, { created })
    expect(plan.apply.map((c) => c.path).sort()).toEqual(["a.ts", "lead-new.ts"])
    expect(plan.left.map((l) => l.path).sort()).toEqual(["mine.txt", "user-new.txt"])
    // nothing moved yet
    expect(read(join(root, "a.ts"))).toBe("lead edit\n")

    await r.restore(1, { created })
    expect(read(join(root, "a.ts"))).toBe("export const a = 1\n")
    expect(existsSync(join(root, "lead-new.ts"))).toBe(false)
    expect(read(join(root, "user-new.txt"))).toBe("created by user meanwhile\n")
    expect(read(join(root, "mine.txt"))).toBe("user edited their untracked file\n")
    expect(await userState(root)).toEqual(before)

    // undo touches exactly what the rewind changed
    writeFileSync(join(root, "user-new.txt"), "user again\n")
    await r.restore("undo")
    expect(read(join(root, "a.ts"))).toBe("lead edit\n")
    expect(read(join(root, "lead-new.ts"))).toBe("created by lead\n")
    expect(read(join(root, "user-new.txt"))).toBe("user again\n")
    expect(await userState(root)).toEqual(before)
  })
})

test("shared: a new file the user `git add`ed after the turn is left alone, not deleted", async () => {
  const r = rewinder({ runId: "run_rw0008", agentId: "lead", name: "lead", dir: root, shared: true, watch: false })
  await r.snapshot("lead task")
  writeFileSync(join(root, "user-staged.ts"), "user's new file\n")
  await git(root, ["add", "user-staged.ts"])
  writeFileSync(join(root, "lead-new.ts"), "lead\n")
  await git(root, ["add", "lead-new.ts"]) // tracked now too, but the lead created it
  const plan = await r.restore(1, { created: new Set(["lead-new.ts"]) })
  expect(plan.apply.map((c) => c.path)).toEqual(["lead-new.ts"])
  expect(plan.left.map((l) => l.path)).toEqual(["user-staged.ts"])
  expect(read(join(root, "user-staged.ts"))).toBe("user's new file\n")
  expect(existsSync(join(root, "lead-new.ts"))).toBe(false)
  // the index is untouched: both still staged
  expect((await git(root, ["diff", "--cached", "--name-only"])).stdout.split("\n").filter(Boolean).sort()).toEqual(["lead-new.ts", "user-staged.ts"])
})

describe("clean-up", () => {
  test("pruneRewindRefs and the sweep drop the refs of pruned / unknown runs, keep active ones", async () => {
    const store = new EventStore(":memory:")
    const live = store.createRun(root)
    for (const run of [live, "run_gone01", "run_gone02"]) {
      const r = rewinder({ runId: run, agentId: "ag", name: "w", dir: root, watch: false })
      await r.snapshot("x")
    }
    expect((await refs(root)).length).toBe(3)
    // dry run: says, removes nothing
    expect((await pruneRewindRefs(root, { dropRuns: ["run_gone01"], dryRun: true })).sort()).toEqual(["run_gone01"])
    expect((await refs(root)).length).toBe(3)

    const cfg = BatonConfig.parse({ workspace: { dir: wtDir } })
    const report = await sweep({
      projectRoot: root,
      workspace: cfg.workspace,
      storage: cfg.storage,
      worktreeDir: wtDir,
      store,
      keepRuns: [live],
      activeRuns: [live],
    })
    expect(report.rewind?.sort()).toEqual(["run_gone01", "run_gone02"])
    expect(await refs(root)).toEqual([rewindRef(live, "ag", 1)])
    // `baton clean` / `/clean`: every run but the kept ones
    expect(
      await sweep({ projectRoot: root, workspace: cfg.workspace, storage: cfg.storage, worktreeDir: wtDir, keepRuns: [live], rewindAll: true }).then(
        (r) => r.rewind,
      ),
    ).toEqual([])
    const all = await sweep({ projectRoot: root, workspace: cfg.workspace, storage: cfg.storage, worktreeDir: wtDir, rewindAll: true })
    expect(all.rewind).toEqual([live.replace(/[^\w.-]/g, "_")])
    expect(await refs(root)).toEqual([])
    store.close()
  })
})

describe("daemon side", () => {
  /** Just enough of a Runtime for rewind.ts. */
  function fakeRuntime(o: { shared?: boolean; ws?: { path: string; exclude: string[] } }) {
    const agent = {
      info: { agentId: "ag1", name: "worker", cwd: o.ws?.path ?? root, isOrchestrator: !!o.shared },
      busy: false,
      closing: false,
      prompting: 0,
    } as unknown as AgentRuntime & { busy: boolean }
    const interrupted: string[] = []
    const emitted: unknown[] = []
    const byAgent = new Map(o.ws ? [["ag1", { ...o.ws, mode: "worktree", agentId: "ag1" }]] : [])
    const rt = {
      config: BatonConfig.parse({}),
      runId: "run_daemon1",
      projectRoot: root,
      agents: new Map([["ag1", agent]]),
      collab: { workspaces: { byAgent, refresh: async () => undefined } },
      store: { lastSeq: () => 0, query: () => [] },
      emit: (e: unknown) => emitted.push(e),
      findAgent: (n: string) => (n === "worker" ? agent : undefined),
      interrupt: async (id: string) => {
        interrupted.push(id)
        agent.busy = false
      },
    } as unknown as Runtime
    return { rt, agent, interrupted, emitted }
  }

  test("snapshots before a turn, not for a steer; /rewind lists, refuses while busy, force interrupts", async () => {
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir } }).workspace
    const ws = await new WorkspaceManager(root, cfg, "run_daemon1").create("ag1", "worker", "worktree")
    const { rt, agent, interrupted } = fakeRuntime({ ws: { path: ws.path, exclude: ws.exclude } })
    await rewindBeforeTurn(rt, agent, "build the thing", "queue")
    writeFileSync(join(ws.path, "a.ts"), "turn 1 edit\n")
    await Bun.sleep(150)
    agent.busy = true
    await rewindBeforeTurn(rt, agent, "a steer", "steer") // into the running turn: no snapshot
    agent.busy = false
    await rewindBeforeTurn(rt, agent, "next thing", "queue")
    writeFileSync(join(ws.path, "a.ts"), "turn 2 edit\n")

    const list = await rewindCommand(rt, ["worker"])
    expect(list).toContain('"build the thing"')
    expect(list).toContain('"next thing"')
    expect(list).not.toContain("a steer")

    agent.busy = true
    await expect(rewindCommand(rt, ["worker", "1"])).rejects.toThrow(/working/)
    expect(read(join(ws.path, "a.ts"))).toBe("turn 2 edit\n")
    const out = await rewindCommand(rt, ["worker", "1", "force"])
    expect(interrupted).toEqual(["ag1"])
    expect(read(join(ws.path, "a.ts"))).toBe("export const a = 1\n")
    expect(out).toContain("conversation")
    expect(out).toContain("/rewind worker undo")
    await rewindCommand(rt, ["worker", "undo"])
    expect(read(join(ws.path, "a.ts"))).toBe("turn 2 edit\n")
    for (const r of open) r.close()
  })

  test("shared (lead): a confirm step with the file list; stale confirm ids are refused", async () => {
    const { rt, agent } = fakeRuntime({ shared: true })
    await rewindBeforeTurn(rt, agent, "lead turn", "queue")
    writeFileSync(join(root, "a.ts"), "lead edit\n")
    const preview = await rewindCommand(rt, ["worker", "1"])
    expect(preview).toContain("~ a.ts")
    expect(preview).toContain("uncommitted edits")
    expect(read(join(root, "a.ts"))).toBe("lead edit\n") // nothing changed yet
    const id = /confirm (\w+)/.exec(preview)?.[1]
    expect(id).toBeTruthy()
    await expect(rewindCommand(rt, ["worker", "1", "confirm"])).rejects.toThrow(/confirm <id>/)
    writeFileSync(join(root, "b.ts"), "moved meanwhile\n")
    await expect(rewindCommand(rt, ["worker", "1", "confirm", id as string])).rejects.toThrow(/changed since/)
    const fresh = /confirm (\w+)/.exec(await rewindCommand(rt, ["worker", "1"]))?.[1] as string
    await rewindCommand(rt, ["worker", "1", "confirm", fresh])
    expect(read(join(root, "a.ts"))).toBe("export const a = 1\n")
    expect(read(join(root, "b.ts"))).toBe("export const b = 1\n")
  })

  test("workspace.rewind = false: no snapshots, the command says it's off", async () => {
    const { rt, agent } = fakeRuntime({ shared: true })
    ;(rt.config.workspace as { rewind: boolean }).rewind = false
    await rewindBeforeTurn(rt, agent, "x", "queue")
    expect(await refs(root)).toEqual([])
    await expect(rewindCommand(rt, ["worker"])).rejects.toThrow(/off/)
  })
})
