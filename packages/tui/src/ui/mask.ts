/**
 * Streamer mode on screen. Every row goes through toStyled / segs, which call `maskText` per segment;
 * the feed renderers also mask each item's text before wrapping (so a key split by a line break is
 * still caught). Display only: stored events and what agents receive keep the real text.
 *
 * `streamerOn` reads a store field, so every expression that masked (or would have) re-runs when it flips;
 * `maskGen` goes into the render caches' keys so nothing rendered before a toggle is reused after it.
 */
import { maskForDisplay } from "@batonsh/kernel"
import { createSignal } from "solid-js"

// bound to the UI's prefs store (ui.prefs.streamer): reading it is reactive. The binding is a signal
// too, so a watcher created before bindStreamer (module-level effects) follows the rebind.
const [source, setSource] = createSignal<() => boolean>(() => false)
let last = false
let gen = 0

/** Where the on/off state lives (createUiState binds ui.prefs.streamer). */
export function bindStreamer(get: () => boolean): void {
  setSource(() => get)
}

/** Is streamer mode on (reactive)? */
export function streamerOn(): boolean {
  const v = !!source()()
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

/**
 * Where `text` holds something streamer mode would mask, as [start, end) offsets: for inputs, which
 * show their own buffer (the value must stay real, so the spans are painted over instead).
 * Per whitespace-separated token, plus runs of up to 4 tokens for what spans a space ("Bearer <token>",
 * "+1 415 555 0132"): a run that masks when none of its tokens does is covered, shortest suffix first.
 *
 * Runs on every edit, so a big paste must stay cheap: the text is checked in line-aligned chunks of at
 * most 4 KB (one memoized maskText each, so unchanged chunks cost a lookup), and only a chunk that
 * masks is looked at token by token.
 */
export function sensitiveSpans(text: string): [number, number][] {
  if (!text) return []
  const p = lastSeen
  const gen = maskGen()
  let out: [number, number][]
  if (p && p.gen === gen && p.text.length > 2 * EDGE) out = edited(p.text, p.spans, text)
  else out = chunkSpans(text, 0, text.length)
  lastSeen = { text, spans: out, gen }
  return out.map(([a, b]) => [a, b])
}

// the last text seen and its spans: an edit only re-checks around what changed
let lastSeen: { text: string; spans: [number, number][]; gen: number } | undefined
const EDGE = 400 // re-checked on each side of an edit (covers a run of 4 tokens around it)

/** Spans of `text`, an edit of `old` (spans `spans`): kept before the change, shifted after it. */
function edited(old: string, spans: [number, number][], text: string): [number, number][] {
  const max = Math.min(old.length, text.length)
  let pre = 0
  while (pre < max && old.charCodeAt(pre) === text.charCodeAt(pre)) pre++
  let suf = 0
  while (suf < max - pre && old.charCodeAt(old.length - 1 - suf) === text.charCodeAt(text.length - 1 - suf)) suf++
  const delta = text.length - old.length
  // the window: EDGE around the change, out to whitespace, widened over any span it cuts into
  let from = Math.max(0, pre - EDGE)
  while (from > 0 && /\S/.test(text[from - 1]!)) from--
  for (const [a, b] of spans) if (a < from && b >= from) from = a
  // and 4 more tokens back: where a run of up to 4 tokens begins depends on where the scan starts
  for (let n = 0; n < 4 && from > 0; n++) {
    while (from > 0 && /\s/.test(text[from - 1]!)) from--
    while (from > 0 && /\S/.test(text[from - 1]!)) from--
  }
  let to = Math.min(text.length, text.length - suf + EDGE)
  while (to < text.length && /\S/.test(text[to]!)) to++
  const tail = old.length - suf // old spans from here on are unchanged, at +delta
  for (const [a, b] of spans) if (a >= tail && a + delta < to && b + delta > to) to = b + delta
  const out: [number, number][] = spans.filter(([, b]) => b <= from).map(([a, b]) => [a, b])
  out.push(...chunkSpans(text, from, to))
  for (const [a, b] of spans) if (a >= tail && a + delta >= to) out.push([a + delta, b + delta])
  return out
}

/** Spans in text[from, to): line-aligned chunks of at most 4 KB, token by token only where a chunk masks. */
function chunkSpans(whole: string, from: number, to: number): [number, number][] {
  const text = whole.slice(from, to)
  const out: [number, number][] = []
  for (const [s0, e] of chunksOf(text)) {
    const s = s0
    const chunk = text.slice(s, e)
    if (maskText(chunk) === chunk) continue
    for (const [a, b] of tokenSpans(chunk)) {
      const prev = out.at(-1)
      // a hidden run continued across a chunk boundary (only spaces between): one bar
      if (prev && prev[1] <= s + a && !text.slice(prev[1], s + a).trim()) prev[1] = s + b
      else out.push([s + a, s + b])
    }
  }
  return out.map(([a, b]) => [a + from, b + from])
}

const CHUNK = 4000 // under maskText's 4096 (longer strings aren't masked or memoized)

/** `text` cut into pieces of at most CHUNK chars: after a newline when there is one, else after a space. */
function chunksOf(text: string): [number, number][] {
  const out: [number, number][] = []
  for (let s = 0; s < text.length; ) {
    let e = Math.min(text.length, s + CHUNK)
    if (e < text.length) {
      const nl = text.lastIndexOf("\n", e - 1)
      const ws = nl > s ? nl : Math.max(text.lastIndexOf(" ", e - 1), text.lastIndexOf("\t", e - 1))
      if (ws > s) e = ws + 1
    }
    out.push([s, e])
    s = e
  }
  return out
}

function tokenSpans(text: string): [number, number][] {
  const toks: [number, number][] = []
  for (const m of text.matchAll(/\S+/g)) toks.push([m.index ?? 0, (m.index ?? 0) + m[0].length])
  const single = toks.map(([s, e]) => maskText(text.slice(s, e)) !== text.slice(s, e))
  const hit = [...single]
  for (let i = 0; i + 1 < toks.length; i++) {
    // (from the single-token hits only: what a run covers then depends on its neighbours, not on runs
    // found further left, so an edit is re-checked a few tokens around it)
    if (single[i] || single[i + 1]) continue
    for (let j = i + 1; j < Math.min(toks.length, i + 4); j++) {
      // a run through a token that masks on its own masks for that reason alone: not a run
      if (single[j]) break
      const span = text.slice(toks[i]![0], toks[j]![1])
      if (maskText(span) !== span) {
        // the shortest run ending at j that still masks: words before it stay visible
        let from = i
        for (let a = j - 1; a > i; a--) {
          const shorter = text.slice(toks[a]![0], toks[j]![1])
          if (maskText(shorter) !== shorter) {
            from = a
            break
          }
        }
        for (let k = from; k <= j; k++) hit[k] = true
        break
      }
    }
  }
  const out: [number, number][] = []
  toks.forEach((t, i) => {
    if (!hit[i]) return
    const last = out.at(-1)
    // a run of hidden tokens is one bar, the spaces between them included
    if (last && hit[i - 1]) last[1] = t[1]
    else out.push([t[0], t[1]])
  })
  return out
}
