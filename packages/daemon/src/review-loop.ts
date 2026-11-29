/**
 * Auto-review loop: a worker's result doesn't go straight to the lead. Baton asks a reviewer
 * (a different adapter, or at least a different model), sends "changes requested" back to the
 * author, and repeats until the reviewer approves or `max_rounds` is reached. The lead gets ONE
 * result: the author's last one, with the verdict history on top.
 *
 * On for a worker with spawn_agent `review: true`, or for every writing worker the lead dispatches
 * when `workspace.review_loop` is set in the config (`{ max_rounds = 3 }`; `enabled = false` turns it off).
 */

import { extraKey, extraNumber } from "./extra-config.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"

export interface ReviewRound {
  round: number
  reviewer: string
  verdict: "approve" | "changes_requested" | "none"
  notes: string
}

interface Loop {
  author: string
  maxRounds: number
  round: number
  /** Who gets the combined result (the author's dispatchers). */
  targets: string[]
  history: ReviewRound[]
  phase: "author" | "review"
  /** The reviewer agent (reused for every round while it is alive). */
  reviewer?: string
  /** The reviewer was started by the loop: stopped when the loop ends. */
  ownReviewer?: boolean
  /** The author's latest result body (what the lead finally gets, under the history). */
  lastBody?: string
  /** The reviewer was reminded once to call submit_review. */
  reminded?: boolean
}

export const DEFAULT_MAX_ROUNDS = 3

/** "## Review loop: APPROVED in round 2/3" plus one line per round. */
export function historyBlock(history: ReviewRound[], maxRounds: number, final: "approved" | "not_approved" | "no_verdict" | "failed"): string {
  const last = history.at(-1)
  const head =
    final === "approved"
      ? `Review loop: APPROVED in round ${last?.round ?? 1}/${maxRounds}`
      : final === "not_approved"
        ? `Review loop: NOT APPROVED — changes still requested after ${history.length} round(s) (max ${maxRounds})`
        : final === "no_verdict"
          ? `Review loop: NO VERDICT — the reviewer stopped without one after ${history.length} round(s)`
          : `Review loop: stopped — the author's turn failed in round ${history.length + 1}`
  const rows = history.map((h) => {
    const v = h.verdict === "approve" ? "approved" : h.verdict === "changes_requested" ? "changes requested" : "no verdict"
    const notes = h.notes.trim().replace(/\s+/g, " ")
    return `- round ${h.round} · ${h.reviewer}: ${v}${notes ? ` — ${notes.length > 400 ? `${notes.slice(0, 400)}…` : notes}` : ""}`
  })
  return `## ${head}\n${rows.join("\n")}`
}

/** Verdict a reviewer wrote in its summary instead of calling submit_review. */
export function verdictInText(text: string): "approve" | "changes_requested" | undefined {
  // "no changes requested", "not requesting changes": the opposite of a request, so out they go first
  const t = text
    .slice(-1500)
    .replace(
      /(?:\b(?:no|nothing|zero|without|not|never)|n't)\s+(?:any\s+|further\s+|more\s+)?(?:changes?[ _](?:requested|needed|required)|request(?:ing|ed)?\s+(?:any\s+)?changes)\b/gi,
      " ",
    )
  if (/\b(?:verdict[:\s]*)?changes[ _]requested\b|\bREQUEST(?:ING)? CHANGES\b|\bverdict[:\s]+(?:reject|needs work)\b/i.test(t)) return "changes_requested"
  if (/\bverdict[:\s]+approved?\b/i.test(t) || /\bI approve\b|\bAPPROVED\b|\bLGTM\b/.test(t)) return "approve"
  return undefined
}

export class ReviewLoops {
  private loops = new Map<string, Loop>()
  /** Agents that asked for (true) or opted out of (false) a loop at spawn. */
  private wanted = new Map<string, boolean>()

  constructor(private rt: Runtime) {}

  /** spawn_agent `review:` for this worker. */
  setWanted(agentId: string, on: boolean | undefined) {
    if (on !== undefined) this.wanted.set(agentId, on)
  }

  /** The loop of an author, if one is running. */
  get(authorId: string): Readonly<Loop> | undefined {
    return this.loops.get(authorId)
  }

  private configured(): { on: boolean; maxRounds: number } {
    const { projectRoot, config } = this.rt
    const v = extraKey(projectRoot, config, "workspace.review_loop")
    const maxRounds = extraNumber(projectRoot, config, "workspace.review_loop.max_rounds", DEFAULT_MAX_ROUNDS, 1, 10)
    if (v === undefined || v === false) return { on: false, maxRounds }
    if (typeof v === "number") return { on: v > 0, maxRounds: Math.min(10, Math.max(1, Math.round(v))) }
    if (v && typeof v === "object" && (v as Record<string, unknown>).enabled === false) return { on: false, maxRounds }
    return { on: true, maxRounds }
  }

  /** Does this author's result go through a review loop? */
  private applies(a: AgentRuntime): boolean {
    if (a.info.isOrchestrator || a.info.access === "read-only" || a.info.role === "reviewer") return false
    const w = this.wanted.get(a.info.agentId)
    if (w !== undefined) return w
    return this.configured().on
  }

  /**
   * An author's result is ready (`body` is what would go to `targets`). Returns true when the loop
   * takes it (the caller sends nothing).
   */
  onAuthorResult(a: AgentRuntime, outcome: "ok" | "failed" | "interrupted", body: string, targets: string[]): boolean {
    const id = a.info.agentId
    let loop = this.loops.get(id)
    if (!loop) {
      if (outcome !== "ok" || !this.applies(a)) return false
      loop = { author: id, maxRounds: this.configured().maxRounds, round: 0, targets, history: [], phase: "author" }
      this.loops.set(id, loop)
    }
    loop.lastBody = body
    if (outcome !== "ok") {
      this.finish(loop, "failed")
      return true
    }
    loop.round++
    loop.phase = "review"
    loop.reminded = false
    void this.requestRound(a, loop)
    return true
  }

  private async requestRound(a: AgentRuntime, loop: Loop) {
    const reviewer = loop.reviewer ? this.rt.agents.get(loop.reviewer) : undefined
    const reuse = reviewer && !reviewer.closing ? reviewer.info.name : undefined
    try {
      let preferred = reuse
      let model: string | undefined
      if (!preferred) {
        const pick = await this.pickReviewer(a)
        preferred = pick.adapter
        model = pick.model
      }
      const r = await this.rt.collab.requestReview(a.info.agentId, {
        reviewer: preferred,
        ...(model ? { model } : {}),
        round: { n: loop.round, max: loop.maxRounds, previous: loop.history.at(-1)?.notes },
      })
      const rid = this.rt.findAgent(r.reviewer)?.info.agentId
      if (!reuse && rid) {
        loop.reviewer = rid
        loop.ownReviewer = true
      }
      this.rt.emit(
        { type: "orch.note", data: { level: "info", text: `review loop ${a.info.name}: round ${loop.round}/${loop.maxRounds} — ${r.reviewer} is reviewing` } },
        a.info.agentId,
      )
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      loop.history.push({ round: loop.round, reviewer: "(none)", verdict: "none", notes: `could not start a review: ${why}` })
      this.finish(loop, "no_verdict")
    }
  }

  /** A different vendor than the author's; failing that, the same adapter on a different model. */
  private async pickReviewer(a: AgentRuntime): Promise<{ adapter: string; model?: string }> {
    const adapter = await this.rt.collab.pickReviewer(a)
    if (adapter !== a.info.adapter) return { adapter }
    // no other vendor here: another model of the same agent, if it has one
    const models = a.caps.models ?? []
    const other = models.find((m) => m !== a.info.model)
    return { adapter, ...(other ? { model: other } : {}) }
  }

  /** submit_review came in. Returns true when the loop handles the verdict (no other notification). */
  onVerdict(authorId: string, reviewerId: string, verdict: "approve" | "changes_requested", notes: string): boolean {
    const loop = this.loops.get(authorId)
    if (loop?.phase !== "review") return false
    const reviewer = this.rt.agents.get(reviewerId)?.info.name ?? reviewerId
    loop.reviewer = reviewerId
    loop.history.push({ round: loop.round, reviewer, verdict, notes })
    this.rt.emit(
      {
        type: "orch.note",
        data: {
          level: verdict === "approve" ? "info" : "warn",
          text: `review loop ${this.rt.agents.get(authorId)?.info.name ?? authorId}: round ${loop.round}/${loop.maxRounds} ${verdict === "approve" ? "approved" : "changes requested"}`,
        },
      },
      authorId,
    )
    if (verdict === "approve") {
      this.finish(loop, "approved")
      return true
    }
    if (loop.round >= loop.maxRounds) {
      this.finish(loop, "not_approved")
      return true
    }
    const author = this.rt.agents.get(authorId)
    if (!author || author.closing) {
      this.finish(loop, "not_approved")
      return true
    }
    loop.phase = "author"
    // the author's next result comes back through the loop
    for (const t of loop.targets) author.resultTo.add(t)
    try {
      this.rt.send({
        from: reviewerId,
        to: authorId,
        kind: "request",
        delivery: "queue",
        body: `Review round ${loop.round}/${loop.maxRounds} from ${reviewer}: changes requested.\n${notes}\n\nFix these, run the checks, then finish with a short summary of what you changed — it goes back to ${reviewer} for another look.`,
      })
    } catch {
      this.finish(loop, "not_approved")
    }
    return true
  }

  /**
   * A reviewer's turn ended. A loop reviewer without a verdict: a verdict in its text counts; else
   * it's reminded once to call submit_review; then the loop stops without a verdict.
   */
  onReviewerTurn(reviewer: AgentRuntime, outcome: "ok" | "failed" | "interrupted", text: string): boolean {
    const loop = [...this.loops.values()].find((l) => l.reviewer === reviewer.info.agentId && l.phase === "review")
    if (!loop) return false
    // the verdict came during the turn (onVerdict moved the loop on)
    if (loop.history.some((h) => h.round === loop.round)) return true
    const v = outcome === "ok" ? verdictInText(text) : undefined
    if (v) {
      this.onVerdict(loop.author, reviewer.info.agentId, v, text.trim().slice(-1500))
      return true
    }
    if (outcome === "ok" && !reviewer.closing && !loop.reminded) {
      loop.reminded = true
      try {
        this.rt.send({
          from: "baton",
          to: reviewer.info.agentId,
          kind: "chat",
          body: 'You ended your turn without a verdict. Call the baton tool submit_review with verdict "approve" or "changes_requested" and your notes.',
        })
        return true
      } catch {}
    }
    loop.history.push({ round: loop.round, reviewer: reviewer.info.name, verdict: "none", notes: text.trim().slice(0, 400) })
    this.finish(loop, "no_verdict")
    return true
  }

  /**
   * A reviewer exited. One that was busy already reported through `onReviewerTurn`; one that exited
   * idle (killed, crashed between turns) would leave its loop waiting forever: it ends without a verdict.
   */
  onReviewerExit(reviewer: AgentRuntime, reason: string) {
    for (const loop of [...this.loops.values()]) {
      if (loop.reviewer !== reviewer.info.agentId || loop.phase !== "review") continue
      if (loop.history.some((h) => h.round === loop.round)) continue
      loop.history.push({ round: loop.round, reviewer: reviewer.info.name, verdict: "none", notes: `the reviewer exited (${reason}) without a verdict` })
      this.finish(loop, "no_verdict")
    }
  }

  /** Is this agent a loop's reviewer whose review is still open? */
  isOpenReviewer(agentId: string): boolean {
    return [...this.loops.values()].some((l) => l.reviewer === agentId && l.phase === "review")
  }

  private finish(loop: Loop, final: "approved" | "not_approved" | "no_verdict" | "failed") {
    this.loops.delete(loop.author)
    const author = this.rt.agents.get(loop.author)
    author?.resultTo.clear()
    const name = author?.info.name ?? loop.author
    const body = loop.lastBody ?? `result failed\n(${name} reported nothing)`
    // the author's result header stays first (clients parse "result ok (+n −m)"), the history under it
    const nl = body.indexOf("\n")
    const head = nl >= 0 ? body.slice(0, nl) : body
    const rest = nl >= 0 ? body.slice(nl + 1) : ""
    const combined = `${head}\n${historyBlock(loop.history, loop.maxRounds, final)}\n\n${rest}`
    for (const t of loop.targets) {
      const target = this.rt.agents.get(t)
      if (!target || target.closing) continue
      try {
        this.rt.send({ from: loop.author, to: t, body: combined, kind: "result", delivery: "queue" })
      } catch {}
    }
    this.rt.emit(
      {
        type: "orch.note",
        data: {
          level: final === "approved" ? "info" : "warn",
          text: `review loop ${name}: ${final === "approved" ? "approved" : final === "not_approved" ? "not approved" : final === "no_verdict" ? "no verdict" : "author failed"} after ${loop.history.length} round(s)`,
        },
      },
      loop.author,
    )
    if (loop.reviewer) this.rt.collab.closeReviewsBy(loop.reviewer)
    if (loop.ownReviewer && loop.reviewer) {
      const rid = loop.reviewer
      // its turn may still be ending: stop it once the result is out
      setTimeout(() => void this.rt.kill(rid).catch(() => {}), 0)
    }
  }
}
