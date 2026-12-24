/**
 * Scrolling back through a conversation. The run state keeps the newest few hundred items of each
 * feed; a pane draws the last of those, more of them as you scroll up, and then reads what came
 * before from the event log, a stretch at a time, back to the start of the run. Back at the
 * bottom all of that is let go again.
 */
import { type FeedItem, itemSeq, RunState } from "@batonsh/kernel"
import type { BatonEvent, BusMessageView } from "@batonsh/protocol"
import { createSignal } from "solid-js"
import type { Line } from "./lines.ts"
import type { UiState } from "./state.ts"

export type EventQuery = (p: { agentId?: string; types?: string[]; fromSeq?: number; toSeq?: number; limit?: number }) => Promise<BatonEvent[]>

/** Items a pane draws while it follows the bottom. */
export const RECENT_ITEMS = 120
const MORE_ITEMS = 200
/** Log read per step (seqs of the whole run), more when this agent was quiet; stops at MIN_ITEMS. */
const SPAN = 4000
const MIN_ITEMS = 80
/** An item's end (a tool's result) can come this much later than its start. */
const TAIL = 3000

/**
 * An agent's items that started after `from` and before `to` (seqs), as the run state would hold
 * them, and the bus messages between other agents in that stretch.
 */
export async function itemsBetween(
  query: EventQuery,
  run: RunState,
  agentId: string,
  from: number,
  to: number,
): Promise<{ items: FeedItem[]; bus: BusMessageView[] }> {
  const [own, bus, inputs] = await Promise.all([
    query({ agentId, fromSeq: from, toSeq: to + TAIL }),
    // messages to this agent are logged under their sender
    query({ types: ["bus.message"], fromSeq: from, toSeq: to - 1 }),
    // a message delivered in this stretch may have been queued before it
    from > 0 ? query({ agentId, types: ["input.pending", "input.updated"], toSeq: from }) : [],
  ])
  const st = new RunState()
  st.runId = run.runId
  st.orchestratorId = run.orchestratorId
  st.maxFeed = Number.POSITIVE_INFINITY
  st.trimExited = false
  for (const [id, a] of run.agents) st.agents.set(id, structuredClone(a))
  const seen = new Map([...inputs, ...own, ...bus].map((e) => [e.seq, e]))
  for (const e of [...seen.values()].sort((a, b) => a.seq - b.seq)) st.apply(e)
  const items = st.feed(agentId).items.filter((it) => {
    const seq = itemSeq(it) ?? 0
    return seq > from && seq < to
  })
  const open = new Set(items.filter((it) => it.kind === "tool" && (it.status === "pending" || it.status === "in_progress")).map((it) => it.id))
  if (open.size)
    for (const e of await query({ agentId, types: ["tool.update"], fromSeq: to + TAIL, limit: 1000 }))
      if (e.type === "tool.update" && open.has(e.data.toolCallId)) st.apply(e)
  return { items, bus: st.bus }
}

export interface Scrollback {
  /** The agent's items: what the run state holds, after the older ones read so far. Tracks its own changes. */
  feed: () => FeedItem[]
  /** Bus messages from before the ones the run state holds. */
  olderBus: () => BusMessageView[]
  /** The part of the pane's items to draw now. */
  recent: <T>(items: T[]) => T[]
  /** One row saying there is more above, or nothing at the start of the conversation. */
  topLine: (ui: UiState) => Line[]
  /** Draw more above; read it from the log when needed. */
  more: () => void
  /** Draw everything already in memory (search, copy). */
  all: () => void
  /** Read back to the start of the conversation. */
  toStart: () => Promise<void>
  following: (yes: boolean) => void
}

export function createScrollback(ui: UiState, agentId: () => string | undefined): Scrollback {
  const [limit, setLimit] = createSignal(RECENT_ITEMS)
  const [older, setOlder] = createSignal<{ items: FeedItem[]; bus: BusMessageView[]; from?: number }>({ items: [], bus: [] })
  const [loading, setLoading] = createSignal(false)
  /** While scrolled up: items the run state dropped meanwhile (they'd vanish under the reader), and its last list. */
  let left: FeedItem[] = []
  let held: FeedItem[] = []
  let follow = true
  let total = 0
  let owner: string | undefined
  /** Bumped by a reset: a read still under way is for a view that is gone. */
  let epoch = 0

  const query: EventQuery = async (p) => {
    const r = ui.replay
    if (!r) return ui.client ? (await ui.client.call("events.query", p)).events : []
    const out = r.events.filter(
      (e, i) =>
        i < r.index &&
        (p.fromSeq === undefined || e.seq > p.fromSeq) &&
        (p.toSeq === undefined || e.seq <= p.toSeq) &&
        (!p.agentId || e.agentId === p.agentId) &&
        (!p.types || p.types.includes(e.type)),
    )
    return p.limit ? out.slice(0, p.limit) : out
  }

  const reset = () => {
    epoch++
    left = []
    held = []
    setLoading(false)
    if (older().items.length || older().from !== undefined) setOlder({ items: [], bus: [] })
    setLimit(RECENT_ITEMS)
  }

  const feed = () => {
    const id = agentId()
    if (id !== owner) {
      owner = id
      left = []
      held = []
      follow = true
      queueMicrotask(reset)
    }
    const now = id ? ui.run.feed(id).items : []
    if (follow) held = left = []
    else {
      if (held.length && held[0] !== now[0] && !now.includes(held[0] as FeedItem)) {
        const i = now[0] ? held.indexOf(now[0]) : -1
        left = [...left, ...held.slice(0, i < 0 ? undefined : i)]
      }
      held = now.slice()
    }
    return [...older().items, ...left, ...now]
  }

  /** Items of this agent that exist only in the log. */
  const inLog = () => {
    const id = agentId()
    return !!id && (ui.run.feedDropped.get(id) ?? 0) > left.length && older().from !== 0 && !!(ui.replay || ui.client)
  }

  const load = async () => {
    const id = agentId()
    if (!id || loading() || !inLog()) return
    // up to the newest dropped item: one event can make many (agent.history), some of them still here
    let to = (older().from ?? ui.run.feedDroppedTo.get(id) ?? 0) + 1
    const mine = epoch
    setLoading(true)
    try {
      let items: FeedItem[] = []
      let bus: BusMessageView[] = []
      let span = SPAN
      while (to > 1 && items.length < MIN_ITEMS) {
        const from: number = Math.max(0, to - 1 - span)
        const got = await itemsBetween(query, ui.run, id, from, to)
        if (mine !== epoch) return
        // a message cut by the edge of the last stretch: this one has all of it
        const ids = new Set(got.items.map((it) => it.id))
        const here = new Set([...left, ...ui.run.feed(id).items].map((it) => it.id))
        items = [...got.items.filter((it) => !here.has(it.id)), ...items.filter((it) => !ids.has(it.id))]
        bus = [...got.bus, ...bus]
        to = from + 1
        span *= 3
      }
      const ids = new Set(items.map((it) => it.id))
      setLimit((n) => n + items.length + MORE_ITEMS)
      setOlder((o) => ({ items: [...items, ...o.items.filter((it) => !ids.has(it.id))], bus: [...bus, ...o.bus], from: (to as number) - 1 }))
    } catch (e) {
      if (mine === epoch) ui.toast(`couldn't load earlier messages: ${e instanceof Error ? e.message : String(e)}`, "warn")
    } finally {
      if (mine === epoch) setLoading(false)
    }
  }

  return {
    feed,
    olderBus: () => {
      const oldest = ui.run.bus[0]?.ts ?? Number.POSITIVE_INFINITY
      return older().bus.filter((m) => m.ts < oldest)
    },
    recent: (items) => {
      total = items.length
      return items.length > limit() ? items.slice(-limit()) : items
    },
    topLine: () => {
      if (!loading() && total <= limit() && !inLog()) return []
      return [{ segs: [{ text: loading() ? "↑ loading earlier messages…" : "↑ earlier messages: scroll up", fg: ui.theme().textSubtle }] }]
    },
    more: () => {
      if (total > limit()) setLimit((n) => n + MORE_ITEMS)
      // at the bottom of a short view there is nothing to read ahead for
      else if (!follow) void load()
    },
    all: () => {
      if (total > limit()) setLimit(total)
    },
    toStart: async () => {
      follow = false
      const mine = epoch
      while (mine === epoch && inLog()) {
        const before = older().from
        await load()
        if (older().from === before) break
      }
      setLimit(Number.MAX_SAFE_INTEGER)
    },
    following: (yes) => {
      if (yes === follow) return
      follow = yes
      if (yes) reset()
      else if (owner) held = ui.run.feed(owner).items.slice()
    },
  }
}
