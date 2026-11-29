/**
 * Run titles: a short, deterministic summary of the first task, so a conversation can be told
 * apart in the history list, the header, the terminal tab and the web view.
 */

/** About as long as a tab or a list row shows. */
export const TITLE_MAX = 60

/**
 * A title for a task: its first sentence, without a leading slash command, @mentions or
 * markup, trimmed to `max` characters at a word boundary. Empty when nothing is left.
 */
export function titleFromTask(task: string, max = TITLE_MAX): string {
  let t = task.replace(/\r/g, "")
  // a leading slash command
  t = t.replace(/^\s*\/[\w:-]+/, "")
  // leading @mentions ("@codex-1, fix …") and mentions anywhere
  t = t.replace(/(^|\s)@[\w.:*-]+[,:]?/g, "$1")
  // fenced code / inline backticks / markdown emphasis and headings
  t = t.replace(/```[\s\S]*?(```|$)/g, " ").replace(/[`*_#>]+/g, " ")
  // first non-empty line, then its first sentence
  const line =
    t
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? ""
  const sentence = /^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line
  const s = sentence
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?:;,]+$/, "")
  if (!s) return ""
  if (s.length <= max) return s
  const cut = s.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`
}

/** A title the lead or the user set: one line, trimmed, at most `max` characters. */
export function cleanTitle(text: string, max = 80): string {
  const s = text.replace(/\s+/g, " ").trim()
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}
