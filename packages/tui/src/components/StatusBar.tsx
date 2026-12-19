/**
 * Status bar, driven by format strings (`ui.status_left` / `ui.status_right`) and drawn in one
 * of four styles (`ui.status_style`): plain bar · blocks (chips) · powerline · minimal.
 * Variables: {trust} {autonomy} {attention} {dot} {running} {total} {noun} {calls} {msgs} {cost} {tokens} {added}
 *            {removed} {unmerged} {repo} {branch} {mode} {approvals} {spark} {theme} {layout} {style} {viewers}
 *            {model} {ctx} {ctx_bar} {elapsed} {burn} {budget} {vim} {queue} {custom} {mem}
 */

import { attentionItems, displayStatus, formatCost, formatCount, formatTokens, presenceText, urgentCount } from "@batonsh/kernel"
import { mix, type ResolvedTheme, type StatusStyle } from "@batonsh/themes"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { AUTONOMY_INFO, anyYoloAgent, currentAutonomy } from "../autonomy.ts"
import { useUi } from "../context.ts"
import { layoutLabel } from "../layout-presets.ts"
import { type Line, type Seg, width as sw } from "../lines.ts"
import { fmtMem, memPressure } from "../memory.ts"
import { contextPct, modelWithEffort } from "../models.ts"
import { burnRate, ctxBar, formatElapsed, parseAnsi, StatusCommand, statusPayload } from "../status-line.ts"
import { onColor } from "../ui/Frame.tsx"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"

const SPARK = "▁▂▃▄▅▆▇█"

/** A status variable; `tone` makes it a highlighted chip of its own in chip styles; `parts` = several styled pieces. */
export type StatusVar = Seg & { tone?: string; parts?: Seg[] }

const pieces = (v: Seg & { parts?: Seg[] }): Seg[] => v.parts ?? [v]

export function sparkline(times: readonly number[], now: number, buckets = 16, bucketMs = 5000): string {
  const counts = new Array<number>(buckets).fill(0)
  for (const t of times) {
    const age = now - t
    const idx = buckets - 1 - Math.floor(age / bucketMs)
    if (idx >= 0 && idx < buckets) counts[idx]!++
  }
  const max = Math.max(1, ...counts)
  return counts.map((c) => (c === 0 ? " " : SPARK[Math.min(SPARK.length - 1, Math.floor((c / max) * (SPARK.length - 1)))])).join("")
}

export function renderTemplate(fmt: string, vars: Record<string, (Seg & { parts?: Seg[] }) | undefined>, fallback: string): Seg[] {
  const out: Seg[] = []
  for (const part of fmt.split(/(\{\w+\})/)) {
    if (!part) continue
    const m = /^\{(\w+)\}$/.exec(part)
    if (m) {
      const v = vars[m[1] as string]
      if (v?.text) out.push(...pieces(v))
    } else out.push({ text: part, fg: fallback })
  }
  // collapse separators left dangling by empty variables ("·  ·")
  return out.filter((s, i, arr) => !(s.text.trim() === "·" && (i === arr.length - 1 || arr[i + 1]?.text.trim() === "·")))
}

export interface Chip {
  segs: Seg[]
  tone?: string
}

/** The template as chips: split at "·" / wide gaps; toned variables become chips of their own. */
export function templateChips(fmt: string, vars: Record<string, StatusVar | undefined>, fallback: string): Chip[] {
  const chips: Chip[] = []
  let cur: Seg[] = []
  const flush = () => {
    // trim spaces at the chip edges
    while (cur.length && !cur[0]!.text.trim()) cur.shift()
    while (cur.length && !cur[cur.length - 1]!.text.trim()) cur.pop()
    if (cur.length) {
      cur[0] = { ...cur[0]!, text: cur[0]!.text.trimStart() }
      cur[cur.length - 1] = { ...cur[cur.length - 1]!, text: cur[cur.length - 1]!.text.trimEnd() }
      chips.push({ segs: cur })
    }
    cur = []
  }
  for (const part of fmt.split(/(\{\w+\})/)) {
    if (!part) continue
    const m = /^\{(\w+)\}$/.exec(part)
    if (m) {
      const v = vars[m[1] as string]
      if (!v?.text) continue
      if (v.tone) {
        flush()
        chips.push({ segs: pieces({ ...v, tone: undefined } as StatusVar), tone: v.tone })
      } else cur.push(...pieces(v))
      continue
    }
    // literal text: "·" and wide gaps separate chips
    for (const piece of part.split(/(\s*·\s*|\s{2,})/)) {
      if (!piece) continue
      if (/^\s*·\s*$|^\s{2,}$/.test(piece)) flush()
      else cur.push({ text: piece, fg: fallback })
    }
  }
  flush()
  return chips
}

const PL_RIGHT = "" //  (powerline)
const PL_LEFT = "" //

/** Draw left + right chip groups as one status row of exactly `width` columns. */
export function renderStatusRow(
  left: Chip[],
  right: Chip[],
  opts: { style: StatusStyle; width: number; theme: ResolvedTheme; plainLeft?: Seg[]; plainRight?: Seg[] },
): Line {
  const t = opts.theme
  const solid = (c: string) => (c === "transparent" ? (t.appearance === "dark" ? "#000000" : "#ffffff") : c)
  const elementBg = solid(t.backgroundElement)
  const chipBg = (i: number, tone?: string) => tone ?? (i % 2 === 0 ? elementBg : mix(elementBg, t.primary, 0.18))
  const recolor = (segs: Seg[], bg: string, tone?: string): Seg[] =>
    segs.map((s) => ({ ...s, bg, fg: tone ? onColor(tone) : s.fg, bold: tone ? true : s.bold }))
  const join = (l: Seg[], r: Seg[], barBg?: string): Line => {
    const lw = l.reduce((n, s) => n + sw(s.text), 0)
    const rw = r.reduce((n, s) => n + sw(s.text), 0)
    const gap = Math.max(1, opts.width - lw - rw)
    return { segs: [...l, { text: " ".repeat(gap), bg: barBg }, ...r], bg: barBg }
  }
  switch (opts.style) {
    case "minimal": {
      const sep: Seg = { text: "  ", fg: t.textSubtle }
      const flat = (cs: Chip[]) =>
        cs.flatMap((c, i) => [...(i ? [sep] : []), ...c.segs.map((s) => ({ ...s, fg: c.tone ?? s.fg, bold: c.tone ? true : s.bold }))])
      return join([{ text: " " }, ...flat(left)], [...flat(right), { text: " " }])
    }
    case "blocks": {
      // ▐ chip ▌ ▐ chip ▌ floating on the app background
      const draw = (cs: Chip[]) =>
        cs.flatMap((c, i) => {
          const bg = chipBg(i, c.tone)
          return [{ text: i ? " " : "" }, { text: "▐", fg: bg }, ...recolor(c.segs, bg, c.tone), { text: "▌", fg: bg }]
        })
      return join([{ text: " " }, ...draw(left)], [...draw(right), { text: " " }])
    }
    case "powerline": {
      const barBg = solid(t.statusBar)
      const drawLeft = (cs: Chip[]): Seg[] => {
        const out: Seg[] = []
        cs.forEach((c, i) => {
          const bg = chipBg(i, c.tone)
          out.push({ text: " ", bg }, ...recolor(c.segs, bg, c.tone), { text: " ", bg })
          const next = i + 1 < cs.length ? chipBg(i + 1, cs[i + 1]!.tone) : barBg
          out.push({ text: PL_RIGHT, fg: bg, bg: next })
        })
        return out
      }
      const drawRight = (cs: Chip[]): Seg[] => {
        const out: Seg[] = []
        cs.forEach((c, i) => {
          const bg = chipBg(i + 1, c.tone)
          const prev = i === 0 ? barBg : chipBg(i, cs[i - 1]!.tone)
          out.push({ text: PL_LEFT, fg: bg, bg: prev }, { text: " ", bg }, ...recolor(c.segs, bg, c.tone), { text: " ", bg })
        })
        return out
      }
      return join(drawLeft(left), drawRight(right), barBg)
    }
    default: {
      const barBg = t.statusBar
      const l = opts.plainLeft ?? left.flatMap((c, i) => [...(i ? [{ text: " · ", fg: t.statusText }] : []), ...c.segs])
      const r = opts.plainRight ?? right.flatMap((c, i) => [...(i ? [{ text: " · ", fg: t.statusText }] : []), ...c.segs])
      return join([{ text: " ", bg: barBg }, ...l.map((s) => ({ ...s, bg: barBg }))], [...r.map((s) => ({ ...s, bg: barBg })), { text: " ", bg: barBg }], barBg)
    }
  }
}

/** Context fill colour: warning from 80 %, error from 95 %. */
export function ctxTone(pct: number, t: ResolvedTheme): string {
  return pct >= 95 ? t.error : pct >= 80 ? t.warning : t.statusText
}

export function StatusBar(props: { width: number }) {
  const ui = useUi()
  // ui.status_command → {custom}
  const [custom, setCustom] = createSignal<string | undefined>(undefined)
  createEffect(() => {
    const cmd = ui.config.ui.status_command
    const every = ui.config.ui.status_command_interval_ms
    if (!cmd?.trim() || ui.replay) return setCustom(undefined)
    const sc = new StatusCommand(cmd, every, () => statusPayload(ui.run, urgentCount(attentionItems(ui.run))), setCustom, ui.run.projectRoot || undefined)
    sc.start()
    onCleanup(() => sc.stop())
  })
  // cost samples for {burn}
  const samples: { ts: number; cost: number }[] = []
  const content = createMemo(() => {
    ui.version()
    ui.now()
    const t = ui.theme()
    const run = ui.run
    const nowTs = ui.now()
    if (!samples.length || nowTs - samples[samples.length - 1]!.ts >= 10_000) {
      samples.push({ ts: nowTs, cost: run.totals.costUsd })
      while (samples.length && nowTs - samples[0]!.ts > 11 * 60_000) samples.shift()
    }
    const lead = run.orchestratorId ? run.agents.get(run.orchestratorId) : undefined
    const ctx = contextPct(lead)
    const started = Math.min(...[...run.agents.values()].map((a) => a.startedAt ?? Infinity))
    const burn = burnRate(samples, nowTs)
    // the run's own budget (/budget, an approved raise) over the config's
    const budget = run.budgetUsd ?? ui.config.budget?.run_usd
    const queued = run.pending().length
    const vimMode = ui.prefs.vim ? (ui.vimMode() ?? "insert") : undefined
    const workers = run.workers()
    // an agent waiting on its own question is waiting for you, not running
    const asking = [...run.agents.values()].filter((a) => displayStatus(run, a.agentId) === "question").length
    const running = workers.filter((w) => (w.status === "busy" || w.status === "awaiting_approval") && displayStatus(run, w.agentId) !== "question").length
    const kinds = new Set(workers.map((w) => agentLook(ui, w).icon.id))
    const noun = workers.length === 0 ? "agents" : kinds.size === 1 ? [...kinds][0]! : "subagents"
    const level = currentAutonomy(ui)
    const autonomy: StatusVar | undefined =
      level !== "normal"
        ? {
            text: `${AUTONOMY_INFO[level].glyph} ${AUTONOMY_INFO[level].label}`,
            fg: t[AUTONOMY_INFO[level].token],
            bold: true,
            tone: t[AUTONOMY_INFO[level].token],
          }
        : anyYoloAgent(ui)
          ? { text: "▲ YOLO agent", fg: t.error, bold: true, tone: t.error }
          : undefined
    const vars: Record<string, StatusVar | undefined> = {
      dot: { text: "●", fg: running ? t.success : t.textSubtle },
      running: { text: String(running), fg: t.text },
      total: { text: String(workers.length), fg: t.text },
      noun: { text: noun, fg: t.statusText },
      calls: { text: formatCount(run.totals.toolCalls), fg: t.text },
      msgs: { text: formatCount(run.busChatCount), fg: t.text },
      cost: run.totals.costUsd > 0 ? { text: formatCost(run.totals.costUsd), fg: t.statusText } : undefined,
      tokens: { text: formatTokens(run.totals.input + run.totals.output), fg: t.statusText },
      added: run.totals.added ? { text: `+${formatCount(run.totals.added)}`, fg: t.success } : undefined,
      removed: run.totals.removed ? { text: `-${formatCount(run.totals.removed)}`, fg: t.error } : undefined,
      repo: { text: run.projectName, fg: t.statusText },
      branch: run.branch ? { text: run.branch, fg: t.statusText } : undefined,
      mode: { text: run.mode, fg: t.statusText },
      approvals:
        run.approvals.size || run.questions.size
          ? {
              text: [run.questions.size ? `? ${run.questions.size}` : "", run.approvals.size ? `▲ ${run.approvals.size}` : ""].filter(Boolean).join(" "),
              fg: run.approvals.size ? t.attention : t.accent,
              tone: run.approvals.size ? t.attention : t.accent,
            }
          : undefined,
      trust: autonomy,
      autonomy,
      attention: (() => {
        const n = urgentCount(attentionItems(run))
        const ask = asking ? `? ${asking} waiting for you` : ""
        return n ? { text: ask ? `⚑ ${n} · ${ask}` : `⚑ ${n}`, fg: t.attention, bold: true, tone: t.attention } : undefined
      })(),
      spark: { text: sparkline(run.activity, ui.now()), fg: t.accent },
      theme: { text: t.name, fg: t.statusText },
      layout: { text: layoutLabel(ui), fg: t.statusText },
      style: { text: ui.prefs.style, fg: t.statusText },
      focus: (() => {
        const until = ui.focusUntil()
        if (until === undefined) return undefined
        const mins = Math.max(1, Math.ceil((until - ui.now()) / 60_000))
        return { text: `◐ focus ${mins}m`, fg: t.accent, bold: true, tone: t.accent }
      })(),
      // shared runs: who else is watching ("◎ 2 watching: Sam (read-only), iPhone")
      viewers: (() => {
        const text = presenceText(run.viewers, ui.me, 2)
        return text ? { text: `◎ ${text}`, fg: t.info } : undefined
      })(),
      model: (() => {
        const text = lead ? modelWithEffort(lead.model, lead.effort) : modelWithEffort(run.leadModel, run.leadEffort)
        return text ? { text, fg: t.statusText } : undefined
      })(),
      ctx: ctx !== undefined ? { text: `ctx ${ctx}%`, fg: ctxTone(ctx, t), bold: ctx >= 80 } : undefined,
      ctx_bar:
        ctx !== undefined
          ? {
              text: `ctx ${ctxBar(ctx)} ${ctx}%`,
              parts: [
                { text: `ctx ${ctxBar(ctx)}`, fg: ctxTone(ctx, t) },
                { text: ` ${ctx}%`, fg: t.statusText },
              ],
            }
          : undefined,
      elapsed: Number.isFinite(started) ? { text: formatElapsed(nowTs - started), fg: t.statusText } : undefined,
      burn: burn !== undefined && burn > 0 ? { text: `${formatCost(burn)}/h`, fg: t.statusText } : undefined,
      budget: budget
        ? {
            // spent / budget · what is left
            text: `${formatCost(run.totals.costUsd)}/$${budget} · ${formatCost(Math.max(0, budget - run.totals.costUsd))} left`,
            fg: run.totals.costUsd >= budget * (ui.config.budget.warn_at ?? 0.8) ? t.warning : t.statusText,
          }
        : undefined,
      vim: vimMode
        ? { text: vimMode === "normal" ? "NORMAL" : "INSERT", fg: vimMode === "normal" ? t.accent : t.statusText, bold: vimMode === "normal" }
        : undefined,
      queue: queued ? { text: `◌ ${queued} queued`, fg: t.accent } : undefined,
      // Baton's total RAM (daemon + every agent's process tree); amber / red as the machine runs low
      mem: (() => {
        const m = ui.memory()
        if (!m?.at) return undefined
        const p = memPressure(m)
        const fg = p === "critical" ? t.error : p === "low" ? t.warning : t.statusText
        return { text: `mem ${fmtMem(m.baton)}`, fg, ...(p === "ok" ? {} : { bold: true, tone: fg }) }
      })(),
      custom: (() => {
        const c = custom()
        if (!c) return undefined
        const parts = parseAnsi(c, t.statusText)
        const text = parts.map((p) => p.text).join("")
        return text ? { text, parts } : undefined
      })(),
      unmerged: (() => {
        let files = 0
        let conflicts = 0
        for (const w of run.workspaces.values()) {
          files += w.files.length
          conflicts += w.conflicts.length ? 1 : 0
        }
        if (conflicts) return { text: `▲ ${conflicts} conflict${conflicts > 1 ? "s" : ""}`, fg: t.warning, tone: t.warning }
        return files ? { text: `⎇ ${files} unmerged`, fg: t.accent } : undefined
      })(),
    }
    const style = ui.prefs.status_style ?? "plain"
    const noBranch = (segs: Seg[]) => (run.branch ? segs : segs.filter((s) => s.text !== "@"))
    // streamer mode: always visible, so nobody forgets it is on (or thinks it is on when it is not)
    const streamer: Seg | undefined = ui.prefs.streamer ? { text: " ◉ STREAMER ", fg: t.background, bg: t.warning, bold: true } : undefined
    const line = renderStatusRow(
      templateChips(ui.config.ui.status_left, vars, t.statusText),
      templateChips(ui.config.ui.status_right, vars, t.statusText).map((c) => ({ ...c, segs: noBranch(c.segs) })),
      {
        style,
        width: props.width - (streamer ? streamer.text.length + 1 : 0),
        theme: t,
        // plain keeps the template's own punctuation exactly
        plainLeft: renderTemplate(ui.config.ui.status_left, vars, t.statusText),
        plainRight: noBranch(renderTemplate(ui.config.ui.status_right, vars, t.statusText)),
      },
    )
    return toStyled([streamer ? { ...line, segs: [streamer, { text: " " }, ...line.segs] } : line], props.width)
  })
  const bg = () => (ui.prefs.status_style === "plain" || ui.prefs.status_style === "powerline" ? ui.theme().statusBar : ui.theme().background)
  return (
    <box height={1} width={props.width} backgroundColor={bg()}>
      <Txt value={content()} />
    </box>
  )
}
