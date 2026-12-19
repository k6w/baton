/**
 * Streamer mode on screen. Every row goes through toStyled / segs, which call `maskText` per segment;
 * the feed renderers also mask each item's text before wrapping (so a key split by a line break is
 * still caught). Display only: stored events and what agents receive keep the real text.
 *
 * `streamerOn` reads a store field, so every expression that masked (or would have) re-runs when it flips;
 * `maskGen` goes into the render caches' keys so nothing rendered before a toggle is reused after it.
 */
import { maskForDisplay } from "@batonsh/kernel"

// bound to the UI's prefs store (ui.prefs.streamer): reading it is reactive
let source: () => boolean = () => false
let last = false
let gen = 0

/** Where the on/off state lives (createUiState binds ui.prefs.streamer). */
export function bindStreamer(get: () => boolean): void {
  source = get
}

/** Is streamer mode on (reactive)? */
export function streamerOn(): boolean {
  const v = !!source()
  if (v !== last) {
    // flipped: everything masked (or not) before is stale
    last = v
    gen++
    memo.clear()
  }
  return v
}

/** Changes on every toggle: part of every render cache key (reactive). */
export function maskGen(): number {
  streamerOn()
  return gen
}

// the same strings come back every frame (status lines, card fields): mask each once
const memo = new Map<string, string>()
const MAX_MEMO = 5000

/** `s` masked when streamer mode is on, else `s` itself. */
export function maskText(s: string): string {
  if (!streamerOn() || !s) return s
  const hit = memo.get(s)
  if (hit !== undefined) return hit
  const out = maskForDisplay(s)
  // big blobs (an export, a whole transcript) are masked once: not worth keeping
  if (s.length > 4096) return out
  if (memo.size >= MAX_MEMO) memo.clear()
  memo.set(s, out)
  return out
}

/** Every string in a value (a feed item) masked; ids and enum-like fields stay as they are. */
export function maskDeep<T>(value: T): T {
  if (!streamerOn()) return value
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "string") return key && KEEP.has(key) ? v : maskText(v)
    if (Array.isArray(v)) return v.map((x) => walk(x))
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v)) out[k] = walk(x, k)
      return out
    }
    return v
  }
  return walk(value) as T
}

const KEEP = new Set(["id", "kind", "role", "status", "toolKind", "parentId", "toolCallId", "messageId", "resultId", "inputId", "direction", "agentId", "lang"])
