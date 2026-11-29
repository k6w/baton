/**
 * Vim mode for the composer (`ui.vim`, `/vim`): a pure reducer over (mode, text, cursor, key).
 * Normal mode: h j k l · w b e · 0 ^ $ · x X · dd D · cw dw cc C · i a I A o O.
 * Insert mode leaves everything to the text box except esc (back to normal).
 */

export type VimMode = "normal" | "insert"

export interface VimState {
  mode: VimMode
  /** First key of an operator (`d` of `dd`, `c` of `cw`). */
  pending?: "d" | "c"
}

export interface VimResult {
  state: VimState
  text: string
  cursor: number
  /** The key was consumed (the text box must not see it). */
  handled: boolean
  /** j/k past the first/last line: let the composer browse history instead. */
  history?: "up" | "down"
}

export const initialVim = (): VimState => ({ mode: "insert" })

const cls = (c: string | undefined): 0 | 1 | 2 => (c === undefined || /\s/.test(c) ? 0 : /\w/.test(c) ? 1 : 2)

function lineBounds(text: string, cursor: number): [number, number] {
  const start = text.lastIndexOf("\n", cursor - 1) + 1
  const nl = text.indexOf("\n", cursor)
  return [start, nl < 0 ? text.length : nl]
}

/** Start of the next word (vim `w`). */
export function nextWord(text: string, i: number): number {
  const n = text.length
  if (i >= n) return n
  const c = cls(text[i])
  let j = i
  if (c !== 0) while (j < n && cls(text[j]) === c) j++
  while (j < n && cls(text[j]) === 0) j++
  return j
}

/** Start of the previous word (vim `b`). */
export function prevWord(text: string, i: number): number {
  let j = i
  while (j > 0 && cls(text[j - 1]) === 0) j--
  if (j === 0) return 0
  const c = cls(text[j - 1])
  while (j > 0 && cls(text[j - 1]) === c) j--
  return j
}

/** End of the current/next word, exclusive (what `cw` / `e` cover). */
export function wordEnd(text: string, i: number): number {
  const n = text.length
  let j = i
  while (j < n && cls(text[j]) === 0) j++
  const c = cls(text[j])
  while (j < n && cls(text[j]) === c && c !== 0) j++
  return j
}

/** In normal mode the cursor sits on a character: never past the line's last one. */
function clampNormal(text: string, cursor: number): number {
  const [s, e] = lineBounds(text, cursor)
  return Math.max(s, Math.min(cursor, e - 1))
}

/**
 * Apply one key. `key` is the typed character (`"h"`, `"A"`, `"$"`) or a key name
 * (`"escape"`, `"return"`, `"left"`, …).
 */
export function vimKey(state: VimState, text: string, cursor: number, key: string): VimResult {
  const out = (patch: Partial<VimResult> & { state?: VimState }): VimResult => ({ state, text, cursor, handled: true, ...patch })
  if (state.mode === "insert") {
    if (key === "escape") {
      const [s] = lineBounds(text, cursor)
      return out({ state: { mode: "normal" }, cursor: Math.max(s, cursor - 1) })
    }
    return out({ handled: false })
  }
  const normal: VimState = { mode: "normal" }
  const insert: VimState = { mode: "insert" }
  const [ls, le] = lineBounds(text, cursor)

  if (state.pending) {
    const op = state.pending
    if (key === op) {
      // dd / cc: the whole line
      if (op === "c") return out({ state: insert, text: text.slice(0, ls) + text.slice(le), cursor: ls })
      const from = le < text.length ? ls : Math.max(0, ls - 1)
      const to = le < text.length ? le + 1 : le
      const t = text.slice(0, from) + text.slice(to)
      return out({ state: normal, text: t, cursor: clampNormal(t, Math.min(from, t.length)) })
    }
    if (key === "w" || key === "e") {
      const end = op === "c" || key === "e" ? wordEnd(text, cursor) : nextWord(text, cursor)
      const t = text.slice(0, cursor) + text.slice(end)
      return out({ state: op === "c" ? insert : normal, text: t, cursor: op === "c" ? cursor : clampNormal(t, cursor) })
    }
    if (key === "$") {
      const t = text.slice(0, cursor) + text.slice(le)
      return out({ state: op === "c" ? insert : normal, text: t, cursor: op === "c" ? cursor : clampNormal(t, cursor) })
    }
    if (key === "b") {
      const from = prevWord(text, cursor)
      const t = text.slice(0, from) + text.slice(cursor)
      return out({ state: op === "c" ? insert : normal, text: t, cursor: from })
    }
    return out({ state: normal })
  }

  switch (key) {
    case "escape":
      // already normal: let the composer treat it as a plain esc (clear / interrupt)
      return out({ handled: false })
    case "h":
    case "left":
      return out({ cursor: Math.max(ls, cursor - 1) })
    case "l":
    case "right":
      return out({ cursor: Math.min(Math.max(ls, le - 1), cursor + 1) })
    case "0":
      return out({ cursor: ls })
    case "^": {
      let j = ls
      while (j < le && /\s/.test(text[j]!)) j++
      return out({ cursor: Math.min(j, Math.max(ls, le - 1)) })
    }
    case "$":
      return out({ cursor: Math.max(ls, le - 1) })
    case "w":
      return out({ cursor: Math.min(nextWord(text, cursor), Math.max(0, text.length - 1)) })
    case "b":
      return out({ cursor: prevWord(text, cursor) })
    case "e":
      return out({ cursor: Math.max(cursor, wordEnd(text, cursor + 1) - 1) })
    case "j":
    case "down": {
      if (le >= text.length) return out({ history: "down" })
      const col = cursor - ls
      const [ns, ne] = lineBounds(text, le + 1)
      return out({ cursor: Math.min(ns + col, Math.max(ns, ne - 1)) })
    }
    case "k":
    case "up": {
      if (ls === 0) return out({ history: "up" })
      const col = cursor - ls
      const [ps, pe] = lineBounds(text, ls - 1)
      return out({ cursor: Math.min(ps + col, Math.max(ps, pe - 1)) })
    }
    case "x": {
      if (cursor >= le) return out({})
      const t = text.slice(0, cursor) + text.slice(cursor + 1)
      return out({ text: t, cursor: clampNormal(t, cursor) })
    }
    case "X": {
      if (cursor <= ls) return out({})
      return out({ text: text.slice(0, cursor - 1) + text.slice(cursor), cursor: cursor - 1 })
    }
    case "D": {
      const t = text.slice(0, cursor) + text.slice(le)
      return out({ text: t, cursor: clampNormal(t, cursor) })
    }
    case "C":
      return out({ state: insert, text: text.slice(0, cursor) + text.slice(le) })
    case "d":
    case "c":
      return out({ state: { mode: "normal", pending: key } })
    case "i":
      return out({ state: insert })
    case "a":
      return out({ state: insert, cursor: Math.min(le, cursor + 1) })
    case "I": {
      let j = ls
      while (j < le && /\s/.test(text[j]!)) j++
      return out({ state: insert, cursor: j })
    }
    case "A":
      return out({ state: insert, cursor: le })
    case "o":
      return out({ state: insert, text: `${text.slice(0, le)}\n${text.slice(le)}`, cursor: le + 1 })
    case "O":
      return out({ state: insert, text: `${text.slice(0, ls)}\n${text.slice(ls)}`, cursor: ls })
  }
  // enter still sends, ctrl combos and other named keys keep working; other characters are swallowed
  return out({ handled: key.length === 1 })
}

/** The prompt glyph for the mode: `N❯` / `I❯`. */
export const vimGlyph = (s: VimState): string => (s.mode === "normal" ? "N❯ " : "I❯ ")
