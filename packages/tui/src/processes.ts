/**
 * The process view (/ps, /processes [agent], p in an agent's zoom view): what each agent has
 * running below its own CLI — pid, command, memory, cpu, age, listening port. Pure helpers here;
 * the view is components/Processes.tsx. Numbers come from the daemon's `processes.list`, which
 * rides the memory sampler (read at most every 10 s) — the view asks no faster than that.
 */
import type { AgentProcesses, ProcessesSnapshot } from "@batonsh/protocol"
import type { ResolvedTheme } from "@batonsh/themes"
import { createSignal } from "solid-js"
import { clip, type Line, type Seg } from "./lines.ts"
import { fmtMem } from "./memory.ts"

/** How often an open view asks (the daemon's own sample interval; it never reads faster). */
export const PS_POLL_MS = 10_000

/** Agent the view is limited to (`/ps claude-2`, zoom `p`); undefined: every agent. */
export const [psFilter, setPsFilter] = createSignal<string | undefined>(undefined)

/** 45s · 12m · 3h · 2d. */
export function fmtAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 90) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 90) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}h`
  return `${Math.round(h / 24)}d`
}

export interface PsRow {
  agentId: string
  agent: string
  pid: number
  name: string
}

/** The selectable rows, in display order (agents' headers are not rows). */
export function psRows(snap: ProcessesSnapshot | undefined): PsRow[] {
  return (snap?.agents ?? []).flatMap((a) => a.procs.map((p) => ({ agentId: a.agentId, agent: a.name, pid: p.pid, name: p.name })))
}

export interface PsLinesOpts {
  theme: ResolvedTheme
  sel: number
  confirm?: string
  /** Clock for ages (tests). */
  now?: number
  color?: (a: AgentProcesses) => string | undefined
  filter?: string
}

const cell = (s: string, w: number) => clip(s, w).padEnd(w)

export function psLines(snap: ProcessesSnapshot | undefined, o: PsLinesOpts): Line[] {
  const t = o.theme
  const now = o.now ?? Date.now()
  const out: Line[] = []
  if (!snap) return [{ segs: [{ text: "Reading the process table…", fg: t.textMuted }] }]
  if (snap.error) out.push({ segs: [{ text: `process table: ${snap.error}`, fg: t.warning }] })
  const agents = snap.agents
  if (!agents.length) out.push({ segs: [{ text: o.filter ? `No agent "${o.filter}".` : "No agents running.", fg: t.textMuted }] })
  let i = 0
  for (const a of agents) {
    out.push({
      segs: [
        { text: a.name, fg: o.color?.(a) ?? t.text, bold: true },
        { text: `  ${a.status}`, fg: t.textMuted },
        { text: `  ${a.procs.length} running`, fg: t.textSubtle },
        ...(a.cliRss > 0 ? [{ text: `  (its CLI ${fmtMem(a.cliRss)}, not listed)`, fg: t.textSubtle }] : []),
      ],
    })
    if (!a.procs.length)
      out.push({ segs: [{ text: a.status === "sleeping" ? "  asleep: nothing running" : "  nothing running below its CLI", fg: t.textSubtle }] })
    for (const p of a.procs) {
      const on = i === o.sel
      const segs: Seg[] = [
        { text: on ? "▸ " : "  ", fg: t.primary },
        { text: String(p.pid).padStart(7), fg: t.textSubtle },
        { text: ` ${fmtMem(p.rss).padStart(7)}`, fg: t.text },
        { text: ` ${(p.cpu !== undefined ? `${p.cpu.toFixed(p.cpu >= 10 ? 0 : 1)}%` : "—").padStart(5)}`, fg: t.textMuted },
        { text: ` ${(p.started ? fmtAge(now - p.started) : "—").padStart(4)}`, fg: t.textMuted },
        { text: ` ${cell(p.ports?.length ? `:${p.ports.join(",:")}` : "", 7)}`, fg: t.accent },
        { text: ` ${p.cmd ?? p.name}`, fg: t.text },
      ]
      out.push({ segs, ...(on ? { bg: t.backgroundElement } : {}) })
      i++
    }
    out.push({ segs: [] })
  }
  if (o.confirm) out.push({ segs: [{ text: `${o.confirm}  y / enter to confirm, any other key cancels`, fg: t.warning, bold: true }] })
  return out
}
