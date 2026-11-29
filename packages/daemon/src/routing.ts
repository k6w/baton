/**
 * Cost-aware routing and the run budget, as the lead sees them through spawn_agent / plan_tasks.
 *
 *  - routeSpawn: no model / tier asked for (by the spawn, its role or profile) → the cheapest
 *    adapter + model whose track record on this kind of task clears `[routing] min_success`
 *    (kernel routing.ts); not enough history → `[routing] default_tier` (or the default model).
 *  - budgetGate: a new worker whose projected cost (its track record) exceeds what is left of
 *    `[budget] run_usd` needs the user to raise the budget (an inbox approval) — or it isn't started.
 *  - budgetStatus: spent / left / forecast, one line for tool responses.
 */
import {
  budgetCheck,
  budgetView,
  classifyTask,
  formatBudget,
  formatForecast,
  projectedWorkerCost,
  type RouteDecision,
  type RoutingPolicy,
  routeTask,
  type ScoreRow,
  TIERS,
  type Tier,
} from "@batonsh/kernel"
import { extraBool, extraKey, extraNumber } from "./extra-config.ts"
import type { Runtime } from "./runtime.ts"
import { candidateAdapters, getScorecards } from "./scores.ts"

export interface RoutingSettings extends RoutingPolicy {
  /** Route spawns without a model / tier at all (`[routing] auto = false` turns it off). */
  enabled: boolean
  autoEscalate: boolean
}

export function routingSettings(rt: Runtime): RoutingSettings {
  const tier = extraKey(rt.projectRoot, rt.config, "routing.default_tier")
  return {
    enabled: extraBool(rt.projectRoot, rt.config, "routing.auto", true),
    minSuccess: extraNumber(rt.projectRoot, rt.config, "routing.min_success", 0.8, 0, 1),
    minSamples: Math.round(extraNumber(rt.projectRoot, rt.config, "routing.min_samples", 3, 1, 1000)),
    autoEscalate: extraBool(rt.projectRoot, rt.config, "routing.auto_escalate", false),
    ...(typeof tier === "string" && (TIERS as readonly string[]).includes(tier) ? { defaultTier: tier as Tier } : {}),
  }
}

export interface SpawnAsk {
  adapter?: string
  model?: string
  tier?: Tier
  role?: string
  task?: string
  label?: string
  instructions?: string
}

/** The adapter a spawn ends up on (profile → its adapter). */
export function adapterOf(rt: Runtime, ref: string | undefined): string {
  const r = ref || rt.config.defaults.worker
  return rt.config.agents[r]?.adapter ?? r
}

/** The text a task is classified by. */
export const taskText = (a: SpawnAsk) => [a.label, a.task, a.instructions].filter(Boolean).join("\n")

/**
 * The routing decision for a spawn, or undefined when the spawn (or its role / profile) already
 * names a model or tier — explicit always wins. `rows` default to the project's scorecards.
 */
export async function routeSpawn(rt: Runtime, a: SpawnAsk, rows?: readonly ScoreRow[]): Promise<RouteDecision | undefined> {
  const s = routingSettings(rt)
  if (!s.enabled || a.model || a.tier) return undefined
  const role = a.role ? rt.roles().get(a.role.toLowerCase()) : undefined
  if (role?.model || role?.tier) return undefined
  const ref = a.adapter || role?.adapter
  if (ref && rt.config.agents[ref]?.model) return undefined
  const candidates = ref ? [adapterOf(rt, ref)] : await candidateAdapters(rt)
  const d = routeTask(rows ?? getScorecards(rt), taskText(a), candidates, rt.config.routing, s)
  // a named adapter (or profile) stays as named; routing only chose its model
  if (ref) delete d.adapter
  return d
}

/** "$1.20 spent · $8.80 left of $10 · forecast $1.10/h · ~$3.40 of $10". */
export function budgetStatus(rt: Runtime): string {
  const b = budgetView(rt.config.budget.run_usd, rt.state.totals.costUsd)
  const f = rt.state.forecaster.forecast(rt.state, Date.now())
  return `${formatBudget(b)} · forecast ${formatForecast(f)}`
}

const usd = (n: number) => `$${n.toFixed(2)}`

/**
 * Does a new worker fit the run budget? Over it, the user is asked (in the inbox) to raise the
 * budget by the shortfall; approved → raised for this run. Returns the refusal text, or undefined.
 */
export async function budgetGate(
  rt: Runtime,
  o: { from: string; adapter: string; model?: string; kind?: string; task: string; n: number; costPerTask?: number; signal?: AbortSignal },
  rows?: readonly ScoreRow[],
): Promise<string | undefined> {
  const budget = rt.config.budget.run_usd
  if (!budget) return undefined
  const kind = (o.kind ?? classifyTask(o.task)) as ReturnType<typeof classifyTask>
  const per = o.costPerTask ?? projectedWorkerCost(rows ?? getScorecards(rt), o.adapter, o.model, kind)
  const view = budgetView(budget, rt.state.totals.costUsd)
  const c = budgetCheck(view, per, o.n)
  if (c.ok) return undefined
  const who = `${o.n > 1 ? `${o.n} × ` : ""}${o.adapter}${o.model ? ` (${o.model})` : ""}`
  const basis = `${who} usually costs ~${usd(per ?? 0)} per ${kind} task here, so it needs ~${usd(c.needUsd)}; only ${usd(view.remainingUsd ?? 0)} of the ${usd(budget)} run budget is left`
  const raiseTo = budget + c.raiseByUsd
  const approved = await rt.askUser(
    o.from,
    `raise the run budget by $${c.raiseByUsd} (to $${raiseTo}) to start ${who}?`,
    `${basis}.${o.task ? `\ntask: ${o.task.slice(0, 300)}` : ""}`,
    undefined,
    o.signal,
  )
  if (approved) {
    rt.setRunBudget(raiseTo, "user (approved a raise)")
    return undefined
  }
  return `budget: not started — ${basis}. The user did not raise it. Reuse an idle worker (send_message), pick a smaller tier, or finish with what you have; the user can raise it with /budget <usd>.`
}
