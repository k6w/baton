/**
 * Codex account rate limits → `quota.updated`. Codex reports them in `account/rateLimits/read`
 * (asked once a thread is open) and as sparse `account/rateLimits/updated` notifications: a primary
 * and a secondary window per metered bucket (`limitId`, "codex" being the main one), each with the
 * share used, its length in minutes and its reset time (epoch seconds).
 */
import type { AgentEvent, QuotaWindow } from "@batonsh/protocol"
import type { GetAccountRateLimitsResponse } from "./generated/v2/GetAccountRateLimitsResponse.ts"
import type { RateLimitSnapshot } from "./generated/v2/RateLimitSnapshot.ts"
import type { RateLimitWindow } from "./generated/v2/RateLimitWindow.ts"

type QuotaData = Extract<AgentEvent, { type: "quota.updated" }>["data"]

const MAIN = "codex"

/** Epoch seconds or ms → ms. */
const toMs = (t: number) => (t < 1e12 ? t * 1000 : t)

function windowOf(id: string, w: RateLimitWindow | null | undefined, label: string | undefined): QuotaWindow | undefined {
  if (!w || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) return undefined
  return {
    id,
    usedPct: Math.max(0, Math.min(100, w.usedPercent)),
    ...(w.windowDurationMins ? { windowMins: w.windowDurationMins } : {}),
    ...(typeof w.resetsAt === "number" ? { resetsAt: toMs(w.resetsAt) } : {}),
    ...(label ? { label } : {}),
  }
}

/** The windows of one bucket; buckets other than the main one are prefixed and named. */
function windowsOf(s: RateLimitSnapshot): QuotaWindow[] {
  const bucket = s.limitId && s.limitId !== MAIN ? s.limitId : undefined
  const name = bucket ? (s.limitName ?? bucket) : undefined
  const key = (k: string) => (bucket ? `${bucket}.${k}` : k)
  const label = (w: RateLimitWindow | null) => (name ? `${name} ${w?.windowDurationMins ? minsLabel(w.windowDurationMins) : "window"}` : undefined)
  return [windowOf(key("primary"), s.primary, label(s.primary)), windowOf(key("secondary"), s.secondary, label(s.secondary))].filter(
    (w): w is QuotaWindow => !!w,
  )
}

function minsLabel(m: number): string {
  if (m === 10_080) return "weekly window"
  if (m % 1440 === 0) return `${m / 1440} d window`
  if (m % 60 === 0) return `${m / 60} h window`
  return `${m} min window`
}

/** One snapshot (a notification's, or a read's single-bucket view) as a quota event; undefined when it says nothing. */
export function quotaFromSnapshot(s: RateLimitSnapshot | null | undefined, more: RateLimitSnapshot[] = []): QuotaData | undefined {
  if (!s) return undefined
  const seen = new Set<string>()
  const windows: QuotaWindow[] = []
  for (const snap of [s, ...more])
    for (const w of windowsOf(snap))
      if (!seen.has(w.id)) {
        seen.add(w.id)
        windows.push(w)
      }
  const limited = [s, ...more].some((x) => x.rateLimitReachedType != null)
  // rolling updates leave the plan / reached state out (null): only say what was reported
  const status = limited ? ("limited" as const) : s.rateLimitReachedType === null && windows.length ? ("ok" as const) : undefined
  if (!windows.length && !status) return undefined
  return { vendor: "Codex", windows, ...(status ? { status } : {}), ...(s.planType ? { plan: s.planType } : {}) }
}

/** `account/rateLimits/read`: every bucket it lists. */
export function quotaFromRead(r: GetAccountRateLimitsResponse | null | undefined): QuotaData | undefined {
  if (!r) return undefined
  const others = Object.values(r.rateLimitsByLimitId ?? {}).filter((x): x is RateLimitSnapshot => !!x && x.limitId !== r.rateLimits?.limitId)
  return quotaFromSnapshot(r.rateLimits, others)
}
