/**
 * Learning from corrections, the daemon side: watches the event stream for the user correcting
 * the team (kernel/learn.ts detects it), offers "turn this into a rule?" in the inbox
 * (`learn.offered`), lets the lead refine the wording (propose_rule), and applies, dismisses or
 * undoes rules (`learn.resolved`). House rules take effect for the next worker at once.
 */
import {
  applyRule,
  type Correction,
  CorrectionDetector,
  correctionContext,
  dismissRule,
  type LearnedRule,
  type LearnTarget,
  listLearned,
  mechanicalRule,
  proposeRule,
  type RuleEdit,
  similarRules,
  suppressedBy,
  undoLearned,
  writableSkills,
} from "@batonsh/kernel"
import type { BatonEvent, LearnedRuleView, LearnOfferView } from "@batonsh/protocol"
import { newId } from "@batonsh/protocol"
import type { Runtime } from "./runtime.ts"

export const view = (l: LearnedRule): LearnedRuleView => ({ id: l.id, date: l.date, text: l.text, target: l.target, where: l.where, source: l.source })

export class Learning {
  private detector = new CorrectionDetector()

  constructor(private rt: Runtime) {}

  /** Every stored event (the runtime calls this; offers are emitted after the event settles). */
  observe(e: BatonEvent): void {
    if (e.type.startsWith("learn.")) return
    let c: Correction | undefined
    try {
      c = this.detector.observe(e)
    } catch {
      return
    }
    if (!c || !this.rt.config.learn.offer) return
    const found = c
    queueMicrotask(() => this.offer(found))
  }

  /** Offer a rule for a correction, unless it (or something much like it) was learned, dismissed, or is already offered. */
  offer(c: Correction): string | undefined {
    const p = proposeRule(c)
    const root = this.rt.projectRoot
    if (suppressedBy(root, p.text) || suppressedBy(root, c.quote)) return undefined
    if ([...this.rt.state.learnOffers.values()].some((o) => similarRules(o.text, p.text))) return undefined
    const offerId = newId("lrn")
    const context = correctionContext(c)
    this.rt.emit(
      {
        type: "learn.offered",
        data: {
          offerId,
          text: p.text,
          target: p.target,
          ...(p.rule ? { rule: p.rule } : {}),
          source: { kind: c.kind, quote: c.quote, ...(c.agent ? { agent: c.agent } : {}), ...(c.file ? { file: c.file } : {}), context },
        },
      },
      c.agentId,
    )
    this.tellLead(
      `The user corrected the team (${context}: "${c.quote}"). Baton offered to save it as a rule: "${p.text}" (${p.target}). If you can word it better — general enough to apply next time, with this project's real names — call propose_rule(text, target); the user confirms in the inbox. Otherwise do nothing.`,
    )
    return offerId
  }

  private tellLead(body: string) {
    if (!this.rt.config.learn.lead) return
    const lead = this.rt.orchestrator()
    if (!lead || lead.closing) return
    try {
      this.rt.send({ from: "baton", to: lead.info.agentId, body, kind: "system", delivery: "queue" })
    } catch {}
  }

  private open(offerId: string): LearnOfferView {
    const o = this.rt.state.learnOffers.get(offerId) ?? [...this.rt.state.learnOffers.values()].find((x) => x.offerId.startsWith(offerId))
    if (!o) throw new Error(`no learn offer ${offerId} (already applied or dismissed?)`)
    return o
  }

  /**
   * The lead's refinement (propose_rule): rewords the newest open offer (or `offerId`), or opens a
   * new one when none is open. The user still confirms.
   */
  propose(text: string, target: LearnTarget | undefined, by: string, offerId?: string): { offerId: string } {
    const clean = text.replace(/\s+/g, " ").trim().slice(0, 500)
    if (!clean) throw new Error("text is required")
    const offers = [...this.rt.state.learnOffers.values()].sort((a, b) => b.ts - a.ts)
    const o = offerId ? this.open(offerId) : offers[0]
    const rule: RuleEdit | undefined = mechanicalRule(clean) ?? (o?.rule && (target ?? o.target) === "rule" ? o.rule : undefined)
    const t: LearnTarget = target === "rule" && !rule ? "note" : (target ?? (rule ? "rule" : (o?.target ?? "note")))
    const id = o?.offerId ?? newId("lrn")
    this.rt.emit(
      {
        type: "learn.offered",
        data: {
          offerId: id,
          text: clean,
          target: t,
          ...(t === "rule" && rule ? { rule } : {}),
          ...(o?.skill ? { skill: o.skill } : {}),
          source: (o?.source as LearnedRule["source"] | undefined) ?? { kind: "message", quote: clean, context: `proposed by ${by}` },
          by,
        },
      },
      o?.agentId,
    )
    return { offerId: id }
  }

  /** The user confirmed: write it to the target and say so in the feed. */
  apply(offerId: string, opts: { target?: LearnTarget; text?: string; skill?: string } = {}): { learned: LearnedRuleView; warning?: string } {
    const o = this.open(offerId)
    const target = opts.target ?? o.target
    const text = opts.text?.trim() || o.text
    const rule =
      target === "rule" ? (opts.text?.trim() && opts.text.trim() !== o.text ? (mechanicalRule(text) ?? o.rule) : (o.rule ?? mechanicalRule(text))) : undefined
    const learned = applyRule(this.rt.projectRoot, {
      text,
      target,
      ...(rule ? { rule } : {}),
      ...((opts.skill ?? o.skill) ? { skill: opts.skill ?? o.skill } : {}),
      source: o.source as LearnedRule["source"],
    })
    // house rules hold for the next worker right away (the file is updated too)
    if (learned.rule) {
      const list = this.rt.config.rules[learned.rule.key]
      if (!list.includes(learned.rule.value)) list.push(learned.rule.value)
    }
    this.rt.emit(
      { type: "learn.resolved", data: { offerId: o.offerId, status: "applied", text: learned.text, target, where: learned.where, learnedId: learned.id } },
      o.agentId,
    )
    const warning =
      target === "note" && !this.rt.config.features.notes
        ? "team notes are off: new workers won't see it until you turn them on (/features notes on)"
        : undefined
    return { learned: view(learned), ...(warning ? { warning } : {}) }
  }

  /** Not a rule: drop the offer and don't offer anything much like it again. */
  dismiss(offerId: string): void {
    const o = this.open(offerId)
    dismissRule(this.rt.projectRoot, o.text, o.source.quote)
    this.rt.emit({ type: "learn.resolved", data: { offerId: o.offerId, status: "dismissed" } }, o.agentId)
  }

  list(): { learned: LearnedRuleView[]; skills: string[] } {
    return { learned: listLearned(this.rt.projectRoot).map(view), skills: writableSkills(this.rt.projectRoot) }
  }

  undo(id: string): LearnedRuleView {
    const l = undoLearned(this.rt.projectRoot, id)
    if (l.undo.kind === "rule") {
      const list = this.rt.config.rules[l.undo.key]
      const i = list.indexOf(l.undo.value)
      if (i >= 0) list.splice(i, 1)
    }
    this.rt.emit({ type: "learn.resolved", data: { offerId: l.id, status: "undone", text: l.text, target: l.target, where: l.where, learnedId: l.id } })
    return view(l)
  }

  /** The house rules that came from corrections (for the worker's "House rules" block). */
  learnedHouseRules(): { key: string; value: string; text: string }[] {
    return listLearned(this.rt.projectRoot)
      .filter((l) => l.rule)
      .map((l) => ({ key: l.rule!.key, value: l.rule!.value, text: l.text }))
  }
}
