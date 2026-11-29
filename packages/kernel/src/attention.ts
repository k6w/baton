/**
 * The "needs you" queue: everything across all agents that is waiting on the user, ordered
 * by urgency. Derived purely from RunState so the TUI, CLI and SDK agree.
 */
import type { RunState } from "./projection.ts"

export type AttentionKind =
  | "question"
  | "approval"
  | "spec"
  | "plan"
  | "failed"
  | "conflict"
  | "merge"
  | "stalled"
  | "looping"
  | "scope"
  | "budget"
  | "learn"
  | "leftovers"
  | "ready"

export interface AttentionItem {
  /** Stable identity across re-sorts: the request id for approvals, `kind:agentId` otherwise. */
  id: string
  kind: AttentionKind
  agentId?: string
  /** Request id (for approval and question items); the offer id for learn items. */
  requestId?: string
  /** Leftovers batch id (for leftovers items). */
  batchId?: string
  title: string
  detail?: string
  ts: number
}

const ORDER: AttentionKind[] = [
  "question",
  "approval",
  "spec",
  "plan",
  "failed",
  "conflict",
  "merge",
  "leftovers",
  "budget",
  "stalled",
  "looping",
  "scope",
  "learn",
  "ready",
]

/** The spec's goal: its first heading ("# Goal" sections give the line under them). */
export function specGoal(markdown: string): string | undefined {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")
  const i = lines.findIndex((l) => /^#{1,3}\s+\S/.test(l))
  if (i < 0) return undefined
  const h = (lines[i] ?? "")
    .replace(/^#+\s*/, "")
    .replace(/^spec(\.md)?\s*[:—-]\s*/i, "")
    .trim()
  if (!/^(goal|spec(\.md)?)$/i.test(h)) return h || undefined
  const next = lines.slice(i + 1).find((l) => l.trim())
  if (!next) return undefined
  // "# SPEC" then "## Goal": look further down
  return /^#/.test(next) ? specGoal(lines.slice(i + 1).join("\n")) : next.trim()
}

/** How the red run went, in a few words. */
export const RED_LABEL: Record<"red" | "passed" | "suspicious" | "skipped", string> = {
  red: "red ✓ (the tests fail before any work)",
  passed: "⚠ the tests already PASS — they test nothing new",
  suspicious: "⚠ red, but maybe for the wrong reason",
  skipped: "red run skipped",
}

export function attentionItems(run: RunState): AttentionItem[] {
  const out: Omit<AttentionItem, "id">[] = []
  const name = (id?: string) => (id ? (run.agents.get(id)?.name ?? "agent") : "baton")
  for (const q of run.questions.values()) {
    const first = q.questions[0]
    const more = q.questions.length > 1 ? ` (+${q.questions.length - 1} more)` : ""
    out.push({
      kind: "question",
      agentId: q.agentId,
      requestId: q.requestId,
      title: `${name(q.agentId)} asks: ${first?.question ?? "a question"}${more}`,
      detail: first?.header || undefined,
      ts: q.ts,
    })
  }
  for (const p of run.approvals.values())
    out.push({ kind: "approval", agentId: p.agentId, requestId: p.requestId, title: `${name(p.agentId)}: ${p.title}`, detail: p.detail, ts: p.ts })
  if (run.spec?.status === "proposed") {
    const sp = run.spec
    const goal = specGoal(sp.markdown)
    const red = sp.red ? RED_LABEL[sp.red.status] : ""
    out.push({
      kind: "spec",
      title: `Spec proposed${goal ? `: ${goal}` : ""} — ${sp.tests.length} test file${sp.tests.length === 1 ? "" : "s"}`,
      detail: [red, `acceptance: ${sp.command}`].filter(Boolean).join(" · "),
      ts: sp.ts,
    })
  }
  if (run.plan?.status === "proposed")
    out.push({ kind: "plan", title: `Plan proposed: ${run.tasks.size} tasks`, detail: "approve or reject it (ctrl+g)", ts: Date.now() })
  for (const a of run.agents.values()) {
    if (a.status === "error" || (a.status === "exited" && a.statusDetail && !/^(closed|killed|shutdown)$/.test(a.statusDetail)))
      out.push({ kind: "failed", agentId: a.agentId, title: `${a.name} failed`, detail: a.statusDetail, ts: a.lastEventAt ?? a.startedAt })
    if (a.attention?.reason === "scope" && a.status !== "exited")
      out.push({ kind: "scope", agentId: a.agentId, title: `${a.name} edited files outside its task`, detail: a.attention.detail, ts: a.attention.ts })
    else if (a.attention && a.status === "busy")
      out.push({
        kind: a.attention.reason,
        agentId: a.agentId,
        title: `${a.name} looks ${a.attention.reason === "stalled" ? "stuck" : "stuck in a loop"}`,
        detail: a.attention.detail,
        ts: a.attention.ts,
      })
  }
  for (const [agentId, w] of run.workspaces) {
    const a = run.agents.get(agentId)
    if (!a || a.status === "exited") continue
    if (w.conflicts.length)
      out.push({
        kind: "conflict",
        agentId,
        title: `${a.name} conflicts with ${name(w.conflicts[0]!.with)}`,
        detail: w.conflicts[0]!.files.join(", "),
        ts: w.merge?.ts ?? a.lastEventAt ?? 0,
      })
    if (w.merge && (w.merge.status === "failed" || w.merge.status === "conflict"))
      out.push({ kind: "merge", agentId, title: `Merge of ${a.name} ${w.merge.status}`, detail: w.merge.detail, ts: w.merge.ts })
    else if (w.files.length && a.status === "ready" && !w.conflicts.length)
      out.push({
        kind: "ready",
        agentId,
        title: `${a.name} finished — ${w.files.length} file${w.files.length === 1 ? "" : "s"} to review & merge`,
        ts: a.lastEventAt ?? 0,
      })
  }
  for (const b of run.leftovers.values()) {
    const n = b.procs.length
    out.push({
      kind: "leftovers",
      agentId: b.agentId,
      batchId: b.batchId,
      title: `${b.agent} left ${n === 1 ? "a program" : `${n} programs`} running`,
      detail: b.procs.map((p) => leftoverLabel(p)).join(" · "),
      ts: b.ts,
    })
  }
  for (const b of run.budgetHits)
    out.push({ kind: "budget", agentId: b.agentId, title: `Budget reached (${b.scope}): $${b.usedUsd.toFixed(2)} of $${b.limitUsd}`, ts: b.ts })
  for (const o of run.learnOffers.values())
    out.push({
      kind: "learn",
      agentId: o.agentId,
      requestId: o.offerId,
      title: `Turn this into a rule? ${o.text}`,
      detail: `${o.source.context ?? o.source.kind}: "${o.source.quote}"`,
      ts: o.ts,
    })
  const seen = new Map<string, number>()
  const withIds = out.map((it): AttentionItem => {
    const base =
      (it.kind === "approval" || it.kind === "question" || it.kind === "learn") && it.requestId
        ? it.requestId
        : it.kind === "leftovers" && it.batchId
          ? `leftovers:${it.batchId}`
          : `${it.kind}:${it.agentId ?? ""}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return { id: n ? `${base}#${n}` : base, ...it }
  })
  return withIds.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) || x.ts - y.ts)
}

/** 1.2 GB · 340 MB. */
function memLabel(bytes: number): string {
  const gb = bytes / 1024 ** 3
  if (gb >= 10) return `${gb.toFixed(0)} GB`
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/** 45 s · 12 min · 3 h · 2 d. */
export function ageLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.round(s / 60)} min`
  if (s < 86_400) return `${Math.round(s / 3600)} h`
  return `${Math.round(s / 86_400)} d`
}

/** "blender 1.2 GB · 12 min · :3000" — one program an agent left running. */
export function leftoverLabel(p: { name: string; rss: number; started?: number; ports?: number[] }, now = Date.now()): string {
  const parts = [`${p.name} ${memLabel(p.rss)}`]
  if (p.started) parts.push(ageLabel(now - p.started))
  if (p.ports?.length) parts.push(p.ports.map((x) => `:${x}`).join(" "))
  return parts.join(", ")
}

/** How long after the inbox list changes approve keys are ignored, so a keypress meant for one row can't land on
 *  the row that just moved under the cursor. Deny is never held back. */
export const APPROVE_GUARD_MS = 300

/** May an approve key act now? `lastChange` = when the list of items last changed. */
export function guardApprove(lastChange: number, now: number, windowMs = APPROVE_GUARD_MS): boolean {
  return now - lastChange >= windowMs
}

/** Keep the selection on the same item across re-sorts: find `selId`; if it is gone, stay at the old index (clamped). */
export function resolveSelection(items: readonly { id: string }[], selId: string | undefined, fallbackIndex: number): number {
  if (!items.length) return 0
  const i = selId === undefined ? -1 : items.findIndex((it) => it.id === selId)
  return i >= 0 ? i : Math.max(0, Math.min(fallbackIndex, items.length - 1))
}

/** Items that should count toward the status-bar badge (everything except "ready to merge" and learn offers). */
export function urgentCount(items: AttentionItem[]): number {
  return items.filter((i) => i.kind !== "ready" && i.kind !== "learn").length
}

/**
 * What to call an agent's status on screen. An agent waiting on its own question reports
 * `awaiting_approval` (adapters reuse it, and the watchdog must keep treating it as waiting on
 * you, not stuck) — but it is asking, not asking permission: that shows as "question".
 * An approval it also waits on wins (that is the one blocking it).
 */
export function displayStatus(run: Pick<RunState, "agents" | "questions" | "approvals">, agentId: string): string | undefined {
  const a = run.agents.get(agentId)
  if (!a) return undefined
  if (a.status === "exited") return a.status
  const asks = [...run.questions.values()].some((q) => q.agentId === agentId)
  const approval = [...run.approvals.values()].some((p) => p.agentId === agentId)
  if (asks && !approval) return "question"
  return a.status
}
