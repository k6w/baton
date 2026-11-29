import { afterEach, describe, expect, test } from "bun:test"
import type { RunForecast } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { budgetWarning, durationPriors } from "./forecast-watch.ts"
import type { Runtime } from "./runtime.ts"
import { harness, leadSaw } from "./testing.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

const MIN = 60_000

describe("budget forecast warning", () => {
  test("the lead hears once, at 80% of budget.run_usd, with the forecast", async () => {
    const h = harness({ budget: { run_usd: 1 } })
    runtimes.push(h.rt)
    await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", name: "w", prompt: "work" })
    const usage = (costUsd: number) => h.fake("w").emit({ type: "usage.updated", data: { input: 1, output: 1, costUsd } })
    usage(0.5)
    const notes = () =>
      h.rt.store.query({ runId: h.rt.runId, types: ["orch.note"] }).filter((e) => e.type === "orch.note" && e.data.text.startsWith("Budget forecast"))
    expect(notes().length).toBe(0)
    usage(0.85)
    usage(0.9)
    await Bun.sleep(20)
    expect(notes().length).toBe(1)
    expect(notes()[0]?.agentId).toBe(h.rt.orchestrator()?.info.agentId)
    expect(leadSaw(h.rt, h.sessions)).toContain("Budget forecast: $0.85 of $1.00 spent (85%)")
    expect(h.rt.state.forecast.budgetUsd).toBe(1)
  })

  test("budgetWarning: early when the rate crosses the budget soon; quiet otherwise", () => {
    const f = (o: Partial<RunForecast>): RunForecast => ({ costUsd: 1, spendPerHour: 12, projectedUsd: 6, remainingMs: 30 * MIN, agents: {}, ...o })
    expect(budgetWarning(f({ budgetUsd: 10, budgetUsed: 0.1, budgetProjected: 0.6, budgetHitInMs: 45 * MIN }), 0.8, 15 * MIN)).toBeUndefined()
    const soon = budgetWarning(f({ budgetUsd: 3, budgetUsed: 0.33, budgetProjected: 2, budgetHitInMs: 10 * MIN }), 0.8, 15 * MIN)
    expect(soon).toContain("reached in ~10m")
    expect(budgetWarning(f({}), 0.8, 15 * MIN)).toBeUndefined()
  })

  test("durationPriors: median spawn→first result per adapter, workers only", () => {
    let seq = 0
    const e = (ts: number, type: string, agentId: string, data: Record<string, unknown> = {}) =>
      ({ id: `${++seq}`, seq, ts, runId: "r", agentId, type, data }) as unknown as BatonEvent
    const spawn = (ts: number, id: string, adapter: string, parentId?: string) =>
      e(ts, "agent.spawned", id, { agentId: id, name: id, adapter, cwd: "/", approval: "auto", ...(parentId ? { parentId } : {}) })
    const events = [
      spawn(0, "lead", "claude"),
      spawn(0, "a", "codex", "lead"),
      spawn(0, "b", "codex", "lead"),
      spawn(0, "c", "codex", "lead"),
      e(5 * MIN, "turn.completed", "lead"),
      e(2 * MIN, "turn.completed", "a"),
      e(4 * MIN, "turn.completed", "b"),
      e(9 * MIN, "turn.completed", "c"),
      e(20 * MIN, "turn.completed", "a"),
    ]
    const p = durationPriors(events)
    expect(p.get("codex")).toEqual({ typicalMs: 4 * MIN, n: 3 })
    expect(p.has("claude")).toBe(false)
  })
})
