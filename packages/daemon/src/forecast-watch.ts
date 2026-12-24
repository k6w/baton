/**
 * Run-wide forecast upkeep: gives the state's forecaster the run budget and per-adapter ETA
 * priors from earlier runs, and warns the lead BEFORE the budget is hit — once, when spend
 * reaches budget.warn_at (80% by default), or earlier when the current rate would cross the
 * budget within budget.forecast_warn_min (15 by default) minutes.
 */
import { formatEta, formatForecast, type RunForecast } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { extraNumber } from "./extra-config.ts"
import type { Runtime } from "./runtime.ts"

const CHECK_EVERY_MS = 5_000

/** Typical time from spawn to the end of a dispatched worker's first turn, per adapter (median). */
export function durationPriors(events: readonly BatonEvent[]): Map<string, { typicalMs: number; n: number }> {
  const spawned = new Map<string, { adapter: string; ts: number; worker: boolean }>()
  const took = new Map<string, number[]>()
  for (const e of events) {
    if (e.type === "agent.spawned" && e.agentId)
      spawned.set(e.agentId, { adapter: e.data.adapter, ts: e.ts, worker: !!e.data.parentId && !e.data.isOrchestrator })
    else if (e.type === "turn.completed" && e.agentId) {
      const s = spawned.get(e.agentId)
      if (!s?.worker) continue
      spawned.delete(e.agentId)
      const list = took.get(s.adapter) ?? []
      list.push(e.ts - s.ts)
      took.set(s.adapter, list)
    }
  }
  const out = new Map<string, { typicalMs: number; n: number }>()
  for (const [adapter, list] of took) {
    const sorted = [...list].sort((a, b) => a - b)
    out.set(adapter, { typicalMs: sorted[Math.floor(sorted.length / 2)] as number, n: sorted.length })
  }
  return out
}

/** Should the lead hear about the budget now? */
export function budgetWarning(f: RunForecast, warnAt: number, soonMs: number): string | undefined {
  if (!f.budgetUsd || f.budgetUsed === undefined) return undefined
  const pct = Math.round(f.budgetUsed * 100)
  const soon = f.budgetHitInMs !== undefined && f.budgetHitInMs <= soonMs && (f.budgetProjected ?? 0) >= 1
  if (f.budgetUsed < warnAt && !soon) return undefined
  const when =
    f.budgetHitInMs !== undefined
      ? ` — at ${`$${f.spendPerHour.toFixed(2)}`}/h it is reached in ${formatEta({ etaMs: f.budgetHitInMs, confidence: 1, basis: "progress" }) || "<1m"}`
      : ""
  return `Budget forecast: $${(f.budgetUsed * f.budgetUsd).toFixed(2)} of $${f.budgetUsd.toFixed(2)} spent (${pct}%)${when}; projected ~$${((f.budgetProjected ?? f.budgetUsed) * f.budgetUsd).toFixed(2)} for the work in flight. Baton stops new work at the budget: wrap up, reuse idle agents, or ask the user to raise budget.run_usd.`
}

export function watchForecast(rt: Runtime): () => void {
  const fc = rt.state.forecaster
  let warnedFor: number | undefined
  let lastCheck = 0
  let primed = false
  const prime = () => {
    if (primed) return
    primed = true
    try {
      const events = rt.store
        .listRuns(30)
        .filter((r) => r.runId !== rt.runId)
        .flatMap((r) => rt.store.query({ runId: r.runId, types: ["agent.spawned", "turn.completed"] }))
      fc.priors = durationPriors(events)
    } catch {}
  }
  const check = (now: number) => {
    const budget = rt.config.budget.run_usd
    fc.budgetUsd = budget
    if (!budget) return
    // a raised budget re-arms the warning
    if (warnedFor !== undefined && warnedFor !== budget) warnedFor = undefined
    if (warnedFor !== undefined) return
    const f = fc.forecast(rt.state, now)
    const warnAt = rt.config.budget.warn_at ?? 0.8
    const soonMs = extraNumber(rt.projectRoot, rt.config, "budget.forecast_warn_min", 15, 1, 24 * 60) * 60_000
    const text = budgetWarning(f, warnAt, soonMs)
    if (!text) return
    warnedFor = budget
    const lead = rt.orchestrator()
    rt.emit({ type: "orch.note", data: { level: "warn", text: `${text} (${formatForecast(f)})` } }, lead?.info.agentId)
    if (lead && !lead.closing)
      try {
        rt.send({ from: "baton", to: lead.info.agentId, kind: "system", body: `[baton] ${text}` })
      } catch {}
  }
  fc.budgetUsd = rt.config.budget.run_usd
  const unsubscribe = rt.store.subscribe((e) => {
    if (e.type === "agent.spawned") prime()
    if (e.type !== "usage.updated" || !rt.config.budget.run_usd) return
    // over the warn line: check at once; else at most every few seconds (usage events come in bursts)
    const over = rt.state.budgetSpentUsd >= rt.config.budget.run_usd * (rt.config.budget.warn_at ?? 0.8)
    if (!over && e.ts - lastCheck < CHECK_EVERY_MS) return
    lastCheck = e.ts
    check(e.ts)
  })
  return unsubscribe
}
