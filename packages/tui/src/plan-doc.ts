/**
 * The team's PLAN in the terminal: the doc rendered as Markdown, each section's heading tagged
 * with who changed it last and when, and a bar in that agent's color beside sections changed in
 * the last few minutes (the newest change's tag in that color too). Pure: the pane, the overlay and the tests share it.
 */
import { lastEdits, type PlanDocEdit, type PlanDocView, parsePlan } from "@batonsh/kernel"
import type { ResolvedTheme } from "@batonsh/themes"
import { clip, type Line, width as strWidth } from "./lines.ts"
import { renderMarkdown } from "./markdown.ts"

/** Sections changed this recently get the highlight bar. */
export const PLAN_FRESH_MS = 5 * 60_000

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()

export function agoShort(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86_400) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86_400)}d`
}

export interface PlanLinesOpts {
  theme: ResolvedTheme
  width: number
  now: number
  /** An author's color (agent brand color; the user in the accent). */
  color?: (by: string) => string
}

/** The doc's lines. `undefined` doc: the empty state. */
export function planDocLines(doc: PlanDocView | undefined, o: PlanLinesOpts): Line[] {
  const t = o.theme
  const w = Math.max(10, o.width)
  if (!doc)
    return [
      { segs: [{ text: "No PLAN yet.", fg: t.text }] },
      { segs: [{ text: clip("The lead seeds it from its plan; agents keep it current with plan_edit.", w), fg: t.textMuted }] },
    ]
  const color = o.color ?? (() => t.accent)
  const last = doc.edits.at(-1)
  const edits = lastEdits(doc)
  const p = parsePlan(doc.text)
  const out: Line[] = []
  if (p.preamble.trim()) out.push(...renderMarkdown(p.preamble, w, t), { segs: [] })
  for (const s of p.sections) {
    const e = edits.get(norm(s.title))
    const fresh = !!e && e.section !== "*" && o.now - e.at < PLAN_FRESH_MS
    const newest = !!e && !!last && e.version === last.version && e.section !== "*"
    const bar = fresh && e ? { text: "▌", fg: color(e.by) } : { text: " " }
    const tag = e ? tagOf(e, o.now) : ""
    const room = Math.max(4, w - 2 - (tag ? strWidth(tag) + 1 : 0))
    out.push({
      segs: [
        bar,
        { text: " " },
        { text: clip(s.title, room), fg: fresh ? t.text : t.primary, bold: true },
        ...(tag ? [{ text: " ".repeat(Math.max(1, w - 2 - Math.min(strWidth(s.title), room) - strWidth(tag))) }] : []),
        ...(tag && e ? [{ text: tag, fg: newest ? color(e.by) : t.textSubtle, bold: newest }] : []),
      ],
    })
    const body = s.body.trim() ? renderMarkdown(s.body, w - 2, t) : [{ segs: [{ text: "—", fg: t.textSubtle }] }]
    for (const l of body) out.push({ ...l, segs: [fresh && e ? { text: "▌", fg: color(e.by) } : { text: " " }, { text: " " }, ...l.segs] })
    out.push({ segs: [] })
  }
  while (out.length && !out.at(-1)?.segs.length) out.pop()
  return out
}

/** "codex-1 · 2m". */
function tagOf(e: PlanDocEdit, now: number): string {
  return `${e.by} · ${agoShort(now - e.at)}`
}

/** One line for a pane title: "v4 · codex-1 edited Decisions 2m ago". */
export function planHeadline(doc: PlanDocView | undefined, now: number): string {
  if (!doc) return "no PLAN yet"
  const e = doc.edits.at(-1)
  if (!e) return `v${doc.version}`
  const what = e.op === "seed" ? "seeded it" : e.op === "note" ? "logged a note" : `edited ${e.section === "*" ? "the doc" : e.section}`
  return `v${doc.version} · ${e.by} ${what} ${agoShort(now - e.at)} ago`
}
