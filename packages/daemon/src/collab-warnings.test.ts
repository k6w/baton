import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { git } from "./git.ts"

// real git worktrees: slow machines need more than the 5s default
setDefaultTimeout(60_000)

let d: Daemon
let client: BatonClient
let root: string

async function until(pred: () => boolean, ms = 15_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(15)
  }
}

const TEN = `${Array.from({ length: 10 }, (_, i) => `export const v${i + 1} = ${i + 1}`).join("\n")}\n`
const edit = (lines: Record<number, string>) =>
  `${TEN.trimEnd()
    .split("\n")
    .map((l, i) => lines[i + 1] ?? l)
    .join("\n")}\n`

/** An idle worker (its turn is over) with its worktree. */
async function idleWorker(name: string, extra: { taskId?: string } = {}) {
  const info = await client.spawn({ adapter: "mock", name, options: { speed: 0 }, ...extra })
  return { id: info.agentId, name, path: d.runtime.state.workspaces.get(info.agentId)!.path }
}
/** A worker kept busy by a very slow turn. */
async function busyWorker(name: string) {
  const info = await d.runtime.spawn({ adapter: "mock", name, prompt: "work on it", options: { speed: 500 } })
  await until(() => d.runtime.agents.get(info.agentId)?.busy === true)
  return { id: info.agentId, name, path: d.runtime.state.workspaces.get(info.agentId)!.path }
}
const put = (w: { path: string }, file: string, body: string) => {
  mkdirSync(dirname(join(w.path, file)), { recursive: true })
  writeFileSync(join(w.path, file), body)
}
const refresh = (w: { id: string }) => d.runtime.collab.refresh(w.id)
const exited = (id: string) => d.runtime.state.agents.get(id)?.status === "exited"
const leadId = () => d.runtime.orchestrator()!.info.agentId
const toLead = (text: string) => d.runtime.state.bus.filter((m) => m.from === "baton" && m.to === leadId() && m.body.includes(text))
const attentions = (id: string) => d.runtime.store.query({ runId: d.runtime.runId, types: ["agent.attention"] }).filter((e) => e.agentId === id)
const waitingOn = (id: string) => d.runtime.state.agents.get(id)?.waitingOn?.agentId

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  root = mkdtempSync(join(tmpdir(), "baton-warn-"))
  await git(root, ["init", "-q", "-b", "main"])
  mkdirSync(join(root, "packages", "kernel", "src"), { recursive: true })
  mkdirSync(join(root, "packages", "tui", "src"), { recursive: true })
  writeFileSync(join(root, "packages", "kernel", "package.json"), "{}\n")
  writeFileSync(join(root, "packages", "tui", "package.json"), "{}\n")
  writeFileSync(join(root, "packages", "kernel", "src", "project.ts"), TEN)
  writeFileSync(join(root, "packages", "kernel", "src", "other.ts"), TEN)
  writeFileSync(join(root, "packages", "tui", "src", "view.ts"), TEN)
  for (const f of ["m1", "m2", "m3", "m4", "m5", "m6", "c1", "c2", "c3", "c4", "c5"]) writeFileSync(join(root, `${f}.ts`), TEN)
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { review: "off" } },
  })
  client = await BatonClient.open(d.socketPath)
  await d.runtime.ensureOrchestrator()
})

afterAll(async () => {
  client?.close()
  await d?.stop()
})

describe("kill after merge", () => {
  test("a merged worker is stopped, its worktree cleaned, the lead stays", async () => {
    const w = await idleWorker("k1")
    put(w, "m1.ts", edit({ 1: "export const v1 = 'k1'" }))
    const r = await d.runtime.collab.merge(w.id)
    expect(r.status).toBe("merged")
    await until(() => exited(w.id) && !existsSync(w.path))
    expect(readFileSync(join(root, "m1.ts"), "utf8")).toContain("'k1'")
    expect(d.runtime.orchestrator()?.closing).toBe(false)
  })

  test("/merge <agent> and the MCP merge path both end the worker", async () => {
    const w = await idleWorker("k2")
    put(w, "m2.ts", edit({ 2: "export const v2 = 'k2'" }))
    const r = await client.submit("/merge k2")
    expect(r.output).toContain("merged")
    await until(() => exited(w.id))
  })

  test("workspace.kill_merged = false keeps the merged worker", async () => {
    const cfg = d.runtime.config.workspace
    cfg.kill_merged = false
    try {
      const w = await idleWorker("k3")
      put(w, "m3.ts", edit({ 3: "export const v3 = 'k3'" }))
      expect((await d.runtime.collab.merge(w.id)).status).toBe("merged")
      await Bun.sleep(300)
      expect(exited(w.id)).toBe(false)
      expect(d.runtime.agents.get(w.id)?.closing).toBe(false)
      await d.runtime.kill(w.id)
    } finally {
      cfg.kill_merged = true
    }
  })

  test("nothing to merge: the worker is not stopped", async () => {
    const w = await idleWorker("k4")
    expect((await d.runtime.collab.merge(w.id)).status).toBe("empty")
    await Bun.sleep(300)
    expect(exited(w.id)).toBe(false)
    await d.runtime.kill(w.id)
  })

  test("a worker mid-turn on new work is not stopped", async () => {
    const w = await busyWorker("k5")
    put(w, "m4.ts", edit({ 4: "export const v4 = 'k5'" }))
    expect((await d.runtime.collab.merge(w.id)).status).toBe("merged")
    await Bun.sleep(300)
    expect(exited(w.id)).toBe(false)
    expect(existsSync(w.path)).toBe(true)
    await d.runtime.kill(w.id)
  })

  test("a merge that conflicts is not a merge: the worker lives, work and worktree stay", async () => {
    const a = await idleWorker("k6")
    const b = await idleWorker("k7")
    put(a, "m5.ts", edit({ 5: "export const v5 = 'k6'" }))
    put(b, "m5.ts", edit({ 5: "export const v5 = 'k7'" }))
    expect((await d.runtime.collab.merge(a.id)).status).toBe("merged")
    const r = await d.runtime.collab.merge(b.id)
    expect(r.status).toBe("conflict")
    await Bun.sleep(300)
    expect(exited(b.id)).toBe(false)
    expect(existsSync(b.path)).toBe(true)
    await d.runtime.kill(b.id)
  })

  test("/undo still works after the worker is gone, by name or not", async () => {
    const w = await idleWorker("k8")
    put(w, "m6.ts", edit({ 6: "export const v6 = 'k8'" }))
    expect((await d.runtime.collab.merge(w.id)).status).toBe("merged")
    await until(() => exited(w.id))
    expect(readFileSync(join(root, "m6.ts"), "utf8")).toContain("'k8'")
    const r = await client.submit("/undo k8")
    expect(r.output).toContain("undid k8")
    expect(readFileSync(join(root, "m6.ts"), "utf8")).toBe(TEN)
    // the merge was recorded as undone for that agent
    expect(
      d.runtime.store
        .query({ runId: d.runtime.runId, types: ["workspace.merge"] })
        .some((e) => e.agentId === w.id && e.type === "workspace.merge" && e.data.status === "undone"),
    ).toBe(true)
  })

  test("merged workers are stopped even when cleanup = never keeps the worktree, without a warning", async () => {
    const cfg = d.runtime.config.workspace
    const wm = d.runtime.collab.workspaces as unknown as { cfg: { cleanup: string } }
    cfg.cleanup = "never"
    wm.cfg.cleanup = "never"
    try {
      const w = await idleWorker("k9")
      put(w, "c5.ts", edit({ 1: "export const v1 = 'k9'" }))
      expect((await d.runtime.collab.merge(w.id)).status).toBe("merged")
      await until(() => exited(w.id))
      expect(existsSync(w.path)).toBe(true) // the user asked to keep worktrees
      expect(d.runtime.state.bus.some((m) => m.body.includes("cleanup = never"))).toBe(false)
      const warns = d.runtime.store
        .query({ runId: d.runtime.runId, types: ["orch.note"] })
        .filter((e) => e.agentId === w.id && e.type === "orch.note" && e.data.level === "warn")
      expect(warns).toHaveLength(0)
    } finally {
      cfg.cleanup = "merged"
      wm.cfg.cleanup = "merged"
    }
  })
})

describe("scope warnings", () => {
  const task = (taskId: string, files: string[], description = "") =>
    d.runtime.emit({ type: "task.created", data: { taskId, title: taskId, description, deps: [], files } })

  test("tests, new files beside the claim and lockfiles are not flagged; an existing file outside is", async () => {
    task("proj", ["packages/kernel/src/project.ts"])
    const w = await idleWorker("s1", { taskId: "proj" })
    put(w, "packages/kernel/src/project.ts", edit({ 1: "export const v1 = 's1'" }))
    put(w, "packages/kernel/src/project.test.ts", "export {}\n")
    put(w, "packages/kernel/bench/stream.bench.ts", "export {}\n")
    put(w, "packages/kernel/src/brandnew.ts", "export {}\n")
    put(w, "bun.lock", "{}\n")
    await refresh(w)
    await Bun.sleep(100)
    expect(attentions(w.id)).toHaveLength(0)
    expect(toLead("outside its task scope")).toHaveLength(0)
    put(w, "packages/kernel/src/other.ts", edit({ 1: "export const v1 = 'stray'" }))
    await refresh(w)
    expect(attentions(w.id)).toHaveLength(1)
    const msg = toLead("s1 changed files outside")
    expect(msg).toHaveLength(1)
    expect(msg[0]!.body).toContain("packages/kernel/src/other.ts")
    expect(msg[0]!.body).not.toContain("project.test.ts")
    await d.runtime.kill(w.id)
  })

  test("a file the task brief names is expected", async () => {
    task("named", ["packages/tui/src/**"], "Also add the key to packages/kernel/src/other.ts")
    const w = await idleWorker("s2", { taskId: "named" })
    put(w, "packages/kernel/src/other.ts", edit({ 2: "export const v2 = 's2'" }))
    await refresh(w)
    await Bun.sleep(100)
    expect(attentions(w.id)).toHaveLength(0)
    await d.runtime.kill(w.id)
  })

  test("while the agent works the stray files are collected: ONE message at turn end listing all of them", async () => {
    task("batch", ["packages/tui/src/**"])
    const info = await d.runtime.spawn({ adapter: "mock", name: "s3", prompt: "work on it", taskId: "batch", options: { speed: 500 } })
    await until(() => d.runtime.agents.get(info.agentId)?.busy === true)
    const w = { id: info.agentId, path: d.runtime.state.workspaces.get(info.agentId)!.path }
    put(w, "packages/kernel/src/other.ts", edit({ 3: "export const v3 = 's3'" }))
    await refresh(w)
    put(w, "packages/kernel/src/project.ts", edit({ 3: "export const v3 = 's3'" }))
    await refresh(w)
    await Bun.sleep(100)
    expect(toLead("s3 changed files outside")).toHaveLength(0)
    expect(attentions(w.id)).toHaveLength(0)
    await d.runtime.interrupt(w.id) // the turn ends
    await until(() => toLead("s3 changed files outside").length > 0)
    await Bun.sleep(300)
    const msgs = toLead("s3 changed files outside")
    expect(msgs).toHaveLength(1)
    expect(msgs[0]!.body).toContain("packages/kernel/src/other.ts")
    expect(msgs[0]!.body).toContain("packages/kernel/src/project.ts")
    expect(attentions(w.id)).toHaveLength(1)
    await d.runtime.kill(w.id)
  })

  test("the same file is never announced twice", async () => {
    task("once", ["packages/tui/src/**"])
    const w = await idleWorker("s4", { taskId: "once" })
    put(w, "packages/kernel/src/other.ts", edit({ 4: "export const v4 = 's4'" }))
    await refresh(w)
    put(w, "packages/kernel/src/other.ts", edit({ 4: "export const v4 = 's4b'" }))
    await refresh(w)
    put(w, "packages/kernel/src/project.ts", edit({ 4: "export const v4 = 's4'" }))
    await refresh(w)
    const msgs = toLead("s4 changed files outside")
    expect(msgs).toHaveLength(2)
    expect(msgs[1]!.body).not.toContain("other.ts")
    await d.runtime.kill(w.id)
  })
})

describe("conflict warnings", () => {
  test("one 'Conflict ahead' per pair, even as more files collide; again only after it was resolved", async () => {
    const a = await idleWorker("x1")
    const b = await idleWorker("x2")
    put(a, "c1.ts", edit({ 1: "export const v1 = 'x1'" }))
    put(b, "c1.ts", edit({ 1: "export const v1 = 'x2'" }))
    await refresh(a)
    await refresh(b)
    await until(() => toLead("Conflict ahead").length > 0)
    expect(toLead("Conflict ahead")).toHaveLength(1)
    // a second file collides: same pair, nothing new to say
    put(a, "c2.ts", edit({ 1: "export const v1 = 'x1'" }))
    put(b, "c2.ts", edit({ 1: "export const v1 = 'x2'" }))
    await refresh(a)
    await refresh(b)
    await Bun.sleep(200)
    expect(toLead("Conflict ahead")).toHaveLength(1)
    // resolved (both backed out), then it happens again
    put(a, "c1.ts", TEN)
    put(a, "c2.ts", TEN)
    await refresh(a)
    await refresh(b)
    put(a, "c1.ts", edit({ 1: "export const v1 = 'x1'" }))
    await refresh(a)
    put(b, "c2.ts", TEN)
    await refresh(b)
    await refresh(a)
    await until(() => toLead("Conflict ahead").length === 2)
    await d.runtime.kill(a.id)
    await d.runtime.kill(b.id)
  })

  test("both made the same change: no conflict", async () => {
    const a = await idleWorker("x3")
    const b = await idleWorker("x4")
    put(a, "c3.ts", edit({ 2: "export const v2 = 'same'" }))
    put(b, "c3.ts", edit({ 2: "export const v2 = 'same'" }))
    await refresh(a)
    await refresh(b)
    await Bun.sleep(300)
    expect(d.runtime.state.bus.some((m) => m.body.includes("x3") && m.body.includes("x4") && m.body.includes("Conflict ahead"))).toBe(false)
    expect(d.runtime.state.workspaces.get(b.id)!.conflicts).toHaveLength(0)
    await d.runtime.kill(a.id)
    await d.runtime.kill(b.id)
  })

  test("neighbouring lines (git conflicts, no line in common): predicted in state, the lead is not alarmed", async () => {
    const a = await idleWorker("x5")
    const b = await idleWorker("x6")
    put(a, "c4.ts", edit({ 4: "export const v4 = 'x5'" }))
    put(b, "c4.ts", edit({ 5: "export const v5 = 'x6'" }))
    await refresh(a)
    await refresh(b)
    await until(() => (d.runtime.state.workspaces.get(b.id)?.conflicts.length ?? 0) > 0)
    await Bun.sleep(200)
    expect(d.runtime.state.bus.some((m) => m.body.includes("x5") && m.body.includes("x6") && m.body.includes("Conflict ahead"))).toBe(false)
    await d.runtime.kill(a.id)
    await d.runtime.kill(b.id)
  })

  test("a paused worker is released when the winner is merged (and stopped) or killed", async () => {
    // merged
    const a = await busyWorker("y1")
    const b = await busyWorker("y2")
    put(a, "m1.ts", edit({ 8: "export const v8 = 'y1'" }))
    await refresh(a)
    await Bun.sleep(5)
    put(b, "m1.ts", edit({ 8: "export const v8 = 'y2'" }))
    await refresh(b)
    await until(() => waitingOn(b.id) === a.id)
    expect((await d.runtime.collab.merge(a.id)).status).toBe("merged")
    await until(() => waitingOn(b.id) === undefined)
    expect(d.runtime.collab.pausedOn(b.id)).toBeUndefined()
    await d.runtime.kill(a.id)
    await d.runtime.kill(b.id)
    // killed
    const c = await busyWorker("y3")
    const e = await busyWorker("y4")
    put(c, "m2.ts", edit({ 7: "export const v7 = 'y3'" }))
    await refresh(c)
    await Bun.sleep(5)
    put(e, "m2.ts", edit({ 7: "export const v7 = 'y4'" }))
    await refresh(e)
    await until(() => waitingOn(e.id) === c.id)
    await d.runtime.kill(c.id)
    await until(() => waitingOn(e.id) === undefined)
    expect(d.runtime.collab.pausedOn(e.id)).toBeUndefined()
    await d.runtime.kill(e.id)
  })
})
