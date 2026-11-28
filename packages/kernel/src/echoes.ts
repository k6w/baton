/**
 * One notice, shown once. A bus message to an agent appears in its feed as a bus card; when it is
 * delivered it also starts the agent's turn as a relay prompt ("[baton] Message from x: …"), and a
 * coordinating lead often opens its answer by repeating it ("x reports: …"). Views show the card
 * and drop the copies. Feeds themselves keep everything (exports and replays see the real stream).
 */
import type { FeedItem } from "./projection.ts"

/** How far back (items and time) a copy looks for the card it repeats. */
const WINDOW_ITEMS = 24
const WINDOW_MS = 10 * 60_000

const REPLY_NOTE = /\n\n\(Reply with[\s\S]*$/

/** The message bodies a relay prompt carries, or undefined if the text isn't a relay. */
export function relayBodies(text: string): string[] | undefined {
  const t = text.replace(REPLY_NOTE, "")
  const one = /^\[baton\] (?:Result|Message) from [^:\n]+:\n([\s\S]*)$/.exec(t)
  if (one) return [one[1]!.trim()]
  const many = /^\[baton\] \d+ messages:\n\n— from [^\n]+ \(\w+\):\n([\s\S]*)$/.exec(t)
  if (!many) return undefined
  return many[1]!.split(/\n\n— from [^\n]+ \(\w+\):\n/).map((b) => b.trim())
}

const firstLine = (s: string) => s.trim().split("\n")[0]!.trim()

/** The items without relay prompts and "x reports: …" echoes of bus cards just above them. */
export function collapseEchoes(items: FeedItem[]): FeedItem[] {
  const out: FeedItem[] = []
  for (const it of items) {
    const recent = () => {
      const cards: string[] = []
      for (let i = out.length - 1; i >= 0 && i >= out.length - WINDOW_ITEMS; i--) {
        const x = out[i]!
        if (it.ts - x.ts > WINDOW_MS) break
        if (x.kind === "bus" && x.direction === "in") cards.push(x.body.trim())
      }
      return cards
    }
    if (it.kind === "user") {
      const bodies = relayBodies(it.text)
      if (bodies?.length) {
        const cards = recent()
        if (bodies.every((b) => cards.includes(b))) continue
      }
    } else if (it.kind === "message" && it.role === "assistant" && it.done) {
      const echo = /^[\w.:@-]+ reports: (.+)$/.exec(it.text.trim())
      if (echo && recent().some((c) => c === echo[1]!.trim() || firstLine(c) === echo[1]!.trim())) continue
    }
    out.push(it)
  }
  return out
}
