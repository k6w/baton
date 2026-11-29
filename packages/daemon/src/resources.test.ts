import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProcRow } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { startDaemon } from "./daemon.ts"
import { type ResourceAgent, type ResourceDeps, ResourceMonitor } from "./resources.ts"

const MB = 1024 ** 2
const GIB = 1024 ** 3

const TABLE: ProcRow[] = [
  { pid: 1, ppid: 0, rss: 10 * MB, name: "init" },
  { pid: 100, ppid: 1, rss: 300 * MB, name: "claude" },
  { pid: 101, ppid: 100, rss: 80 * MB, name: "node" },
  { pid: 102, ppid: 100, rss: 20 * MB, name: "uv" },
  { pid: 103, ppid: 102, rss: 60 * MB, name: "python" },
  { pid: 200, ppid: 1, rss: 150 * MB, name: "codex" },
]

function monitor(over: Partial<ResourceDeps> = {}, agents?: ResourceAgent[]) {
  let now = 1_000_000
  const timers: { fn: () => void; stopped: boolean }[] = []
  const notes: string[] = []
  let reads = 0
  const list: ResourceAgent[] = agents ?? [
    { agentId: "a", name: "alpha", status: "busy", pids: [100] },
    { agentId: "b", name: "beta", status: "ready", pids: [200] },
    { agentId: "c", name: "gamma", status: "sleeping", pids: [] },
  ]
  const m = new ResourceMonitor({
    agents: () => list,
    readTable: async () => {
      reads++
      return TABLE
    },
    free: () => 6 * GIB,
    total: () => 14 * GIB,
    minFreeGib: () => 1.5,
    daemonRss: () => 50 * MB,
    note: (t) => notes.push(t),
    now: () => now,
    every: (fn) => {
      const t = { fn, stopped: false }
      timers.push(t)
      return () => {
        t.stopped = true
      }
    },
    ...over,
  })
  return {
    m,
    notes,
    timers,
    reads: () => reads,
    advance: (ms: number) => {
      now += ms
    },
  }
}

test("snapshot: per-agent tree totals, top processes, baton total", async () => {
  const { m } = monitor()
  const s = await m.snapshot()
  expect(s.agents.map((a) => [a.name, a.rss / MB, a.count])).toEqual([
    ["alpha", 460, 4],
    ["beta", 150, 1],
    ["gamma", 0, 0],
  ])
  const alpha = s.agents[0]
  expect(alpha?.top.map((p) => p.name)).toEqual(["claude", "node", "python", "uv"])
  expect(alpha?.top[0]?.root).toBe(true)
  expect(alpha?.top[1]?.root).toBeUndefined()
  expect(s.agents[2]?.noProcess).toBe(true)
  expect(s.baton).toBe((50 + 460 + 150) * MB)
  expect(s.free).toBe(6 * GIB)
  expect(s.minFreeGib).toBe(1.5)
})

test("throttling: one read per interval, sampler runs only while watched", async () => {
  const { m, reads, timers, advance } = monitor()
  await m.snapshot()
  await m.snapshot()
  expect(reads()).toBe(1)
  expect(m.watching).toBe(false)
  advance(10_000)
  await m.snapshot(true)
  expect(reads()).toBe(2)
  expect(m.watching).toBe(true)
  expect(timers).toHaveLength(1)
  // a second watcher shares the timer
  await m.snapshot(true)
  expect(timers).toHaveLength(1)
  advance(10_000)
  await m.tick()
  expect(reads()).toBe(3)
  // nobody asked for 30 s: the sampler stops without reading
  advance(25_000)
  await m.tick()
  expect(reads()).toBe(3)
  expect(m.watching).toBe(false)
  expect(timers[0]?.stopped).toBe(true)
})

test("concurrent samples share one table read", async () => {
  const { m, reads } = monitor()
  await Promise.all([m.sample(), m.sample(), m.snapshot()])
  expect(reads()).toBe(1)
})

test("history keeps one total per sample", async () => {
  const { m, advance } = monitor()
  await m.snapshot()
  advance(10_000)
  await m.snapshot()
  const s = await m.snapshot()
  expect(s.agents[0]?.history).toEqual([460 * MB, 460 * MB])
})

test("helper: only processes in the agent's tree, never its own CLI", async () => {
  const { m } = monitor()
  await m.snapshot()
  expect(await m.helper("a", 103)).toEqual({ name: "python" })
  await expect(m.helper("a", 100)).rejects.toThrow(/own CLI/)
  await expect(m.helper("a", 200)).rejects.toThrow(/no process 200/)
})

test("low memory: warns the lead below 1.5 × min_free_gib naming the biggest agents, once until it recovers", async () => {
  let free = 2 * GIB
  const { m, notes, advance } = monitor({ free: () => free })
  // 2 GB < 1.5 × 1.5 = 2.25 GB
  const text = await m.checkLow()
  expect(text).toContain("Low memory: 2.0 GB free of 14 GB")
  expect(text).toContain("alpha 460 MB (largest helper: node 80 MB)")
  expect(text).toContain("beta 150 MB")
  expect(notes).toHaveLength(1)
  advance(60_000)
  expect(await m.checkLow()).toBeUndefined()
  free = 4 * GIB
  expect(await m.checkLow()).toBeUndefined()
  free = 1 * GIB
  expect(await m.checkLow()).toContain("1.0 GB free")
  expect(notes).toHaveLength(2)
})

test("low memory: off when min_free_gib = 0", async () => {
  const { m, notes } = monitor({ free: () => 0, minFreeGib: () => 0 })
  expect(await m.checkLow()).toBeUndefined()
  expect(notes).toHaveLength(0)
})

test("control: resources.snapshot and agent.sleep put an idle worker to sleep (idle sleep path)", async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-mem-ctl-"))
  const d = await startDaemon({
    projectRoot: root,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  const c = await BatonClient.open(d.socketPath)
  try {
    const w = await d.runtime.spawn({ adapter: "mock", name: "w", approval: "yolo", options: { speed: 0 } })
    const end = Date.now() + 5000
    while (d.runtime.state.agents.get(w.agentId)?.status !== "ready" && Date.now() < end) await Bun.sleep(10)
    const snap = await c.call("resources.snapshot", { watch: false })
    expect(snap.agents.some((a) => a.name === "w")).toBe(true)
    expect(snap.total).toBeGreaterThan(0)
    expect(snap.daemon).toBeGreaterThan(0)
    const r = await c.call("agent.sleep", { agentId: w.agentId })
    expect(r).toEqual({ ok: true })
    expect(d.runtime.state.agents.get(w.agentId)?.status).toBe("sleeping")
    const lead = d.runtime.orchestrator()
    if (lead) {
      const r2 = await c.call("agent.sleep", { agentId: lead.info.agentId })
      expect(r2.ok).toBe(false)
      expect(r2.reason).toContain("lead")
    }
    const killed = await c.call("process.kill", { agentId: w.agentId, pid: 1 }).then(
      () => "ok",
      (e) => String(e),
    )
    expect(killed).toContain("no process 1")
  } finally {
    c.close()
    await d.stop()
  }
}, 60_000)
