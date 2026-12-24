/** After a merge nothing of the worker or its reviewer stays behind (and nothing unmerged goes). */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import { gcWorktrees, retireWorktree, reviveWorktree } from "./gc.ts"
import { branchExists, git } from "./git.ts"
import type { Runtime } from "./runtime.ts"
import { endTurn, type Harness, harness, leadSaw } from "./testing.ts"
import { WorkspaceManager } from "./workspace.ts"

setDefaultTimeout(60_000)

const runtimes: Runtime[] = []
const dirs: string[] = []
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 3 })
    } catch {}
  }
})

async function until(pred: () => boolean | Promise<boolean>, ms = 20_000) {
  const end = Date.now() + ms
  while (!(await pred())) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(25)
  }
}

async function initRepo(root: string) {
  await git(root, ["init", "-q", "-b", "main"])
  writeFileSync(join(root, "a.ts"), "export const a = 1\n")
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
}

async function setup(workspace: Record<string, unknown> = {}) {
  process.env.BATON_STATE_DIR = tmp("baton-state-")
  const h = harness({ workspace: { isolation: "worktree", dir: tmp("baton-mc-wt-"), review: "off", ...workspace } })
  runtimes.push(h.rt)
  await initRepo(h.root)
  const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
  return { h, lead: lead.agentId }
}

/** A worker the lead dispatched: busy, owing its result. */
async function worker(h: Harness, lead: string, name: string, extra: Record<string, unknown> = {}) {
  const info = await h.rt.spawn({ adapter: "fake", name, parentId: lead, prompt: "build it", ...extra })
  const ws = h.rt.collab.workspaces.byAgent.get(info.agentId)!
  return { id: info.agentId, name, path: ws.path, branch: ws.branch as string }
}
type W = Awaited<ReturnType<typeof worker>>

const put = (w: W, file = `${w.name}.ts`) => writeFileSync(join(w.path, file), `export const ${w.name} = 1\n`)
const merge = async (h: Harness, w: W) => expect((await h.rt.collab.merge(w.id)).status).toBe("merged")
const exited = (h: Harness, id: string) => h.rt.state.agents.get(id)?.status === "exited"
const gone = (h: Harness, w: W) => until(async () => exited(h, w.id) && !existsSync(w.path) && !(await branchExists(h.root, w.branch)))
const settle = () => Bun.sleep(900)

async function review(h: Harness, w: W, reviewer = "fake2") {
  const r = await h.rt.collab.requestReview(w.id, { reviewer })
  return h.rt.findAgent(r.reviewer)!.info
}
/** The reviewer approves and ends its turn. */
function approve(h: Harness, rev: { agentId: string; name: string }) {
  h.rt.collab.submitReview(rev.agentId, "approve", "fine")
  endTurn(h.fake(rev.name), "Approved.")
}

describe("a merged worker", () => {
  test("busy and owing its result at the merge: removed once idle, the result still reaches the lead", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    await merge(h, w)
    await settle()
    expect(exited(h, w.id)).toBe(false)
    endTurn(h.fake("w1"), "Finished the parser.")
    await gone(h, w)
    expect(leadSaw(h.rt, h.sessions)).toContain("Finished the parser.")
    // gone from the live lists, still in history
    expect(h.rt.state.workers().map((a) => a.agentId)).not.toContain(w.id)
    expect(h.rt.state.agents.has(w.id)).toBe(true)
  })

  test("with a Baton note still queued: removed after it was delivered", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    h.rt.send({ from: "baton", to: w.id, body: "a note", kind: "system" })
    await merge(h, w)
    endTurn(h.fake("w1"))
    await until(() => h.fake("w1").prompts.length === 2)
    await settle()
    expect(exited(h, w.id)).toBe(false)
    endTurn(h.fake("w1"))
    await gone(h, w)
  })

  test("the user talks to it: stays", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    await h.rt.userInput(w.id, "one more thing", { mode: "queue" })
    await merge(h, w)
    endTurn(h.fake("w1"))
    await until(() => h.fake("w1").prompts.length === 2)
    endTurn(h.fake("w1"))
    await settle()
    expect(exited(h, w.id)).toBe(false)
    expect(existsSync(w.path)).toBe(true)
  })

  test("the lead gives it new work after the merge: stays", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    await merge(h, w)
    h.rt.send({ from: lead, to: w.id, body: "now also write the docs for it", kind: "request" })
    endTurn(h.fake("w1"))
    await until(() => h.fake("w1").prompts.length === 2)
    endTurn(h.fake("w1"))
    await settle()
    expect(exited(h, w.id)).toBe(false)
  })

  test("changes made after the merge are never removed", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    await merge(h, w)
    put(w, "later.ts")
    endTurn(h.fake("w1"))
    await settle()
    expect(exited(h, w.id)).toBe(false)
    expect(existsSync(join(w.path, "later.ts"))).toBe(true)
  })

  test("a program still holds its folder: the folder and branch go once it lets go", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    endTurn(h.fake("w1"))
    const holder = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 3500)"], { cwd: w.path })
    await Bun.sleep(300)
    await merge(h, w)
    await gone(h, w)
    await holder.exited
  })
})

describe("its reviewer", () => {
  test("goes with the merge", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    endTurn(h.fake("w1"))
    const rev = await review(h, w)
    approve(h, rev)
    await settle()
    expect(exited(h, rev.agentId)).toBe(false)
    await merge(h, w)
    await gone(h, w)
    await until(() => exited(h, rev.agentId))
  })

  test("still busy at the merge: goes when it is done, the worker's folder with it", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    endTurn(h.fake("w1"))
    const rev = await review(h, w)
    await merge(h, w)
    await settle()
    expect(exited(h, rev.agentId)).toBe(false)
    approve(h, rev)
    await until(() => exited(h, rev.agentId))
    await gone(h, w)
  })

  test("reviewed two workers: stays until both are merged or gone", async () => {
    const { h, lead } = await setup()
    const a = await worker(h, lead, "w1")
    const b = await worker(h, lead, "w2")
    put(a)
    put(b)
    endTurn(h.fake("w1"))
    endTurn(h.fake("w2"))
    const rev = await review(h, a)
    approve(h, rev)
    expect((await review(h, b, rev.name)).agentId).toBe(rev.agentId)
    approve(h, rev)
    await merge(h, a)
    await settle()
    expect(exited(h, rev.agentId)).toBe(false)
    // the second one is discarded, not merged: its work stays on its branch
    await h.rt.kill(b.id)
    await until(() => exited(h, rev.agentId))
    expect(await branchExists(h.root, b.branch)).toBe(true)
  })

  test("given other work: stays", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    endTurn(h.fake("w1"))
    const rev = await review(h, w)
    approve(h, rev)
    h.rt.send({ from: lead, to: rev.agentId, body: "now look into the flaky test", kind: "request" })
    await until(() => h.fake(rev.name).prompts.length === 2)
    endTurn(h.fake(rev.name), "Found it.")
    await merge(h, w)
    await gone(h, w)
    await settle()
    expect(exited(h, rev.agentId)).toBe(false)
  })

  test("a review loop's reviewer that was given other work outlives the loop", async () => {
    const { h, lead } = await setup({ reviewer: "fake2" })
    const w = await worker(h, lead, "w1", { review: true })
    put(w)
    endTurn(h.fake("w1"))
    await until(() => !!h.rt.reviewLoops.get(w.id)?.reviewer)
    const rev = h.rt.agents.get(h.rt.reviewLoops.get(w.id)!.reviewer!)!.info
    h.rt.send({ from: lead, to: rev.agentId, body: "after this, look into the flaky test", kind: "request" })
    approve(h, rev)
    await settle()
    expect(exited(h, rev.agentId)).toBe(false)
  })

  test("the author's chat with it about the review is not other work", async () => {
    const { h, lead } = await setup()
    const w = await worker(h, lead, "w1")
    put(w)
    endTurn(h.fake("w1"))
    const rev = await review(h, w)
    approve(h, rev)
    h.rt.send({ from: w.id, to: rev.agentId, body: "the edge case you asked about is handled in the parser", kind: "chat" })
    await until(() => h.fake(rev.name).prompts.length === 2)
    endTurn(h.fake(rev.name), "Good.")
    await merge(h, w)
    await gone(h, w)
    await until(() => exited(h, rev.agentId))
  })

  for (const note of [false, true])
    test(`a review loop's reviewer is stopped when the loop ends${note ? ", a queued Baton note or not" : ""}`, async () => {
      const { h, lead } = await setup({ reviewer: "fake2" })
      const w = await worker(h, lead, "w1", { review: true })
      put(w)
      endTurn(h.fake("w1"))
      await until(() => !!h.rt.reviewLoops.get(w.id)?.reviewer)
      const rev = h.rt.agents.get(h.rt.reviewLoops.get(w.id)!.reviewer!)!.info
      if (note) h.rt.send({ from: "baton", to: rev.agentId, body: "a note", kind: "system" })
      h.rt.collab.submitReview(rev.agentId, "approve", "fine")
      await until(() => exited(h, rev.agentId))
    })

  test("workspace.kill_merged = false keeps the worker and the reviewer", async () => {
    const { h, lead } = await setup({ kill_merged: false })
    const w = await worker(h, lead, "w1")
    put(w)
    endTurn(h.fake("w1"))
    const rev = await review(h, w)
    approve(h, rev)
    await merge(h, w)
    await settle()
    expect(exited(h, w.id)).toBe(false)
    expect(exited(h, rev.agentId)).toBe(false)
    expect(existsSync(w.path)).toBe(true)
  })
})

describe("leftovers of an earlier run", () => {
  async function old() {
    process.env.BATON_STATE_DIR = tmp("baton-state-")
    const root = tmp("baton-mc-")
    const wtDir = tmp("baton-mc-wt-")
    await initRepo(root)
    const cfg = BatonConfig.parse({ workspace: { dir: wtDir } }).workspace
    return { root, wtDir, wm: new WorkspaceManager(root, cfg, "run_old111") }
  }

  test("a merged worktree and its branch go in one sweep", async () => {
    const { root, wtDir, wm } = await old()
    const ws = await wm.create("a1", "merged", "worktree")
    writeFileSync(join(ws.path, "b.ts"), "export const b = 2\n")
    expect((await wm.merge("a1")).status).toBe("merged")
    await gcWorktrees(root, { worktreeDir: wtDir })
    expect(existsSync(ws.path)).toBe(false)
    expect(await branchExists(root, ws.branch as string)).toBe(false)
  })

  test("a half-finished deletion is finished without recording the missing files as work", async () => {
    const { root, wm } = await old()
    const ws = await wm.create("a1", "half", "worktree")
    // committed by the agent: nothing is uncommitted when the folder is deleted
    writeFileSync(join(ws.path, "b.ts"), "export const b = 2\n")
    await git(ws.path, ["add", "-A"])
    await git(ws.path, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "work"])
    const holder = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 4000)"], { cwd: ws.path })
    await Bun.sleep(300)
    const first = await retireWorktree(root, ws.path, { name: "half" })
    await holder.exited
    // elsewhere than Windows the folder is deleted at the first go
    if (!first.removed) expect((await retireWorktree(root, ws.path, { name: "half" })).removed).toBe(true)
    expect((await git(root, ["show", `${ws.branch}:a.ts`])).stdout).toBe("export const a = 1\n")
    expect((await git(root, ["show", `${ws.branch}:b.ts`])).stdout).toBe("export const b = 2\n")
  })

  test("files written after a half-finished deletion are saved before the folder goes", async () => {
    const { root, wm } = await old()
    const ws = await wm.create("a1", "late", "worktree")
    mkdirSync(join(ws.path, "sub"))
    writeFileSync(join(ws.path, "sub", "b.ts"), "export const b = 2\n")
    await git(ws.path, ["add", "-A"])
    await git(ws.path, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "work"])
    // a program sits in a subfolder: the deletion stops half-way, the worktree stays one
    const holder = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 4000)"], { cwd: join(ws.path, "sub") })
    await Bun.sleep(300)
    const first = await retireWorktree(root, ws.path, { name: "late" })
    // elsewhere than Windows nothing holds it: there is no second try to test
    if (first.removed) return void holder.kill()
    writeFileSync(join(ws.path, "late.ts"), "export const late = 1\n")
    writeFileSync(join(ws.path, "a.ts"), "export const a = 'late'\n")
    await holder.exited
    expect((await retireWorktree(root, ws.path, { name: "late" })).removed).toBe(true)
    const show = async (f: string) => (await git(root, ["show", `${ws.branch}:${f}`])).stdout
    expect(await show("late.ts")).toBe("export const late = 1\n")
    expect(await show("a.ts")).toBe("export const a = 'late'\n")
    // what the first try deleted is still there
    expect(await show("sub/b.ts")).toBe("export const b = 2\n")

    // resumed, the agent deletes a file: the next retire must record that
    await reviveWorktree(root, ws.path, ws.branch as string, { link: [], clone: [], copy: [] })
    rmSync(join(ws.path, "sub", "b.ts"))
    expect((await retireWorktree(root, ws.path, { name: "late" })).removed).toBe(true)
    expect((await git(root, ["ls-tree", "-r", "--name-only", ws.branch as string])).stdout.split("\n")).not.toContain("sub/b.ts")
    expect(await show("late.ts")).toBe("export const late = 1\n")
  })
})
