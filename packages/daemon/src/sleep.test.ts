/**
 * Idle sleep (session closed, identity kept, resumed on the next message) and the low-memory
 * spawn guard, with the mock adapter.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mockAdapter } from "@batonsh/adapter-mock"
import { BatonConfig } from "@batonsh/kernel"
import type { AgentAdapter, SessionConfig } from "@batonsh/protocol"
import { lowMemory, Runtime, warmCap } from "./runtime.ts"

const GIB = 1024 ** 3
const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

function setup(over: Record<string, unknown> = {}, mem: { free?: number; total?: number } = {}) {
  const starts: SessionConfig[] = []
  const rec: AgentAdapter = {
    ...mockAdapter,
    id: "rec",
    async start(cfg, ctx) {
      starts.push(cfg)
      return mockAdapter.start(cfg, ctx)
    },
  }
  const config = BatonConfig.parse({
    bus: { heartbeat_s: 0 },
    workspace: { isolation: "shared" },
    agents: { rec: { adapter: "rec", options: { speed: 0 } } },
    ...over,
  })
  const rt = new Runtime({
    projectRoot: mkdtempSync(join(tmpdir(), "baton-sleep-")),
    config,
    freemem: () => mem.free ?? 8 * GIB,
    totalmem: () => mem.total ?? 16 * GIB,
  })
  rt.registry.register(rec)
  runtimes.push(rt)
  return { rt, starts }
}

const status = (rt: Runtime, id: string) => rt.state.agents.get(id)?.status

async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(5)
  }
}

describe("idle sleep", () => {
  test("an idle worker sleeps, keeps its identity, and wakes with its resume id on the next message", async () => {
    const { rt, starts } = setup()
    const w = await rt.spawn({ adapter: "rec", name: "w", approval: "yolo", options: { speed: 0 } })
    await until(() => status(rt, w.agentId) === "ready")
    const resumeId = rt.agents.get(w.agentId)?.session?.resumeId()
    expect(resumeId).toBeTruthy()
    // not idle long enough yet
    expect(await rt.sleepIdle(Date.now() + 10_000)).toEqual([])
    expect(await rt.sleepIdle(Date.now() + 121_000)).toEqual(["w"])
    expect(status(rt, w.agentId)).toBe("sleeping")
    expect(rt.agents.get(w.agentId)?.session).toBeUndefined()
    // still addressable by name; not exited
    expect(rt.findAgent("w")?.info.agentId).toBe(w.agentId)
    rt.send({ from: "user", to: "w", body: "next task" })
    await until(() => starts.length === 2 && status(rt, w.agentId) !== "sleeping" && status(rt, w.agentId) !== "starting")
    expect(starts[1]?.resumeId).toBe(resumeId as string)
    expect(starts[1]?.name).toBe("w")
    await until(() => rt.store.query({ runId: rt.runId }).some((e) => e.type === "turn.completed" && e.agentId === w.agentId))
    expect(rt.state.agents.get(w.agentId)?.status).not.toBe("exited")
  })

  test("promptAgent wakes a sleeping agent directly; one wake for concurrent callers", async () => {
    const { rt, starts } = setup()
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0 } })
    await until(() => status(rt, w.agentId) === "ready")
    expect(await rt.sleepAgent(w.agentId)).toBe(true)
    await Promise.all([rt.promptAgent(w.agentId, "a", { from: "user" }), rt.promptAgent(w.agentId, "b", { from: "user" })])
    expect(starts.length).toBe(2)
    expect(rt.agents.get(w.agentId)?.session).toBeDefined()
  })

  test("never sleeps the lead, a busy agent, one with pending approvals, or queued input; 0 = off", async () => {
    const { rt } = setup()
    const lead = await rt.spawn({ adapter: "rec", isOrchestrator: true, options: { speed: 0 } })
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0 } })
    await until(() => status(rt, w.agentId) === "ready" && status(rt, lead.agentId) === "ready")
    const later = Date.now() + 3_600_000
    // a pending approval
    rt.emit({ type: "permission.requested", data: { requestId: "p1", title: "Bash(rm)", kind: "execute", options: [] } }, w.agentId)
    expect(rt.state.approvals.size).toBe(1)
    expect(rt.canSleep(rt.agents.get(w.agentId)!)).toBe(false)
    rt.emit({ type: "permission.resolved", data: { requestId: "p1", optionId: null, kind: null, by: "user" } }, w.agentId)
    rt.emit({ type: "agent.status", data: { status: "ready" } }, w.agentId)
    // queued input
    const wr = rt.agents.get(w.agentId)!
    wr.inputs.push({ inputId: "in1", text: "x", mode: "queue", handed: true })
    expect(rt.canSleep(wr)).toBe(false)
    wr.inputs.length = 0
    // busy
    wr.busy = true
    expect(rt.canSleep(wr)).toBe(false)
    wr.busy = false
    // off
    rt.config = BatonConfig.parse({ ...rt.config, resources: { ...rt.config.resources, idle_sleep_s: 0 } })
    expect(await rt.sleepIdle(later)).toEqual([])
    rt.config = BatonConfig.parse({ ...rt.config, resources: { ...rt.config.resources, idle_sleep_s: 120 } })
    // the lead never sleeps
    expect(await rt.sleepIdle(later)).toEqual(["w"])
    expect(status(rt, lead.agentId)).toBe("ready")
  })

  test("the warm cap sleeps the longest-idle workers first", async () => {
    // 16 GiB at one per 8 → cap 2 (= min)
    const { rt } = setup({ resources: { idle_sleep_s: 3600, warm_per_gib: 8, warm_min: 2 } })
    const ids: string[] = []
    for (const n of ["a", "b", "c", "d"]) ids.push((await rt.spawn({ adapter: "rec", name: n, options: { speed: 0 } })).agentId)
    await until(() => ids.every((id) => status(rt, id) === "ready"))
    const base = Date.now()
    ids.forEach((id, i) => {
      rt.agents.get(id)!.idleSince = base - 600_000 + i * 1000 // a idle longest
    })
    expect(await rt.sleepIdle(base)).toEqual(["a", "b"])
    expect(status(rt, ids[2]!)).toBe("ready")
    expect(status(rt, ids[3]!)).toBe("ready")
  })

  test("killing a sleeping agent exits it cleanly", async () => {
    const { rt } = setup()
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0 } })
    await until(() => status(rt, w.agentId) === "ready")
    await rt.sleepAgent(w.agentId)
    await rt.kill(w.agentId)
    expect(status(rt, w.agentId)).toBe("exited")
    expect(rt.findAgent("w")).toBeUndefined()
  })
})

describe("low-memory spawn guard", () => {
  test("refuses a worker below the threshold with a hint; the lead and 0 = off still spawn", async () => {
    const mem = { free: 1 * GIB }
    const { rt } = setup({}, mem)
    await expect(rt.spawn({ adapter: "rec", name: "w", options: { speed: 0 } })).rejects.toThrow(/low memory: 1\.0 GB free.*kill idle ones/)
    expect(rt.findAgent("w")).toBeUndefined()
    await rt.spawn({ adapter: "rec", isOrchestrator: true, options: { speed: 0 } })
    mem.free = 4 * GIB
    await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0 } })
    mem.free = 0
    rt.config = BatonConfig.parse({ ...rt.config, resources: { ...rt.config.resources, min_free_gib: 0 } })
    await rt.spawn({ adapter: "rec", name: "w2", options: { speed: 0 } })
  })

  test("lowMemory / warmCap", () => {
    expect(lowMemory(2 * GIB, 1.5)).toBeUndefined()
    expect(lowMemory(0.5 * GIB, 0)).toBeUndefined()
    expect(lowMemory(0.5 * GIB, 1.5)).toContain("0.5 GB free")
    expect(warmCap(14 * GIB, 8, 2)).toBe(2)
    expect(warmCap(64 * GIB, 8, 2)).toBe(8)
    expect(warmCap(64 * GIB, 0, 2)).toBe(Number.POSITIVE_INFINITY)
  })
})
