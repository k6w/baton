/** Take the wheel (hold / hand back) and fork from a past event, with the mock adapter. */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mockAdapter } from "@batonsh/adapter-mock"
import { BatonConfig } from "@batonsh/kernel"
import type { AdapterCapabilities, AgentAdapter, SessionConfig } from "@batonsh/protocol"
import { Runtime } from "./runtime.ts"
import { detachHolds, forkOption, forkPlans, forkRun, handBack, noticeStaleHolds, STALE_HOLD_MS, takeOver } from "./takeover.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

function setup(opts: { startDelay?: () => number } = {}) {
  const starts: SessionConfig[] = []
  const wrap = (id: string, fork: boolean): AgentAdapter => ({
    ...mockAdapter,
    id,
    capabilities: (): AdapterCapabilities => ({ ...mockAdapter.capabilities(), fork }),
    async start(cfg, ctx) {
      starts.push(cfg)
      const delay = opts.startDelay?.() ?? 0
      if (delay) await Bun.sleep(delay)
      return mockAdapter.start(cfg, ctx)
    },
  })
  const config = BatonConfig.parse({
    bus: { heartbeat_s: 0 },
    workspace: { isolation: "shared" },
    agents: { rec: { adapter: "rec", options: { speed: 0 } }, frk: { adapter: "frk", options: { speed: 0 } } },
  })
  const rt = new Runtime({ projectRoot: mkdtempSync(join(tmpdir(), "baton-takeover-")), config, freemem: () => 8 * 1024 ** 3, totalmem: () => 16 * 1024 ** 3 })
  rt.registry.register(wrap("rec", false))
  rt.registry.register(wrap("frk", true))
  runtimes.push(rt)
  return { rt, starts }
}

const status = (rt: Runtime, id: string) => rt.state.agents.get(id)?.status

async function until(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(5)
  }
}

describe("take the wheel", () => {
  test("parks the worker, holds its messages, and hands back to the same session", async () => {
    const { rt, starts } = setup()
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0 } })
    await until(() => status(rt, w.agentId) === "ready")
    const resumeId = rt.agents.get(w.agentId)?.session?.resumeId()
    const info = await takeOver(rt, w.agentId, { by: "ana" })
    expect(info).toMatchObject({ name: "w", adapter: "rec", sessionId: resumeId as string })
    expect(status(rt, w.agentId)).toBe("sleeping")
    expect(rt.state.agents.get(w.agentId)?.statusDetail).toContain("taken over by ana")
    // a message waits instead of waking it
    rt.send({ from: "user", to: "w", body: "while you were held" })
    await Bun.sleep(50)
    expect(starts.length).toBe(1)
    await expect(rt.promptAgent(w.agentId, "direct", { from: "user" })).rejects.toThrow(/taken over/)
    // taking over again is idempotent
    expect((await takeOver(rt, w.agentId)).sessionId).toBe(resumeId as string)
    expect(handBack(rt, w.agentId)).toEqual({ ok: true })
    await until(() => starts.length === 2)
    expect(starts[1]?.resumeId).toBe(resumeId as string)
    await until(() => rt.store.query({ runId: rt.runId }).some((e) => e.type === "bus.delivered" && e.data.to === w.agentId))
    expect(handBack(rt, w.agentId)).toEqual({ ok: false })
  })

  test("a message waking a sleeping worker isn't lost when it's taken over mid-wake", async () => {
    let delay = 0
    const { rt, starts } = setup({ startDelay: () => delay })
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0 } })
    await until(() => status(rt, w.agentId) === "ready")
    expect(await rt.sleepAgent(w.agentId, Date.now())).toBe(true)
    delay = 300
    rt.send({ from: "user", to: "w", body: "wake up for this" })
    await until(() => !!rt.agents.get(w.agentId)?.waking)
    await takeOver(rt, w.agentId)
    await Bun.sleep(100)
    const a = rt.agents.get(w.agentId)!
    // not sent into the session that take-over closed: it waits in the inbox
    expect(a.inbox.map((m) => m.body)).toEqual(["wake up for this"])
    expect(rt.store.query({ runId: rt.runId }).some((e) => e.type === "bus.delivered" && e.data.to === w.agentId)).toBe(false)
    delay = 0
    handBack(rt, w.agentId)
    await until(() => rt.store.query({ runId: rt.runId }).some((e) => e.type === "bus.delivered" && e.data.to === w.agentId))
    expect(starts.length).toBe(3)
  })

  test("a hold whose take-over window went away gets one notice after a while", async () => {
    const { rt } = setup()
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0 } })
    await until(() => status(rt, w.agentId) === "ready")
    await takeOver(rt, w.agentId, { conn: "c1" })
    const later = Date.now() + STALE_HOLD_MS + 1000
    // the window is still open: no notice
    expect(noticeStaleHolds(rt, later)).toEqual([])
    detachHolds(rt, "c1")
    expect(noticeStaleHolds(rt, Date.now())).toEqual([])
    expect(noticeStaleHolds(rt, later)).toEqual(["w"])
    expect(noticeStaleHolds(rt, later)).toEqual([])
    const note = rt.store.query({ runId: rt.runId }).find((e) => e.type === "orch.note" && String(e.data.text).includes("/handback w"))
    expect(note).toBeDefined()
  })

  test("interrupts a busy turn first; refuses the lead", async () => {
    const { rt } = setup()
    const lead = await rt.spawn({ adapter: "rec", isOrchestrator: true, options: { speed: 0 } })
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 1 } })
    await until(() => status(rt, w.agentId) === "ready")
    void rt.promptAgent(w.agentId, "a long task", { from: "user" })
    await until(() => rt.agents.get(w.agentId)?.busy === true)
    const info = await takeOver(rt, w.agentId)
    expect(info.name).toBe("w")
    expect(rt.agents.get(w.agentId)?.busy).toBe(false)
    await expect(takeOver(rt, lead.agentId)).rejects.toThrow(/lead/)
  })
})

describe("fork from a point", () => {
  test("plans: native fork where the adapter can, summary otherwise; later events ignored", async () => {
    const { rt } = setup()
    const a = await rt.spawn({ adapter: "frk", name: "fa", options: { speed: 0 } })
    const b = await rt.spawn({ adapter: "rec", name: "rb", approval: "yolo", options: { speed: 0 } })
    await until(() => status(rt, a.agentId) === "ready" && status(rt, b.agentId) === "ready")
    await rt.promptAgent(b.agentId, "write the parser", { from: "user" })
    await until(() => rt.store.query({ runId: rt.runId }).some((e) => e.type === "turn.completed" && e.agentId === b.agentId))
    await until(() => !!rt.state.agents.get(a.agentId)?.sessionId)
    const seq = rt.state.lastSeq
    const events = rt.store.query({ runId: rt.runId })
    const plans = forkPlans(events, seq, (ad) => ad === "frk")
    const fa = plans.find((p) => p.from === a.agentId)!
    const rb = plans.find((p) => p.from === b.agentId)!
    expect(fa).toMatchObject({ name: "fa-fork", mode: "native", options: { fork: true } })
    expect(fa.resumeId).toBe(rt.state.agents.get(a.agentId)?.sessionId as string)
    expect(rb.mode).toBe("summary")
    expect(rb.prompt).toContain("write the parser")
    // before rb's task: the summary doesn't know it
    const first = events.find((e) => e.type === "user.input" || e.type === "turn.started")
    const early = forkPlans(events, (first?.seq ?? 2) - 1, () => false, { only: ["rb"] })
    expect(early[0]?.prompt).not.toContain("write the parser")
    expect(forkOption("claude")).toEqual({ forkSession: true })
  })

  test("run.fork spawns the forks; the fork option is not kept for later wakes", async () => {
    const { rt, starts } = setup()
    const a = await rt.spawn({ adapter: "frk", name: "fa", options: { speed: 0 } })
    await until(() => status(rt, a.agentId) === "ready" && !!rt.state.agents.get(a.agentId)?.sessionId)
    const r = await forkRun(rt, { seq: rt.state.lastSeq, note: "use a trie" })
    expect(r.agents).toEqual([{ name: "fa-fork", mode: "native", from: a.agentId }])
    const start = starts.at(-1)!
    expect(start.resumeId).toBe(rt.state.agents.get(a.agentId)?.sessionId as string)
    expect(start.options?.fork).toBe(true)
    const forked = [...rt.agents.values()].find((x) => x.info.name === "fa-fork")!
    expect(forked.startCfg?.options?.fork).toBeUndefined()
    await expect(forkRun(rt, { seq: 1 })).rejects.toThrow(/no workers/)
  })
})
