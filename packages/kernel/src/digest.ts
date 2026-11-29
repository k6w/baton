/**
 * While-you-were-away digest: what happened in a run since a moment — merges, failures, results,
 * reviews, cost — and what is waiting on you right now (questions, approvals, a plan). Pure: give
 * it the run's events (all of them: what's still open needs the whole history) and the moment.
 *
 *   "In 18 min: 2 merged · 1 failed (codex-2: tests) · $0.84 · 1 question waiting"
 */
import type { BatonEvent, DigestItem, RunDigest } from "@batonsh/protocol"

export type { DigestItem }
export type Digest = RunDigest

function firstLine(s: string, max = 60): string {
  const l = (s.split("\n").find((x) => x.trim()) ?? "").trim()
  return l.length > max ? `${l.slice(0, max - 1)}…` : l
}

/** A short reason for a failed result body ("result failed\nacceptance ✗ `bun test` …" → "acceptance ✗ `bun test` …"). */
function failWhy(body: string): string {
  const lines = body
    .split("\n")
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean)
  const check = lines.find((l) => /^house rules failed|^acceptance ✗|^UI evidence ✗/.test(l))
  return firstLine(check ?? lines[0] ?? "failed", 70)
}

function duration(ms: number): string {
  if (ms < 60_000) return "<1 min"
  const m = Math.round(ms / 60_000)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return `${h} h${m % 60 ? ` ${m % 60} min` : ""}`
}

export function digest(events: readonly BatonEvent[], since: number, until = events.at(-1)?.ts ?? since): Digest {
  const names = new Map<string, string>()
  const nameOf = (id: string | undefined) => (id ? (names.get(id) ?? id) : "run")
  const cost = new Map<string, number>()
  const costAt = new Map<string, number>()
  const questions = new Map<string, DigestItem>()
  const approvals = new Map<string, DigestItem>()
  let planWaiting = false
  const d: Omit<Digest, "empty" | "headline" | "costUsd" | "questionsWaiting" | "approvalsWaiting" | "planWaiting"> = {
    since,
    until,
    durationMs: Math.max(0, until - since),
    merged: [],
    failed: [],
    completed: [],
    reviews: [],
    spawned: [],
    exited: [],
    budget: [],
  }
  for (const e of events) {
    if (e.ts > until) break
    const after = e.ts >= since
    const aid = e.agentId
    switch (e.type) {
      case "agent.spawned":
        names.set(e.data.agentId, e.data.name)
        if (after && !e.data.isOrchestrator)
          d.spawned.push({ agentId: e.data.agentId, agent: e.data.name, ts: e.ts, ...(e.data.label ? { detail: e.data.label } : {}) })
        break
      case "agent.updated":
        if (aid && e.data.name) names.set(aid, e.data.name)
        break
      case "agent.exited":
        if (after && aid) {
          const reason = e.data.reason ?? (e.data.code ? `exit code ${e.data.code}` : "exited")
          d.exited.push({ agentId: aid, agent: nameOf(aid), detail: reason, ts: e.ts })
        }
        break
      case "usage.updated": {
        if (!aid) break
        const prev = cost.get(aid) ?? 0
        const next = e.data.mode === "delta" ? prev + (e.data.costUsd ?? 0) : (e.data.costUsd ?? prev)
        cost.set(aid, next)
        if (!after) costAt.set(aid, next)
        break
      }
      case "workspace.merge":
        if (!after) break
        if (e.data.status === "merged") d.merged.push({ agentId: aid, agent: nameOf(aid), files: e.data.files?.length ?? 0, ts: e.ts })
        else if (e.data.status === "failed" || e.data.status === "conflict")
          d.failed.push({
            agentId: aid,
            agent: nameOf(aid),
            detail: `merge ${e.data.status}${e.data.detail ? `: ${firstLine(e.data.detail, 50)}` : ""}`,
            ts: e.ts,
          })
        break
      case "bus.message":
        if (!after || e.data.kind !== "result") break
        if (/^result failed/.test(e.data.body)) d.failed.push({ agentId: e.data.from, agent: nameOf(e.data.from), detail: failWhy(e.data.body), ts: e.ts })
        else if (/^result ok/.test(e.data.body))
          d.completed.push({ agentId: e.data.from, agent: nameOf(e.data.from), detail: firstLine(e.data.body.split("\n").slice(1).join("\n"), 80), ts: e.ts })
        break
      case "review.verdict":
        if (after)
          d.reviews.push({
            agentId: e.data.author,
            agent: nameOf(e.data.author),
            reviewer: nameOf(e.data.reviewer),
            verdict: e.data.verdict,
            detail: firstLine(e.data.notes, 80),
            ts: e.ts,
          })
        break
      case "question.requested":
        if (aid) questions.set(e.data.requestId, { agentId: aid, agent: nameOf(aid), detail: firstLine(e.data.questions[0]?.question ?? "", 80), ts: e.ts })
        break
      case "question.answered":
        questions.delete(e.data.requestId)
        break
      case "permission.requested":
        if (aid) approvals.set(e.data.requestId, { agentId: aid, agent: nameOf(aid), detail: firstLine(e.data.title, 80), ts: e.ts })
        break
      case "permission.resolved":
        approvals.delete(e.data.requestId)
        break
      case "task.plan":
        planWaiting = e.data.status === "proposed"
        break
      case "budget.warn":
      case "budget.exceeded":
        if (after) d.budget.push({ scope: e.data.scope, usedUsd: e.data.usedUsd, limitUsd: e.data.limitUsd, exceeded: e.type === "budget.exceeded" })
        break
    }
  }
  let costUsd = 0
  for (const [id, c] of cost) costUsd += Math.max(0, c - (costAt.get(id) ?? 0))
  const questionsWaiting = [...questions.values()]
  const approvalsWaiting = [...approvals.values()]
  const parts: string[] = []
  if (d.merged.length) parts.push(`${d.merged.length} merged`)
  if (d.completed.length) parts.push(`${d.completed.length} done`)
  if (d.failed.length) {
    const f = d.failed[0] as DigestItem
    parts.push(`${d.failed.length} failed (${f.agent}${f.detail ? `: ${firstLine(f.detail, 30)}` : ""}${d.failed.length > 1 ? ", …" : ""})`)
  }
  if (d.reviews.length) {
    const ok = d.reviews.filter((r) => r.verdict === "approve").length
    parts.push(`${d.reviews.length} review${d.reviews.length === 1 ? "" : "s"}${ok ? ` (${ok} approved)` : ""}`)
  }
  if (costUsd >= 0.005) parts.push(`$${costUsd.toFixed(2)}`)
  if (d.budget.some((b) => b.exceeded)) parts.push("budget hit")
  if (questionsWaiting.length) parts.push(`${questionsWaiting.length} question${questionsWaiting.length === 1 ? "" : "s"} waiting`)
  if (approvalsWaiting.length) parts.push(`${approvalsWaiting.length} approval${approvalsWaiting.length === 1 ? "" : "s"} waiting`)
  if (planWaiting) parts.push("plan waiting for you")
  const empty = parts.length === 0 && !d.spawned.length && !d.exited.length
  const headline = `In ${duration(d.durationMs)}: ${parts.length ? parts.join(" · ") : "nothing new"}`
  return { ...d, costUsd, questionsWaiting, approvalsWaiting, planWaiting, empty, headline }
}

/** The digest as a few lines of text (for notes, exports, the web view). */
export function digestText(g: Digest): string {
  const lines = [g.headline]
  for (const m of g.merged) lines.push(`  ⎇ ${m.agent} merged ${m.files} file${m.files === 1 ? "" : "s"}`)
  for (const f of g.failed) lines.push(`  ✗ ${f.agent}${f.detail ? `: ${f.detail}` : ""}`)
  for (const c of g.completed) lines.push(`  ✓ ${c.agent}${c.detail ? `: ${c.detail}` : ""}`)
  for (const r of g.reviews) lines.push(`  ◇ ${r.reviewer} → ${r.agent}: ${r.verdict === "approve" ? "approved" : "changes requested"}`)
  for (const q of g.questionsWaiting) lines.push(`  ? ${q.agent} asks: ${q.detail ?? ""}`)
  for (const a of g.approvalsWaiting) lines.push(`  ◆ ${a.agent} wants: ${a.detail ?? ""}`)
  if (g.planWaiting) lines.push("  ▤ a plan is waiting for your approval")
  return lines.join("\n")
}
