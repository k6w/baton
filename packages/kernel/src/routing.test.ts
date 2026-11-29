import { describe, expect, test } from "bun:test"
import type { BatonEvent } from "@batonsh/protocol"
import { budgetCheck, budgetView, costsByTier, formatBudget, nextTier, projectedWorkerCost, routeTask, tierOfModel } from "./routing.ts"
import { runRecords, type ScoreRow, scorecards } from "./scorecard.ts"

const ROUTING = { claude: { small: "haiku", medium: "sonnet", large: "opus" }, codex: { small: "gpt-mini", large: "gpt-max" } }

/** A score row for `adapter · model` on a kind of task: `good` successes, `bad` setbacks over `agents` workers. */
function row(adapter: string, model: string | undefined, kind: ScoreRow["kind"], good: number, bad: number, costUsd: number, agents = good + bad): ScoreRow {
  return {
    key: model ? `${adapter} · ${model}` : adapter,
    adapter,
    model,
    kind,
    agents,
    merged: good,
    mergeFailed: bad,
    approved: 0,
    changesRequested: 0,
    failedTurns: 0,
    interrupted: 0,
    acceptanceFailed: 0,
    costUsd,
    score: (good + 1) / (good + bad + 2),
  }
}

describe("routeTask", () => {
  test("cheapest model that clears the bar wins, with the explanation", () => {
    const rows = [
      row("claude", "opus", "bugfix", 10, 0, 10 * 0.9),
      row("claude", "sonnet", "bugfix", 12, 1, 13 * 0.08),
      // cheapest, but below the bar
      row("claude", "haiku", "bugfix", 3, 3, 6 * 0.01),
    ]
    const d = routeTask(rows, "fix the crash in the parser", ["claude"], ROUTING)
    expect(d).toMatchObject({ kind: "bugfix", basis: "track-record", adapter: "claude", model: "sonnet", tier: "medium", passed: 12, samples: 13 })
    expect(d.why).toBe("routed to sonnet (medium tier): 12/13 similar bugfix tasks passed, ~$0.08 each")
  })

  test("across adapters: the cheaper vendor that meets the bar, named in the explanation", () => {
    const rows = [row("claude", "sonnet", "tests", 9, 1, 10 * 0.2), row("codex", "gpt-mini", "tests", 8, 1, 9 * 0.05)]
    const d = routeTask(rows, "add tests for the parser", ["claude", "codex"], ROUTING)
    expect(d).toMatchObject({ adapter: "codex", model: "gpt-mini", tier: "small" })
    expect(d.why).toContain("routed to gpt-mini (codex, small tier): 8/9 similar tests tasks passed")
    // adapters outside the candidates are never picked
    expect(routeTask(rows, "add tests for the parser", ["claude"], ROUTING).adapter).toBe("claude")
  })

  test("insufficient data → the default tier", () => {
    // 2 outcomes < min_samples 3; other kinds of task don't count
    const rows = [row("claude", "haiku", "docs", 2, 0, 0.02), row("claude", "haiku", "bugfix", 20, 0, 0.2)]
    const d = routeTask(rows, "update the README docs", ["claude"], ROUTING, { minSuccess: 0.8, minSamples: 3, defaultTier: "medium" })
    expect(d).toMatchObject({ kind: "docs", basis: "no-data", tier: "medium" })
    expect(d.adapter).toBeUndefined()
    expect(d.why).toContain("no docs track record clears the bar yet (≥3 outcomes at ≥80% success) — default tier (medium)")
    // no default tier configured → the adapter's default model
    const plain = routeTask([], "update the docs", ["claude"], ROUTING)
    expect(plain.tier).toBeUndefined()
    expect(plain.why).toContain("default model")
  })

  test("the bar is configurable", () => {
    const rows = [row("claude", "haiku", "bugfix", 7, 3, 0.1)]
    expect(routeTask(rows, "fix a bug", ["claude"], ROUTING).basis).toBe("no-data")
    expect(routeTask(rows, "fix a bug", ["claude"], ROUTING, { minSuccess: 0.7, minSamples: 3 }).model).toBe("haiku")
  })

  test("acceptance failures count against a model (routing learns from escalations)", () => {
    const events = [
      {
        seq: 1,
        ts: 1,
        runId: "r",
        type: "agent.spawned",
        agentId: "w",
        data: { agentId: "w", name: "w", adapter: "claude", model: "haiku", cwd: "/", label: "fix bug" },
      },
      { seq: 2, ts: 2, runId: "r", type: "acceptance.result", agentId: "w", data: { passed: false, command: "bun test", failures: 1 } },
      { seq: 3, ts: 3, runId: "r", type: "acceptance.result", agentId: "w", data: { passed: false, command: "bun test", failures: 2 } },
    ] as unknown as BatonEvent[]
    const rec = runRecords(events)
    expect(rec[0]?.acceptanceFailed).toBe(1)
    const r = scorecards(rec).find((x) => x.kind === "bugfix")
    expect(r?.acceptanceFailed).toBe(1)
    expect(r?.score).toBeLessThan(0.5)
  })
})

describe("tiers", () => {
  test("model → tier, next tier up", () => {
    expect(tierOfModel(ROUTING.claude, "sonnet")).toBe("medium")
    expect(tierOfModel(ROUTING.claude, "claude-opus-4-5")).toBe("large")
    expect(tierOfModel(ROUTING.claude, "gpt")).toBeUndefined()
    expect(nextTier("small", ROUTING.claude)).toBe("medium")
    // codex has no medium model: escalate straight to large
    expect(nextTier("small", ROUTING.codex)).toBe("large")
    expect(nextTier("large", ROUTING.claude)).toBeUndefined()
  })

  test("costs by tier", () => {
    const agents = [
      { adapter: "claude", model: "haiku", usage: { costUsd: 0.1 } },
      { adapter: "claude", model: "haiku", usage: { costUsd: 0.2 } },
      { adapter: "claude", model: "opus", usage: { costUsd: 2 } },
      { adapter: "claude", model: "opus", usage: { costUsd: 1 }, isOrchestrator: true },
      { adapter: "gemini", usage: { costUsd: 0.5 } },
    ]
    expect(costsByTier(agents, ROUTING)).toEqual([
      { tier: "large", agents: 1, costUsd: 2 },
      { tier: "lead", agents: 1, costUsd: 1 },
      { tier: "other", agents: 1, costUsd: 0.5 },
      { tier: "small", agents: 2, costUsd: expect.closeTo(0.3, 5) as unknown as number },
    ])
  })
})

describe("budget", () => {
  test("projected cost of a worker from its track record", () => {
    const rows = [row("claude", "sonnet", "bugfix", 4, 0, 2), row("claude", "sonnet", "all", 8, 0, 8), row("claude", "opus", "all", 2, 0, 6)]
    expect(projectedWorkerCost(rows, "claude", "sonnet", "bugfix")).toBe(0.5)
    expect(projectedWorkerCost(rows, "claude", "sonnet", "docs")).toBe(1)
    expect(projectedWorkerCost(rows, "claude", undefined, "docs")).toBe(1)
    expect(projectedWorkerCost(rows, "codex", undefined, "docs")).toBeUndefined()
  })

  test("refuses what doesn't fit, with the raise needed", () => {
    const v = budgetView(10, 9.2)
    expect(formatBudget(v)).toBe("$9.20 spent · $0.80 left of $10")
    expect(budgetCheck(v, 0.5)).toEqual({ ok: true })
    expect(budgetCheck(v, 0.5, 3)).toMatchObject({ ok: false, needUsd: 1.5, raiseByUsd: 1 })
    expect(budgetCheck(budgetView(undefined, 50), 5)).toEqual({ ok: true })
    expect(budgetCheck(v, undefined)).toEqual({ ok: true })
    expect(formatBudget(budgetView(undefined, 1.2))).toBe("$1.20 spent · no run budget")
  })
})
