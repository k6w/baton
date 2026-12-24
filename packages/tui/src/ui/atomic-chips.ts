/**
 * Paste chips are one unit in the message box: the cursor steps over them, a delete that touches
 * one removes it whole, and nothing can be typed inside. Every edit of the box goes through its
 * own methods (keys, mouse and paste alike), so those are what is guarded.
 *
 * The box counts its cursor in columns (an emoji or 日 is two), strings count in characters:
 * `indexAt` / `offsetAt` convert.
 */
import type { TextareaRenderable } from "@opentui/core"
import { growEdit, type PasteStore } from "../paste.ts"

/** Characters of the box's text before the cursor (or before `offset`). */
export function indexAt(r: TextareaRenderable, offset = r.cursorOffset): number {
  return r.editBuffer.getTextRange(0, offset).length
}

/** The cursor offset right after the first `index` characters. */
export function offsetAt(r: TextareaRenderable, index: number): number {
  let lo = 0
  let hi = index
  while (indexAt(r, hi) < index && hi < index * 16) hi = hi * 2 + 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (indexAt(r, mid) < index) lo = mid + 1
    else hi = mid
  }
  // a wide character's first column already counts as all of it: the end is one further
  while (lo < hi + 2 && r.editBuffer.offsetToPosition(lo + 1) && indexAt(r, lo + 1) === index) lo++
  return lo
}

/**
 * Cursor inside a chip: out of it, to the side it was moving to (without `from`: the nearer one).
 * `block`: vim's normal mode, where the cursor sits on a character: on the chip's first, not past its end.
 */
export function leaveChip(r: TextareaRenderable, store: PasteStore, from?: number, block = false) {
  if (!store.list().length || r.hasSelection()) return
  const at = indexAt(r)
  const text = r.plainText
  const c = store.ranges(text).find((x) => x.start < at && at < x.end)
  if (!c) return
  const right = block
    ? from !== undefined && at > from && c.end < text.length && text[c.end] !== "\n"
    : from === undefined
      ? at - c.start > c.end - at
      : at > from
  r.cursorOffset = offsetAt(r, right ? c.end : c.start)
}

const GUARDED = [
  "moveCursorLeft",
  "moveCursorRight",
  "moveCursorUp",
  "moveCursorDown",
  "moveWordForward",
  "moveWordBackward",
  "gotoLineHome",
  "gotoLineEnd",
  "gotoVisualLineHome",
  "gotoVisualLineEnd",
  "insertText",
  "insertChar",
  "newLine",
  "deleteChar",
  "deleteCharBackward",
  "deleteWordForward",
  "deleteWordBackward",
  "deleteToLineEnd",
  "deleteToLineStart",
  "deleteLine",
  "deleteSelection",
] as const

export function atomicChips(r: TextareaRenderable, store: () => PasteStore | undefined) {
  const undo = r.undo.bind(r)
  const insert = r.insertText.bind(r)
  const remove = r.deleteSelection.bind(r)
  let busy = false
  for (const name of GUARDED) {
    const run = (r[name] as (...a: unknown[]) => unknown).bind(r)
    ;(r as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      const s = store()
      if (busy || !s?.list().length) return run(...args)
      busy = true
      try {
        leaveChip(r, s)
        const before = r.plainText
        const from = indexAt(r)
        const out = run(...args)
        const e = growEdit(before, r.plainText, s.ranges(before))
        if (e) {
          // once more, over the whole chip, so that one undo brings it back
          undo()
          if (r.plainText !== before) r.setText(before)
          r.setSelection(offsetAt(r, e.start), offsetAt(r, e.end))
          if (e.insert) insert(e.insert)
          else remove()
        }
        leaveChip(r, s, from)
        return out
      } finally {
        busy = false
      }
    }
  }
}
