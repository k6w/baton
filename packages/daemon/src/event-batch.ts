/**
 * The events a client is sent per flush tick: consecutive token deltas of one message are merged,
 * and each event is serialized once for every client that gets it.
 */
import type { BatonEvent } from "@batonsh/protocol"

export interface Outgoing {
  sub: string
  event: BatonEvent
  /** The seq of the first event this one stands for (a client that falls behind replays from it). */
  firstSeq: number
}

type Delta = BatonEvent<"message.delta">

const mergeable = (a: BatonEvent, b: BatonEvent): boolean =>
  a.type === "message.delta" &&
  b.type === "message.delta" &&
  !a.live &&
  !b.live &&
  a.runId === b.runId &&
  a.agentId === b.agentId &&
  a.taskId === b.taskId &&
  (a as Delta).data.messageId === (b as Delta).data.messageId &&
  (a as Delta).data.role === (b as Delta).data.role

/**
 * Merge runs of consecutive `message.delta` of the same message in one subscription's stream.
 * A run of n > 2 becomes two events: the first unchanged (it may start the message, which keeps its
 * timestamp) and the rest as one, with the last one's id, seq and timestamp and all their text.
 * A client's projection (`RunState`) ends up the same as with every delta (see event-batch.test.ts).
 */
export function coalesceDeltas(items: readonly { sub: string; event: BatonEvent }[]): Outgoing[] {
  const out: Outgoing[] = []
  for (let i = 0; i < items.length; ) {
    const head = items[i]!
    let j = i + 1
    while (j < items.length && items[j]!.sub === head.sub && mergeable(head.event, items[j]!.event)) j++
    out.push({ sub: head.sub, event: head.event, firstSeq: head.event.seq })
    if (j - i === 2) out.push({ sub: head.sub, event: items[i + 1]!.event, firstSeq: items[i + 1]!.event.seq })
    else if (j - i > 2) {
      const rest = items.slice(i + 1, j).map((x) => x.event as Delta)
      const last = rest.at(-1)!
      out.push({
        sub: head.sub,
        event: { ...last, data: { ...last.data, text: rest.map((e) => e.data.text).join("") } } as BatonEvent,
        firstSeq: rest[0]!.seq,
      })
    }
    i = j
  }
  return out
}

/** Each event's JSON, made once however many clients get it. */
const json = new WeakMap<BatonEvent, string>()

/** The `event` notification for a subscription, as the line sent on the socket. */
export function eventLine(sub: string, event: BatonEvent): string {
  let e = json.get(event)
  if (e === undefined) {
    e = JSON.stringify(event)
    json.set(event, e)
  }
  return `{"method":"event","params":{"subscriptionId":${JSON.stringify(sub)},"event":${e}}}\n`
}
