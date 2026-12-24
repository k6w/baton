/** Dictated words in a message box, kept up to date while the person speaks (terminal app and web page). */

export interface SpokenText {
  /** What is in the box now, spaces around it included, and where it begins. */
  shown: string
  at: number
  /** The whole box as the last call left it: what differs since is the person's doing. */
  box: string
  /** Words of the recording that are the person's own text now: they changed them, so they are never touched again. */
  skip: number
  /** Words of the recording so far. */
  words: number
}

/**
 * Put `said` (everything heard so far) in `box`, over what the last call put there. Text around it may have been
 * edited meanwhile; if the spoken words themselves were, those stay as they are and only new ones go in at the
 * cursor. Embedded in the page with toString(): nothing from outside itself.
 */
export function placeSpeech(spoken: SpokenText | undefined, box: string, cursor: number, said: string): { spoken: SpokenText; box: string; cursor: number } {
  const all = said.split(/\s+/).filter(Boolean)
  const was = spoken ?? { shown: "", at: cursor, box, skip: 0, words: 0 }
  let { at, shown, skip } = was
  if (shown && box !== was.box) {
    const most = Math.min(box.length, was.box.length)
    let head = 0
    while (head < most && box[head] === was.box[head]) head++
    let foot = 0
    while (foot < most && box[box.length - 1 - foot] === was.box[was.box.length - 1 - foot]) foot++
    if (head < at + shown.length) {
      // from the spoken words on nothing changed: something was typed or deleted before them
      if (foot >= was.box.length - at) at += box.length - was.box.length
      else {
        shown = ""
        skip = was.words
      }
    }
  }
  if (!shown) at = cursor
  const text = all.slice(skip).join(" ")
  const before = box.slice(0, at)
  const after = box.slice(at + shown.length)
  const next = text ? `${/\S$/.test(before) ? " " : ""}${text}${/^[^\s.,;:!?)]/.test(after) ? " " : ""}` : ""
  const end = at + shown.length
  const moved = cursor < at || (cursor === at && shown) ? cursor : cursor >= end ? cursor + next.length - shown.length : at + next.length
  const now = before + next + after
  return { spoken: { shown: next, at, box: now, skip, words: all.length }, box: now, cursor: moved }
}
