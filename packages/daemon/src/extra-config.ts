/**
 * Config keys newer than the schema (`workspace.review_loop`, `budget.forecast_warn`, team
 * members' `model` / `skills` …): the parsed BatonConfig drops keys it doesn't know, so they are
 * read from the parsed config first (once the schema has them) and otherwise straight from the
 * TOML layers. Always with a default: a missing or malformed value never breaks anything.
 */
import { type BatonConfig, getPath, loadConfig } from "@batonsh/kernel"

const raw = new WeakMap<BatonConfig, Record<string, unknown>>()

function merge(into: Record<string, unknown>, from: Record<string, unknown>) {
  for (const [k, v] of Object.entries(from)) {
    const cur = into[k]
    if (v && typeof v === "object" && !Array.isArray(v) && cur && typeof cur === "object" && !Array.isArray(cur))
      merge(cur as Record<string, unknown>, v as Record<string, unknown>)
    else into[k] = v
  }
}

/** The project's config files merged (global < project < local), unvalidated. Cached per config object. */
export function rawConfig(projectRoot: string, config: BatonConfig): Record<string, unknown> {
  let r = raw.get(config)
  if (!r) {
    r = {}
    try {
      for (const l of loadConfig({ projectRoot, env: {} }).layers) merge(r, structuredClone(l.data))
    } catch {}
    raw.set(config, r)
  }
  return r
}

/** Forget the cached raw layers (after Baton itself wrote the config). */
export function forgetRawConfig(config: BatonConfig): void {
  raw.delete(config)
}

export function extraKey(projectRoot: string, config: BatonConfig, path: string): unknown {
  const parsed = getPath(config, path)
  if (parsed !== undefined) return parsed
  return getPath(rawConfig(projectRoot, config), path)
}

export function extraNumber(projectRoot: string, config: BatonConfig, path: string, def: number, min = -Infinity, max = Infinity): number {
  const v = extraKey(projectRoot, config, path)
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : Number.NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def
}

export function extraBool(projectRoot: string, config: BatonConfig, path: string, def: boolean): boolean {
  const v = extraKey(projectRoot, config, path)
  if (typeof v === "boolean") return v
  if (v === "true" || v === "on") return true
  if (v === "false" || v === "off") return false
  return def
}
