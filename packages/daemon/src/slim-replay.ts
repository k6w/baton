/**
 * The history a client is sent when it attaches, without what its RunState throws away again:
 * most of a long run is tool output of items its feeds no longer hold. The daemon's own state is
 * the same fold of the same log, so it knows which items are left at the end.
 *
 * Only payloads are emptied and tokens of finished messages left out; every other event is sent, and
 * line counts stay, so the client ends up with the same state (slim-replay.test.ts). For history
 * only: live events and `events.query` (scrolling back) are complete.
 */
import { MAX_DIFF_LINES, type RunState, tailOf } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"

type Update = BatonEvent<"tool.update">
type Content = NonNullable<Update["data"]["content"]>[number]

/** Another agent's events of these types touch nothing of this agent's. */
const OWN_ONLY = new Set(["message.delta", "message.completed", "tool.call", "tool.update", "usage.updated", "turn.started", "turn.completed"])

/** agentId and messageId → the seq of the last event that completed the message: it has all its text. */
export function completedIn(events: readonly BatonEvent[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const e of events) if (e.type === "message.completed" && e.agentId) out.set(`${e.agentId} ${e.data.messageId}`, e.seq)
  return out
}

/** `to`: where history ends, what comes after is left alone. `completed`: `completedIn` that history. */
export function slimPage(
  page: readonly BatonEvent[],
  state: RunState,
  { to, completed }: { to: number; completed: ReadonlyMap<string, number> },
): BatonEvent[] {
  const slim = new Map<BatonEvent, BatonEvent>()
  // from the end: what a later update of the page replaces
  const terminals = new Set<string>()
  const diffs = new Set<string>()
  for (let i = page.length - 1; i >= 0; i--) {
    const e = page[i] as BatonEvent
    if (e.type === "tool.update" && e.agentId && e.seq <= to) slim.set(e, slimUpdate(e as Update, state, terminals, diffs))
  }
  const out: BatonEvent[] = []
  /** agentId → the message its latest event was a delta of. */
  const writing = new Map<string, string>()
  for (const e of page) {
    const aid = e.agentId
    if (e.seq > to) {
      out.push(e)
      continue
    }
    if (!OWN_ONLY.has(e.type) || !aid) writing.clear()
    if (aid && e.type === "message.delta") {
      const id = (e as BatonEvent<"message.delta">).data.messageId
      const again = writing.get(aid) === id
      writing.set(aid, id)
      // the first of a run stays: it makes the item, and "writing" the agent's latest activity
      if (again && (completed.get(`${aid} ${id}`) ?? 0) > e.seq) continue
    } else if (aid) writing.delete(aid)
    out.push(slim.get(e) ?? e)
  }
  return out
}

function slimUpdate(e: Update, state: RunState, terminals: Set<string>, diffs: Set<string>): BatonEvent {
  const { rawOutput: _, content, ...data } = e.data
  const call = `${e.agentId} ${data.toolCallId}`
  const gone = !state.feeds.get(e.agentId as string)?.index.has(data.toolCallId)
  const kept: Content[] = []
  for (let i = (content?.length ?? 0) - 1; i >= 0; i--) {
    const c = content?.[i] as Content
    if (c.type === "terminal") {
      const old = gone || terminals.has(call)
      terminals.add(call)
      kept.push({ ...c, output: old ? "" : tailOf(c.output) })
    } else if (c.type === "text") {
      if (!gone && !terminals.has(call)) kept.push({ ...c, text: tailOf(c.text) })
    } else {
      const key = `${call} ${c.path}`
      const old = gone || diffs.has(key)
      diffs.add(key)
      const lines = c.lines ?? []
      kept.push({
        type: "diff",
        path: c.path,
        lines: old ? [] : lines.slice(0, MAX_DIFF_LINES),
        added: c.added ?? lines.filter((l) => l.kind === "add").length,
        removed: c.removed ?? lines.filter((l) => l.kind === "del").length,
      })
    }
  }
  return { ...e, data: { ...data, ...(content ? { content: kept.reverse() } : {}) } } as BatonEvent
}
