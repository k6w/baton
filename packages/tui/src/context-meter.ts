/**
 * Context meter and vendor quota lines.
 *
 * - `contextMeter`: how full an agent's context window is, from what its adapter reported (used
 *   tokens and the window size, or a share). Never a guess: no reported window, no meter.
 * - `quotaLines`: the `/costs` overlay's rate-limit rows, one per vendor that reported any
 *   ("Codex: 62% of 5 h window, resets 18:27").
 */
import type { QuotaView } from "@batonsh/protocol"
import type { ResolvedTheme } from "@batonsh/themes"
import type { Seg } from "./lines.ts"

export type MeterTone = "normal" | "warning" | "error"

export interface ContextMeter {
  /** 0..100 */
  pct: number
  tone: MeterTone
}

/** Above this share the meter turns to a warning (and to an error from `ERROR_PCT`). */
export const WARN_PCT = 80
export const ERROR_PCT = 95

export const toneOf = (pct: number): MeterTone => (pct >= ERROR_PCT ? "error" : pct > WARN_PCT ? "warning" : "normal")

/** What the meter reads: the agent's usage as the run state holds it. */
export interface MeterSource {
  usage: { contextTokens?: number; contextLimit?: number; contextPct?: number }
}

/** The agent's context fill, or undefined when its adapter hasn't reported both numbers. */
export function contextMeter(a: MeterSource | undefined): ContextMeter | undefined {
  const u = a?.usage
  if (!u) return undefined
  let pct: number | undefined
  if (typeof u.contextTokens === "number" && typeof u.contextLimit === "number" && u.contextLimit > 0) pct = (u.contextTokens / u.contextLimit) * 100
  else if (typeof u.contextPct === "number") pct = u.contextPct // only ever computed from reported numbers (projection)
  if (pct === undefined || !Number.isFinite(pct)) return undefined
  const p = Math.max(0, Math.min(100, Math.round(pct)))
  return { pct: p, tone: toneOf(p) }
}

const toneColor = (tone: MeterTone, t: ResolvedTheme, normal: string) => (tone === "error" ? t.error : tone === "warning" ? t.warning : normal)

/** `ctx 42%` for a card or the status bar; nothing when unknown. */
export function contextMeterSegs(a: MeterSource | undefined, t: ResolvedTheme): Seg[] {
  const m = contextMeter(a)
  if (!m) return []
  return [
    { text: "ctx ", fg: t.textSubtle },
    { text: `${m.pct}%`, fg: toneColor(m.tone, t, t.textMuted), ...(m.tone !== "normal" ? { bold: true } : {}) },
  ]
}

// ───────────────────────────── quota ─────────────────────────────

const WINDOW_NAMES: Record<string, string> = {
  five_hour: "5 h window",
  seven_day: "weekly window",
  seven_day_opus: "weekly Opus window",
  seven_day_sonnet: "weekly Sonnet window",
  seven_day_overage_included: "weekly window",
  overage: "extra usage",
}

/** "5 h window" / "weekly window" / "90 min window", from the label, the window length or the id. */
export function windowName(w: QuotaView["windows"][number]): string {
  if (w.label) return w.label
  if (WINDOW_NAMES[w.id]) return WINDOW_NAMES[w.id]!
  const m = w.windowMins
  if (m) {
    if (m === 10_080) return "weekly window"
    if (m % 1440 === 0) return `${m / 1440} d window`
    if (m % 60 === 0) return `${m / 60} h window`
    return `${m} min window`
  }
  return w.id.replace(/_/g, " ")
}

/** "18:27" today, "Mon 18:27" within a week, "Dec 24" later. Local time. */
export function formatReset(at: number, now: number): string {
  const d = new Date(at)
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  const n = new Date(now)
  if (d.toDateString() === n.toDateString()) return hm
  if (at - now < 6 * 86_400_000 && at > now) return `${d.toLocaleDateString("en-US", { weekday: "short" })} ${hm}`
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

/** "62% of 5 h window, resets 18:27" (a reset already past is left out: the number is stale). */
export function quotaWindowText(w: QuotaView["windows"][number], now: number): string {
  const reset = w.resetsAt !== undefined && w.resetsAt > now ? `, resets ${formatReset(w.resetsAt, now)}` : ""
  return `${Math.round(w.usedPct)}% of ${windowName(w)}${reset}`
}

/** One plain line per vendor: "Codex: 62% of 5 h window, resets 18:27 · 12% of weekly window". */
export function quotaText(q: QuotaView, now: number): string {
  const parts = [...q.windows].sort((a, b) => (a.windowMins ?? Infinity) - (b.windowMins ?? Infinity)).map((w) => quotaWindowText(w, now))
  const limited = q.status === "limited" ? " — limit reached" : ""
  return `${q.vendor}: ${parts.join(" · ") || "no windows reported"}${limited}`
}

/** The `/costs` overlay's "Rate limits" rows (empty when no adapter reported any). */
export function quotaLines(quota: Iterable<QuotaView>, now: number, t: ResolvedTheme): { segs: Seg[] }[] {
  const list = [...quota].filter((q) => q.windows.length || q.status === "limited").sort((a, b) => a.vendor.localeCompare(b.vendor))
  if (!list.length) return []
  const out: { segs: Seg[] }[] = [{ segs: [] }, { segs: [{ text: "Rate limits", fg: t.primary, bold: true }] }]
  for (const q of list) {
    const top = Math.max(0, ...q.windows.map((w) => w.usedPct))
    const tone = q.status === "limited" ? "error" : toneOf(top)
    out.push({ segs: [{ text: `  ${quotaText(q, now)}`, fg: toneColor(tone, t, t.text) }] })
  }
  return out
}
