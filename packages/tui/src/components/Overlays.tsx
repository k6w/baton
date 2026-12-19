/** Modal overlays: command palette, approvals inbox, help. */

import {
  type AlwaysAllowRequest,
  type AttentionItem,
  type AttentionKind,
  alwaysAllowRule,
  attentionItems,
  formatRule,
  guardApprove,
  mechanicalRule,
  resolveSelection,
} from "@batonsh/kernel"
import type { InputRenderable } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { editInEditor } from "../editor.ts"
import { composerConfig } from "../input-history.ts"
import { keyString } from "../keymap.ts"
import { type LeftoverForm, leftoverCard, leftoverKey, newLeftoverForm } from "../leftovers.ts"
import { clip, clipLine, type Line, type Seg, width as sw, wrap } from "../lines.ts"
import { type PreviewDoc, type PreviewFn, renderPreview } from "../palette-preview.ts"
import { draftAnswer, formKey, isPicked, newForm, type QuestionForm } from "../question-form.ts"
import { SPEC_KEYS, specCard } from "../spec-card.ts"
import { EmptyState, Modal, selectRow } from "../ui/Modal.tsx"
import { maskRef } from "../ui/mask-input.ts"
import { segs, toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { keycap } from "../ui/widgets.ts"

/** What the keys do on an approval (A saves a session rule; p one in the project's config). */
export const APPROVAL_KEYS = "a allow · A always (rule for this session) · p always, for the project · d deny · r deny, saying why · D never · s stop turn"
/** …and on a plan waiting for approval. */
export const PLAN_KEYS = "a approve the plan (it starts) · r ask for changes, saying what · d decline · s stop turn"

export interface PaletteItem {
  id: string
  label: string
  detail?: string
  keys?: string
  run: () => void
  /** What running it would do (read-only, loaded when the entry is selected). */
  preview?: PreviewFn
}

export { EmptyState, emptyState, Modal, selectRow } from "../ui/Modal.tsx"

function fuzzy(q: string, s: string): number {
  if (!q) return 1
  const a = q.toLowerCase()
  const b = s.toLowerCase()
  if (b.includes(a)) return 100 - b.indexOf(a)
  let i = 0
  let score = 0
  for (const ch of b) {
    if (ch === a[i]) {
      i++
      score++
      if (i === a.length) return score
    }
  }
  return 0
}

type ListItem = { label: Seg[]; detail?: string; right?: string }

/** The rows of a list with a selection (kept in view), as lines `width` wide, in the shared Modal row style. */
export function listLines(
  t: ReturnType<ReturnType<typeof useUi>["theme"]>,
  items: ListItem[],
  selected: number,
  width: number,
  height: number,
  ascii = false,
): Line[] {
  const start = Math.max(0, Math.min(selected - Math.floor(height / 2), items.length - height))
  return items.slice(start, start + height).map((it, i) => selectRow(t, { ...it, active: start + i === selected, width, ascii }))
}

export function ListView(props: { items: ListItem[]; selected: number; width: number; height: number }) {
  const ui = useUi()
  // a single padded text block — per-row reactive texts accumulate stale chunks on update
  const lines = (): Line[] => listLines(ui.theme(), props.items, props.selected, props.width, props.height, ui.prefs.icons === "ascii")
  return <Txt height={props.height} wrapMode="none" value={toStyled(lines(), props.width, props.height)} />
}

/** Narrowest terminal that shows the palette's preview pane beside the list. */
export const PREVIEW_MIN_WIDTH = 100
/** How long the selection rests on an entry before its preview loads. */
export const PREVIEW_DELAY_MS = 120
const LIST_W = 52
const BODY_H = 17

/**
 * The command palette. Consequential entries carry a preview (what merging, killing, forking,
 * switching autonomy… would do): loaded lazily for the selected entry, the previous load cancelled,
 * shown beside the list when the terminal is wide enough. tab / shift+enter toggles the pane.
 */
export function CommandPalette(props: { items: PaletteItem[]; onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [query, setQuery] = createSignal("")
  const [sel, setSel] = createSignal(0)
  const [paneOn, setPaneOn] = createSignal(true)
  const filtered = createMemo(() =>
    props.items
      .map((it) => ({ it, s: Math.max(fuzzy(query(), it.label), fuzzy(query(), it.detail ?? "") / 2) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.it),
  )
  const current = () => filtered()[sel()]
  // a memo: the entries are rebuilt on every run event, the preview reloads only when the selection moves
  const currentId = createMemo(() => current()?.id)
  const fits = () => dims().width >= PREVIEW_MIN_WIDTH && dims().height >= 16
  const showPane = () => paneOn() && fits()
  const width = () => (showPane() ? Math.min(dims().width - 4, 120) : 72)
  const listW = () => (showPane() ? LIST_W : width() - 4)
  const paneW = () => Math.max(0, width() - 4 - LIST_W - 3)

  // the selected entry's preview: lazy, cached per entry, a newer selection cancels the load
  const [doc, setDoc] = createSignal<{ id: string; state: "idle" | "loading" | "error"; doc?: PreviewDoc; error?: string }>({ id: "", state: "idle" })
  const cache = new Map<string, PreviewDoc>()
  let ctl: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    ctl?.abort()
    ctl = undefined
    if (timer) clearTimeout(timer)
    timer = undefined
  }
  createEffect(
    on([currentId, showPane], ([id, visible]) => {
      cancel()
      const it = current()
      if (!visible || !it || !id) return
      if (!it.preview) return void setDoc({ id, state: "idle" })
      const hit = cache.get(id)
      if (hit) return void setDoc({ id, state: "idle", doc: hit })
      setDoc({ id, state: "loading" })
      const c = new AbortController()
      ctl = c
      const preview = it.preview
      // a short pause first: scrolling through the list doesn't start a load per row
      timer = setTimeout(() => {
        timer = undefined
        Promise.resolve()
          .then(() => preview(c.signal))
          .then(
            (d) => {
              if (c.signal.aborted) return
              cache.set(id, d)
              setDoc({ id, state: "idle", doc: d })
            },
            (e) => {
              if (!c.signal.aborted) setDoc({ id, state: "error", error: e instanceof Error ? e.message : String(e) })
            },
          )
      }, PREVIEW_DELAY_MS)
    }),
  )
  onCleanup(cancel)

  const runSelected = () => {
    const it = current()
    cancel()
    props.onClose()
    it?.run()
  }
  useKeyboard((k) => {
    const n = filtered().length
    const enter = k.name === "return" || k.name === "enter"
    if (k.name === "escape") props.onClose()
    else if (k.name === "down" || (k.ctrl && k.name === "n")) setSel((s) => (n ? (s + 1) % n : 0))
    else if (k.name === "up" || (k.ctrl && k.name === "p")) setSel((s) => (n ? (s - 1 + n) % n : 0))
    else if (k.name === "tab" || (enter && k.shift)) {
      if (!fits()) ui.toast(`the preview needs a terminal at least ${PREVIEW_MIN_WIDTH} columns wide`, "warn")
      else setPaneOn((v) => !v)
    } else if (enter) runSelected()
  })

  const body = createMemo((): Line[] => {
    const t = ui.theme()
    const items = filtered().map((it) => ({ label: [{ text: it.label, fg: t.text }], detail: it.detail, right: it.keys }))
    const list = listLines(t, items, sel(), listW(), BODY_H, ui.prefs.icons === "ascii")
    if (!showPane()) return list
    const d = doc()
    const mine = d.id === current()?.id
    const pane = renderPreview(mine ? d.doc : undefined, mine ? d.state : current()?.preview ? "loading" : "idle", t, paneW(), BODY_H, d.error)
    const out: Line[] = []
    for (let i = 0; i < BODY_H; i++) {
      const l = clipLine(list[i] ?? { segs: [] }, listW())
      const used = l.segs.reduce((n, s) => n + sw(s.text), 0)
      out.push({
        segs: [...l.segs, { text: " ".repeat(Math.max(0, listW() - used)), bg: l.bg }, { text: " │ ", fg: t.borderSubtle }, ...(pane[i]?.segs ?? [])],
      })
    }
    return out
  })
  const hint = () => (fits() ? `↑↓ select · enter run · tab ${showPane() ? "hide" : "show"} preview · esc close` : "↑↓ select · enter run · esc close")
  return (
    <Modal title="Commands" icon="commands" context={`${filtered().length}`} width={width()} height={22} hint={hint()}>
      <box height={1} flexDirection="row">
        <Txt wrapMode="none" value={segs({ text: "› ", fg: ui.theme().primary, bold: true })} />
        <input
          ref={(r: InputRenderable) => maskRef(r, () => ui.theme().textSubtle)}
          flexGrow={1}
          focused
          placeholder="type to search commands, themes, agents…"
          backgroundColor="transparent"
          focusedBackgroundColor="transparent"
          textColor={ui.theme().text}
          focusedTextColor={ui.theme().text}
          placeholderColor={ui.theme().textSubtle}
          onInput={(v: string) => {
            setQuery(v)
            setSel(0)
          }}
        />
      </box>
      <Txt wrapMode="none" value={segs({ text: "─".repeat(Math.max(0, width() - 4)), fg: ui.theme().borderSubtle })} />
      <Txt height={BODY_H} wrapMode="none" value={toStyled(body(), width() - 4, BODY_H)} />
    </Modal>
  )
}

const KIND_STYLE: Record<AttentionKind, { glyph: string; token: "warning" | "error" | "info" | "success" | "accent" }> = {
  question: { glyph: "?", token: "accent" },
  approval: { glyph: "?", token: "warning" },
  spec: { glyph: "§", token: "accent" },
  plan: { glyph: "◆", token: "warning" },
  failed: { glyph: "✗", token: "error" },
  conflict: { glyph: "▲", token: "warning" },
  merge: { glyph: "✗", token: "error" },
  budget: { glyph: "$", token: "error" },
  leftovers: { glyph: "◇", token: "warning" },
  stalled: { glyph: "‖", token: "warning" },
  looping: { glyph: "↻", token: "warning" },
  scope: { glyph: "↗", token: "warning" },
  learn: { glyph: "✎", token: "info" },
  ready: { glyph: "✓", token: "success" },
}

const KIND_LABEL: Record<AttentionKind, string> = {
  question: "question",
  approval: "approval",
  spec: "spec to approve",
  plan: "plan",
  failed: "failed",
  conflict: "conflict",
  merge: "merge failed",
  budget: "budget",
  leftovers: "left running",
  stalled: "stuck?",
  looping: "looping?",
  scope: "out of scope",
  ready: "ready to merge",
  learn: "learned",
}

export function attentionGlyph(kind: AttentionKind): { glyph: string; token: "warning" | "error" | "info" | "success" | "accent" } {
  return KIND_STYLE[kind]
}

/**
 * Inbox: everything waiting on you across all agents — approvals (answer in place), plans,
 * failures, conflicts, stuck agents, finished work to merge. Enter jumps to the item.
 */
export function Inbox(props: { onClose: () => void; onJump: (item: AttentionItem) => void; onPrefill?: (text: string) => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const renderer = useRenderer()
  const items = createMemo(() => {
    ui.version()
    return attentionItems(ui.run)
  })
  // The selection follows the item, not the row: the list re-sorts on every event. It opens on the first item —
  // the oldest approval when there is one (approvals sort first, oldest first).
  const [selId, setSelId] = createSignal<string | undefined>(items()[0]?.id)
  const idsOf = (its: AttentionItem[]) => its.map((i) => i.id).join(" ")
  let lastIds = idsOf(items())
  let lastIdx = 0
  /** When the set or order of items last changed (approve keys wait a moment after that). */
  let lastChange = 0
  const selIndex = createMemo(() => {
    const its = items()
    const ids = idsOf(its)
    if (ids !== lastIds) {
      lastIds = ids
      lastChange = Date.now()
    }
    lastIdx = resolveSelection(its, selId(), lastIdx)
    return lastIdx
  })
  const current = () => items()[selIndex()]
  const move = (d: 1 | -1) => {
    const its = items()
    if (its.length) setSelId(its[(selIndex() + d + its.length) % its.length]!.id)
  }
  const respond = async (kind: "allow_once" | "allow_always" | "reject_once" | "reject_always") => {
    const it = current()
    if (it?.kind !== "approval" || !ui.client) return
    // the row under the cursor just changed: an approve key may have been meant for something else (deny is instant)
    if (kind.startsWith("allow") && !guardApprove(lastChange, Date.now())) {
      // say so instead of ignoring the key: the list moved under you
      ui.toast("the list just changed — check the selection and press again", "warn")
      return
    }
    const p = ui.run.approvals.get(it.requestId!)
    if (!p) return
    const opt = p.options.find((o) => o.kind === kind) ?? p.options.find((o) => o.kind.startsWith(kind.split("_")[0]!))
    try {
      await ui.client.respond(p.agentId, p.requestId, opt?.optionId ?? null)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    // only close if the inbox is still what's open (the user may have moved on meanwhile)
    if (items().length <= 1 && ui.overlay() === "inbox") props.onClose()
  }
  /**
   * A / p save a rule: one broader than the exact request (the agent's `Bash(git:*)` for one git
   * command) is confirmed by pressing the same key once more. True when this press only asked.
   */
  const [confirming, setConfirming] = createSignal<{ id: string; key: string }>()
  const askFirst = (requestId: string, key: "A" | "p"): boolean => {
    const p = ui.run.approvals.get(requestId)
    const { rule, broader } = p ? alwaysAllowRule(p) : { rule: undefined, broader: false }
    const c = confirming()
    if (!rule || !broader || (c?.id === requestId && c.key === key)) {
      setConfirming(undefined)
      return false
    }
    setConfirming({ id: requestId, key })
    ui.toast(`${key} again to save "${formatRule(rule).replace(/\s+/g, " ")}" — it allows more than this request`, "warn")
    return true
  }
  /** p: allow it and save a rule in the project's config (.baton/config.toml) so ones like it are allowed. */
  const allowForProject = async (requestId: string) => {
    const p = ui.run.approvals.get(requestId)
    if (!p || !ui.client) return
    if (p.plan) return ui.toast(PLAN_KEYS, "warn")
    if (!guardApprove(lastChange, Date.now())) return ui.toast("the list just changed — check the selection and press again", "warn")
    try {
      const r = await ui.client.submit(`/permissions allow ${requestId} --project`)
      if (r.output) ui.toast(r.output)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    if (items().length <= 1 && ui.overlay() === "inbox") props.onClose()
  }
  /** A (always, this session) or p (always, the project's config), once a broader rule is confirmed. */
  const always = (requestId: string, key: "A" | "p") => {
    if (askFirst(requestId, key)) return
    if (key === "A") void respond("allow_always")
    else void allowForProject(requestId)
  }
  /** Stop that agent's turn and deny the request (it stops instead of trying another way). */
  const stopTurn = async () => {
    const it = current()
    if (it?.kind !== "approval" || !ui.client) return
    const p = ui.run.approvals.get(it.requestId!)
    if (!p) return
    const name = ui.run.agents.get(p.agentId)?.name ?? "agent"
    const deny = p.options.find((o) => o.kind === "reject_once") ?? p.options.find((o) => o.kind.startsWith("reject"))
    try {
      // interrupt first: a denial alone lets the turn go on (and maybe finish) before the stop lands
      await ui.client.interrupt(p.agentId)
      if (ui.run.approvals.has(p.requestId)) await ui.client.respond(p.agentId, p.requestId, deny?.optionId ?? null).catch(() => undefined)
      ui.toast(`denied and stopped ${name}'s turn`)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    if (items().length === 0 && ui.overlay() === "inbox") props.onClose()
  }
  // ── typed text: a learn offer's wording (e), or why you deny an approval (r) ──
  const [typing, setTyping] = createSignal<{ id: string; kind: "rule" | "reason"; text: string } | undefined>()
  /** Picking which project skill a learned rule goes to (s with hand-written skills around). */
  const [skillPick, setSkillPick] = createSignal<{ id: string; skills: string[] } | undefined>()
  /** Edited wording per offer (kept until applied). */
  const [edits, setEdits] = createSignal(new Map<string, string>())
  const learnText = (id: string) => edits().get(id) ?? ui.run.learnOffers.get(id)?.text ?? ""
  const setEdit = (id: string, text: string | undefined) => {
    const m = new Map(edits())
    if (text === undefined) m.delete(id)
    else m.set(id, text)
    setEdits(m)
  }
  const learn = async (id: string, target: "note" | "skill" | "rule", skill?: string) => {
    const o = ui.run.learnOffers.get(id)
    if (!o || !ui.client) return
    const text = learnText(id)
    if (target === "rule" && !o.rule && !mechanicalRule(text))
      return ui.toast("not a mechanical rule (a commit-message pattern or a path): n note or s skill", "warn")
    try {
      const r = await ui.client.call("learn.apply", { offerId: id, target, ...(edits().has(id) ? { text } : {}), ...(skill ? { skill } : {}) })
      setEdit(id, undefined)
      ui.toast(`learned: ${r.learned.text} (${r.learned.where})${r.warning ? ` — ${r.warning}` : ""}`, r.warning ? "warn" : "info")
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    if (items().length === 0 && ui.overlay() === "inbox") props.onClose()
  }
  const toSkill = async (id: string) => {
    let skills: string[] = []
    try {
      skills = (await ui.client?.call("learn.list", {}))?.skills ?? []
    } catch {}
    const others = skills.filter((x) => x !== "house-style")
    if (!others.length) return void learn(id, "skill")
    setSkillPick({ id, skills: ["house-style", ...others].slice(0, 9) })
  }
  const dismissOffer = async (id: string) => {
    try {
      await ui.client?.call("learn.dismiss", { offerId: id })
      setEdit(id, undefined)
      ui.toast("dismissed — Baton won't offer that again")
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    if (items().length === 0 && ui.overlay() === "inbox") props.onClose()
  }
  const denyWithReason = async (requestId: string, reason: string) => {
    const p = ui.run.approvals.get(requestId)
    if (!p || !ui.client) return
    const deny = p.options.find((o) => o.kind === "reject_once") ?? p.options.find((o) => o.kind.startsWith("reject"))
    try {
      await ui.client.call("permission.respond", { agentId: p.agentId, requestId, optionId: deny?.optionId ?? null, reason })
      ui.toast("denied — the agent was told why")
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    if (items().length === 0 && ui.overlay() === "inbox") props.onClose()
  }
  /** A key while typing: enter saves, esc cancels; everything else edits the text. */
  const typingKey = (k: { name?: string; sequence?: string; ctrl?: boolean; meta?: boolean }) => {
    const cur = typing()
    if (!cur) return
    if (k.name === "escape") return void setTyping(undefined)
    if (k.name === "return" || k.name === "enter") {
      setTyping(undefined)
      const text = cur.text.replace(/\s+/g, " ").trim()
      if (cur.kind === "rule") {
        if (text) setEdit(cur.id, text)
        ui.toast("rule text updated — n note · s skill · r rule")
      } else if (text) void denyWithReason(cur.id, text)
      return
    }
    if (k.name === "backspace") return void setTyping({ ...cur, text: cur.text.slice(0, -1) })
    if (k.ctrl && k.name === "u") return void setTyping({ ...cur, text: "" })
    if (k.sequence && !k.ctrl && !k.meta && [...k.sequence].every((c) => c >= " ")) setTyping({ ...cur, text: cur.text + k.sequence })
  }

  // ── the spec-first card: approve, request changes, edit SPEC.md, open the tests ──
  const [openTests, setOpenTests] = createSignal<ReadonlySet<number>>(new Set())
  let editingSpec = false
  const specKey = (ks: string): boolean => {
    const sp = ui.run.spec
    if (sp?.status !== "proposed" || !ui.client) return false
    if (ks === "a" || ks === "y") {
      if (!guardApprove(lastChange, Date.now())) {
        ui.toast("the list just changed — check the selection and press again", "warn")
        return true
      }
      void ui.client
        .call("spec.decide", { approved: true })
        .then(() => ui.toast("spec approved — the tests are the workers' acceptance now"))
        .catch((e: unknown) => ui.toast(e instanceof Error ? e.message : String(e), "error"))
      return true
    }
    if (ks === "r" || ks === "d" || ks === "n") {
      // notes are typed in the composer: /spec changes <what to change>
      props.onClose()
      props.onPrefill?.("/spec changes ")
      return true
    }
    if (ks === "e") {
      if (editingSpec) return true
      editingSpec = true
      const client = ui.client
      void editInEditor(sp.markdown, { renderer, editor: { configured: composerConfig(ui.config.ui).editor }, name: "SPEC.md" })
        .then((md) =>
          md.trim() && md.trim() !== sp.markdown.trim()
            ? client.call("spec.edit", { markdown: md }).then(() => ui.toast("SPEC.md updated — approve it when it reads right"))
            : undefined,
        )
        .catch((e: unknown) => ui.toast(e instanceof Error ? e.message : String(e), "warn"))
        .finally(() => {
          editingSpec = false
        })
      return true
    }
    if (ks === "t" || ks === "return" || ks === "enter") {
      const all = sp.tests.map((_, i) => i)
      setOpenTests((cur) => (cur.size === all.length ? new Set<number>() : new Set(all)))
      return true
    }
    if (/^[1-9]$/.test(ks)) {
      const i = Number(ks) - 1
      if (i >= sp.tests.length) return true
      setOpenTests((cur) => {
        const next = new Set(cur)
        if (next.has(i)) next.delete(i)
        else next.add(i)
        return next
      })
      return true
    }
    return false
  }
  // ── questions: answered in a card right here ──
  const forms = new Map<string, QuestionForm>()
  const [formVersion, setFormVersion] = createSignal(0)
  /** The question being answered (keys go to its card); undefined = moving through the list. */
  const [answering, setAnswering] = createSignal<string | undefined>()
  const formFor = (requestId: string): QuestionForm | undefined => {
    const q = ui.run.questions.get(requestId)
    if (!q) return undefined
    let f = forms.get(requestId)
    if (!f) {
      f = newForm(q.questions)
      forms.set(requestId, f)
    }
    return f
  }
  const answer = async (requestId: string, answers: Record<string, string> | null) => {
    const q = ui.run.questions.get(requestId)
    if (!q || !ui.client) return
    try {
      await ui.client.answerQuestion(q.agentId, requestId, answers)
      forms.delete(requestId)
      setAnswering(undefined)
      ui.toast(answers ? "Answer sent" : "Question declined")
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    if (items().length === 0 && ui.overlay() === "inbox") props.onClose()
  }
  /** A key for the question card. */
  const questionKey = (requestId: string, ks: string, ch: string | undefined) => {
    const f = formFor(requestId)
    if (!f) return void setAnswering(undefined)
    const key = ks === "enter" ? "return" : ks === " " ? "space" : ks
    const r = formKey(f, key, ch)
    setFormVersion((v) => v + 1)
    if (r.kind === "submit") void answer(requestId, r.answers)
    else if (r.kind === "decline") void answer(requestId, null)
    else if (r.kind === "missing") ui.toast(`Pick an answer for "${r.header}" first`, "warn")
  }
  // ── programs an agent left running: end all / keep all / choose ──
  const leftoverForms = new Map<string, LeftoverForm>()
  /** The batch being chosen in (keys go to its card). */
  const [choosing, setChoosing] = createSignal<string | undefined>()
  const leftoverFormFor = (batchId: string): LeftoverForm | undefined => {
    const b = ui.run.leftovers.get(batchId)
    if (!b) return undefined
    let f = leftoverForms.get(batchId)
    if (!f) {
      f = newLeftoverForm(b)
      leftoverForms.set(batchId, f)
    }
    return f
  }
  const decideLeftovers = async (batchId: string, end: number[], remember: string[] = []) => {
    const b = ui.run.leftovers.get(batchId)
    if (!b || !ui.client) return
    try {
      const r = await ui.client.call("leftovers.resolve", { batchId, end, remember })
      leftoverForms.delete(batchId)
      setChoosing(undefined)
      const parts = [r.ended.length ? `ended ${r.ended.length}` : "", r.kept.length ? `kept ${r.kept.length} (in /mem)` : ""].filter(Boolean)
      ui.toast(
        `${b.agent}'s programs: ${parts.join(", ") || "done"}${r.failed.length ? ` · ${r.failed.length} could not be ended` : ""}`,
        r.failed.length ? "warn" : undefined,
      )
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    if (items().length === 0 && ui.overlay() === "inbox") props.onClose()
  }
  useKeyboard((k) => {
    const ks = keyString(k)
    const it = current()
    const cur = typing()
    if (cur) {
      if (!ui.run.learnOffers.has(cur.id) && !ui.run.approvals.has(cur.id)) setTyping(undefined)
      else return typingKey(k)
    }
    const pick = skillPick()
    if (pick) {
      setSkillPick(undefined)
      const chosen = /^[1-9]$/.test(ks) ? pick.skills[Number(ks) - 1] : undefined
      if (chosen) void learn(pick.id, "skill", chosen)
      else if (k.name === "return" || k.name === "enter") void learn(pick.id, "skill")
      return
    }
    const ch = choosing()
    if (ch && !ui.run.leftovers.has(ch)) setChoosing(undefined)
    else if (ch) {
      const f = leftoverFormFor(ch)
      if (!f) return void setChoosing(undefined)
      const r = leftoverKey(f, k.name === "space" ? "space" : k.name === "enter" ? "return" : (k.name ?? ks))
      setFormVersion((v) => v + 1)
      if (r.kind === "back") setChoosing(undefined)
      else if (r.kind === "submit") void decideLeftovers(ch, r.end, r.remember)
      return
    }
    if (it?.kind === "leftovers" && it.batchId) {
      const b = ui.run.leftovers.get(it.batchId)
      if (b && ks === "e")
        return void decideLeftovers(
          b.batchId,
          b.procs.map((p) => p.pid),
        )
      if (b && ks === "shift+k") return void decideLeftovers(b.batchId, [])
      if (b && (ks === "c" || k.name === "return" || k.name === "enter")) return void setChoosing(b.batchId)
    }
    const ans = answering()
    if (ans && !ui.run.questions.has(ans)) setAnswering(undefined)
    else if (ans) {
      // esc only leaves the card: the question stays open (what you picked is kept)
      if (k.name === "escape") setAnswering(undefined)
      else questionKey(ans, ks, k.sequence && k.sequence.length === 1 && !k.ctrl && !k.meta ? k.sequence : undefined)
      return
    }
    if (it?.kind === "question" && it.requestId && (k.name === "return" || k.name === "enter" || /^[1-9]$/.test(ks) || ks === "ctrl+d")) {
      if (ks === "ctrl+d") return void answer(it.requestId, null)
      setAnswering(it.requestId)
      if (/^[1-9]$/.test(ks)) questionKey(it.requestId, ks, undefined)
      return
    }
    if (it?.kind === "spec" && k.name !== "escape" && specKey(k.name === "return" || k.name === "enter" ? "return" : ks)) return
    if (k.name === "escape") props.onClose()
    else if (k.name === "down" || k.name === "j") move(1)
    else if (k.name === "up" || k.name === "k") move(-1)
    else if (!it) return
    else if (it.kind === "approval" && (ks === "a" || ks === "y")) void respond("allow_once")
    else if (it.kind === "approval" && ks === "shift+a" && it.requestId) always(it.requestId, "A")
    else if (it.kind === "approval" && (ks === "d" || ks === "n")) void respond("reject_once")
    else if (it.kind === "approval" && ks === "shift+d") void respond("reject_always")
    else if (it.kind === "approval" && ks === "s") void stopTurn()
    else if (it.kind === "approval" && ks === "p" && it.requestId) always(it.requestId, "p")
    else if (it.kind === "approval" && ks === "r" && it.requestId) setTyping({ id: it.requestId, kind: "reason", text: "" })
    else if (it.kind === "learn" && it.requestId && ks === "n") void learn(it.requestId, "note")
    else if (it.kind === "learn" && it.requestId && ks === "s") void toSkill(it.requestId)
    else if (it.kind === "learn" && it.requestId && ks === "r") void learn(it.requestId, "rule")
    else if (it.kind === "learn" && it.requestId && ks === "e") setTyping({ id: it.requestId, kind: "rule", text: learnText(it.requestId) })
    else if (it.kind === "learn" && it.requestId && ks === "x") void dismissOffer(it.requestId)
    else if (k.name === "return" || k.name === "enter") {
      // Enter never approves (too easy to press meaning something else): it only opens / jumps
      if (it.kind === "approval") ui.toast(ui.run.approvals.get(it.requestId!)?.plan ? PLAN_KEYS : APPROVAL_KEYS)
      else if (it.kind === "learn") ui.toast("n team note · s skill · r house rule · e edit the text · x dismiss")
      else {
        props.onClose()
        props.onJump(it)
      }
    }
  })
  const detail = createMemo(() => {
    const it = current()
    const t = ui.theme()
    if (!it) return []
    if (it.kind === "question" && it.requestId) {
      formVersion()
      const f = formFor(it.requestId)
      const who = it.agentId ? (ui.run.agents.get(it.agentId)?.name ?? "agent") : "agent"
      if (f) return questionCard(f, { active: answering() === it.requestId, width: 82, theme: t, who })
    }
    const typed = typing()
    if (it.kind === "learn" && it.requestId) {
      const o = ui.run.learnOffers.get(it.requestId)
      if (o)
        return learnCard(o, {
          text: learnText(o.offerId),
          ...(typed?.id === o.offerId ? { typing: typed.text } : {}),
          ...(skillPick()?.id === o.offerId ? { pick: skillPick() } : {}),
          theme: t,
          width: 82,
        })
    }
    if (it.kind === "spec" && ui.run.spec) {
      const room = Math.max(6, dims().height - 34)
      return [
        [{ text: it.title, fg: t.text, bold: true }],
        ...specCard(ui.run.spec, { width: 82, theme: t, open: openTests(), specRows: room, testRows: Math.max(6, room - 4) }),
        [{ text: SPEC_KEYS, fg: t.textSubtle }],
      ]
    }
    if (it.kind === "leftovers" && it.batchId) {
      formVersion()
      const f = leftoverFormFor(it.batchId)
      if (f)
        return [
          [{ text: it.title, fg: t.text, bold: true }],
          ...leftoverCard(f, { active: choosing() === it.batchId, theme: t, agent: ui.run.leftovers.get(it.batchId)?.agent ?? "the agent" }),
          [
            {
              text:
                choosing() === it.batchId
                  ? "↑↓ program · space end / keep · r remember for this program · enter apply · esc back"
                  : "e end all · K keep all · c choose… (enter)",
              fg: t.textSubtle,
            },
          ],
        ]
    }
    const lines: Seg[][] = [[{ text: it.title, fg: t.text, bold: true }]]
    const planReq = it.kind === "approval" ? ui.run.approvals.get(it.requestId!) : undefined
    if (planReq?.plan) {
      // a plan to approve: all of it (as much as fits), then what the keys do
      const room = Math.max(8, dims().height - 22)
      const body = (planReq.detail ?? "(no plan text)").split("\n").flatMap((x) => (x.trim() ? wrap(x, 80) : [""]))
      for (const l of body.slice(0, room)) lines.push([{ text: `  ${l}`, fg: t.text }])
      if (body.length > room) lines.push([{ text: `  … ${body.length - room} more lines (zoom the agent to read it all)`, fg: t.textMuted }])
      if (typing()?.id === it.requestId) {
        lines.push([{ text: "what should change? (sent to the agent; it stays in plan mode)", fg: t.textMuted }])
        lines.push([
          { text: "> ", fg: t.accent, bold: true },
          { text: typing()!.text, fg: t.text },
          { text: "▌", fg: t.accent },
        ])
        lines.push([{ text: "enter send · esc back", fg: t.textSubtle }])
      } else lines.push([{ text: PLAN_KEYS, fg: t.textSubtle }])
      return lines
    }
    if (it.detail) for (const l of wrap(it.detail, 82).slice(0, 5)) lines.push([{ text: l, fg: t.textMuted }])
    if (it.kind === "approval") {
      const p = ui.run.approvals.get(it.requestId!)
      // the whole command, every line: the title is cut, and what you approve must be what runs
      if (p?.command !== undefined) {
        for (const l of p.command.split("\n").flatMap((x) => wrap(x, 80))) lines.push([{ text: `  ${l}`, fg: t.text }])
        if (p.cwd) lines.push([{ text: `in ${p.cwd}`, fg: t.textMuted }])
      }
      if (p) lines.push([{ text: `options: ${p.options.map((o) => o.name).join(" · ")}`, fg: t.textSubtle }])
      if (p) lines.push(...alwaysRuleLines(p, confirming()?.id === p.requestId ? confirming()?.key : undefined, t))
      if (typed && typed.id === it.requestId) {
        lines.push([{ text: "why? (the agent is told; Baton may offer to make it a rule)", fg: t.textMuted }])
        lines.push([
          { text: "> ", fg: t.accent, bold: true },
          { text: typed.text, fg: t.text },
          { text: "▌", fg: t.accent },
        ])
        lines.push([{ text: "enter deny · esc back", fg: t.textSubtle }])
        return lines
      }
    }
    const hint: Partial<Record<AttentionKind, string>> = {
      question: "enter: answer · ctrl+d decline",
      approval: APPROVAL_KEYS,
      spec: SPEC_KEYS,
      plan: "enter: review the plan",
      failed: "enter: open the agent",
      conflict: "enter: open changes — merge one side, then /sync the other",
      merge: "enter: open changes",
      stalled: "enter: peek — nudge it, interrupt (x) or reassign",
      looping: "enter: peek — nudge it or interrupt (x)",
      scope: "enter: check its diff before merging",
      budget: "raise the budget in settings (ctrl+s) to continue",
      leftovers: "e end all · K keep all · c choose…",
      ready: "enter: review the diff, m to merge",
    }
    lines.push([{ text: hint[it.kind] ?? "", fg: t.textSubtle }])
    return lines
  })
  return (
    <Modal
      title="Inbox"
      icon="inbox"
      context={items().length ? `${items().length} waiting on you` : "all clear"}
      tone={items().some((i) => i.kind === "approval" || i.kind === "question") ? "attention" : "default"}
      width={88}
      height={items().length ? Math.max(24, Math.min(12, items().length) + detail().length + 4) : 9}
      hint={
        typing()
          ? "type · enter save · esc back"
          : choosing()
            ? "↑↓ program · space end / keep · r remember · enter apply · esc back"
            : answering()
              ? "enter send · ↑↓ move · 1-9 pick · space toggle · ctrl+d decline · esc back"
              : "↑↓ select · enter open · esc close"
      }
    >
      <Show
        when={items().length > 0}
        fallback={
          <EmptyState
            title="All clear — nothing needs you right now."
            body="Approvals, questions, plans, failures and finished work land here, oldest first."
            action={["esc", "back to work"]}
          />
        }
      >
        <ListView
          items={items().map((it) => {
            const st = KIND_STYLE[it.kind]
            const a = it.agentId ? ui.run.agents.get(it.agentId) : undefined
            const look = a ? agentLook(ui, a) : undefined
            return {
              label: [
                { text: `${st.glyph} `, fg: ui.theme()[st.token] },
                { text: look ? `${look.glyph} ` : "  ", fg: look?.color ?? ui.theme().text },
                { text: clip(it.title, 62), fg: ui.theme().text },
              ],
              right: KIND_LABEL[it.kind],
            }
          })}
          selected={selIndex()}
          width={84}
          height={Math.min(12, Math.max(1, items().length))}
        />
        <Txt value={segs({ text: "─".repeat(84), fg: ui.theme().borderSubtle })} />
        <For each={detail()}>{(l) => <Txt wrapMode="word" value={segs(...l)} />}</For>
      </Show>
    </Modal>
  )
}

type Theme = ReturnType<ReturnType<typeof useUi>["theme"]>

/**
 * The rule "always allow" (A, p) will save, on the approval card before you press it; a broader one
 * than the exact request says it asks once more (`confirmKey`: the key pressed once already).
 */
export function alwaysRuleLines(p: AlwaysAllowRequest, confirmKey: string | undefined, t: Theme, keys = "A / p"): Seg[][] {
  const { rule, broader } = alwaysAllowRule(p)
  const save = keys.includes("/") ? "save" : "saves"
  if (!rule) return [[{ text: `${keys} ${save} no rule: the request was cut short (a part of it could allow more than you saw)`, fg: t.textMuted }]]
  const text = formatRule(rule).replace(/\s+/g, " ")
  const out: Seg[][] = [
    [
      { text: `${keys} ${save}: `, fg: t.textMuted },
      { text, fg: broader ? t.warning : t.text },
    ],
  ]
  if (confirmKey) out.push([{ text: `allows more than this request — press ${confirmKey} again to save it`, fg: t.warning, bold: true }])
  else if (broader)
    out.push([{ text: `broader than this request (the agent suggested it): ${keys} ${keys.includes("/") ? "ask" : "asks"} once more`, fg: t.textMuted }])
  return out
}

/**
 * A learn card: "Turn this into a rule?", the proposed rule (or the text being edited), where it
 * came from (the user's words, the agent, the file) and the targets.
 */
export function learnCard(
  o: {
    text: string
    target: string
    rule?: { key: string; value: string }
    skill?: string
    source: { quote: string; context?: string; kind: string }
    by?: string
  },
  v: { text: string; typing?: string; pick?: { skills: string[] }; theme: Theme; width: number },
): Seg[][] {
  const t = v.theme
  const lines: Seg[][] = [[{ text: "Turn this into a rule?", fg: t.info, bold: true }, ...(o.by ? [{ text: `  reworded by ${o.by}`, fg: t.textMuted }] : [])]]
  if (v.typing !== undefined) {
    const rows = wrap(v.typing, v.width - 4)
    rows.forEach((r, i) => {
      lines.push([
        { text: i ? "  " : "> ", fg: t.accent, bold: true },
        { text: r, fg: t.text },
        ...(i === rows.length - 1 ? [{ text: "▌", fg: t.accent }] : []),
      ])
    })
    if (!rows.length)
      lines.push([
        { text: "> ", fg: t.accent, bold: true },
        { text: "▌", fg: t.accent },
      ])
  } else for (const l of wrap(v.text, v.width - 2)) lines.push([{ text: `  ${l}`, fg: t.text, bold: true }])
  const ctx = o.source.context ?? o.source.kind
  for (const l of wrap(`${ctx}: "${o.source.quote}"`, v.width).slice(0, 3)) lines.push([{ text: l, fg: t.textMuted }])
  if (o.rule) lines.push([{ text: `as a house rule: [rules] ${o.rule.key} += ${JSON.stringify(o.rule.value)}`, fg: t.textSubtle }])
  if (v.pick) {
    lines.push([{ text: "which skill?", fg: t.text, bold: true }])
    v.pick.skills.forEach((name, i) => {
      lines.push([
        { text: ` ${i + 1} `, fg: t.accent, bold: true },
        { text: name, fg: t.text },
      ])
    })
    lines.push([{ text: "1-9 pick · enter house-style · any other key back", fg: t.textSubtle }])
    return lines
  }
  const mark = (k: string) => (o.target === k ? t.accent : t.textSubtle)
  lines.push([
    { text: "[n] team note", fg: mark("note") },
    { text: " · ", fg: t.textSubtle },
    { text: `[s] ${o.skill ?? "skill"}`, fg: mark("skill") },
    { text: " · ", fg: t.textSubtle },
    { text: "[r] house rule", fg: mark("rule") },
    { text: " · [e] edit · [x] dismiss", fg: t.textSubtle },
  ])
  if (v.typing !== undefined) lines.push([{ text: "enter save · esc back", fg: t.textSubtle }])
  return lines
}

/**
 * A question card: header chips (one per question, ✓ once answered), the question, its options with
 * their descriptions (numbered; ● / [x] marks the pick), "Other…" with the typed text, and the
 * focused option's preview. `active`: keys go to it (cursor shown).
 */
export function questionCard(f: QuestionForm, o: { active: boolean; width: number; theme: Theme; who: string }): Seg[][] {
  const t = o.theme
  const q = f.questions[f.tab]!
  const d = f.drafts[f.tab]!
  const lines: Seg[][] = []
  lines.push([{ text: `${o.who} asks you`, fg: t.textMuted }])
  const chips: Seg[] = []
  f.questions.forEach((x, i) => {
    const done = !!draftAnswer(x, f.drafts[i]!)
    const label = ` ${x.header || `Q${i + 1}`}${done ? " ✓" : ""} `
    chips.push(
      i === f.tab ? { text: label, fg: t.background, bg: t.accent, bold: true } : { text: label, fg: done ? t.success : t.textMuted, bg: t.backgroundElement },
    )
    chips.push({ text: " " })
  })
  lines.push(chips)
  for (const l of wrap(q.question, o.width)) lines.push([{ text: l, fg: t.text, bold: true }])
  lines.push([{ text: q.multiSelect ? "pick any (space toggles), or add your own" : "pick one, or write your own", fg: t.textSubtle }])
  const rows = q.options.length + 1
  for (let r = 0; r < rows; r++) {
    const isOther = r === q.options.length
    const cur = o.active && f.row === r
    const picked = isPicked(f, r)
    const mark = q.multiSelect ? (picked ? "[x]" : "[ ]") : picked ? "●" : "○"
    const row: Seg[] = [
      { text: cur ? "› " : "  ", fg: t.accent, bold: true },
      { text: `${r + 1} `, fg: t.textSubtle },
      { text: `${mark} `, fg: picked ? t.accent : t.textMuted },
      { text: isOther ? "Other…" : q.options[r]!.label, fg: t.text, bold: cur || picked },
    ]
    if (isOther && (d.text || cur)) row.push({ text: "  " }, { text: d.text, fg: t.text }, ...(cur ? [{ text: "▏", fg: t.accent }] : []))
    lines.push(row)
    const desc = isOther ? (cur && !d.text ? "type your own answer" : "") : q.options[r]!.description
    if (desc) for (const l of wrap(desc, o.width - 8).slice(0, 2)) lines.push([{ text: `        ${l}`, fg: t.textMuted }])
  }
  const focused = o.active ? q.options[f.row] : undefined
  if (focused?.preview) {
    lines.push([{ text: "preview", fg: t.textSubtle }])
    for (const l of focused.preview.split("\n").slice(0, 8)) lines.push([{ text: `  ${clip(l, o.width - 2)}`, fg: t.textMuted }])
  }
  const keys = o.active
    ? f.questions.length > 1
      ? "enter: next / send all · tab: other question · ctrl+d: decline · esc: back"
      : "enter: send · ctrl+d: decline · esc: back"
    : "enter or 1-9: answer · ctrl+d: decline"
  lines.push([{ text: keys, fg: t.textSubtle }])
  return lines
}

export function HelpOverlay(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "q" || k.name === "?") props.onClose()
  })
  // two columns when the terminal is wide enough, so everything fits on one screen
  const twoCols = () => dims().width >= 124
  const W = () => (twoCols() ? Math.min(150, dims().width - 4) : Math.min(92, dims().width - 4))
  const colW = () => (twoCols() ? Math.floor((W() - 7) / 2) : W() - 4)
  const block = (ctx: string, title: string): Seg[][] => {
    const t = ui.theme()
    const out: Seg[][] = [[{ text: title, fg: t.primary, bold: true }]]
    for (const c of ui.keymap.commands.filter((x) => x.context === ctx && x.keys.length)) {
      const caps: Seg[] = c.keys.slice(0, 2).flatMap((k, i) => [...(i ? [{ text: " " }] : []), keycap(t, ui.keymap.display(k))])
      const used = caps.reduce((n, x) => n + sw(x.text), 0)
      out.push([{ text: " " }, ...caps, { text: " ".repeat(Math.max(1, 20 - used)) }, { text: clip(c.title, colW() - 22), fg: t.textMuted }])
    }
    out.push([])
    return out
  }
  const inputBlock = (): Seg[][] => {
    const t = ui.theme()
    const row = (k: string, d: string): Seg[] => {
      const cap = keycap(t, k)
      return [{ text: " " }, cap, { text: " ".repeat(Math.max(1, 20 - sw(cap.text))) }, { text: clip(d, colW() - 22), fg: t.textMuted }]
    }
    const out: Seg[][] = [
      [{ text: "In the input", fg: t.primary, bold: true }],
      row("@name text", "talk to one agent directly (@all, @role:x)"),
      row("!name", "interrupt an agent (!all)"),
      row("/command", "/spawn /style /autonomy /merge … (tab completes)"),
      row("/new", "end this chat and start an empty one (/history keeps the old)"),
    ]
    const conflicts = ui.keymap.conflicts()
    if (conflicts.length) {
      out.push([], [{ text: "Conflicting bindings", fg: t.warning, bold: true }])
      for (const c of conflicts) out.push([{ text: `  ${c}`, fg: t.warning }])
    }
    return out
  }
  const columns = createMemo(() => {
    const left = block("global", "Everywhere")
    const right = [...block("input", "While typing"), ...block("grid", "Agent grid (tab to focus)"), ...block("zoom", "Zoomed agent"), ...inputBlock()]
    return twoCols() ? [left, right] : [[...left, ...right]]
  })
  const rows = () => Math.max(...columns().map((c) => c.length))
  const H = () => Math.min(dims().height - 2, rows() + 3)
  return (
    <Modal title="Keyboard shortcuts" icon="keys" width={W()} height={H()} hint="esc close · f2 rebind in Settings › Keys">
      <box flexDirection="row" height={H() - 3}>
        <For each={columns()}>
          {(col, i) => (
            <box width={colW() + (i() === 0 && twoCols() ? 3 : 0)} paddingRight={i() === 0 && twoCols() ? 3 : 0}>
              <Txt
                wrapMode="none"
                value={toStyled(
                  col.map((l) => ({ segs: l })),
                  colW(),
                  H() - 3,
                )}
              />
            </box>
          )}
        </For>
      </box>
    </Modal>
  )
}

export function Toasts(props: { width: number }) {
  const ui = useUi()
  return (
    <Show when={ui.toasts().length > 0}>
      <box position="absolute" right={1} bottom={1} zIndex={90} flexDirection="column" width={Math.min(60, props.width - 2)}>
        <For each={ui.toasts()}>
          {(t) => {
            const th = ui.theme()
            const color = t.level === "error" ? th.error : t.level === "warn" ? th.attention : th.focus
            const icon =
              ui.prefs.icons === "ascii"
                ? t.level === "error"
                  ? "x"
                  : t.level === "warn"
                    ? "!"
                    : "i"
                : t.level === "error"
                  ? "✗"
                  : t.level === "warn"
                    ? "!"
                    : "●"
            const stripe = ui.prefs.icons === "ascii" ? "|" : "▎"
            return (
              <box
                border={["left"]}
                borderColor={color}
                customBorderChars={{
                  topLeft: stripe,
                  topRight: " ",
                  bottomLeft: stripe,
                  bottomRight: " ",
                  horizontal: " ",
                  vertical: stripe,
                  topT: stripe,
                  bottomT: stripe,
                  leftT: stripe,
                  rightT: " ",
                  cross: " ",
                }}
                backgroundColor={th.backgroundOverlay}
                paddingLeft={1}
                paddingRight={1}
                marginTop={1}
              >
                <Txt wrapMode="word" value={segs({ text: `${icon} `, fg: color, bold: true }, { text: t.text, fg: th.text })} />
              </box>
            )
          }}
        </For>
      </box>
    </Show>
  )
}

export type { InputRenderable }

export interface TodoEntry {
  content: string
  status: "pending" | "in_progress" | "completed"
}

/** Todo rows for one agent, Claude-style checkboxes: ☒ done · ☐ open (in progress bold). */
export function todoLines(name: string, entries: readonly TodoEntry[], t: Theme, width: number): Seg[][] {
  const done = entries.filter((e) => e.status === "completed").length
  const out: Seg[][] = [
    [
      { text: "● ", fg: t.primary },
      { text: name, fg: t.text, bold: true },
      { text: `  ${done}/${entries.length}`, fg: t.textMuted },
    ],
  ]
  entries.forEach((e, i) => {
    const glyph = e.status === "completed" ? "☒" : "☐"
    const fg = e.status === "completed" ? t.textMuted : e.status === "in_progress" ? t.text : t.textMuted
    out.push([
      { text: i === 0 ? "  ⎿ " : "    ", fg: t.textSubtle },
      { text: `${glyph} `, fg: e.status === "completed" ? t.success : fg },
      { text: clip(e.content, width - 8), fg, bold: e.status === "in_progress", dim: e.status === "completed" },
    ])
  })
  return out
}

/** alt+t: every agent's own todo list (from their plan updates). */
export function TodosOverlay(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [scroll, setScroll] = createSignal(0)
  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "q" || (k.meta && k.name === "t")) props.onClose()
    else if (k.name === "down" || k.name === "j") setScroll((s) => s + 1)
    else if (k.name === "up" || k.name === "k") setScroll((s) => Math.max(0, s - 1))
  })
  const W = () => Math.min(90, dims().width - 4)
  const lines = createMemo(() => {
    ui.version()
    const t = ui.theme()
    const out: Seg[][] = []
    for (const a of ui.run.agents.values()) {
      const entries = a.planEntries
      if (!entries?.length) continue
      if (out.length) out.push([])
      out.push(...todoLines(a.name, entries, t, W() - 4))
    }
    if (!out.length)
      out.push(
        [{ text: "No todo lists yet.", fg: t.text, bold: true }],
        [{ text: "When an agent plans its work, its checklist shows up here, live.", fg: t.textMuted }],
      )
    return out
  })
  const H = () => Math.min(dims().height - 2, lines().length + 3)
  return (
    <Modal
      title="Todos"
      icon="todos"
      width={W()}
      height={H()}
      hint="↑↓ scroll · esc close"
      scroll={{ top: Math.min(scroll(), Math.max(0, lines().length - (H() - 3))), visible: H() - 3, total: lines().length }}
    >
      <Txt
        wrapMode="none"
        value={toStyled(
          lines()
            .slice(Math.min(scroll(), Math.max(0, lines().length - (H() - 3))))
            .map((l) => ({ segs: l })),
          W() - 4,
          H() - 3,
        )}
      />
    </Modal>
  )
}
