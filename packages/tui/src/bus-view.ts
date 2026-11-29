/**
 * The bus pane's rows: agent-to-agent traffic made scannable.
 *
 *   • lead    → codex-1   review the login diff                 now
 *              └ ✓ done   result ok (+12 −3) · rules ✓          in 14s
 *     codex-1 → gemini-1  ◐ can you rebase on main?             8s …
 *     gemini-1 → lead     40% done                               2m
 *
 * - a request and the reply / result that answered it are one thread: the request, then the answer
 *   hanging under it with a status chip (✓ done, ✗ failed, ↩ reply) and how long it took
 * - an open request shows a spinner and how long it has waited
 * - sender → recipient in a fixed-width column, each name in its agent's color
 * - relative ages on the right; rows from the last few seconds are marked new (dot, brighter names)
 * - heartbeats never show (the footer counts who's alive); a sender's progress updates replace
 *   each other, so only the latest one stays
 */
import type { ResolvedTheme } from "@batonsh/themes"
import { type BusRow, clip, type Line, rulesBadge, type Seg, width as sw } from "./lines.ts"

export interface BusViewCtx {
  theme: ResolvedTheme
  width: number
  who: (ref: string) => { name: string; color: string }
  now: number
  /** Spinner frame for open requests. */
  frame: string
  /** Rows younger than this are marked new (ms; default 10 s). */
  newMs?: number
  /** ASCII glyphs only. */
  ascii?: boolean
}

/** `now`, `8s`, `3m`, `2h`, `4d`. */
export function age(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 5) return "now"
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`
}

/**
 * Collapse a sender's progress updates to the latest (it moves to the end), after threading.
 * Heartbeats are already gone (busThreads).
 */
export function collapseProgress(rows: readonly BusRow[]): BusRow[] {
  const out: BusRow[] = []
  const last = new Map<string, number>()
  for (const r of rows) {
    if (r.kind === "single" && r.m.kind === "progress") {
      const key = `${r.m.from}>${r.m.to}`
      const at = last.get(key)
      if (at !== undefined) out[at] = undefined as unknown as BusRow
      last.set(key, out.length)
    }
    out.push(r)
  }
  return out.filter(Boolean)
}

function failedResult(body: string): boolean {
  return /^(result )?(failed|error)|✗/i.test(body.trim())
}

const firstLine = (s: string) => (s.split("\n")[0] ?? "").trim()

/** All the pane's lines for these rows (oldest first); the pane shows the tail. */
export function busViewLines(rows: readonly BusRow[], ctx: BusViewCtx): Line[] {
  const t = ctx.theme
  const newMs = ctx.newMs ?? 10_000
  const g = ctx.ascii
    ? { dot: "*", arrow: "->", hook: "`-", ok: "ok", bad: "x", reply: "<-" }
    : { dot: "•", arrow: "→", hook: "└", ok: "✓", bad: "✗", reply: "↩" }
  const shown = collapseProgress(rows)
  // names: full when the pane is wide, else c1-style short names
  const shortNames = ctx.width < 52
  const name = (ref: string) => {
    const w = ctx.who(ref)
    if (!shortNames) return w
    const m = /^([a-z]+)-(\d+)$/.exec(w.name)
    return { ...w, name: m ? `${m[1]![0]}${m[2]}` : w.name }
  }
  // the "from → to" column: as wide as the widest pair, at most 40% of the pane
  const pairW = Math.min(
    Math.floor(ctx.width * 0.4),
    Math.max(
      0,
      ...shown.map((r) => {
        const m = r.kind === "thread" ? r.req : r.m
        return sw(name(m.from).name) + sw(g.arrow) + 2 + sw(name(m.to).name)
      }),
    ),
  )
  const out: Line[] = []
  for (const r of shown) {
    const head = r.kind === "thread" ? r.req : r.m
    const latest = r.kind === "thread" ? (r.res ?? r.req) : r.m
    const fresh = ctx.now - latest.ts < newMs
    const from = name(head.from)
    const to = name(head.to)
    const pair: Seg[] = [
      { text: from.name, fg: from.color, bold: fresh },
      { text: ` ${g.arrow} `, fg: t.textSubtle },
      { text: to.name, fg: to.color, bold: fresh },
    ]
    const pairText = pair.map((s) => s.text).join("")
    const pairSegs: Seg[] =
      sw(pairText) > pairW ? [{ text: clip(pairText, pairW), fg: from.color, bold: fresh }] : [...pair, { text: " ".repeat(pairW - sw(pairText)) }]
    const open = r.kind === "thread" && !r.res
    const right = open ? `${age(ctx.now - head.ts)}` : age(ctx.now - head.ts)
    const lead: Seg = { text: fresh ? `${g.dot} ` : "  ", fg: t.accent, bold: true }
    const bodyRoom = Math.max(4, ctx.width - 2 - pairW - 2 - sw(right) - 1 - (open ? sw(ctx.frame) + 1 : 0))
    const isProgress = head.kind === "progress"
    const bodyFg = open ? t.textMuted : isProgress ? t.textMuted : fresh ? t.text : t.busBody
    // a result nobody asked for on the bus (work the lead handed out) still gets its chip
    const lone = r.kind === "single" && head.kind === "result"
    const loneBad = lone && failedResult(firstLine(head.body))
    const chip: Seg[] = lone ? [{ text: loneBad ? `${g.bad} failed  ` : `${g.ok} done  `, fg: loneBad ? t.error : t.success, bold: true }] : []
    const chipW = chip.reduce((n, x) => n + sw(x.text), 0)
    const raw = lone ? firstLine(head.body).replace(/^result (ok|failed)\s*/i, "") : firstLine(head.body)
    const body = clip(raw || head.kind, Math.max(4, bodyRoom - chipW))
    const mid: Seg[] = [...(open ? [{ text: `${ctx.frame} `, fg: t.spinner }] : []), ...chip, { text: body, fg: bodyFg }]
    const used = 2 + pairW + 2 + mid.reduce((n, s) => n + sw(s.text), 0)
    out.push({
      segs: [lead, ...pairSegs, { text: "  " }, ...mid, { text: " ".repeat(Math.max(1, ctx.width - used - sw(right))) }, { text: right, fg: t.textSubtle }],
    })
    if (r.kind === "thread" && r.res) {
      const res = r.res
      const bad = failedResult(firstLine(res.body))
      const chip = res.kind === "result" ? (bad ? `${g.bad} failed` : `${g.ok} done`) : `${g.reply} reply`
      const chipFg = res.kind === "result" ? (bad ? t.error : t.success) : t.accent
      const rules = rulesBadge(res.body)
      const badge: Seg[] = rules ? [{ text: ` · rules ${rules === "ok" ? g.ok : g.bad}`, fg: rules === "ok" ? t.success : t.error }] : []
      const took = `in ${age(res.ts - head.ts).replace("now", "<5s")}`
      const indent = 2 + Math.min(pairW, sw(from.name) + 1)
      const room = Math.max(4, ctx.width - indent - sw(g.hook) - 1 - sw(chip) - 2 - badge.reduce((n, s) => n + sw(s.text), 0) - sw(took) - 1)
      const text = clip(firstLine(res.body).replace(/^result (ok|failed)\s*/i, "") || res.kind, room)
      const segs: Seg[] = [
        { text: " ".repeat(indent) },
        { text: `${g.hook} `, fg: t.textFaint },
        { text: chip, fg: chipFg, bold: true },
        { text: `  ${text}`, fg: fresh ? t.text : t.busBody },
        ...badge,
      ]
      const w = segs.reduce((n, s) => n + sw(s.text), 0)
      out.push({ segs: [...segs, { text: " ".repeat(Math.max(1, ctx.width - w - sw(took))) }, { text: took, fg: t.textSubtle }] })
    }
  }
  return out
}

/** How many of the pane's rows changed in the last `newMs` (the header's "n new"). */
export function freshCount(rows: readonly BusRow[], now: number, newMs = 10_000): number {
  let n = 0
  for (const r of collapseProgress(rows)) {
    const latest = r.kind === "thread" ? (r.res ?? r.req) : r.m
    if (now - latest.ts < newMs) n++
  }
  return n
}
