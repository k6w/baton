/**
 * Output styles: named instruction presets that change how an agent answers (`/style concise`).
 * Yours live in config (`[styles.<name>] instructions = "…"`, `description = "…"`); three ship with Baton.
 * A config entry with a built-in's name replaces it.
 */
export interface OutputStyle {
  name: string
  description: string
  instructions: string
  source: "builtin" | "config"
}

export const BUILTIN_STYLES: Record<string, { description: string; instructions: string }> = {
  concise: {
    description: "short answers: the result first, no preamble or recap",
    instructions:
      "Be concise. Lead with the result or the answer. No preamble, no restating the task, no closing recap or offers of more help. Prefer short sentences and bullet lists; show code and commands, not descriptions of them.",
  },
  explanatory: {
    description: "say why: reasoning, trade-offs and what to look at next",
    instructions:
      "Be explanatory. When you make a choice, say why and what else you considered. Point out trade-offs, gotchas and the parts of the code worth understanding, in plain language. Define a term the first time you use it. Keep it organized with short headings or lists.",
  },
  "review-only": {
    description: "read and report: no edits, findings with file:line",
    instructions:
      "Review only. Do not edit, create or delete files and do not run commands that change anything. Read the code, then report findings ordered by severity, each with file:line, what is wrong, and a concrete suggested fix. Say plainly when something looks fine.",
  },
}

/** What the config's `[styles]` table holds, loosely typed (it comes from user TOML). */
export type StylesConfig = Record<string, { instructions?: string; description?: string } | undefined>

/** Every style by name: built-ins, then the config's (which win). Entries without instructions are skipped. */
export function listStyles(styles: StylesConfig | undefined): OutputStyle[] {
  const map = new Map<string, OutputStyle>()
  for (const [name, s] of Object.entries(BUILTIN_STYLES)) map.set(name, { name, ...s, source: "builtin" })
  for (const [raw, s] of Object.entries(styles ?? {})) {
    const name = raw.toLowerCase()
    const instructions = s?.instructions?.trim()
    if (!instructions) continue
    map.set(name, { name, description: s?.description?.trim() || firstLine(instructions), instructions, source: "config" })
  }
  return [...map.values()]
}

export function findStyle(styles: StylesConfig | undefined, name: string): OutputStyle | undefined {
  const n = name.trim().toLowerCase()
  return listStyles(styles).find((s) => s.name === n)
}

function firstLine(text: string): string {
  const l = text.split("\n")[0] ?? ""
  return l.length > 80 ? `${l.slice(0, 79)}…` : l
}

/** The terminal app's look presets (`/style classic`): a name the app takes first, so an output style can't use it from there. */
export const LOOK_STYLE_NAMES: readonly string[] = ["classic", "modern", "minimal", "accent", "tabs", "neon", "retro", "zen", "paper", "glass", "brutalist"]

/** Your `[styles.<name>]` entries named like a look preset, with the way to reach them anyway. */
export function styleCollisions(styles: StylesConfig | undefined): string[] {
  return Object.keys(styles ?? {})
    .map((n) => n.toLowerCase())
    .filter((n) => LOOK_STYLE_NAMES.includes(n) && styles?.[n]?.instructions?.trim())
    .map((n) => `[styles.${n}] has the name of a look preset, so /style ${n} changes the look in the terminal app: use /style set ${n} (or rename it)`)
}
