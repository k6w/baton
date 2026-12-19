/**
 * Card customization: the values behind `ui.card_fields` (shown on a card before its agent has
 * output) and the `ui.card_header` / `ui.card_status` format strings, which reuse the status bar's
 * `renderTemplate`. Pure functions: AgentCard only calls them.
 */
import { formatCost, type RunState } from "@batonsh/kernel"
import type { AgentView, ResourcesSnapshot } from "@batonsh/protocol"
import type { ResolvedTheme } from "@batonsh/themes"
import { renderTemplate } from "./components/StatusBar.tsx"
import { checkpointAge, type Line, type Seg, todoSubtitle } from "./lines.ts"
import { fmtMem } from "./memory.ts"
import { contextPct, modelWithEffort } from "./models.ts"
import { ctxBar, formatElapsed } from "./status-line.ts"

/** Every field `ui.card_fields` can list (Settings offers these). */
export const CARD_FIELDS = [
  "adapter",
  "version",
  "model",
  "dir",
  "approval",
  "role",
  "session",
  "context",
  "cost",
  "todo",
  "branch",
  "elapsed",
  "files",
  "mem",
  "checkpoint",
] as const

/** Fields the identity lines in lines.ts already draw; the rest come from `cardFieldLines`. */
const BUILTIN_FIELDS = new Set(["adapter", "version", "model", "dir", "approval", "role", "session"])

/** Values for the new card fields and the card templates, as plain text (undefined = nothing to show). */
export function cardValues(a: AgentView, run: RunState, now: number, mem?: ResourcesSnapshot): Record<string, string | undefined> {
  const m = mem?.agents.find((x) => x.agentId === a.agentId)
  const ws = run.workspaces.get(a.agentId)
  const ctx = contextPct(a)
  const todo = todoSubtitle(a.planEntries)
  return {
    name: a.name,
    role: a.role,
    label: a.label,
    adapter: a.adapter,
    model: modelWithEffort(a.model, a.effort),
    status: a.status,
    context: ctx !== undefined ? `ctx ${ctxBar(ctx)} ${ctx}%` : undefined,
    ctx: ctx !== undefined ? `${ctx}%` : undefined,
    cost: a.usage.costUsd ? formatCost(a.usage.costUsd) : undefined,
    todo,
    branch: ws?.branch,
    elapsed: a.startedAt ? formatElapsed(now - a.startedAt) : undefined,
    files: ws?.files.length ? `${ws.files.length} file${ws.files.length === 1 ? "" : "s"} +${ws.added} −${ws.removed}` : undefined,
    progress: a.progress !== undefined ? `${Math.round(a.progress * 100)}%` : undefined,
    checkpoint: a.checkpoint ? `${checkpointAge(a.checkpoint.at, now)}${a.checkpoint.auto ? " (auto)" : ""}` : undefined,
    mem: m && !m.noProcess ? `${fmtMem(m.rss)}${m.count > 1 ? ` · ${m.count} procs` : ""}` : undefined,
  }
}

/** Lines for the card fields lines.ts doesn't know (context, cost, todo, branch, elapsed, files, mem). */
export function cardFieldLines(a: AgentView, run: RunState, now: number, fields: readonly string[], t: ResolvedTheme, mem?: ResourcesSnapshot): Line[] {
  const v = cardValues(a, run, now, mem)
  const out: Line[] = []
  for (const f of fields) {
    if (BUILTIN_FIELDS.has(f)) continue
    const val = v[f]
    if (val)
      out.push({
        segs: [
          { text: `${f}: `, fg: t.textMuted },
          { text: val, fg: t.textMuted },
        ],
      })
  }
  return out
}

/** A card template ("{name} · {model} · {ctx}") as segments; empty when every variable is empty. */
export function cardTemplate(
  fmt: string,
  a: AgentView,
  run: RunState,
  now: number,
  t: ResolvedTheme,
  opts: { glyph?: string; bold?: string[]; mem?: ResourcesSnapshot } = {},
): Seg[] {
  if (!fmt.trim()) return []
  const v = cardValues(a, run, now, opts.mem)
  const ctx = contextPct(a)
  const vars: Record<string, Seg | undefined> = {}
  for (const [k, val] of Object.entries(v)) if (val) vars[k] = { text: val, fg: t.textMuted }
  if (vars.name) vars.name = { text: a.name, fg: t.text, bold: true }
  if (opts.glyph) vars.icon = { text: opts.glyph, fg: t.text }
  if (ctx !== undefined) {
    const tone = ctx >= 95 ? t.error : ctx >= 80 ? t.warning : t.textMuted
    vars.ctx = { text: `${ctx}%`, fg: tone }
    vars.context = { text: `ctx ${ctxBar(ctx)} ${ctx}%`, fg: tone }
  }
  const segs = renderTemplate(fmt, vars, t.textSubtle)
  return segs
}
