/** Dictated words in a message box, kept up to date while the person speaks (terminal app and web page). */

export interface SpokenText {
  /** What is in the box now, spaces around it included, and where it begins. */
  shown: string
  at: number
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
  const was = spoken ?? { shown: "", at: cursor, skip: 0, words: 0 }
  let { at, shown, skip } = was
  if (shown && box.slice(at, at + shown.length) !== shown) {
    // something was typed before it, or the words themselves were changed
    const near = [box.indexOf(shown, at), box.lastIndexOf(shown, at)].filter((i) => i >= 0)
    if (near.length) at = near.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a))
    else {
      shown = ""
      skip = was.words
    }
  }
  if (!shown) at = cursor
  const text = all.slice(skip).join(" ")
  const before = box.slice(0, at)
  const after = box.slice(at + shown.length)
  const next = text ? `${/\S$/.test(before) ? " " : ""}${text}${/^[^\s.,;:!?)]/.test(after) ? " " : ""}` : ""
  const end = at + shown.length
  const moved = cursor < at || (cursor === at && shown) ? cursor : cursor >= end ? cursor + next.length - shown.length : at + next.length
  return { spoken: { shown: next, at, skip, words: all.length }, box: before + next + after, cursor: moved }
}
