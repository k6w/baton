/**
 * Workspace refreshes without needless git work: a scheduled refresh of an unchanged worktree runs
 * no git at all; a change, a moved base or a forced refresh always snapshots again.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import { git } from "./git.ts"
import { WorkspaceManager } from "./workspace.ts"

setDefaultTimeout(60_000)

const d = mkdtempSync(join(tmpdir(), "baton-refresh-"))
const proj = join(d, "proj")
const wt = join(d, "wt")
let m: WorkspaceManager
let spawns = 0
const spawn = Bun.spawn
beforeAll(async () => {
  mkdirSync(proj)
  await git(proj, ["init", "-q", "-b", "main"])
  await git(proj, ["config", "core.autocrlf", "false"])
  for (let i = 0; i < 20; i++) writeFileSync(join(proj, `f${i}.ts`), `export const x = ${i}\n`)
  await git(proj, ["add", "-A"])
  await git(proj, ["commit", "-q", "-m", "init"])
  await git(proj, ["worktree", "add", "-q", "-b", "w", wt])
  m = new WorkspaceManager(proj, BatonConfig.parse({}).workspace, "run_t")
  m.adopt("a", "w", wt, "w", (await git(proj, ["rev-parse", "HEAD"])).stdout.trim())
  ;(Bun as unknown as { spawn: unknown }).spawn = (...a: Parameters<typeof Bun.spawn>) => {
    spawns++
    return spawn(...a)
  }
})
afterAll(() => {
  ;(Bun as unknown as { spawn: unknown }).spawn = spawn
  rmSync(d, { recursive: true, force: true })
})

/** Git processes one refresh starts. */
async function count(f: () => Promise<unknown>): Promise<number> {
  const before = spawns
  await f()
  return spawns - before
}

/** A file event reaches the watcher asynchronously (FSEvents / inotify / ReadDirectoryChangesW). */
const settle = () => Bun.sleep(300)

test("a scheduled refresh of an unchanged worktree runs no git; a change is picked up", async () => {
  await m.refresh("a")
  const first = m.byAgent.get("a")!.snapshot
  await settle()
  await m.refresh("a", { ifChanged: true }) // the first one's own events (if any) drain here
  expect(await count(() => m.refresh("a", { ifChanged: true }))).toBe(0)
  expect(m.byAgent.get("a")!.snapshot).toBe(first)

  writeFileSync(join(wt, "f3.ts"), "export const x = 33\n")
  await settle()
  expect(await count(() => m.refresh("a", { ifChanged: true }))).toBeGreaterThan(0)
  expect(m.byAgent.get("a")!.files.map((f) => f.path)).toEqual(["f3.ts"])
  await settle()
  expect(await count(() => m.refresh("a", { ifChanged: true }))).toBe(0)
})

test("forced refreshes (merge, diff, review) always look; so does one after the base moved", async () => {
  await settle()
  await m.refresh("a", { ifChanged: true })
  expect(await count(() => m.refresh("a"))).toBeGreaterThan(0)
  const ws = m.byAgent.get("a")!
  // the base moves (a merge or sync): the stats are measured against the new one
  ws.base = (await git(wt, ["commit-tree", (await git(wt, ["write-tree"])).stdout.trim(), "-p", ws.base!, "-m", "moved"])).stdout.trim()
  expect(await count(() => m.refresh("a", { ifChanged: true }))).toBeGreaterThan(0)
})

test("a refresh that failed isn't trusted: the next scheduled one looks again", async () => {
  await settle()
  await m.refresh("a", { ifChanged: true })
  const ws = m.byAgent.get("a")!
  const base = ws.base
  ws.base = "0".repeat(40) // diffStat against a missing commit fails
  await expect(m.refresh("a")).rejects.toThrow()
  ws.base = base
  expect(await count(() => m.refresh("a", { ifChanged: true }))).toBeGreaterThan(0)
})

test("a pair's conflict check runs again only when a file both agents changed changed", async () => {
  const wt2 = join(d, "wt2")
  const a = m.byAgent.get("a")!
  await git(proj, ["worktree", "add", "-q", "-b", "w2", wt2, a.base!])
  m.adopt("b", "w2", wt2, "w2", a.base!)
  writeFileSync(join(wt, "f5.ts"), "export const x = 'a'\n")
  writeFileSync(join(wt2, "f5.ts"), "export const x = 'b'\n")
  await m.refresh("a")
  await m.refresh("b")
  let found: Awaited<ReturnType<WorkspaceManager["conflictsFor"]>> = []
  expect(await count(async () => (found = await m.conflictsFor("a")))).toBeGreaterThan(0)
  expect(found).toEqual([{ with: "b", files: ["f5.ts"] }])
  const ov = await m.overlap("a", "b", ["f5.ts"])
  expect(ov.lines).toBeGreaterThan(0)

  // a's edit elsewhere: the pair's shared file is the same on both sides — no new prediction
  writeFileSync(join(wt, "f7.ts"), "export const x = 'elsewhere'\n")
  await m.refresh("a")
  expect(await count(async () => (found = await m.conflictsFor("a")))).toBe(0)
  expect(found).toEqual([{ with: "b", files: ["f5.ts"] }])
  expect(await count(() => m.overlap("a", "b", ["f5.ts"]))).toBe(0)

  // b changes the shared file (now the same as a's): predicted again, and no longer a conflict
  writeFileSync(join(wt2, "f5.ts"), "export const x = 'a'\n")
  await m.refresh("b")
  expect(await count(async () => (found = await m.conflictsFor("a")))).toBeGreaterThan(0)
  expect(found).toEqual([])
})

test("removing or discarding a workspace stops watching its folder", async () => {
  await m.refresh("a")
  await m.refresh("b")
  expect(m.watching.sort()).toEqual(["a", "b"])
  await m.discard("b")
  expect(m.watching).toEqual(["a"])
  await m.remove("a")
  expect(m.watching).toEqual([])
})
