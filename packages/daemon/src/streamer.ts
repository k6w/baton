/**
 * Streamer mode for the web view. The app's toggle (/streamer, its key, Settings) saves `streamer` in
 * ui.json, like the app's other runtime prefs; `ui.streamer` in config.toml is the default. The page
 * can't run the masker (it's plain browser code), so the daemon masks what it sends: every string
 * through maskForDisplay, except identifiers the page posts back (agentId, requestId, …).
 */
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { maskForDisplay, projectBatonDir, stateDir } from "@batonsh/kernel"

const files = new Map<string, { stamp: string; streamer: boolean | undefined }>()

/** `streamer` in one ui.json (re-read only when the file changes). */
function fromFile(path: string): boolean | undefined {
  // mtime and size: two writes within one mtime tick (on → off) still differ in size
  let stamp: string
  try {
    const st = statSync(path)
    stamp = `${st.mtimeMs}:${st.size}`
  } catch {
    files.delete(path)
    return undefined
  }
  const hit = files.get(path)
  if (hit && hit.stamp === stamp) return hit.streamer
  let streamer: boolean | undefined
  try {
    const v = (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>).streamer
    streamer = typeof v === "boolean" ? v : undefined
  } catch {}
  files.set(path, { stamp, streamer })
  return streamer
}

/** Is streamer mode on for this project: this project's ui.json, then yours, then config. */
export function streamerMode(projectRoot: string, configDefault: boolean | undefined, uiDir = stateDir()): boolean {
  return fromFile(join(projectBatonDir(projectRoot), "ui.json")) ?? fromFile(join(uiDir, "ui.json")) ?? configDefault ?? false
}

// what the page reads as identifiers or enums (and posts back): never masked. Matched by field name, so
// buildView (web-view.ts) names such fields this way; learn offers' text is the one value posted back
// that is masked, and /api/learn/apply maps it back
const KEEP = new Set(["id", "kind", "role", "status", "toolKind", "direction", "lang", "mode", "state", "verb", "route", "tab", "version"])
const keep = (key: string) => KEEP.has(key) || /(?:Id|Ids|Key)$/.test(key)

/** `value` with every displayed string masked (keys and identifiers stay). */
export function maskShown<T>(value: T): T {
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "string") return key && keep(key) ? v : maskForDisplay(v)
    if (Array.isArray(v)) return v.map((x) => walk(x, key))
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v)) out[k] = walk(x, k)
      return out
    }
    return v
  }
  return walk(value) as T
}
