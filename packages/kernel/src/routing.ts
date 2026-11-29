/**
 * Cost-aware routing: when the lead spawns a worker without naming a model or tier, pick the
 * cheapest adapter + model whose track record on this kind of task in this project clears a
 * success bar (`[routing] min_success`, with at least `min_samples` outcomes). No such record →
 * the default tier. Also: the next tier up for escalation, and the projected cost of a worker.
 *
 * Pure functions over scorecard rows (scorecard.ts); the daemon feeds them the project history.
 */
import { classifyTask, type ScoreRow, type TaskKind } from "./scorecard.ts"

export const TIERS = ["small", "medium", "large"] as const
export type Tier = (typeof TIERS)[number]
export type TierModels = Partial<Record<Tier, string>>

export interface RoutingPolicy {
  /** Success rate (merged / approved over all outcomes) a model must reach to be routed to. */
  minSuccess: number
  /** Outcomes needed before a track record counts. */
  minSamples: number
  /** Tier used when no model has enough history (undefined: the adapter's default model). */
  defaultTier?: Tier
}

export const DEFAULT_ROUTING_POLICY: RoutingPolicy = { minSuccess: 0.8, minSamples: 3 }

export interface RouteDecision {
  kind: TaskKind
  basis: "track-record" | "no-data"
  /** Chosen adapter (undefined: keep the one the spawn would use anyway). */
  adapter?: string
  model?: string
  tier?: Tier
  /** Successful outcomes / all outcomes behind the choice. */
  passed?: number
  samples?: number
  /** Average spend per worker on this kind of task. */
  costPerTask?: number
  /** One line for the spawn response. */
  why: string
}

const money = (n: number) => (n >= 10 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`)

/** Successes and outcomes of a score row (acceptance failures count as setbacks). */
export function outcomes(r: ScoreRow): { good: number; total: number } {
  const good = r.merged + r.approved
  return { good, total: good + r.mergeFailed + r.changesRequested + r.failedTurns + (r.acceptanceFailed ?? 0) }
}

/** The tier a model belongs to in an adapter's [routing] table ("claude-sonnet-4-5" matches "sonnet"). */
export function tierOfModel(models: TierModels | undefined, model: string | undefined): Tier | undefined {
  if (!models || !model) return undefined
  const m = model.toLowerCase()
  for (const t of TIERS) if (models[t]?.toLowerCase() === m) return t
  for (const t of TIERS) {
    const v = models[t]?.toLowerCase()
    if (v && m.includes(v)) return t
  }
  return undefined
}

/** The next tier up that has a model configured (undefined at the top). */
export function nextTier(tier: Tier, models?: TierModels): Tier | undefined {
  for (const t of TIERS.slice(TIERS.indexOf(tier) + 1)) if (!models || models[t]) return t
  return undefined
}

/**
 * Route a task. `candidates`: adapters allowed (the one named in the spawn, or every usable one).
 * Among rows for this kind of task that clear the bar, the cheapest per task wins (ties: higher
 * success rate, then more samples).
 */
export function routeTask(
  rows: readonly ScoreRow[],
  task: string,
  candidates: readonly string[],
  routing: Record<string, TierModels>,
  policy: RoutingPolicy = DEFAULT_ROUTING_POLICY,
): RouteDecision {
  const kind = classifyTask(task)
  const allowed = new Set(candidates)
  const eligible = rows
    .filter((r) => r.kind === kind && allowed.has(r.adapter) && r.agents > 0)
    .map((r) => {
      const { good, total } = outcomes(r)
      return { r, good, total, rate: total ? good / total : 0, cost: r.costUsd / r.agents }
    })
    .filter((x) => x.total >= policy.minSamples && x.rate >= policy.minSuccess)
    .sort((a, b) => a.cost - b.cost || b.rate - a.rate || b.total - a.total)
  const best = eligible[0]
  if (!best) {
    const tier = policy.defaultTier
    return {
      kind,
      basis: "no-data",
      ...(tier ? { tier } : {}),
      why: `no ${kind} track record clears the bar yet (≥${policy.minSamples} outcomes at ≥${Math.round(policy.minSuccess * 100)}% success) — ${tier ? `default tier (${tier})` : "default model"}`,
    }
  }
  const tier = tierOfModel(routing[best.r.adapter], best.r.model)
  const name = best.r.model ?? best.r.adapter
  const where = [candidates.length > 1 || !best.r.model ? best.r.adapter : undefined, tier ? `${tier} tier` : undefined].filter(Boolean).join(", ")
  return {
    kind,
    basis: "track-record",
    adapter: best.r.adapter,
    ...(best.r.model ? { model: best.r.model } : {}),
    ...(tier ? { tier } : {}),
    passed: best.good,
    samples: best.total,
    costPerTask: best.cost,
    why: `routed to ${name}${where && where !== name ? ` (${where})` : ""}: ${best.good}/${best.total} similar ${kind} tasks passed, ~${money(best.cost)} each`,
  }
}

/**
 * What a new worker will probably cost, from the track record: this model on this kind of task,
 * else this model overall, else the adapter overall. Undefined without any history.
 */
export function projectedWorkerCost(rows: readonly ScoreRow[], adapter: string, model: string | undefined, kind: TaskKind): number | undefined {
  const per = (r: ScoreRow | undefined) => (r && r.agents > 0 ? r.costUsd / r.agents : undefined)
  const same = (r: ScoreRow) => r.adapter === adapter && (model === undefined || r.model === model)
  const exact = rows.find((r) => same(r) && r.kind === kind)
  if (exact && per(exact) !== undefined) return per(exact)
  const all = rows.find((r) => same(r) && r.kind === "all")
  if (all && per(all) !== undefined) return per(all)
  const adapterRows = rows.filter((r) => r.adapter === adapter && r.kind === "all")
  const agents = adapterRows.reduce((s, r) => s + r.agents, 0)
  return agents ? adapterRows.reduce((s, r) => s + r.costUsd, 0) / agents : undefined
}

/**
 * Spend per model tier: each agent's model looked up in its adapter's [routing] table ("other"
 * when it isn't in one), most expensive first. For the costs overlay.
 */
export function costsByTier(
  agents: Iterable<{ adapter: string; model?: string; usage: { costUsd: number }; isOrchestrator?: boolean }>,
  routing: Record<string, TierModels>,
): { tier: string; agents: number; costUsd: number }[] {
  const by = new Map<string, { tier: string; agents: number; costUsd: number }>()
  for (const a of agents) {
    const tier = a.isOrchestrator ? "lead" : (tierOfModel(routing[a.adapter], a.model) ?? "other")
    const row = by.get(tier) ?? { tier, agents: 0, costUsd: 0 }
    row.agents++
    row.costUsd += a.usage.costUsd
    by.set(tier, row)
  }
  return [...by.values()].sort((a, b) => b.costUsd - a.costUsd || a.tier.localeCompare(b.tier))
}

export interface BudgetView {
  budgetUsd?: number
  spentUsd: number
  remainingUsd?: number
}

export function budgetView(budgetUsd: number | undefined, spentUsd: number): BudgetView {
  return budgetUsd ? { budgetUsd, spentUsd, remainingUsd: Math.max(0, budgetUsd - spentUsd) } : { spentUsd }
}

/** "$1.20 spent · $8.80 left of $10" (or "$1.20 spent · no run budget"). */
export function formatBudget(b: BudgetView): string {
  if (!b.budgetUsd) return `${money(b.spentUsd)} spent · no run budget`
  return `${money(b.spentUsd)} spent · ${money(b.remainingUsd ?? 0)} left of ${money(b.budgetUsd)}`
}

/** Does a new worker (or n of them) fit the remaining run budget? */
export function budgetCheck(
  b: BudgetView,
  perWorkerUsd: number | undefined,
  n = 1,
): { ok: true } | { ok: false; needUsd: number; shortUsd: number; raiseByUsd: number } {
  if (!b.budgetUsd || perWorkerUsd === undefined || b.remainingUsd === undefined) return { ok: true }
  const need = perWorkerUsd * n
  if (need <= b.remainingUsd) return { ok: true }
  const short = need - b.remainingUsd
  return { ok: false, needUsd: need, shortUsd: short, raiseByUsd: Math.max(1, Math.ceil(short)) }
}
