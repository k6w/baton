/**
 * Forecasts: per-agent ETA and the run's spend rate / projected total against the budget.
 *
 *  - ETA: the agent's own todo progress rate (plan.updated: done / total over time), blended with
 *    how long this kind of agent usually takes (a prior from earlier runs, e.g. the scores history).
 *    More progress → more weight on its own rate.
 *  - Spend: $/h over the last 10 minutes of cost samples; projected total = spent + rate × the
 *    time the busy agents still need (their largest ETA, or a default horizon).
 *
 * The math is pure (the functions here). The samples live in RunState's `Forecaster`
 * (projection.ts), read as `state.forecast` / `state.etaOf(id)` by every client that folds events.
 */

export const SPEND_WINDOW_MS = 10 * 60_000
/** Horizon for the projection when busy agents have no ETA. */
export const DEFAULT_HORIZON_MS = 30 * 60_000
/** Most samples a series keeps. */
export const MAX_SAMPLES = 400

export interface Sample {
  ts: number
  value: number
}

export interface EtaPrior {
  /** Typical time from start to result for this kind of agent (ms). */
  typicalMs: number
  /** How many past agents it comes from. */
  n: number
}

export interface AgentEta {
  /** Milliseconds left (undefined: nothing to go on). */
  etaMs?: number
  progress?: number
  /** 0..1: how much to trust it (progress seen, samples, a prior). */
  confidence: number
  basis: "progress" | "history" | "blend" | "none" | "done"
}

/**
 * ETA from progress samples (0..1 over time) and an optional prior. `startedAt`: when the agent
 * started its work (the progress rate is measured from there when there's a single sample).
 */
export function estimateEta(samples: readonly Sample[], now: number, startedAt: number, prior?: EtaPrior): AgentEta {
  const last = samples.at(-1)
  const progress = last?.value
  if (progress !== undefined && progress >= 1) return { etaMs: 0, progress: 1, confidence: 1, basis: "done" }
  const elapsed = Math.max(0, now - startedAt)
  let rateEta: number | undefined
  if (last && last.value > 0) {
    // rate over the samples since progress began moving (or since the start, with one sample)
    const firstMoving = samples.find((s) => s.value > 0) ?? last
    const base = samples.length > 1 && firstMoving !== last ? samples[samples.indexOf(firstMoving) - 1] : undefined
    const t0 = base?.ts ?? startedAt
    const p0 = base?.value ?? 0
    const dt = Math.max(1, last.ts - t0)
    const dp = last.value - p0
    if (dp > 0) {
      const perMs = dp / dt
      // time since the last sample counts as spent on the current step
      rateEta = Math.max(0, (1 - last.value) / perMs - (now - last.ts))
    }
  }
  const priorEta = prior && prior.n > 0 ? Math.max(0, prior.typicalMs - elapsed) : undefined
  if (rateEta === undefined && priorEta === undefined) return { ...(progress !== undefined ? { progress } : {}), confidence: 0, basis: "none" }
  if (rateEta === undefined)
    return { etaMs: priorEta, ...(progress !== undefined ? { progress } : {}), confidence: Math.min(0.5, (prior?.n ?? 0) / 10), basis: "history" }
  const p = progress ?? 0
  if (priorEta === undefined) return { etaMs: rateEta, progress: p, confidence: Math.min(0.9, 0.3 + p * 0.6), basis: "progress" }
  const w = Math.min(0.9, 0.25 + p)
  return { etaMs: w * rateEta + (1 - w) * priorEta, progress: p, confidence: Math.min(0.95, 0.4 + p * 0.5), basis: "blend" }
}

/** $/h over the window ending now, from cumulative cost samples (needs two samples in it, or one before it). */
export function spendRate(samples: readonly Sample[], now: number, windowMs = SPEND_WINDOW_MS): number {
  if (!samples.length) return 0
  const from = now - windowMs
  // the value at the window start: the last sample at or before it (else the first inside it)
  let start: Sample | undefined
  for (const s of samples) {
    if (s.ts <= from) start = s
    else break
  }
  const inside = samples.filter((s) => s.ts > from)
  const end = inside.at(-1) ?? samples.at(-1)
  start ??= inside[0]
  if (!start || !end || end === start) return 0
  const spent = end.value - start.value
  if (spent <= 0) return 0
  // spread over the window (or the shorter time the run has existed)
  const span = Math.max(60_000, now - Math.max(from, start.ts))
  return (spent / span) * 3_600_000
}

export interface RunForecast {
  costUsd: number
  /** $/h over the last 10 minutes. */
  spendPerHour: number
  /** Spent + rate × remaining (the busy agents' largest ETA, or DEFAULT_HORIZON_MS when unknown); = spent when nobody is busy. */
  projectedUsd: number
  remainingMs: number
  budgetUsd?: number
  /** Spent / budget. */
  budgetUsed?: number
  /** Projected / budget. */
  budgetProjected?: number
  /** At the current rate, when the budget is reached (undefined: not spending, or no budget). */
  budgetHitInMs?: number
  agents: Record<string, AgentEta>
}

export function forecastRun(o: {
  costSamples: readonly Sample[]
  costUsd: number
  now: number
  budgetUsd?: number
  /** What counts against the budget, when that isn't all of `costUsd` (a resumed run). */
  budgetSpentUsd?: number
  /** ETAs of the agents still working. */
  busy: AgentEta[]
  agents?: Record<string, AgentEta>
  windowMs?: number
}): RunForecast {
  const rate = spendRate(o.costSamples, o.now, o.windowMs)
  const etas = o.busy.map((a) => a.etaMs).filter((x): x is number => x !== undefined)
  const remainingMs = o.busy.length ? (etas.length === o.busy.length ? Math.max(0, ...etas) : Math.max(DEFAULT_HORIZON_MS, ...etas)) : 0
  const projectedUsd = o.costUsd + (rate * remainingMs) / 3_600_000
  const f: RunForecast = { costUsd: o.costUsd, spendPerHour: rate, projectedUsd, remainingMs, agents: o.agents ?? {} }
  if (o.budgetUsd && o.budgetUsd > 0) {
    f.budgetUsd = o.budgetUsd
    const spent = o.budgetSpentUsd ?? o.costUsd
    f.budgetUsed = spent / o.budgetUsd
    f.budgetProjected = (projectedUsd - o.costUsd + spent) / o.budgetUsd
    if (rate > 0) f.budgetHitInMs = Math.max(0, ((o.budgetUsd - spent) / rate) * 3_600_000)
  }
  return f
}

/** "~6m", "~1h 20m", "<1m", "done" — for `{eta}`. */
export function formatEta(e: AgentEta | undefined): string {
  if (!e || e.etaMs === undefined) return ""
  if (e.basis === "done") return "done"
  const m = Math.round(e.etaMs / 60_000)
  if (m < 1) return "<1m"
  if (m < 60) return `~${m}m`
  const h = Math.floor(m / 60)
  return `~${h}h${m % 60 ? ` ${m % 60}m` : ""}`
}

/** "$1.20/h · ~$3.40 of $10" — for `{forecast}`. */
export function formatForecast(f: RunForecast): string {
  const money = (n: number) => (n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`)
  const parts = [`${money(f.spendPerHour)}/h`]
  // next to a budget: the part of it that will be used
  parts.push(
    f.budgetUsd && f.budgetProjected !== undefined ? `~${money(f.budgetProjected * f.budgetUsd)} of ${money(f.budgetUsd)}` : `~${money(f.projectedUsd)}`,
  )
  if (f.budgetHitInMs !== undefined && f.budgetUsd && f.budgetProjected !== undefined && f.budgetProjected >= 1)
    parts.push(`budget in ${formatEta({ etaMs: f.budgetHitInMs, confidence: 1, basis: "progress" }).replace(/^~/, "~") || "<1m"}`)
  return parts.join(" · ")
}
