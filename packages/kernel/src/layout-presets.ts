/**
 * Layout presets: a named arrangement of the TUI — a base layout for the agent cards, how much
 * room the lead pane gets, what the main area shows (cards, a changes / inbox / timeline / radar
 * pane, or nothing) and an optional pane docked beside it. Built-ins ship here; your own live in
 * `[ui.layouts.<name>]` (or .baton/ui.json with ui.remember = "project"). Everything is pure so
 * the TUI and the tests share the same geometry.
 */
import { z } from "zod"

export const LAYOUT_BASES = ["grid", "list", "focus", "swarm", "wide"] as const
export type LayoutBase = (typeof LAYOUT_BASES)[number]

/** Panes that can fill the main area or be docked beside it. */
export const DOCK_PANES = ["inbox", "changes", "timeline", "radar", "plan"] as const
export type DockPane = (typeof DOCK_PANES)[number]

export const LEAD_SIZES = ["auto", "small", "compact", "full"] as const
export type LeadSize = (typeof LEAD_SIZES)[number]

export const DOCK_SIDES = ["top", "right", "bottom", "left"] as const
export type DockSide = (typeof DOCK_SIDES)[number]

export const LayoutPreset = z.object({
  /** One line shown in the picker. */
  description: z.string().optional(),
  /** Layout of the agent cards (unset = keep ui.layout). */
  base: z.enum(LAYOUT_BASES).optional(),
  /** The lead pane: auto (the base layout's size) · small · compact (two rows) · full (nothing else). */
  lead: z.enum(LEAD_SIZES).default("auto"),
  /** What fills the area beside the lead: the agent cards, a pane, or nothing. */
  body: z.enum(["cards", "none", ...DOCK_PANES]).default("cards"),
  /** Show the bus pane among the cards (unset = keep ui.show_bus). */
  bus: z.boolean().optional(),
  /** A pane docked next to everything else. */
  dock: z.enum(["none", ...DOCK_PANES]).default("none"),
  dock_side: z.enum(DOCK_SIDES).default("right"),
  /** The dock's share of the screen, in percent. */
  dock_size: z.number().int().min(10).max(80).default(35),
})
export type LayoutPreset = z.infer<typeof LayoutPreset>
export type LayoutPresetInput = z.input<typeof LayoutPreset>

export const DEFAULT_PRESET = "default"

const p = (v: LayoutPresetInput): LayoutPreset => LayoutPreset.parse(v)

export const BUILTIN_LAYOUT_PRESETS: Record<string, LayoutPreset> = {
  default: p({ description: "today's arrangement: your ui.layout, nothing docked" }),
  review: p({
    description: "changes pane large, inbox docked beside it, lead small",
    lead: "small",
    body: "changes",
    dock: "inbox",
    dock_side: "right",
    dock_size: 35,
  }),
  watch: p({
    description: "timeline docked on top, agent cards below, lead compact",
    lead: "compact",
    body: "cards",
    dock: "timeline",
    dock_side: "top",
    dock_size: 30,
  }),
  focus: p({ description: "only the lead pane, full height", lead: "full", body: "none" }),
}

/** Words `/layout` uses as subcommands: never preset names. */
const RESERVED = new Set(["save", "delete", "rm", "list", "next", "prev"])

/** A preset name is short, lower-case letters, digits, - and _; not a /layout subcommand or a base layout. */
export function validatePresetName(name: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) return "use 1-32 lower-case letters, digits, - or _"
  if (RESERVED.has(name)) return `"${name}" is a /layout subcommand`
  if ((LAYOUT_BASES as readonly string[]).includes(name) && !(name in BUILTIN_LAYOUT_PRESETS)) return `"${name}" is a base layout`
  return undefined
}

/** Built-ins first (in their order), then yours alphabetically; yours override a built-in of the same name. */
export function layoutPresetNames(user: Record<string, unknown> = {}): string[] {
  const builtin = Object.keys(BUILTIN_LAYOUT_PRESETS)
  return [
    ...builtin,
    ...Object.keys(user)
      .filter((n) => !builtin.includes(n))
      .sort(),
  ]
}

export interface ResolvedPreset {
  name: string
  preset: LayoutPreset
  source: "builtin" | "yours"
}

/** Parse a stored preset (config / ui.json); undefined + the reason when it doesn't validate. */
export function parseLayoutPreset(raw: unknown): { preset?: LayoutPreset; error?: string } {
  const r = LayoutPreset.safeParse(raw ?? {})
  if (r.success) return { preset: r.data }
  const i = r.error.issues[0]
  return { error: `${i?.path.join(".") || "preset"}: ${i?.message ?? "invalid"}` }
}

/** The preset called `name` (yours win over built-ins), or undefined when there's none / it's invalid. */
export function resolveLayoutPreset(name: string | undefined, user: Record<string, unknown> = {}): ResolvedPreset | undefined {
  const n = (name ?? DEFAULT_PRESET).trim() || DEFAULT_PRESET
  if (Object.hasOwn(user, n)) {
    const { preset } = parseLayoutPreset(user[n])
    if (preset) return { name: n, preset, source: "yours" }
  }
  const b = BUILTIN_LAYOUT_PRESETS[n]
  return b ? { name: n, preset: b, source: "builtin" } : undefined
}

/** Like resolveLayoutPreset, but an unknown name falls back to "default". */
export function activeLayoutPreset(name: string | undefined, user: Record<string, unknown> = {}): ResolvedPreset {
  return resolveLayoutPreset(name, user) ?? { name: DEFAULT_PRESET, preset: BUILTIN_LAYOUT_PRESETS.default!, source: "builtin" }
}

/** The preset after (dir 1) or before (dir -1) `current` in the list. */
export function cyclePresetName(current: string, names: readonly string[], dir: 1 | -1 = 1): string {
  if (!names.length) return DEFAULT_PRESET
  const i = names.indexOf(current)
  if (i < 0) return names[dir === 1 ? 0 : names.length - 1]!
  return names[(i + dir + names.length) % names.length]!
}

/** The current arrangement as a preset to save: the active preset's panes plus your base layout and bus. */
export function capturePreset(cur: { preset: LayoutPreset; layout: LayoutBase; show_bus: boolean }): LayoutPreset {
  const { description: _d, ...rest } = cur.preset
  return { ...rest, base: cur.layout, bus: cur.show_bus }
}

/** Only the keys that differ from the defaults, flattened for `[ui.layouts.<name>]` (always at least `lead`). */
export function presetEntries(preset: LayoutPreset): [string, string | number | boolean][] {
  const defaults = LayoutPreset.parse({})
  const out: [string, string | number | boolean][] = []
  for (const k of Object.keys(LayoutPreset.shape) as (keyof LayoutPreset)[]) {
    const v = preset[k]
    if (v === undefined) continue
    if (k !== "lead" && v === defaults[k]) continue
    out.push([k, v])
  }
  return out
}

export interface Size {
  w: number
  h: number
}

export interface LayoutPlan {
  /** The docked pane and where it sits, when there's room for it. */
  dock?: { pane: DockPane; side: DockSide; w: number; h: number }
  /** Everything else: lead + body. */
  inner: Size
  /** "row" when the dock sits left / right of the inner area. */
  direction: "row" | "column"
  /** The lead takes the whole inner area. */
  leadOnly: boolean
  /** Lead rows when the preset sizes it (undefined = the base layout decides). */
  leadRows?: number
  /** The lead is drawn slim (two rows, no transcript). */
  slim?: boolean
}

/** Smallest dock that's still useful. */
const MIN_DOCK: Size = { w: 24, h: 5 }

/**
 * Where a preset puts things on a `width` × `height` screen (below the status / hint bars).
 * Docks that don't fit are dropped rather than squeezed, the lead always keeps room for its input.
 */
export function planLayout(preset: LayoutPreset, opts: { width: number; height: number; hasWorkers: boolean; minCardHeight?: number }): LayoutPlan {
  const W = Math.max(1, opts.width)
  const H = Math.max(1, opts.height)
  let inner: Size = { w: W, h: H }
  let dock: LayoutPlan["dock"]
  let direction: LayoutPlan["direction"] = "column"
  if (preset.dock !== "none" && preset.lead !== "full") {
    const side = preset.dock_side
    const horizontal = side === "left" || side === "right"
    const total = horizontal ? W : H
    const minRest = horizontal ? 30 : 7
    const min = horizontal ? MIN_DOCK.w : MIN_DOCK.h
    const size = Math.min(total - minRest, Math.max(min, Math.round((total * preset.dock_size) / 100)))
    if (size >= min) {
      dock = horizontal ? { pane: preset.dock, side, w: size, h: H } : { pane: preset.dock, side, w: W, h: size }
      inner = horizontal ? { w: W - size, h: H } : { w: W, h: H - size }
      direction = horizontal ? "row" : "column"
    }
  }
  const minLead = Math.min(inner.h, 5)
  // the lead alone: asked for, nothing to show beside it, or no room to split
  const cardsEmpty = preset.body === "cards" && !opts.hasWorkers
  if (preset.lead === "full" || preset.body === "none" || cardsEmpty || inner.h < 12 || inner.w < 30)
    return { ...(dock ? { dock } : {}), inner, direction, leadOnly: true }
  let leadRows: number | undefined
  let slim: boolean | undefined
  if (preset.lead === "compact") {
    leadRows = 2
    slim = true
  } else if (preset.lead === "small")
    leadRows = Math.max(Math.min(7, inner.h - 5), Math.min(9, Math.round(inner.h * 0.22))) // room for a status line and the input
  else if (preset.body !== "cards") leadRows = Math.max(minLead, Math.round(inner.h * 0.34))
  return { ...(dock ? { dock } : {}), inner, direction, leadOnly: false, ...(leadRows !== undefined ? { leadRows } : {}), ...(slim ? { slim } : {}) }
}

const LABEL: Record<string, string> = { cards: "cards", inbox: "inbox", changes: "changes", timeline: "timeline", radar: "radar", plan: "plan" }

/**
 * A small character drawing of the arrangement (for the picker): boxes for the lead, the body and
 * the dock, labelled. Exactly `h` lines of `w` characters.
 */
export function presetPreview(preset: LayoutPreset, w: number, h: number, base: LayoutBase = "grid"): string[] {
  const grid = Array.from({ length: h }, () => Array.from({ length: w }, () => " "))
  const box = (x: number, y: number, bw: number, bh: number, label: string) => {
    if (bw < 2 || bh < 2) return
    for (let i = 0; i < bw; i++) {
      grid[y]![x + i] = "─"
      grid[y + bh - 1]![x + i] = "─"
    }
    for (let j = 0; j < bh; j++) {
      grid[y + j]![x] = "│"
      grid[y + j]![x + bw - 1] = "│"
    }
    grid[y]![x] = "┌"
    grid[y]![x + bw - 1] = "┐"
    grid[y + bh - 1]![x] = "└"
    grid[y + bh - 1]![x + bw - 1] = "┘"
    const t = label.slice(0, Math.max(0, bw - 2))
    const ly = y + Math.floor((bh - 1) / 2)
    const lx = x + 1 + Math.max(0, Math.floor((bw - 2 - t.length) / 2))
    const row = grid[bh >= 3 ? ly : y]!
    for (let i = 0; i < t.length; i++) row[lx + i] = t[i]!
  }
  // scale a 120×36 screen down to the preview box
  const plan = planLayout(preset, { width: 120, height: 36, hasWorkers: true })
  const sx = (v: number) => Math.round((v * w) / 120)
  const sy = (v: number) => Math.round((v * h) / 36)
  let ix = 0
  let iy = 0
  let iw = w
  let ih = h
  if (plan.dock) {
    const d = plan.dock
    const label = LABEL[d.pane] ?? d.pane
    if (d.side === "left" || d.side === "right") {
      const dw = Math.max(4, sx(d.w))
      iw = w - dw
      if (d.side === "left") {
        box(0, 0, dw, h, label)
        ix = dw
      } else box(iw, 0, dw, h, label)
    } else {
      const dh = Math.max(2, sy(d.h))
      ih = h - dh
      if (d.side === "top") {
        box(0, 0, w, dh, label)
        iy = dh
      } else box(0, ih, w, dh, label)
    }
  }
  const bodyLabel = preset.body === "cards" ? `cards · ${preset.base ?? base}` : (LABEL[preset.body] ?? preset.body)
  const effBase = preset.base ?? base
  if (plan.leadOnly) box(ix, iy, iw, ih, "lead")
  else if (effBase === "wide" && preset.body === "cards" && preset.lead === "auto") {
    const lw = Math.max(4, Math.round(iw * 0.38))
    box(ix, iy, lw, ih, "lead")
    box(ix + lw, iy, iw - lw, ih, bodyLabel)
  } else {
    const rows = plan.leadRows ?? Math.round(plan.inner.h * 0.34)
    const lh = Math.min(ih - 2, Math.max(2, Math.round((rows * ih) / plan.inner.h)))
    box(ix, iy, iw, lh, "lead")
    box(ix, iy + lh, iw, ih - lh, bodyLabel)
  }
  return grid.map((r) => r.join(""))
}
