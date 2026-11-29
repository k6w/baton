/**
 * Conversation view: bus traffic regrouped as conversations between pairs of participants,
 * with requests matched to their replies (explicit `replyTo`, else the recipient's next message
 * back), reply latency, and the requests nobody answered yet.
 */
import type { BusMessageView } from "@batonsh/protocol"

/** Kinds that are conversation (heartbeats, progress pings and lease notes are not). */
const TALK = new Set(["chat", "request", "reply", "result", "system"])

export interface ThreadMessage {
  messageId: string
  ts: number
  from: string
  to: string
  kind: string
  body: string
  /** For replies: the request it answers and how long that took. */
  answers?: string
  latencyMs?: number
}

export interface Conversation {
  /** Stable key: the two participants, sorted, joined with "↔". */
  key: string
  a: string
  b: string
  messages: ThreadMessage[]
  lastTs: number
  /** Requests in this conversation without a reply, oldest first. */
  unanswered: ThreadMessage[]
  /** Median reply latency (ms), when any request was answered. */
  medianLatencyMs?: number
}

export const pairKey = (x: string, y: string) => (x < y ? `${x}↔${y}` : `${y}↔${x}`)

/** Direct conversations (broadcasts and topics are left out: they have no counterpart). */
export function conversations(bus: readonly BusMessageView[]): Conversation[] {
  const byKey = new Map<string, Conversation>()
  const byId = new Map<string, ThreadMessage>()
  /** Open requests per (asker → asked), for replies that don't say what they answer. */
  const open = new Map<string, ThreadMessage[]>()
  const answered = new Set<string>()
  for (const m of [...bus].sort((x, y) => x.ts - y.ts)) {
    if (!TALK.has(m.kind)) continue
    if (m.to === "*" || m.to.startsWith("#") || m.to.startsWith("role:") || m.from === m.to) continue
    const key = pairKey(m.from, m.to)
    let c = byKey.get(key)
    if (!c) {
      const [a, b] = m.from < m.to ? [m.from, m.to] : [m.to, m.from]
      c = { key, a, b, messages: [], lastTs: 0, unanswered: [] }
      byKey.set(key, c)
    }
    const tm: ThreadMessage = { messageId: m.messageId, ts: m.ts, from: m.from, to: m.to, kind: m.kind, body: m.body }
    // the request it answers: named, or the oldest open one the other side asked us
    const back = `${m.to}→${m.from}`
    let req = m.replyTo ? byId.get(m.replyTo) : undefined
    if (!req && (m.kind === "reply" || m.kind === "result" || m.kind === "chat")) req = open.get(back)?.[0]
    if (req && !answered.has(req.messageId) && req.from === m.to) {
      answered.add(req.messageId)
      tm.answers = req.messageId
      tm.latencyMs = Math.max(0, m.ts - req.ts)
      const q = open.get(back)
      if (q)
        open.set(
          back,
          q.filter((x) => x !== req),
        )
    }
    if (m.kind === "request") {
      const k = `${m.from}→${m.to}`
      open.set(k, [...(open.get(k) ?? []), tm])
    }
    byId.set(m.messageId, tm)
    c.messages.push(tm)
    c.lastTs = m.ts
  }
  for (const c of byKey.values()) {
    c.unanswered = c.messages.filter((m) => m.kind === "request" && !answered.has(m.messageId))
    const lat = c.messages.flatMap((m) => (m.latencyMs !== undefined ? [m.latencyMs] : [])).sort((x, y) => x - y)
    if (lat.length) c.medianLatencyMs = lat[Math.floor((lat.length - 1) / 2)]
  }
  // conversations with open requests first, then the most recent
  return [...byKey.values()].sort((x, y) => Number(y.unanswered.length > 0) - Number(x.unanswered.length > 0) || y.lastTs - x.lastTs)
}

/** Every unanswered request across conversations, oldest first (the pinned list). */
export function unansweredAll(convs: readonly Conversation[]): ThreadMessage[] {
  return convs.flatMap((c) => c.unanswered).sort((x, y) => x.ts - y.ts)
}

export interface ChatRow {
  /** Left column (participant `a`) or right (participant `b`). */
  side: "left" | "right"
  text: string
  /** First row of a message: carries the header (time, sender, latency). */
  head?: { from: string; ts: number; kind: string; latencyMs?: number; unanswered?: boolean }
}

/**
 * Two-column chat layout: `a`'s messages on the left, `b`'s on the right, each wrapped to
 * `col` characters. One message → a head row plus its wrapped body rows.
 */
export function chatRows(c: Conversation, col: number): ChatRow[] {
  const open = new Set(c.unanswered.map((m) => m.messageId))
  const rows: ChatRow[] = []
  for (const m of c.messages) {
    const side = m.from === c.a ? "left" : "right"
    const body = wrap(m.body, Math.max(8, col))
    rows.push({ side, text: body[0] ?? "", head: { from: m.from, ts: m.ts, kind: m.kind, latencyMs: m.latencyMs, unanswered: open.has(m.messageId) } })
    for (const l of body.slice(1)) rows.push({ side, text: l })
  }
  return rows
}

/** Word wrap (hard-cuts words longer than the width). */
export function wrap(text: string, width: number): string[] {
  const out: string[] = []
  for (const para of text.replace(/\r\n/g, "\n").split("\n")) {
    let line = ""
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > width) {
        if (line) {
          out.push(line)
          line = ""
        }
        out.push(word.slice(0, width))
        word = word.slice(width)
      }
      if (!line) line = word
      else if (line.length + 1 + word.length <= width) line += ` ${word}`
      else {
        out.push(line)
        line = word
      }
    }
    out.push(line)
  }
  while (out.length > 1 && out.at(-1) === "") out.pop()
  return out
}
