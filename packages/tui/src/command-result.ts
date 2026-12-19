/**
 * What a slash command answers with. A one-line confirmation ("killed claude-3") is a toast;
 * anything longer, or any error, is a block in the lead's feed: the command as typed, dim, and
 * the output under it, kept until it scrolls away. One rule, used at every call site (`ui.report`).
 */
import type { FeedItem } from "@batonsh/kernel"
import type { ResolvedTheme } from "@batonsh/themes"
import { clip, type Line, stripControls, wrap } from "./lines.ts"

/** A reply this short and on one line stays a toast. */
export const TOAST_MAX = 80

export function fitsToast(text: string): boolean {
  const t = text.trim()
  return t.length > 0 && t.length <= TOAST_MAX && !t.includes("\n")
}

const PREFIX = "cmd_"
let seq = 0

export type CommandItem = Extract<FeedItem, { kind: "note" | "error" }>

/** The feed item for a command's reply: `note` for output, `error` for a failure; text = command line, then the output. */
export function commandItem(command: string, output: string, error: boolean): CommandItem {
  const head = command.trim().replace(/\s*\n\s*/g, " ")
  return { kind: error ? "error" : "note", id: `${PREFIX}${Date.now().toString(36)}_${++seq}`, text: `${head}\n${output.replace(/\s+$/, "")}`, ts: Date.now() }
}

export const isCommandItem = (it: { id: string }): boolean => it.id.startsWith(PREFIX)

/** Command line dim, output in the text colour (error colour for a failure), monospace alignment kept, wrapped to the feed. */
export function renderCommandBlock(it: CommandItem, ctx: { theme: ResolvedTheme; width: number }, out: Line[]): void {
  const t = ctx.theme
  const w = Math.max(8, ctx.width)
  const nl = it.text.indexOf("\n")
  const head = nl < 0 ? it.text : it.text.slice(0, nl)
  const body = nl < 0 ? "" : it.text.slice(nl + 1)
  out.push({ segs: [{ text: "" }] })
  out.push({ segs: [{ text: clip(stripControls(head), w), fg: t.textSubtle }] })
  for (const l of wrap(body, w - 2)) out.push({ segs: [{ text: `  ${l}`, fg: it.kind === "error" ? t.error : t.text }] })
}
