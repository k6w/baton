/**
 * The inbox's "programs an agent left running" item: End all / Keep all / Choose… — choosing
 * toggles end or keep per program, and "remember" turns a program's choice into a rule
 * ([resources.leftover_rules]). Pure state + rendering here; Overlays.tsx wires the keys.
 */
import { type LeftoverBatch, leftoverLabel } from "@batonsh/kernel"
import type { ResolvedTheme } from "@batonsh/themes"
import type { Seg } from "./lines.ts"

export interface LeftoverForm {
  batchId: string
  procs: LeftoverBatch["procs"]
  /** Pids to end (the rest keep running). */
  end: Set<number>
  /** Program names to remember the choice for. */
  remember: Set<string>
  row: number
}

/** A fresh choice: everything kept until you pick what to end. */
export function newLeftoverForm(b: LeftoverBatch): LeftoverForm {
  return { batchId: b.batchId, procs: b.procs, end: new Set(), remember: new Set(), row: 0 }
}

export type LeftoverKeyResult = { kind: "none" } | { kind: "back" } | { kind: "submit"; end: number[]; remember: string[] }

/** What to send for a decision. */
export function leftoverDecision(f: LeftoverForm): { batchId: string; end: number[]; remember: string[] } {
  return { batchId: f.batchId, end: f.procs.filter((p) => f.end.has(p.pid)).map((p) => p.pid), remember: [...f.remember] }
}

/** One key in the choose card: ↑↓ (j/k) move · space toggle end / keep · r remember · enter apply · esc back. */
export function leftoverKey(f: LeftoverForm, key: string): LeftoverKeyResult {
  const n = f.procs.length
  const cur = f.procs[f.row]
  if (key === "escape") return { kind: "back" }
  if (key === "down" || key === "j") f.row = (f.row + 1) % Math.max(1, n)
  else if (key === "up" || key === "k") f.row = (f.row - 1 + n) % Math.max(1, n)
  else if ((key === "space" || key === " " || key === "x") && cur) {
    if (f.end.has(cur.pid)) f.end.delete(cur.pid)
    else f.end.add(cur.pid)
  } else if (key === "r" && cur) {
    const name = cur.name.toLowerCase()
    if (f.remember.has(name)) f.remember.delete(name)
    else f.remember.add(name)
  } else if (key === "return" || key === "enter") {
    const d = leftoverDecision(f)
    return { kind: "submit", end: d.end, remember: d.remember }
  }
  return { kind: "none" }
}

/** The card: one row per program with its choice and remember mark. `active`: keys go to it. */
export function leftoverCard(f: LeftoverForm, o: { active: boolean; theme: ResolvedTheme; agent: string; now?: number }): Seg[][] {
  const t = o.theme
  const lines: Seg[][] = []
  lines.push([{ text: `${o.agent} stopped; these are still running. Nothing is ended until you decide.`, fg: t.textMuted }])
  f.procs.forEach((p, i) => {
    const cur = o.active && f.row === i
    const ending = f.end.has(p.pid)
    const remembered = f.remember.has(p.name.toLowerCase())
    lines.push([
      { text: cur ? "› " : "  ", fg: t.accent, bold: true },
      { text: ending ? "[end] " : "[keep]", fg: ending ? t.error : t.success, bold: true },
      { text: " " },
      { text: leftoverLabel(p, o.now), fg: t.text, bold: cur },
      { text: `  pid ${p.pid}`, fg: t.textSubtle },
      ...(remembered ? [{ text: `  remember: always ${ending ? "end" : "keep"} ${p.name}`, fg: t.accent }] : []),
    ])
  })
  return lines
}
