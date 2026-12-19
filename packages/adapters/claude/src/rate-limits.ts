/**
 * Claude subscription limits → `quota.updated`. The CLI sends a `rate_limit_event` whenever the
 * plan's rate-limit state changes: the window it concerns (five_hour, seven_day, …), how much of it
 * is used (utilization, 0..1, when it says), whether requests are refused, and when it resets
 * (epoch seconds). API-key, Bedrock and Vertex sessions send none: nothing is shown for them.
 */
import type { AgentEvent } from "@batonsh/protocol"

type QuotaData = Extract<AgentEvent, { type: "quota.updated" }>["data"]

const WINDOW_MINS: Record<string, number> = {
  five_hour: 300,
  seven_day: 10_080,
  seven_day_opus: 10_080,
  seven_day_sonnet: 10_080,
  seven_day_overage_included: 10_080,
}

/** The quota event for one `rate_limit_info`, or undefined when it carries no number to show. */
export function quotaFromRateLimit(info: Record<string, unknown>, coveredByOverage: boolean): QuotaData | undefined {
  const id = typeof info.rateLimitType === "string" ? info.rateLimitType : "plan"
  const u = typeof info.utilization === "number" && Number.isFinite(info.utilization) ? info.utilization : undefined
  const rejected = info.status === "rejected"
  // a refused window is used up even when the event leaves the number out
  const usedPct = u !== undefined ? Math.max(0, Math.min(100, u <= 1 ? u * 100 : u)) : rejected ? 100 : undefined
  if (usedPct === undefined) return undefined
  const resetsAt = typeof info.resetsAt === "number" ? (info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt) : undefined
  const status = rejected && !coveredByOverage ? "limited" : info.status === "allowed_warning" || rejected ? "warning" : "ok"
  return {
    vendor: "Claude",
    windows: [{ id, usedPct, ...(WINDOW_MINS[id] ? { windowMins: WINDOW_MINS[id] } : {}), ...(resetsAt !== undefined ? { resetsAt } : {}) }],
    status,
  }
}
