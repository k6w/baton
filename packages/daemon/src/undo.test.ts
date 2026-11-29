import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { git } from "./git.ts"
import { undoEntries } from "./history.ts"
import { UNDO_KEEP, WorkspaceManager } from "./workspace.ts"

setDefaultTimeout(60_000)

let root: string
const dirs: string[] = []
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
const cfg = () => BatonConfig.parse({ workspace: { dir: tmp("baton-wt-"), merge: "working-tree", cleanup: "never" } }).workspace
const refs = async () => (await git(root, ["for-each-ref", "--format=%(refname)", "refs/baton/undo/"])).stdout.split("\n").filter(Boolean)

beforeEach(async () => {
  root = tmp("baton-undo-")
  await git(root, ["init", "-q", "-b", "main"])
  writeFileSync(join(root, "a.ts"), "export const a = 1\n")
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
})
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe("merge undo across restarts", () => {
  test("a merge is pinned under refs/baton/undo and can be undone by a fresh manager after gc", async () => {
    const c = cfg()
    const wm = new WorkspaceManager(root, c, "run_u1")
    const ws = await wm.create("a1", "codex-1", "worktree")
    writeFileSync(join(ws.path, "a.ts"), "export const a = 'agent'\n")
    const m = await wm.merge("a1")
    expect(m.status).toBe("merged")
    expect(m.undo?.before).toBeTruthy()
    expect((await refs()).some((r) => r.endsWith(`${m.undo?.after}/before`))).toBe(true)
    // the daemon restarts: the events carried the record
    const ev = [
      { type: "agent.spawned", agentId: "a1", data: { agentId: "a1", name: "codex-1" } },
      { type: "workspace.merge", agentId: "a1", data: { status: "merged", files: ["a.ts"], undo: m.undo } },
    ] as unknown as BatonEvent[]
    await git(root, ["gc", "-q", "--prune=now"])
    const wm2 = new WorkspaceManager(root, c, "run_u2")
    wm2.adopt("b1", "codex-1", ws.path, ws.branch)
    expect(await wm2.restoreUndo(undoEntries(ev, new Map([["a1", "b1"]])))).toBe(1)
    const u = await wm2.undoMerge()
    expect(u.ok).toBe(true)
    expect(readFileSync(join(root, "a.ts"), "utf8")).toBe("export const a = 1\n")
    expect(await refs()).toEqual([])
    expect((await wm2.refresh("b1"))?.files.map((f) => f.path)).toEqual(["a.ts"])
  })

  test("undone merges are not restored; missing commits are skipped", async () => {
    const ev = [
      { type: "workspace.merge", agentId: "a1", data: { status: "merged", files: ["x"], undo: { before: "b1", after: "x1" } } },
      { type: "workspace.merge", agentId: "a1", data: { status: "merged", files: ["y"], undo: { before: "b2", after: "x2" } } },
      { type: "workspace.merge", agentId: "a1", data: { status: "undone", files: ["y"], undo: { after: "x2" } } },
    ] as unknown as BatonEvent[]
    const e = undoEntries(ev)
    expect(e.map((x) => x.after)).toEqual(["x1"])
    const wm = new WorkspaceManager(root, cfg(), "run_u3")
    expect(await wm.restoreUndo(e)).toBe(0)
  })

  test("keeps only the last N pins", async () => {
    expect(UNDO_KEEP).toBe(20)
    const keep = 3
    const wm = new WorkspaceManager(root, cfg(), "run_u4", keep)
    const ws = await wm.create("a1", "codex-1", "worktree")
    for (let i = 0; i < keep + 2; i++) {
      writeFileSync(join(ws.path, "a.ts"), `export const a = ${i + 10}\n`)
      expect((await wm.merge("a1")).status).toBe("merged")
    }
    expect(wm.undoable().length).toBe(keep)
    const afters = new Set((await refs()).map((r) => r.split("/")[3]))
    expect(afters.size).toBe(keep)
    for (const h of wm.undoable()) expect(afters.has(h.after)).toBe(true)
  })

  test("another run's pins are pruned oldest merge first, whatever their commit dates say", async () => {
    const keep = 2
    const old = new WorkspaceManager(root, cfg(), "run_u5", 10)
    const ws = await old.create("a1", "codex-1", "worktree")
    const order: string[] = []
    try {
      for (let i = 0; i < 4; i++) {
        // commit dates go backwards (a clock step, or simply the same second): merge order must still win
        process.env.GIT_COMMITTER_DATE = `${2_000_000_000 - i * 3600} +0000`
        writeFileSync(join(ws.path, "a.ts"), `export const a = ${i + 10}\n`)
        const m = await old.merge("a1")
        expect(m.status).toBe("merged")
        order.push(m.undo?.after as string)
        await Bun.sleep(2)
      }
    } finally {
      delete process.env.GIT_COMMITTER_DATE
    }
    // a later daemon (none of these are its own merges) keeps room for `keep` of them: the newest two
    const fresh = new WorkspaceManager(root, cfg(), "run_u6", keep)
    await fresh.restoreUndo([])
    const afters = new Set((await refs()).map((r) => r.split("/")[3]))
    expect([...afters].sort()).toEqual(order.slice(-keep).sort())
  })
})
