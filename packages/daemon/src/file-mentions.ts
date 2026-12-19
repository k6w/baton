/**
 * `@path` file mentions in a message to an agent: the daemon appends what they name (file content, or a
 * directory's entries) to the prompt, so every client — the TUI, the web view, the SDK — gets the same
 * thing and the agent needs no tool call to read them. The text the user sees stays as typed.
 * An `@name` that is an agent (or `@all`, `@role:x`) is an address, never a file.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"
import { isImagePath } from "@batonsh/protocol"

/** A single file is inlined up to this size; bigger ones are refused with a note. */
export const MENTION_FILE_MAX = 100 * 1024
/** All inlined files of one message together. */
export const MENTION_TOTAL_MAX = 400 * 1024
/** A directory lists at most this many entries. */
export const MENTION_DIR_MAX = 200

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** `@path` tokens that look like paths (a `/` or an extension) and aren't agent addresses, in order, once each. */
export function mentionedPaths(text: string, agentNames: Iterable<string> = []): string[] {
  const names = new Set([...agentNames].map((n) => n.toLowerCase()))
  const out: string[] = []
  // a token may be quoted in backticks (the TUI quotes a leading file mention)
  // content a client already inlined (or a pasted log) is not the user's own mentions
  const typed = text.replace(/<(file|directory) path="[^"]*"[^>]*>[\s\S]*?<\/\1>/g, "")
  for (const m of typed.matchAll(/(^|[\s`(])@([^\s@`]+)/g)) {
    const p = (m[2] ?? "").replace(/[,.;:!?)]+$/, "")
    if (!p || p === "all" || p.startsWith("role:") || names.has(p.toLowerCase())) continue
    if (p.includes("/") || /\.\w+$/.test(p)) out.push(p)
  }
  return [...new Set(out)]
}

/**
 * What to append to the prompt for the files `text` mentions ("" when none exist). Content is capped
 * per file and in total; binary files, anything outside the project (also through a symlink) and
 * files over the cap are refused with a note; directories list their entries.
 */
export function inlineFileMentions(text: string, root: string, agentNames: Iterable<string> = []): string {
  const paths = mentionedPaths(text, agentNames)
  if (!paths.length) return ""
  let realRoot: string
  try {
    realRoot = realpathSync(root)
  } catch {
    return ""
  }
  const blocks: string[] = []
  let used = 0
  for (const p of paths) {
    // already inlined by the client (ui.mentions_expand); an image is attached instead (attachments.ts)
    if (text.includes(`<file path="${attr(p)}">`)) continue
    const note = (why: string) => blocks.push(`<file path="${attr(p)}" note="${attr(why)}" />`)
    let real: string
    try {
      real = realpathSync(isAbsolute(p) ? p : join(root, p))
    } catch {
      // an image mention names a file for sure: say it isn't there; anything else is just text that starts with @
      if (isImagePath(p)) note("not attached: image not found")
      continue
    }
    if (isImagePath(p)) continue // attached as an image instead (attachments.ts)
    const rel = relative(realRoot, real)
    if (rel.startsWith("..") || isAbsolute(rel)) {
      continue // outside the project: silent, like a path that doesn't exist
    }
    try {
      const st = statSync(real)
      if (st.isDirectory()) {
        const entries = readdirSync(real, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
        const lines = entries.slice(0, MENTION_DIR_MAX).map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        if (entries.length > MENTION_DIR_MAX) lines.push(`… (${entries.length - MENTION_DIR_MAX} more)`)
        blocks.push(`<directory path="${attr(p)}">\n${lines.join("\n")}\n</directory>`)
        continue
      }
      if (!st.isFile()) {
        note("not read: not a regular file")
        continue
      }
      if (st.size > MENTION_FILE_MAX) {
        note(`not inlined: ${st.size} bytes is over the ${MENTION_FILE_MAX / 1024} KB limit — read it with a tool`)
        continue
      }
      if (used + st.size > MENTION_TOTAL_MAX) {
        note("not inlined: the message's files together are over the size limit — read it with a tool")
        continue
      }
      const buf = readFileSync(real)
      if (buf.subarray(0, 8192).includes(0)) {
        note("not read: binary file")
        continue
      }
      used += st.size
      blocks.push(`<file path="${attr(p)}">\n${buf.toString("utf8").replace(/\n$/, "")}\n</file>`)
    } catch {
      note("not read: unreadable")
    }
  }
  return blocks.length ? `\n\n${blocks.join("\n\n")}` : ""
}
