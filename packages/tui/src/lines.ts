/**
 * Feed → styled lines. Pure functions (no OpenTUI), so every visual decision is unit-testable.
 *
 * Two native looks, mirroring the agents' own CLIs:
 *   claude  ● Read(LoginButton.tsx)        codex  • Ran git diff --stat
 *           ⎿  Read 314 lines                     └ 1 file +1 -1
 */

import type { FeedItem } from "@batonsh/kernel"
import { formatClock, formatDuration, formatTokens } from "@batonsh/kernel"
import type { AgentView } from "@batonsh/protocol"
import { mix, type ResolvedTheme } from "@batonsh/themes"
import { type CommandItem, isCommandItem, renderCommandBlock } from "./command-result.ts"
import { highlightCode, langFromPath } from "./highlight.ts"
import { keyText } from "./keymap.ts"
import { type MarkdownResume, renderMarkdown } from "./markdown.ts"
import { modelWithEffort } from "./models.ts"
import { maskDeep, maskGen } from "./ui/mask.ts"
import { WAIT_SERIES, waitRow } from "./waits.ts"
import { pairChangedLines, type WordSpan, wordDiff } from "./word-diff.ts"

export interface Seg {
  text: string
  fg?: string
  bg?: string
  bold?: boolean
  italic?: boolean
  dim?: boolean
  underline?: boolean
}

export interface Line {
  segs: Seg[]
  /** Fill the remaining width with this background (diff rows). */
  bg?: string
}

export type LookStyle = "claude" | "codex"

export interface RenderCtx {
  theme: ResolvedTheme
  width: number
  look: LookStyle
  showThoughts: boolean
  /** Max diff rows per tool call (Infinity in zoom view). */
  maxDiffLines: number
  /** Max output rows per tool call. */
  maxOutputLines: number
  /** Resolve agent ids / names to display names + colors (for bus lines). */
  who: (idOrName: string) => { name: string; color: string }
  compact?: boolean
  /** Your own name: messages typed by someone else in a shared run show who wrote them. */
  me?: string
  /** Render agents' Markdown (default); false shows the raw text. */
  markdown?: boolean
  /** Syntax-highlight code fences and diffs (default true). */
  syntax?: boolean
  /** highlightVersion(): finer colours arrived, so messages with code in them are drawn again. */
  codeVersion?: number
  /** Verbose: thoughts in full, long tool output, diff context, raw tool input. */
  verbose?: boolean
  /** Zoom: tool calls collapse to one summary row unless expanded (or verbose); thoughts to one row. */
  collapsible?: boolean
  /** Tool calls the user expanded (ids). */
  expanded?: { has(id: string): boolean }
  /** Expanded tool calls shown to their last line, past maxDiffLines / maxOutputLines (ids). */
  full?: { has(id: string): boolean }
  /** Key shown in "(ctrl+o)" hints for the verbose toggle. */
  verboseKey?: string
  /** Draw every wait call as the plain tool row (the feed was not folded: see waits.ts). */
  rawWaits?: boolean
  /** For durations of items still streaming. */
  now?: number
}

export const width = (s: string): number => Bun.stringWidth(s)

// 7-bit escapes, plus their 8-bit C1 forms (CSI U+009B, OSC U+009D … ST U+009C) that some terminals act on
const ANSI_RE =
  /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[@-Z\\-_]|\x9b[0-9;?]*[ -/]*[@-~]|[\x9d\x90\x98\x9e\x9f][^\x07\x1b\x9c]*(?:\x07|\x9c|\x1b\\)/g

/** C0 controls, DEL and the C1 controls (U+0080–U+009F). */
export const CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/

/**
 * Make agent-supplied text safe for a single terminal row: strip escape sequences, apply
 * carriage returns (keep what follows the last \r), turn newlines/tabs into spaces and drop
 * other control characters. Raw codes would otherwise be drawn literally or break rows.
 */
export function sanitize(s: string): string {
  if (!CONTROL_RE.test(s)) return s
  let t = s.replace(ANSI_RE, "")
  if (t.includes("\r"))
    t = t
      .split("\n")
      .map(
        (l) =>
          l
            .split("\r")
            .filter((x) => x.length)
            .pop() ?? "",
      )
      .join("\n")
  return t.replace(/[\n\t]/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "")
}

/** Like `sanitize`, but keeps line breaks (text drawn over several rows). */
export function stripControls(s: string): string {
  if (!CONTROL_RE.test(s)) return s
  return s.replace(ANSI_RE, "").split("\n").map(sanitize).join("\n")
}

/** Truncate to a display width, adding an ellipsis. */
export function clip(s: string, w: number): string {
  if (w <= 0) return ""
  if (width(s) <= w) return s
  let out = ""
  let used = 0
  for (const ch of s) {
    const cw = width(ch)
    if (used + cw > w - 1) break
    out += ch
    used += cw
  }
  return `${out}…`
}

/** Word-wrap one paragraph to `w` display columns (hard-breaks long words). */
export function wrap(text: string, w: number): string[] {
  // keep line structure, but clean each line (escape codes, \r progress rewrites)
  text = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => sanitize(l))
    .join("\n")
  if (w <= 1) return [text]
  const out: string[] = []
  for (const para of text.replace(/\t/g, "  ").split("\n")) {
    if (para.length === 0) {
      out.push("")
      continue
    }
    let line = ""
    let lw = 0
    for (const word of para.split(/(\s+)/)) {
      if (!word) continue
      const ww = width(word)
      if (lw + ww <= w) {
        line += word
        lw += ww
        continue
      }
      if (/^\s+$/.test(word)) {
        out.push(line)
        line = ""
        lw = 0
        continue
      }
      if (line.trim()) out.push(line.trimEnd())
      line = ""
      lw = 0
      if (ww <= w) {
        line = word
        lw = ww
      } else {
        for (const ch of word) {
          const cw = width(ch)
          if (lw + cw > w) {
            out.push(line)
            line = ""
            lw = 0
          }
          line += ch
          lw += cw
        }
      }
    }
    out.push(line.trimEnd())
  }
  return out
}

export function lineWidth(l: Line): number {
  let n = 0
  for (const s of l.segs) n += width(s.text)
  return n
}

/** Clip a styled line to `w` columns. */
export function clipLine(l: Line, w: number): Line {
  if (lineWidth(l) <= w) return l
  const segs: Seg[] = []
  let used = 0
  for (const s of l.segs) {
    const sw = width(s.text)
    if (used + sw <= w - 1) {
      segs.push(s)
      used += sw
      continue
    }
    segs.push({ ...s, text: clip(s.text, w - used) })
    break
  }
  return { ...l, segs }
}

// ───────────────────────────── helpers ─────────────────────────────

function splitTitle(title: string): { name: string; args: string } {
  const m = /^([\w.\- ]+?)\((.*)\)$/s.exec(title.trim())
  if (m) return { name: m[1] as string, args: m[2] as string }
  return { name: title, args: "" }
}

const CODEX_VERBS: Record<string, string> = {
  execute: "Ran",
  edit: "Edited",
  read: "Read",
  search: "Searched",
  fetch: "Fetched",
  delegate: "Delegated",
  think: "Thought",
  delete: "Deleted",
  move: "Moved",
}

function statusColor(t: ResolvedTheme, status: string): string {
  if (status === "completed") return t.success
  if (status === "failed") return t.error
  return t.textMuted
}

function batonToolTitle(item: Extract<FeedItem, { kind: "tool" }>): { name: string; args: string; extra: string[] } | undefined {
  const n = item.name.replace(/^mcp__baton__/, "").replace(/^baton[._ -]+/, "")
  const isBaton = /^(mcp__baton__|baton[._ -])/.test(item.name) || /^baton[ .]/.test(item.title)
  if (!isBaton) return undefined
  const input = (item.input ?? {}) as Record<string, unknown>
  const tool = /send_message|spawn_agent|wait_for_results|list_agents|read_inbox|report_progress|interrupt_agent|kill_agent|set_label|set_title/.exec(
    `${n} ${item.title}`,
  )?.[0]
  const extra: string[] = []
  switch (tool) {
    case "spawn_agent": {
      const count = typeof input.count === "number" && input.count > 1 ? ` ×${input.count}` : ""
      const model = input.model ? ` · ${input.model}` : ""
      const spawned = /spawned: ([^\n(]+)/.exec(item.output ?? "")?.[1]
      if (spawned) for (const nm of spawned.split(",").map((s) => s.trim())) extra.push(`${nm}${input.label ? ` ${input.label}` : ""}`)
      return { name: "Task", args: `spawn ${input.adapter ?? "agent"}${count}${model}`, extra }
    }
    case "send_message":
      return { name: "Message", args: `→ ${input.to ?? "?"}`, extra: input.body ? [String(input.body)] : [] }
    case "wait_for_results":
      return { name: "Wait", args: Array.isArray(input.agents) ? (input.agents as string[]).join(", ") : "results", extra }
    case "list_agents":
      return { name: "Agents", args: "", extra }
    case "read_inbox":
      return { name: "Inbox", args: "", extra }
    case "report_progress":
      return { name: "Progress", args: `${input.percent ?? "?"}%`, extra }
    case "interrupt_agent":
      return { name: "Interrupt", args: String(input.name ?? ""), extra }
    case "kill_agent":
      return { name: "Kill", args: String(input.name ?? ""), extra }
    case "set_label":
      return { name: "Label", args: `${input.name ?? ""}: ${input.label ?? ""}`, extra }
    case "set_title":
      return { name: "Title", args: String(input.text ?? ""), extra }
    default:
      return undefined
  }
}

// ───────────────────────────── feed rendering ─────────────────────────────

export function renderFeed(items: readonly FeedItem[], ctx: RenderCtx): Line[] {
  const out: Line[] = []
  items.forEach((it, i) => {
    renderItem(it, ctx, out, items[i + 1]?.ts)
  })
  return out
}

/** Content hashes per item field, recomputed only when the string changes. */
const hashes = new WeakMap<object, Map<string, { s: string; h: string }>>()
function hashOf(owner: object, field: string, s: string | undefined): string {
  if (!s) return ""
  let m = hashes.get(owner)
  if (!m) {
    m = new Map()
    hashes.set(owner, m)
  }
  const hit = m.get(field)
  if (hit && hit.s === s) return hit.h
  const h = Bun.hash(s).toString(36)
  m.set(field, { s, h })
  return h
}

/** A fingerprint of an item's mutable state (the projection updates items in place): lengths plus content hashes, so a same-length edit still shows. */
export function itemStamp(it: FeedItem): string {
  switch (it.kind) {
    case "message":
      return `${it.text.length}:${hashOf(it, "text", it.text)}|${it.done}`
    case "tool":
      return `${it.status}|${it.title}|${it.summary ?? ""}|${it.output?.length ?? 0}:${hashOf(it, "output", it.output)}|${it.exitCode}|${it.diffs.map((d) => d.lines.length).join(",")}`
    case "question":
      return `${it.resolved ?? ""}|${Object.keys(it.answers ?? {}).length}`
    case "permission":
      return it.resolved ?? ""
    case "user":
      return `${it.text.length}:${hashOf(it, "text", it.text)}|${it.from ?? ""}|${it.to ?? ""}`
    case "bus":
      return `${it.from}|${it.to}|${it.body.length}:${hashOf(it, "body", it.body)}`
    case "todo":
      return it.entries.map((e) => `${e.status[0]}${e.content.length}:${hashOf(e, "content", e.content)}`).join(",")
    default:
      return ""
  }
}

/** Lines with a prefix, one object per source line: an unchanged line stays the same object, so it isn't measured or sent again. */
const prefixed = new WeakMap<Line, { text: string; fg?: string; line: Line }>()
function withPrefix(l: Line, p: Seg): Line {
  const hit = prefixed.get(l)
  if (hit && hit.text === p.text && hit.fg === p.fg) return hit.line
  const line = { ...l, segs: [p, ...l.segs] }
  prefixed.set(l, { text: p.text, fg: p.fg, line })
  return line
}

/** Per message still streaming: its finished Markdown, for each way it is drawn (lead, card, zoom). */
const streaming = new WeakMap<FeedItem, Map<string, MarkdownResume>>()
function resumeOf(item: FeedItem, key: string): MarkdownResume {
  let m = streaming.get(item)
  if (!m) {
    m = new Map()
    streaming.set(item, m)
  }
  let r = m.get(key)
  if (!r) {
    // a few widths at most: a resize doesn't leave one behind for each step
    if (m.size >= 4) m.clear()
    r = {}
    m.set(key, r)
  }
  return r
}

/** The live wait row shows a clock: its cache key changes once a second, the rest of the feed's doesn't. */
const tick = (it: FeedItem, ctx: RenderCtx): string => (it.kind === "tool" && it.name === WAIT_SERIES ? `|${Math.floor((ctx.now ?? 0) / 1000)}` : "")

/**
 * Renders a feed, reusing the lines of items that haven't changed since the last call (keyed by
 * item id, its stamp, the render context key and its marker), so a long transcript only
 * re-wraps the message that is streaming. Optionally prefixes every line with a 1-column
 * marker per item (the zoom view's tool cursor).
 */
export class FeedRenderer {
  private cache = new Map<string, { key: string; lines: Line[] }>()
  /** Items rendered (not reused) by the last call: for tests. */
  rendered = 0

  render(items: readonly FeedItem[], ctx: RenderCtx, ctxKey: string, mark?: (it: FeedItem) => Seg): { lines: Line[]; starts: Map<string, number> } {
    const next = new Map<string, { key: string; lines: Line[] }>()
    const lines: Line[] = []
    const starts = new Map<string, number>()
    this.rendered = 0
    items.forEach((it, i) => {
      const nextTs = items[i + 1]?.ts
      const m = mark?.(it)
      const expanded = it.kind === "tool" && ctx.expanded?.has(it.id) ? (ctx.full?.has(it.id) ? "xx" : "x") : ""
      // a thought still streaming shows a live duration: never reuse it
      const code = ctx.codeVersion && it.kind === "message" && /`{3}|~{3}/.test(it.text) ? ctx.codeVersion : ""
      const key = `${ctxKey}|${code}|${maskGen()}|${itemStamp(it)}|${m ? `${m.text}${m.fg}` : ""}|${expanded}|${it.kind === "message" && it.role === "thought" ? nextTs : ""}${tick(it, ctx)}`
      let hit = this.cache.get(it.id)
      if (!hit || hit.key !== key) {
        const out: Line[] = []
        renderItem(it, ctx, out, nextTs)
        hit = { key, lines: m ? out.map((l) => withPrefix(l, m)) : out }
        this.rendered++
      }
      next.set(it.id, hit)
      starts.set(it.id, lines.length)
      for (const l of hit.lines) lines.push(l)
    })
    this.cache = next
    return { lines, starts }
  }

  /** The last `rows` lines of the feed, rendering (or reusing) items from the newest back only as far as needed (cards). */
  renderTail(items: readonly FeedItem[], ctx: RenderCtx, ctxKey: string, rows: number): Line[] {
    const next = new Map<string, { key: string; lines: Line[] }>()
    const chunks: Line[][] = []
    let count = 0
    this.rendered = 0
    for (let i = items.length - 1; i >= 0 && count < rows; i--) {
      const it = items[i] as FeedItem
      const nextTs = items[i + 1]?.ts
      const key = `${ctxKey}|${maskGen()}|${itemStamp(it)}|${it.kind === "message" && it.role === "thought" ? nextTs : ""}${tick(it, ctx)}`
      let hit = this.cache.get(it.id)
      if (!hit || hit.key !== key) {
        const out: Line[] = []
        renderItem(it, ctx, out, nextTs)
        hit = { key, lines: out }
        this.rendered++
      }
      next.set(it.id, hit)
      chunks.push(hit.lines)
      count += hit.lines.length
    }
    this.cache = next
    const lines = chunks.reverse().flat()
    return lines.slice(Math.max(0, lines.length - rows))
  }
}

/** `nextTs`: when the item after this one started (how long a thought took). */
export function renderItem(item: FeedItem, ctx: RenderCtx, out: Line[], nextTs?: number): void {
  // streamer mode: mask the item's text before it is wrapped (a key split over two rows is still caught)
  const it = maskDeep(item)
  const t = ctx.theme
  const w = Math.max(8, ctx.width)
  const claude = ctx.look === "claude"
  switch (it.kind) {
    case "user": {
      // messages delivered by the bus render as bus lines, not as typed prompts
      const bus = /^\[baton\] (Message|Result) from ([^:\n]+):\n([\s\S]*?)(?:\n\n\(Reply with[\s\S]*)?$/.exec(it.text)
      if (bus) {
        const from = ctx.who(bus[2] as string)
        const body = (bus[3] ?? "").split("\n")[0] ?? ""
        out.push(
          clipLine(
            {
              segs: [
                { text: "⇄ ", fg: t.textMuted },
                { text: from.name, fg: from.color },
                { text: bus[1] === "Result" ? " ⏎ " : " → ", fg: t.textMuted },
                { text: body, fg: bus[1] === "Result" ? t.success : t.text },
              ],
            },
            w,
          ),
        )
        return
      }
      const prefix = claude ? "> " : "› "
      const author = `${it.to ? `→ @${it.to} ` : ""}${it.from && it.from !== ctx.me ? `${it.from}: ` : ""}`
      const lines = wrap(it.text.replace(/^\[baton\]\s*/, ""), w - 2 - width(author))
      const max = ctx.compact ? 2 : 12
      lines.slice(0, max).forEach((l, i) => {
        out.push({
          segs: [
            { text: i === 0 ? prefix : "  ", fg: t.textMuted },
            ...(i === 0 && author ? [{ text: author, fg: t.accent, bold: true }] : author ? [{ text: " ".repeat(width(author)) }] : []),
            { text: l, fg: t.text, bold: true },
          ],
        })
      })
      if (lines.length > max && !ctx.compact) out.push({ segs: [{ text: `  … ${lines.length - max} more lines`, fg: t.textSubtle }] })
      return
    }
    case "message": {
      if (it.role === "thought") {
        if (!ctx.showThoughts && !ctx.verbose) return
        if (ctx.collapsible && !ctx.verbose) {
          out.push(thoughtRow(it, ctx, w, nextTs))
          return
        }
        const lines = wrap(it.text, w - 2)
        ;(ctx.verbose ? lines : lines.slice(-6)).forEach((l, i) => {
          out.push({
            segs: [
              { text: i === 0 ? "✻ " : "  ", fg: t.thought },
              { text: l, fg: t.thought, italic: true },
            ],
          })
        })
        return
      }
      const text = it.text.trim()
      if (!text) return
      // agents answer in Markdown: render it (bold, code, lists, tables, …) instead of showing ** and `
      const lines =
        ctx.markdown === false
          ? wrap(text, w - 2).map((l): Line => ({ segs: [{ text: l, fg: t.text }] }))
          : renderMarkdown(text, w - 2, t, { fg: t.text }, { syntax: ctx.syntax }, it.done ? undefined : resumeOf(item, `${w}|${!!ctx.compact}`))
      const cut = ctx.compact && lines.length > 4
      const shown = cut ? lines.slice(-4) : lines
      const indent: Seg = { text: "  ", fg: claude ? t.text : t.textMuted }
      shown.forEach((l, i) => {
        if (i > 0) {
          out.push(withPrefix(l, indent))
          return
        }
        out.push({
          ...(l.bg ? { bg: l.bg } : {}),
          segs: [{ text: claude ? "● " : "• ", fg: indent.fg }, ...(cut ? [{ text: "… ", fg: t.textMuted }] : []), ...l.segs],
        })
      })
      return
    }
    case "tool":
      renderTool(it, ctx, out)
      return
    case "bus": {
      const from = ctx.who(it.from)
      const to = ctx.who(it.to)
      const head = [
        { text: "⇄ ", fg: t.textMuted },
        { text: from.name, fg: from.color },
        { text: " → ", fg: t.textMuted },
        { text: to.name, fg: to.color },
        { text: "  ", fg: t.textMuted },
      ]
      const headW = head.reduce((n, s) => n + width(s.text), 0)
      const body = wrap(it.body.split("\n")[0] ?? "", Math.max(8, w - headW))
      out.push({ segs: [...head, { text: body[0] ?? "", fg: t.textMuted }] })
      // the bus clipped it: say so, and how to open the whole text
      if (it.omitted)
        out.push({
          segs: [
            { text: "  ", fg: t.textMuted },
            {
              text: clip(
                `… ${it.omitted.toLocaleString("en-US")} chars clipped — ${it.resultId ? keyText(`/result ${from.name} (alt+o)`) : "ctrl+p › Open full message"} opens the full text`,
                w - 2,
              ),
              fg: t.textSubtle,
            },
          ],
        })
      return
    }
    case "question": {
      if (it.resolved) {
        const ok = !!it.answers && Object.keys(it.answers).length > 0
        out.push({
          segs: [
            { text: ok ? "✓ " : "✗ ", fg: ok ? t.success : t.textMuted },
            { text: clip(`asked you — ${it.resolved}`, w - 2), fg: t.textMuted },
          ],
        })
        for (const q of it.questions) {
          const a = it.answers?.[q.question]
          if (a)
            out.push({
              segs: [
                { text: `  ${q.header || "answer"}: `, fg: t.textMuted },
                { text: clip(a, Math.max(8, w - 4 - width(q.header || "answer"))), fg: t.text },
              ],
            })
        }
      } else {
        for (const q of it.questions) {
          const head = q.header ? `[${q.header}] ` : ""
          const body = wrap(q.question, Math.max(8, w - 2 - width(head)))
          out.push({
            segs: [
              { text: "? ", fg: t.accent, bold: true },
              { text: head, fg: t.accent },
              { text: body[0] ?? "", fg: t.text, bold: true },
            ],
          })
          for (const l of body.slice(1, 3)) out.push({ segs: [{ text: `  ${" ".repeat(width(head))}${l}`, fg: t.text, bold: true }] })
          out.push({ segs: [{ text: `  ${clip(q.options.map((o, i) => `${i + 1} ${o.label}`).join(" · "), w - 4)}`, fg: t.textMuted }] })
        }
        out.push({ segs: [{ text: "  ctrl+a to answer", fg: t.accent }] })
      }
      return
    }
    case "permission": {
      // requests the policy engine handled on its own are noise in the feed
      if (it.resolved?.endsWith("(policy)")) return
      if (it.resolved) {
        const ok = it.resolved.startsWith("allow")
        out.push({
          segs: [
            { text: ok ? "✓ " : "✗ ", fg: ok ? t.success : t.error },
            { text: clip(`${it.title} — ${it.resolved}`, w - 2), fg: t.textMuted },
          ],
        })
      } else {
        out.push({
          segs: [
            { text: "? ", fg: t.warning, bold: true },
            { text: clip(it.title, w - 12), fg: t.warning, bold: true },
            { text: " — allow?", fg: t.warning },
          ],
        })
        out.push({ segs: [{ text: "  ctrl+a to review · /approve · /deny", fg: t.textMuted }] })
      }
      return
    }
    case "error":
      if (isCommandItem(it)) {
        renderCommandBlock(it as CommandItem, ctx, out)
        return
      }
      for (const l of wrap(it.text, w - 2).slice(0, 4))
        out.push({
          segs: [
            { text: "✗ ", fg: t.error },
            { text: l, fg: t.error },
          ],
        })
      return
    case "todo":
      renderTodo(it, ctx, out)
      return
    case "note":
      if (isCommandItem(it)) {
        renderCommandBlock(it as CommandItem, ctx, out)
        return
      }
      out.push({
        segs: [
          { text: "· ", fg: t.textMuted },
          { text: clip(it.text, w - 2), fg: t.textMuted, italic: true },
        ],
      })
      return
  }
}

/**
 * The agent's todo list, the way its own CLI shows it:
 *   ● Update Todos
 *     ⎿  ☒ Read config
 *        ☐ Fix redirect      (in progress: bold)
 * Compact (cards): the count and a window of entries around the current one.
 */
function renderTodo(it: Extract<FeedItem, { kind: "todo" }>, ctx: RenderCtx, out: Line[]) {
  const t = ctx.theme
  const w = Math.max(8, ctx.width)
  const claude = ctx.look === "claude"
  const done = it.entries.filter((e) => e.status === "completed").length
  out.push(
    clipLine(
      {
        segs: [
          { text: claude ? "● " : "• ", fg: done === it.entries.length ? t.success : t.textMuted },
          { text: claude ? "Update Todos" : "Updated Plan", fg: t.toolName, bold: true },
          { text: ` ${done}/${it.entries.length}`, fg: t.textMuted },
        ],
      },
      w,
    ),
  )
  let shown = it.entries.map((e, i) => ({ e, i }))
  if (ctx.compact && shown.length > 3) {
    const cur = Math.max(
      0,
      it.entries.findIndex((e) => e.status !== "completed"),
    )
    const from = Math.max(0, Math.min(cur - 1, shown.length - 3))
    shown = shown.slice(from, from + 3)
  }
  const branch = claude ? "⎿  " : "└ "
  shown.forEach(({ e }, k) => {
    const box = e.status === "completed" ? (claude ? "☒ " : "✔ ") : claude ? "☐ " : "□ "
    const active = e.status === "in_progress"
    out.push(
      clipLine(
        {
          segs: [
            { text: k === 0 ? `  ${branch}` : " ".repeat(2 + width(branch)), fg: t.textSubtle },
            { text: box, fg: e.status === "completed" ? t.success : active ? t.accent : t.textMuted },
            {
              text: e.content,
              fg: e.status === "completed" ? t.textMuted : t.text,
              ...(active ? { bold: true } : {}),
              ...(e.status === "completed" ? { dim: true } : {}),
            },
          ],
        },
        w,
      ),
    )
  })
}

/** The current todo entry and the count, for a card's subtitle: `▸ Add test · 2/3`. */
export function todoSubtitle(entries: AgentView["planEntries"]): string | undefined {
  if (!entries?.length) return undefined
  const done = entries.filter((e) => e.status === "completed").length
  const cur = entries.find((e) => e.status === "in_progress") ?? entries.find((e) => e.status === "pending")
  if (!cur) return `✓ ${done}/${entries.length}`
  return `▸ ${cur.content} · ${done}/${entries.length}`
}

/** A thought as one row: `✻ Thought for 12s (ctrl+o)`, or its latest line while it streams. */
export function thoughtRow(it: Extract<FeedItem, { kind: "message" }>, ctx: RenderCtx, w: number, nextTs?: number): Line {
  const t = ctx.theme
  const key = ctx.verboseKey ?? "ctrl+o"
  if (!it.done) {
    const last =
      it.text
        .trim()
        .split("\n")
        .filter((l) => l.trim())
        .pop() ?? ""
    return clipLine(
      {
        segs: [
          { text: "✻ ", fg: t.thought },
          { text: "Thinking… ", fg: t.thought },
          { text: sanitize(last), fg: t.thought, italic: true },
        ],
      },
      w,
    )
  }

  const took = nextTs && nextTs > it.ts ? ` for ${formatDuration(nextTs - it.ts)}` : ""
  return clipLine(
    {
      segs: [
        { text: "✻ ", fg: t.thought },
        { text: `Thought${took}`, fg: t.thought, italic: true },
        { text: ` (${key})`, fg: t.textSubtle },
      ],
    },
    w,
  )
}

/** Paint `bg` under the changed spans of a line (span texts concatenate to the segments' text). */
export function overlayBg(segs: Seg[], spans: readonly WordSpan[], bg: string): Seg[] {
  const ranges: [number, number][] = []
  let at = 0
  for (const s of spans) {
    if (s.changed) ranges.push([at, at + s.text.length])
    at += s.text.length
  }
  if (!ranges.length) return segs
  const out: Seg[] = []
  let pos = 0
  for (const seg of segs) {
    const end = pos + seg.text.length
    let cut = pos
    // split this segment at every range edge inside it
    const edges = ranges.flat().filter((x) => x > pos && x < end)
    for (const e of [...edges, end]) {
      const text = seg.text.slice(cut - pos, e - pos)
      if (text) {
        const changed = ranges.some(([a, b]) => cut >= a && cut < b)
        out.push(changed ? { ...seg, text, bg } : { ...seg, text })
      }
      cut = e
    }
    pos = end
  }
  return out
}

/** Is this tool call drawn collapsed (zoom, not expanded, not verbose)? */
export function isCollapsed(it: FeedItem, ctx: Pick<RenderCtx, "collapsible" | "verbose" | "expanded">): boolean {
  return it.kind === "tool" && !!ctx.collapsible && !ctx.verbose && !ctx.expanded?.has(it.id)
}

function renderTool(it: Extract<FeedItem, { kind: "tool" }>, ctx: RenderCtx, out: Line[]) {
  const t = ctx.theme
  // the todo list itself is drawn by its own feed item (plan.updated)
  if (it.name === "TodoWrite" && !it.parentId) return
  const w = Math.max(8, ctx.width)
  const claude = ctx.look === "claude"
  const indent = it.parentId ? "  " : ""
  // a folded wait: one compact row (verbose draws every call as it is)
  const wait = ctx.verbose || ctx.rawWaits ? undefined : waitRow(it, ctx.now ?? Date.now())
  if (wait) {
    out.push(
      clipLine(
        {
          segs: [
            { text: `${indent}${claude ? "● " : "• "}`, fg: wait.done ? t.success : t.textMuted },
            { text: wait.label, fg: t.toolName, bold: true },
            { text: ` ${wait.detail}`, fg: t.toolArgs },
          ],
        },
        w,
      ),
    )
    return
  }
  const baton = batonToolTitle(it)
  let name: string
  let args: string
  if (baton) {
    name = baton.name
    args = baton.args
  } else if (claude) {
    const s = splitTitle(it.title)
    name = s.name
    args = s.args
  } else {
    const verb = CODEX_VERBS[it.toolKind]
    const s = splitTitle(it.title)
    const raw = s.args || s.name
    if (verb && !raw.startsWith(verb)) {
      name = verb
      args = raw
    } else {
      const [first, ...rest] = raw.split(" ")
      name = first ?? raw
      args = rest.join(" ")
    }
  }
  const dot = claude ? "● " : "• "
  const dotColor = statusColor(t, it.status)
  const head: Seg[] = [
    { text: indent + dot, fg: it.status === "pending" || it.status === "in_progress" ? t.textMuted : dotColor },
    { text: name, fg: t.toolName, bold: true },
  ]
  if (args)
    head.push(claude && !baton ? { text: `(${args})`, fg: t.toolArgs } : claude ? { text: `(${args})`, fg: t.toolArgs } : { text: ` ${args}`, fg: t.toolArgs })
  out.push(clipLine({ segs: head }, w))

  const branch = claude ? "⎿  " : "└ "
  const sub = (text: string, fg = t.textMuted) =>
    out.push(
      clipLine(
        {
          segs: [
            { text: `${indent}  ${branch}`, fg: t.textSubtle },
            { text, fg },
          ],
        },
        w,
      ),
    )

  if (baton) {
    for (const e of baton.extra.slice(0, ctx.compact ? 3 : 10))
      out.push(
        clipLine(
          {
            segs: [
              { text: `${indent}  → `, fg: t.textMuted },
              { text: e, fg: t.text },
            ],
          },
          w,
        ),
      )
    if (it.status === "failed" && it.output) sub(it.output.split("\n")[0] ?? "", t.error)
    return
  }

  const collapsed = isCollapsed(it, ctx)
  const full = !collapsed && !!ctx.full?.has(it.id)
  const maxDiff = collapsed ? 0 : full ? Number.POSITIVE_INFINITY : ctx.maxDiffLines
  const maxOut = collapsed ? 1 : full ? Number.POSITIVE_INFINITY : ctx.verbose ? Math.max(ctx.maxOutputLines, 40) : ctx.maxOutputLines
  const hideCtx = !ctx.verbose && Number.isFinite(maxDiff) && maxDiff < 12

  // verbose: the raw input, as the agent sent it
  if (ctx.verbose && !collapsed && !ctx.compact && it.input !== undefined) {
    let raw = ""
    try {
      raw = JSON.stringify(it.input, null, 2) ?? ""
    } catch {}
    const rawLines = raw.split("\n")
    for (const l of rawLines.slice(0, 20)) sub(l, t.textSubtle)
    if (rawLines.length > 20) sub(`… ${rawLines.length - 20} more lines`, t.textSubtle)
  }

  // diffs
  let diffShown = 0
  const strongAdd = t.diffAddedWord
  const strongDel = t.diffRemovedWord
  const fileHeaders = maxDiff > 0 && (!ctx.compact || it.diffs.length > 1)
  for (const d of it.diffs) {
    if (diffShown >= maxDiff) break
    const lang = ctx.syntax === false ? undefined : langFromPath(d.path)
    const numW = Math.max(3, String(Math.max(0, ...d.lines.map((l) => l.newLine ?? l.oldLine ?? 0))).length)
    // which file, and how much changed in it
    if (fileHeaders)
      out.push(
        clipLine(
          {
            segs: [
              { text: `${indent}± `, fg: t.textSubtle },
              { text: d.path, fg: t.text, bold: true },
              { text: ` +${d.added}`, fg: t.success },
              { text: ` −${d.removed}`, fg: t.error },
            ],
          },
          w,
        ),
      )
    // a removed line and the added line replacing it: the changed words get a stronger background
    const partner = pairChangedLines(d.lines.map((l) => l.kind))
    d.lines.forEach((l, li) => {
      if (l.kind === "ctx" && hideCtx) return
      if (diffShown >= maxDiff) return
      const ln = String(l.kind === "del" ? (l.oldLine ?? "") : (l.newLine ?? l.oldLine ?? "")).padStart(numW)
      const sign = l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "
      const bg = l.kind === "add" ? t.diffAddedBg : l.kind === "del" ? t.diffRemovedBg : undefined
      const numBg = l.kind === "add" ? t.diffAddedLineNumberBg : l.kind === "del" ? t.diffRemovedLineNumberBg : undefined
      const fg = l.kind === "add" ? t.diffAdded : l.kind === "del" ? t.diffRemoved : t.diffContext
      let body = (lang && highlightCode(l.text, lang, t, bg ? { bg } : {}, { refine: false })?.[0]) || [{ text: l.text, fg, bg }]
      const other = d.lines[partner[li] ?? -1]
      const strong = l.kind === "add" ? strongAdd : strongDel
      if (other && l.kind !== "ctx" && strong) {
        const spans = l.kind === "del" ? wordDiff(l.text, other.text).del : wordDiff(other.text, l.text).add
        // a line rewritten from scratch isn't highlighted word by word
        if (spans.some((s) => !s.changed)) body = overlayBg(body, spans, strong)
      }
      out.push(
        clipLine(
          {
            segs: [{ text: `${ln} `, fg: l.kind === "ctx" ? t.diffLineNumber : fg, bg: numBg ?? bg }, { text: `${sign} `, fg, bg }, ...body],
            bg,
          },
          w,
        ),
      )
      diffShown++
    })
  }
  // the zoom view clips a huge diff: enter on the call shows the rest
  const rest = ctx.collapsible && !collapsed && !full ? it.diffs.reduce((n, d) => n + d.lines.length, 0) - diffShown : 0
  if (rest > 0) sub(`… +${rest} diff lines (enter: show all)`, t.textSubtle)
  const hidden = it.diffs.reduce((n, d) => n + d.lines.filter((l) => l.kind !== "ctx").length, 0) - diffShown
  // terminal output (codex look shows it; claude look only when no summary; verbose: any tool's output)
  const outLines =
    it.output && (it.toolKind === "execute" || (ctx.verbose && !collapsed)) && (!claude || !it.summary || collapsed || ctx.verbose)
      ? it.output.split("\n").filter((l) => l.trim() && l.trim() !== it.summary?.trim())
      : []
  if (collapsed) {
    // one row: the summary (or the first output line) and how much is folded away
    const more = hidden + Math.max(0, outLines.length - (it.summary ? 0 : 1))
    const hint = more > 0 ? ` (+${more} line${more === 1 ? "" : "s"}, enter)` : ""
    const first = it.summary ?? outLines[0] ?? (it.status === "failed" ? "failed" : undefined)
    const fg = it.status === "failed" || (it.exitCode && it.exitCode !== 0) ? t.error : t.textMuted
    if (first !== undefined || hint) {
      out.push(
        clipLine(
          {
            segs: [
              { text: `${indent}  ${branch}`, fg: t.textSubtle },
              { text: first ?? "", fg },
              { text: hint, fg: t.textSubtle },
            ],
          },
          w,
        ),
      )
    }
    return
  }
  if (it.summary) sub(hidden > 0 && !it.summary.includes("lines") ? `${it.summary} (+${hidden} more)` : it.summary)
  else if (it.status === "failed") sub("failed", t.error)
  const take = outLines.slice(0, maxOut)
  for (const l of take) sub(l, it.exitCode && it.exitCode !== 0 ? t.error : t.textMuted)
  if (outLines.length > take.length && !ctx.compact) sub(`… +${outLines.length - take.length} lines`, t.textSubtle)
}

// ───────────────────────────── status / identity lines ─────────────────────────────

export function spinnerVerb(agent: AgentView, verbs: readonly string[]): string {
  let h = 2166136261
  const key = `${agent.agentId}:${agent.turnStartedAt ?? 0}`
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  return verbs[(h >>> 0) % verbs.length] ?? "Working"
}

/**
 * A bright band sweeping across `seg`'s text (one step per 90 ms, with a pause between sweeps):
 * characters near the band are mixed towards the theme's text colour.
 */
export function shimmer(seg: Seg, now: number, t: ResolvedTheme): Seg[] {
  const chars = [...seg.text]
  const base = seg.fg ?? t.text
  if (!base.startsWith("#") || !t.text.startsWith("#")) return [seg]
  const period = chars.length + 8
  const pos = (Math.floor(now / 90) % period) - 2
  const out: Seg[] = []
  chars.forEach((ch, i) => {
    const d = Math.abs(i - pos)
    const fg = d === 0 ? mix(base, t.text, 0.75) : d === 1 ? mix(base, t.text, 0.4) : base
    const last = out[out.length - 1]
    if (last && last.fg === fg) last.text += ch
    else out.push({ ...seg, text: ch, fg })
  })
  return out
}

export function statusLine(
  agent: AgentView,
  ctx: {
    theme: ResolvedTheme
    look: LookStyle
    frame: string
    verbs: readonly string[]
    now: number
    orchestrator?: boolean
    subagents?: number
    /** displayStatus(): "question" = waiting on its own question (status still says awaiting_approval). */
    shown?: string
    /** Watchdog stall time (ms): after half of it without events the line says "quiet 2m". */
    stallMs?: number
    /** Animate the verb with a moving bright band (ui.animations). */
    shimmer?: boolean
  },
): Line {
  const t = ctx.theme
  const tokens = agent.usage.input + agent.usage.output
  if (agent.status === "busy") {
    const elapsed = agent.turnStartedAt ? formatDuration(ctx.now - agent.turnStartedAt) : "0s"
    const verb = ctx.orchestrator ? "Orchestrating" : ctx.look === "claude" ? spinnerVerb(agent, ctx.verbs) : "Working"
    // always: time, tokens and cost; the lead also counts its busy subagents
    const parts = [elapsed]
    if (tokens > 0) parts.push(`↓ ${formatTokens(tokens)}`)
    if (agent.usage.costUsd >= 0.01) parts.push(`$${agent.usage.costUsd.toFixed(2)}`)
    if (ctx.orchestrator && ctx.subagents) parts.push(`${ctx.subagents} subagent${ctx.subagents === 1 ? "" : "s"}`)
    if (ctx.orchestrator) parts.push("esc to interrupt")
    const verbText = `${verb}${ctx.look === "claude" ? "…" : ""}`
    const verbStyle: Seg = { text: verbText, fg: ctx.look === "claude" ? t.spinner : t.text, bold: ctx.look !== "claude" }
    // quiet for a while (half the watchdog's stall time): say so before the watchdog flags it
    const quietMs = agent.lastEventAt ? ctx.now - agent.lastEventAt : 0
    const quiet = ctx.stallMs && quietMs >= ctx.stallMs / 2 ? [{ text: ` · quiet ${formatDuration(quietMs)}`, fg: t.warning }] : []
    return {
      segs: [
        { text: `${ctx.frame} `, fg: t.spinner },
        ...(ctx.shimmer ? shimmer(verbStyle, ctx.now, t) : [verbStyle]),
        { text: ` (${parts.join(" · ")}`, fg: t.textMuted },
        ...quiet,
        { text: ")", fg: t.textMuted },
      ],
    }
  }
  if (ctx.shown === "question")
    return {
      segs: [
        { text: "? ", fg: t.accent },
        { text: "Waiting for you", fg: t.accent, bold: true },
        { text: " · question · ctrl+a", fg: t.textMuted },
      ],
    }
  if (agent.status === "awaiting_approval")
    return {
      segs: [
        { text: "◆ ", fg: t.stateWaiting },
        { text: "Waiting for approval", fg: t.stateWaiting, bold: true },
        { text: " · ctrl+a", fg: t.textMuted },
      ],
    }
  if (agent.status === "starting")
    return {
      segs: [
        { text: `${ctx.frame} `, fg: t.textMuted },
        { text: "starting…", fg: t.textMuted },
      ],
    }
  if (agent.status === "sleeping")
    return {
      segs: [
        { text: "z ", fg: t.textSubtle },
        { text: "sleeping · wakes on the next message", fg: t.textSubtle },
      ],
    }
  if (agent.status === "error")
    return {
      segs: [
        { text: "✗ ", fg: t.stateError },
        { text: agent.statusDetail ?? "error", fg: t.stateError },
      ],
    }
  if (agent.status === "exited")
    return {
      segs: [
        { text: "■ ", fg: t.textSubtle },
        { text: `exited${agent.statusDetail ? ` · ${agent.statusDetail}` : ""}`, fg: t.textSubtle },
      ],
    }
  const cost = agent.usage.costUsd > 0 ? ` · $${agent.usage.costUsd < 0.01 ? "<0.01" : agent.usage.costUsd.toFixed(2)}` : ""
  const extra = tokens > 0 ? ` · ↓ ${formatTokens(tokens)}${cost}` : ""
  return {
    segs: [
      { text: "◌ ", fg: t.stateIdle },
      { text: `idle · ready${extra}`, fg: t.textMuted },
    ],
  }
}

/** `ctx ▰▰▰▱▱ 62%`: how full an agent's context window is; warning from 80%, error from 95%. */
export function contextGauge(pct: number | undefined, t: ResolvedTheme, cells = 5): Seg[] {
  if (pct === undefined || !Number.isFinite(pct)) return []
  const p = Math.max(0, Math.min(100, Math.round(pct)))
  const on = Math.min(cells, Math.round((p / 100) * cells))
  const fg = p >= 95 ? t.error : p >= 80 ? t.warning : t.textMuted
  return [
    { text: "ctx ", fg: t.textSubtle },
    { text: "▰".repeat(on), fg: p >= 80 ? fg : t.accent },
    { text: "▱".repeat(cells - on), fg: t.textSubtle },
    { text: ` ${p}%`, fg },
  ]
}

/** How long ago a checkpoint was saved, short: "now" · "4m" · "2h" · "3d". */
export function checkpointAge(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return "now"
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

/** `ckpt 4m`: the agent's latest checkpoint (`auto` when Baton wrote it); nothing before the first one. */
export function checkpointSegs(cp: AgentView["checkpoint"], now: number, t: ResolvedTheme): Seg[] {
  if (!cp) return []
  return [
    { text: "ckpt ", fg: t.textSubtle },
    { text: `${checkpointAge(cp.at, now)}${cp.auto ? " auto" : ""}`, fg: t.textMuted },
  ]
}

const ADAPTER_TITLES: Record<string, string> = {
  claude: "Claude Code",
  codex: "OpenAI Codex",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
  cursor: "Cursor Agent",
  copilot: "GitHub Copilot",
  mock: "Mock Agent",
}

export function identityLines(agent: AgentView, ctx: { theme: ResolvedTheme; glyph: string; fields: readonly string[]; home: string; title?: string }): Line[] {
  const t = ctx.theme
  const out: Line[] = [
    {
      segs: [
        { text: `${ctx.glyph} `, fg: t.textMuted },
        { text: ctx.title ?? ADAPTER_TITLES[agent.adapter] ?? agent.adapter, fg: t.text, bold: true },
      ],
    },
  ]
  const dir = agent.cwd.startsWith(ctx.home) ? `~${agent.cwd.slice(ctx.home.length)}` : agent.cwd
  const values: Record<string, string | undefined> = {
    adapter: undefined,
    version: agent.version ? `v${agent.version.replace(/^v/, "")}` : undefined,
    model: modelWithEffort(agent.model, agent.effort),
    dir,
    approval: agent.approval,
    role: agent.role,
    session: agent.sessionId?.slice(0, 12),
  }
  for (const f of ctx.fields) {
    const v = values[f]
    if (v)
      out.push({
        segs: [
          { text: `${f}: `, fg: t.textMuted },
          { text: v, fg: t.textMuted },
        ],
      })
  }
  return out
}

export function busLine(
  m: { ts: number; from: string; to: string; kind: string; body: string },
  ctx: { theme: ResolvedTheme; width: number; who: RenderCtx["who"]; clock: "ss.mmm" | "hh:mm:ss" | "relative"; now: number; short?: boolean },
): Line {
  const t = ctx.theme
  const from = ctx.who(m.from)
  const to = ctx.who(m.to)
  const body = m.kind === "heartbeat" ? "heartbeat" : (m.body.split("\n")[0] ?? "")
  return clipLine(
    {
      segs: [
        { text: `${formatClock(m.ts, ctx.clock, ctx.now)} `, fg: t.busTime },
        { text: from.name, fg: t.busFrom },
        { text: "→", fg: t.textMuted },
        { text: to.name, fg: t.busTo },
        { text: ` ${body}`, fg: m.kind === "result" ? t.success : m.kind === "heartbeat" ? t.textMuted : t.busBody },
      ],
    },
    ctx.width,
  )
}

// ───────────────────────────── bus threads ─────────────────────────────

export interface BusMsg {
  messageId: string
  ts: number
  from: string
  to: string
  kind: string
  body: string
  replyTo?: string
}

/** A bus row: one message, or a request and the reply / result that answered it. */
export type BusRow = { kind: "single"; m: BusMsg } | { kind: "thread"; req: BusMsg; res?: BusMsg }

/**
 * Group the bus into rows: a `request` opens a thread (shown with a spinner until answered); a
 * `reply` / `result` closes the thread it names (`replyTo`), else the oldest open request
 * (or the latest message) from its recipient to its sender. Heartbeats are left out.
 */
export function busThreads(msgs: readonly BusMsg[]): BusRow[] {
  const rows: BusRow[] = []
  const byId = new Map<string, BusRow>()
  for (const m of msgs) {
    if (m.kind === "heartbeat") continue
    if (m.kind === "reply" || m.kind === "result") {
      let open: BusRow | undefined = m.replyTo ? byId.get(m.replyTo) : undefined
      if (!open || (open.kind === "thread" && open.res)) {
        open = rows.find((r) => r.kind === "thread" && !r.res && r.req.from === m.to && r.req.to === m.from)
        // no request: the result answers the last message sent to that agent (a delegated task)
        if (!open)
          for (let i = rows.length - 1; i >= 0; i--) {
            const r = rows[i] as BusRow
            if (r.kind === "single" && r.m.from === m.to && r.m.to === m.from && r.m.kind === "chat") {
              open = r
              break
            }
          }
      }
      if (open) {
        const req = open.kind === "thread" ? open.req : open.m
        const thread: BusRow = { kind: "thread", req, res: m }
        rows[rows.indexOf(open)] = thread
        byId.set(req.messageId, thread)
        byId.set(m.messageId, thread)
        continue
      }
    }
    const row: BusRow = m.kind === "request" ? { kind: "thread", req: m } : { kind: "single", m }
    rows.push(row)
    byId.set(m.messageId, row)
  }
  return rows
}

/** A result's house-rules outcome ("house rules ✓ …" / "house rules failed: …" line): the "rules ✓/✗" badge. */
export function rulesBadge(body: string): "ok" | "failed" | undefined {
  if (/(^|\n)house rules ✓/.test(body)) return "ok"
  if (/(^|\n)house rules failed:/.test(body)) return "failed"
  return undefined
}

/** `c1→lead ✓ result ok (14s)` for an answered thread, `lead→c1 ◐ review this (8s)` for an open one. */
export function busThreadLine(
  row: Extract<BusRow, { kind: "thread" }>,
  ctx: { theme: ResolvedTheme; width: number; who: RenderCtx["who"]; clock: "ss.mmm" | "hh:mm:ss" | "relative"; now: number; frame: string },
): Line {
  const t = ctx.theme
  const m = row.res ?? row.req
  const from = ctx.who(m.from)
  const to = ctx.who(m.to)
  const body = (m.body.split("\n")[0] ?? "").trim()
  const failed = !!row.res && /^(result )?(failed|error)|✗/i.test(body)
  const mark = row.res ? (failed ? "✗ " : "✓ ") : `${ctx.frame} `
  const markFg = row.res ? (failed ? t.error : t.success) : t.spinner
  const took = formatDuration((row.res?.ts ?? ctx.now) - row.req.ts)
  const rules = row.res ? rulesBadge(row.res.body) : undefined
  const badge: Seg[] = rules ? [{ text: ` rules ${rules === "ok" ? "✓" : "✗"}`, fg: rules === "ok" ? t.success : t.error }] : []
  const tail = ` (${took})`
  const head: Seg[] = [
    { text: `${formatClock(m.ts, ctx.clock, ctx.now)} `, fg: t.busTime },
    { text: from.name, fg: t.busFrom },
    { text: "→", fg: t.textMuted },
    { text: to.name, fg: t.busTo },
    { text: " " },
    { text: mark, fg: markFg },
  ]
  const room = ctx.width - [...head, ...badge].reduce((n, s) => n + width(s.text), 0) - width(tail)
  return clipLine(
    { segs: [...head, { text: clip(body, Math.max(4, room)), fg: row.res ? t.busBody : t.textMuted }, ...badge, { text: tail, fg: t.textSubtle }] },
    ctx.width,
  )
}

/** Peers that sent a heartbeat within `windowMs`. */
export function alivePeers(msgs: readonly BusMsg[], now: number, windowMs: number): number {
  const seen = new Set<string>()
  for (const m of msgs) if (m.kind === "heartbeat" && now - m.ts <= windowMs) seen.add(m.from)
  return seen.size
}

// ───────────────────────────── workspace badge ─────────────────────────────

export interface WorkspaceLike {
  mode: "worktree" | "shared"
  branch?: string
  files: { path: string }[]
  added: number
  removed: number
  merge?: { status: string; detail?: string }
  conflicts: { with: string; files: string[]; kind: string }[]
  review?: { status: string; reviewer: string }
  leases: { globs: string[] }[]
  port?: number
}

/** One-line workspace state for a card: `⎇ 3 files +12 −4 · review ✓`, conflicts, merge status. */
export function workspaceLine(ws: WorkspaceLike | undefined, ctx: { theme: ResolvedTheme; width: number; who: RenderCtx["who"] }): Line | undefined {
  if (ws?.mode !== "worktree") return undefined
  const t = ctx.theme
  const segs: Seg[] = []
  const sep = () => segs.push({ text: " · ", fg: t.textSubtle })
  if (ws.conflicts.length) {
    const c = ws.conflicts[0]!
    segs.push(
      { text: "▲ ", fg: t.warning },
      { text: `${c.kind === "lease" ? "claimed by" : "conflicts with"} ${ctx.who(c.with).name}`, fg: t.warning },
      { text: ` ${c.files.join(", ")}`, fg: t.textMuted },
    )
    return clipLine({ segs }, ctx.width)
  }
  const m = ws.merge
  if (m && (m.status === "queued" || m.status === "verifying")) segs.push({ text: m.status === "verifying" ? "◐ verifying…" : "◐ merge queued", fg: t.info })
  else if (m && (m.status === "failed" || m.status === "conflict"))
    segs.push({ text: `✗ merge ${m.status}`, fg: t.error }, { text: m.detail ? ` ${m.detail.split("\n")[0]}` : "", fg: t.textMuted })
  else if (ws.files.length) {
    segs.push(
      { text: "⎇ ", fg: t.accent },
      { text: `${ws.files.length} file${ws.files.length === 1 ? "" : "s"} `, fg: t.textMuted },
      { text: `+${ws.added}`, fg: t.success },
      { text: ` −${ws.removed}`, fg: t.error },
    )
  } else if (m?.status === "merged") segs.push({ text: "✓ merged", fg: t.success })
  else if (m?.status === "undone") segs.push({ text: "↶ merge undone", fg: t.warning })
  else
    return ws.leases.length
      ? clipLine(
          {
            segs: [
              { text: "⚑ ", fg: t.accent },
              { text: ws.leases.flatMap((l) => l.globs).join(", "), fg: t.textMuted },
            ],
          },
          ctx.width,
        )
      : // clean worktree: show where the agent works
        clipLine(
          {
            segs: [
              { text: "⎇ ", fg: t.textSubtle },
              { text: ws.branch?.split("/").slice(-1)[0] ?? "worktree", fg: t.textSubtle },
              ...(ws.port ? [{ text: ` · :${ws.port}`, fg: t.textSubtle }] : []),
            ],
          },
          ctx.width,
        )
  if (ws.review && segs.length) {
    sep()
    const r = ws.review
    segs.push(
      r.status === "approve"
        ? { text: "review ✓", fg: t.success }
        : r.status === "changes_requested"
          ? { text: "changes requested", fg: t.warning }
          : { text: `review: ${ctx.who(r.reviewer).name}`, fg: t.info },
    )
  }
  return clipLine({ segs }, ctx.width)
}
