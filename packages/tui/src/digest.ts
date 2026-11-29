/**
 * "While you were away" card: the kernel's run digest (`run.digest` / `digest()`: merges,
 * failures, results, spend, what waits on you now) turned into a card with jump keys, shown
 * when the user comes back after `ui.digest_after_s`.
 */
import { digest } from "@batonsh/kernel"
import type { BatonEvent, RunDigest } from "@batonsh/protocol"

/** Where a jump key leads. */
export type DigestJump =
  | { kind: "agent"; agentId: string }
  | { kind: "approvals" }
  | { kind: "questions" }
  | { kind: "plan" }
  | { kind: "timeline"; since: number }

export interface DigestLine {
  key: string
  text: string
  tone: "good" | "bad" | "warn" | "info"
  jump: DigestJump
}

/** Seconds away after which the card is shown (`ui.digest_after_s`, default 300; 0 = never). */
export function digestAfterS(ui: unknown): number {
  const v = ui && typeof ui === "object" ? (ui as Record<string, unknown>).digest_after_s : undefined
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 300
}

/** Whether coming back after `awayMs` deserves a card (long enough, and something happened or waits). */
export function shouldShowDigest(awayMs: number, afterS: number, d?: Pick<RunDigest, "empty">): boolean {
  if (afterS <= 0 || awayMs < afterS * 1000) return false
  return !d?.empty
}

/** The card's numbered lines: what needs you first, then what went wrong, then what landed. */
export function digestLines(d: RunDigest): DigestLine[] {
  const out: Omit<DigestLine, "key">[] = []
  const jumpTo = (agentId: string | undefined, fallback: DigestJump): DigestJump => (agentId ? { kind: "agent", agentId } : fallback)
  const n = (k: number, word: string) => `${k} ${word}${k === 1 ? "" : "s"}`
  if (d.questionsWaiting.length)
    out.push({
      text: `${n(d.questionsWaiting.length, "question")} waiting for you (${d.questionsWaiting.map((q) => q.agent).join(", ")})`,
      tone: "warn",
      jump: { kind: "questions" },
    })
  if (d.approvalsWaiting.length)
    out.push({
      text: `${n(d.approvalsWaiting.length, "approval")} waiting (${d.approvalsWaiting.map((q) => q.agent).join(", ")})`,
      tone: "warn",
      jump: { kind: "approvals" },
    })
  if (d.planWaiting) out.push({ text: "the plan is waiting for your go", tone: "warn", jump: { kind: "plan" } })
  for (const f of d.failed.slice(0, 4))
    out.push({ text: `${f.agent} failed${f.detail ? `: ${f.detail}` : ""}`, tone: "bad", jump: jumpTo(f.agentId, { kind: "timeline", since: d.since }) })
  for (const b of d.budget.filter((x) => x.exceeded).slice(0, 1))
    out.push({ text: `budget hit (${b.scope}: $${b.usedUsd.toFixed(2)} of $${b.limitUsd})`, tone: "bad", jump: { kind: "timeline", since: d.since } })
  for (const r of d.reviews.slice(0, 3))
    out.push({
      text: `${r.reviewer} ${r.verdict === "approve" ? "approved" : "asked for changes to"} ${r.agent}`,
      tone: r.verdict === "approve" ? "good" : "warn",
      jump: jumpTo(r.agentId, { kind: "timeline", since: d.since }),
    })
  if (d.merged.length)
    out.push({
      text: `merged: ${d.merged.map((m) => `${m.agent} (${m.files} file${m.files === 1 ? "" : "s"})`).join(", ")}`,
      tone: "good",
      jump: { kind: "timeline", since: d.since },
    })
  if (d.completed.length) out.push({ text: `done: ${d.completed.map((c) => c.agent).join(", ")}`, tone: "good", jump: { kind: "timeline", since: d.since } })
  return out.slice(0, 9).map((l, i) => ({ ...l, key: String(i + 1) }))
}

/** The digest from the daemon, or computed here from the events (replays, older daemons). */
export async function loadDigest(
  since: number,
  src: {
    call?: (method: "run.digest", params: { since: number }) => Promise<{ digest: RunDigest }>
    events?: () => readonly BatonEvent[] | Promise<readonly BatonEvent[]>
  },
): Promise<RunDigest | undefined> {
  if (src.call) {
    try {
      return (await src.call("run.digest", { since })).digest
    } catch {}
  }
  const events = await src.events?.()
  return events ? digest(events, since) : undefined
}

/**
 * Tracks focus: `blur(now)` when the terminal loses focus (or focus mode starts), `focus(now)`
 * when it comes back; `focus` returns the moment the user left when it was long enough ago.
 */
export class AwayTracker {
  private leftAt: number | undefined
  blur(now: number) {
    this.leftAt ??= now
  }
  focus(now: number, afterS: number): number | undefined {
    const left = this.leftAt
    this.leftAt = undefined
    if (left === undefined || afterS <= 0 || now - left < afterS * 1000) return undefined
    return left
  }
  get away(): boolean {
    return this.leftAt !== undefined
  }
}
