import { describe, expect, test } from "bun:test"
import type { AgentEvent, BatonEvent } from "@batonsh/protocol"
import { estimateEta, forecastRun, formatEta, formatForecast, spendRate } from "./forecast.ts"
import { RunState } from "./projection.ts"

const MIN = 60_000

let seq = 0
function ev(ts: number, e: AgentEvent, agentId?: string): BatonEvent {
  return { id: `e${++seq}`, seq, ts, runId: "r", ...(agentId ? { agentId } : {}), ...e } as BatonEvent
}

const plan = (done: number, total: number) => ({
  type: "plan.updated" as const,
  data: { entries: Array.from({ length: total }, (_, i) => ({ content: `step ${i}`, status: i < done ? ("completed" as const) : ("pending" as const) })) },
})

describe("estimateEta", () => {
  test("from the progress rate: half done in 10 minutes → ~10 minutes left", () => {
    const e = estimateEta([{ ts: 10 * MIN, value: 0.5 }], 10 * MIN, 0)
    expect(e.basis).toBe("progress")
    expect(e.etaMs).toBeCloseTo(10 * MIN, -3)
  })

  test("the rate is measured from where progress started moving", () => {
    // 0 at 5m, 0.25 at 10m, 0.5 at 15m: 0.25 per 5m → 10m left at 15m
    const s = [
      { ts: 5 * MIN, value: 0 },
      { ts: 10 * MIN, value: 0.25 },
      { ts: 15 * MIN, value: 0.5 },
    ]
    expect(estimateEta(s, 15 * MIN, 0).etaMs).toBeCloseTo(10 * MIN, -3)
    // time since the last step counts as spent
    expect(estimateEta(s, 17 * MIN, 0).etaMs).toBeCloseTo(8 * MIN, -3)
  })

  test("history only, blended, done and nothing", () => {
    expect(estimateEta([], 4 * MIN, 0, { typicalMs: 10 * MIN, n: 5 })).toMatchObject({ basis: "history", etaMs: 6 * MIN })
    const b = estimateEta([{ ts: 10 * MIN, value: 0.5 }], 10 * MIN, 0, { typicalMs: 30 * MIN, n: 5 })
    expect(b.basis).toBe("blend")
    // between the rate's 10m and the prior's 20m, closer to the rate
    expect(b.etaMs as number).toBeGreaterThan(10 * MIN)
    expect(b.etaMs as number).toBeLessThan(15 * MIN)
    expect(estimateEta([{ ts: 1, value: 1 }], 2, 0)).toMatchObject({ basis: "done", etaMs: 0 })
    expect(estimateEta([], 5, 0).basis).toBe("none")
  })
})

describe("spend", () => {
  test("$/h over the last 10 minutes", () => {
    const s = [
      { ts: 0, value: 0 },
      { ts: 20 * MIN, value: 1 },
      { ts: 25 * MIN, value: 1.5 },
      { ts: 30 * MIN, value: 2 },
    ]
    // $1 between 20m and 30m → $6/h
    expect(spendRate(s, 30 * MIN)).toBeCloseTo(6)
    expect(spendRate([], 0)).toBe(0)
    expect(spendRate([{ ts: 0, value: 5 }], MIN)).toBe(0)
  })

  test("projected total and budget", () => {
    const costSamples = [
      { ts: 0, value: 0 },
      { ts: 10 * MIN, value: 1 },
    ]
    const f = forecastRun({ costSamples, costUsd: 1, now: 10 * MIN, budgetUsd: 4, busy: [{ etaMs: 30 * MIN, confidence: 1, basis: "progress" }] })
    expect(f.spendPerHour).toBeCloseTo(6)
    expect(f.projectedUsd).toBeCloseTo(1 + 3)
    expect(f.budgetUsed).toBeCloseTo(0.25)
    expect(f.budgetProjected).toBeCloseTo(1)
    expect(f.budgetHitInMs).toBeCloseTo(30 * MIN, -3)
    // nobody busy: nothing more to spend
    expect(forecastRun({ costSamples, costUsd: 1, now: 10 * MIN, busy: [] }).projectedUsd).toBe(1)
    // an agent without an ETA: the default horizon
    expect(forecastRun({ costSamples, costUsd: 1, now: 10 * MIN, busy: [{ confidence: 0, basis: "none" }] }).remainingMs).toBe(30 * MIN)
    expect(formatForecast(f)).toBe("$6.00/h · ~$4.00 of $4.00 · budget in ~30m")
  })

  test("formatEta", () => {
    expect(formatEta({ etaMs: 6 * MIN, confidence: 1, basis: "progress" })).toBe("~6m")
    expect(formatEta({ etaMs: 80 * MIN, confidence: 1, basis: "progress" })).toBe("~1h 20m")
    expect(formatEta({ etaMs: 10_000, confidence: 1, basis: "progress" })).toBe("<1m")
    expect(formatEta({ confidence: 0, basis: "none" })).toBe("")
  })
})

describe("RunState getters", () => {
  test("state.etaOf and state.forecast follow the event stream", () => {
    const s = new RunState()
    s.apply(ev(0, { type: "agent.spawned", data: { agentId: "a1", name: "w", adapter: "codex", cwd: "/", approval: "auto" } }, "a1"))
    s.apply(ev(0, { type: "turn.started", data: { turnId: "t1" } }, "a1"))
    s.apply(ev(MIN, { type: "agent.status", data: { status: "busy" } }, "a1"))
    s.apply(ev(5 * MIN, plan(1, 4), "a1"))
    s.apply(ev(10 * MIN, plan(2, 4), "a1"))
    s.apply(ev(2 * MIN, { type: "usage.updated", data: { input: 1, output: 1, costUsd: 0.5 } }, "a1"))
    s.apply(ev(10 * MIN, { type: "usage.updated", data: { input: 2, output: 2, costUsd: 1.5 } }, "a1"))
    const eta = s.etaOf("a1", 10 * MIN)
    expect(eta.progress).toBe(0.5)
    // 0.25 per 5 min → 10 min left
    expect(eta.etaMs).toBeCloseTo(10 * MIN, -3)
    s.forecaster.budgetUsd = 3
    const f = s.forecaster.forecast(s, 10 * MIN)
    expect(f.costUsd).toBeCloseTo(1.5)
    expect(f.spendPerHour).toBeGreaterThan(0)
    expect(f.agents.a1?.etaMs).toBeCloseTo(10 * MIN, -3)
    expect(f.budgetUsed).toBeCloseTo(0.5)
    expect(s.forecast.costUsd).toBeCloseTo(1.5)
  })

  test("reset() starts the forecaster over but keeps budget and priors", () => {
    const s = new RunState()
    s.forecaster.budgetUsd = 9
    s.forecaster.priors.set("codex", { typicalMs: 1, n: 1 })
    s.apply(ev(1, { type: "usage.updated", data: { input: 1, output: 1, costUsd: 1 } }))
    s.reset()
    expect(s.forecaster.cost.length).toBe(0)
    expect(s.forecaster.budgetUsd).toBe(9)
    expect(s.forecaster.priors.get("codex")?.n).toBe(1)
  })

  test("an event seen twice (a replayed backlog) is sampled once", () => {
    const s = new RunState()
    s.apply(ev(1, { type: "agent.spawned", data: { agentId: "a1", name: "a", adapter: "codex", cwd: "/" } } as AgentEvent, "a1"))
    const p = ev(2 * MIN, plan(1, 4), "a1")
    s.apply(p)
    s.apply(p)
    s.apply(ev(3 * MIN, plan(1, 2), "a1"))
    expect(s.forecaster.progress.get("a1")?.map((x) => x.value)).toEqual([0.25, 0.5])
  })

  test("forecast.ts is pure math: it doesn't load the RunState", async () => {
    const src = await Bun.file(new URL("./forecast.ts", import.meta.url)).text()
    expect(src).not.toMatch(/from "\.\/projection/)
    expect(src).not.toContain("prototype")
  })
})
