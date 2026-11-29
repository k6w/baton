/**
 * The memory view (/mem, alt+m): RAM per agent (its whole process tree), a sparkline of recent
 * samples, the biggest processes in it, and the machine's free memory. Pure helpers here; the
 * view itself is components/Memory.tsx. Numbers come from the daemon's `resources.snapshot`,
 * polled only while something on screen shows them.
 */
import { leftoverLabel, type UiConfig } from "@batonsh/kernel"
import type { AgentMemory, ResourcesSnapshot } from "@batonsh/protocol"
import type { ResolvedTheme } from "@batonsh/themes"
import { clip, type Line, type Seg } from "./lines.ts"

const GIB = 1024 ** 3
const SPARK = "▁▂▃▄▅▆▇█"
/** Processes listed under each agent. */
export const PROCS_PER_AGENT = 4

/** 1.2 GB · 340 MB · 12 GB. */
export function fmtMem(bytes: number): string {
  if (!(bytes > 0)) return "0 MB"
  const gb = bytes / GIB
  if (gb >= 10) return `${gb.toFixed(0)} GB`
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/** Recent totals as a sparkline, scaled to their own peak, right-aligned in `width` cells. */
export function memSpark(history: readonly number[], width = 12): string {
  const h = history.slice(-width)
  const max = Math.max(...h, 0)
  const cells = h.map((v) => (max > 0 ? (SPARK[Math.min(SPARK.length - 1, Math.round((v / max) * (SPARK.length - 1)))] as string) : " "))
  return cells.join("").padStart(width)
}

/** A selectable row of the view: an agent, one process in its tree, or a program an agent left running. */
export type MemRow =
  | { kind: "agent"; agentId: string }
  | { kind: "proc"; agentId: string; pid: number; name: string; root: boolean }
  | { kind: "leftover"; agentId: string; pid: number; name: string; pending: boolean }

export function memRows(snap: ResourcesSnapshot | undefined): MemRow[] {
  const rows: MemRow[] = []
  for (const a of snap?.agents ?? []) {
    rows.push({ kind: "agent", agentId: a.agentId })
    for (const p of a.top.slice(0, PROCS_PER_AGENT)) rows.push({ kind: "proc", agentId: a.agentId, pid: p.pid, name: p.name, root: !!p.root })
  }
  for (const l of snap?.leftovers ?? []) rows.push({ kind: "leftover", agentId: l.agentId, pid: l.pid, name: l.name, pending: !!l.pending })
  return rows
}

/** How tight memory is: below min_free_gib new agents wait; below 1.5× the lead is warned. */
export function memPressure(snap: Pick<ResourcesSnapshot, "free" | "minFreeGib">): "ok" | "low" | "critical" {
  if (!(snap.minFreeGib > 0)) return "ok"
  if (snap.free < snap.minFreeGib * GIB) return "critical"
  if (snap.free < snap.minFreeGib * 1.5 * GIB) return "low"
  return "ok"
}

/** Whether anything configured shows memory outside the view: `{mem}` in a status / card template, card field `mem`. */
export function memoryInUse(ui: Pick<UiConfig, "status_left" | "status_right" | "card_fields" | "card_header" | "card_status">): boolean {
  const has = (s: string | undefined) => !!s?.includes("{mem}")
  return has(ui.status_left) || has(ui.status_right) || has(ui.card_header) || has(ui.card_status) || ui.card_fields.includes("mem")
}

export interface MemLinesOpts {
  theme: ResolvedTheme
  /** Selected row index into memRows. */
  sel: number
  /** Agent colour (falls back to the theme's text). */
  color?: (a: AgentMemory) => string | undefined
  /** Pending confirmation, shown at the bottom. */
  confirm?: string
  /** Clock for ages (tests). */
  now?: number
}

const STATUS_FG = (t: ResolvedTheme, status: string) =>
  status === "busy" ? t.success : status === "sleeping" ? t.textSubtle : status === "error" || status === "exited" ? t.error : t.textMuted

/** The view's body as lines (header, one block per agent, confirmation). */
export function memLines(snap: ResourcesSnapshot | undefined, o: MemLinesOpts): Line[] {
  const t = o.theme
  const out: Line[] = []
  if (!snap) {
    out.push({ segs: [{ text: "Reading the process table…", fg: t.textMuted }] })
    return out
  }
  const pressure = memPressure(snap)
  const freeFg = pressure === "critical" ? t.error : pressure === "low" ? t.warning : t.success
  out.push({
    segs: [
      { text: "machine ", fg: t.textMuted },
      { text: `${fmtMem(snap.free)} free`, fg: freeFg, bold: pressure !== "ok" },
      { text: ` of ${fmtMem(snap.total)}`, fg: t.textMuted },
      { text: "  ·  ", fg: t.textSubtle },
      { text: "baton ", fg: t.textMuted },
      { text: fmtMem(snap.baton), fg: t.text, bold: true },
      { text: ` (daemon ${fmtMem(snap.daemon)})`, fg: t.textSubtle },
      ...(snap.minFreeGib > 0 ? [{ text: `  ·  new agents wait below ${snap.minFreeGib} GB`, fg: t.textSubtle }] : []),
    ],
  })
  if (pressure !== "ok")
    out.push({
      segs: [
        {
          text:
            pressure === "critical"
              ? "Memory is below resources.min_free_gib: new agents won't start."
              : "Memory is running low: sleep idle agents or stop some.",
          fg: freeFg,
        },
      ],
    })
  if (snap.error) out.push({ segs: [{ text: `process table: ${snap.error}`, fg: t.warning }] })
  out.push({ segs: [] })
  if (!snap.agents.length) out.push({ segs: [{ text: "No agents running.", fg: t.textMuted }] })
  const nameW = Math.min(18, Math.max(6, ...snap.agents.map((a) => a.name.length)))
  let i = 0
  for (const a of snap.agents) {
    const on = i === o.sel
    const fg = o.color?.(a) ?? t.text
    const total = a.noProcess ? "—" : fmtMem(a.rss)
    const segs: Seg[] = [
      { text: on ? "▸ " : "  ", fg: t.primary },
      { text: clip(a.name, nameW).padEnd(nameW + 1), fg, bold: true },
      { text: total.padStart(7), fg: a.noProcess ? t.textSubtle : t.text, bold: !a.noProcess },
      { text: ` ${memSpark(a.history)}`, fg: t.accent },
      { text: `  ${a.status}`, fg: STATUS_FG(t, a.status) },
      ...(a.count > 1 ? [{ text: `  ${a.count} processes`, fg: t.textSubtle }] : []),
      ...(a.noProcess && a.status !== "sleeping" ? [{ text: "  no process of its own", fg: t.textSubtle }] : []),
    ]
    out.push({ segs, ...(on ? { bg: t.backgroundElement } : {}) })
    i++
    for (const p of a.top.slice(0, PROCS_PER_AGENT)) {
      const pon = i === o.sel
      out.push({
        segs: [
          { text: pon ? "▸ " : "  ", fg: t.primary },
          { text: "  ", fg: t.textSubtle },
          { text: clip(p.name, nameW - 2).padEnd(nameW - 1), fg: p.root ? t.textMuted : t.text },
          { text: fmtMem(p.rss).padStart(7), fg: t.textMuted },
          { text: `  pid ${p.pid}`, fg: t.textSubtle },
          ...(p.root ? [{ text: "  agent CLI", fg: t.textSubtle }] : []),
        ],
        ...(pon ? { bg: t.backgroundElement } : {}),
      })
      i++
    }
  }
  const left = snap.leftovers ?? []
  if (left.length) {
    out.push({ segs: [] })
    out.push({
      segs: [
        { text: "Left running by agents", fg: t.text, bold: true },
        { text: "  k ends one", fg: t.textSubtle },
      ],
    })
    for (const l of left) {
      const on = i === o.sel
      out.push({
        segs: [
          { text: on ? "▸ " : "  ", fg: t.primary },
          { text: "  ", fg: t.textSubtle },
          { text: leftoverLabel(l, o.now), fg: t.text },
          { text: `  pid ${l.pid}`, fg: t.textSubtle },
          { text: `  from ${l.agent}`, fg: t.textMuted },
          ...(l.pending ? [{ text: "  waiting in the inbox", fg: t.warning }] : []),
        ],
        ...(on ? { bg: t.backgroundElement } : {}),
      })
      i++
    }
  }
  if (o.confirm) {
    out.push({ segs: [] })
    out.push({ segs: [{ text: `${o.confirm}  y / enter to confirm, any other key cancels`, fg: t.warning, bold: true }] })
  }
  return out
}

/**
 * Polls `resources.snapshot` (with `watch`, which keeps the daemon's sampler going) every
 * `everyMs` while started; stops cleanly.
 */
export class MemoryPoller {
  private timer: ReturnType<typeof setInterval> | undefined
  private inFlight = false
  constructor(
    private readonly fetch: () => Promise<ResourcesSnapshot>,
    private readonly set: (s: ResourcesSnapshot) => void,
    private readonly everyMs = 10_000,
  ) {}

  get running(): boolean {
    return !!this.timer
  }

  start(): void {
    if (this.timer) return
    void this.poll()
    this.timer = setInterval(() => void this.poll(), this.everyMs)
    this.timer.unref?.()
  }

  async poll(): Promise<void> {
    if (this.inFlight) return
    this.inFlight = true
    try {
      this.set(await this.fetch())
    } catch {
    } finally {
      this.inFlight = false
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}
