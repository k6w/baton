/**
 * "Stop and send", and changing how a message that is already waiting gets to its agent. Both build on the
 * runtime's own queue: a message is held first and the turn stopped after, so it goes out as the next prompt
 * when that turn ends and can't get lost in between.
 */
import { handleInput, type InputResult } from "./input.ts"
import type { Runtime } from "./runtime.ts"
import { maskShown } from "./streamer.ts"

export type WebDelivery = "steer" | "queue" | "interrupt"

export const webDelivery = (v: unknown): WebDelivery | undefined => (v === "steer" || v === "queue" || v === "interrupt" ? v : undefined)

/** The agent still holding this message, if it hasn't been handed over yet. */
function holder(rt: Runtime, inputId: string) {
  for (const a of rt.agents.values()) {
    const input = a.inputs.find((i) => i.inputId === inputId && !i.handed)
    if (input) return { agent: a, input }
  }
  return undefined
}

/** handleInput, with one more way to deliver: stop the turn each recipient is in, then send. */
export async function submitFromWeb(
  rt: Runtime,
  text: string,
  delivery: WebDelivery | undefined,
  opts: Omit<NonNullable<Parameters<typeof handleInput>[2]>, "delivery">,
): Promise<InputResult> {
  if (delivery !== "interrupt") return handleInput(rt, text, { ...opts, delivery })
  const r = await handleInput(rt, text, { ...opts, delivery: "queue" })
  for (const id of r.inputIds ?? []) {
    const h = holder(rt, id)
    // free agents have it already; one blocked in a wait reads it right now ("steer"): stopping it would throw it away
    if (h?.input.mode === "queue") await rt.interrupt(h.agent.info.agentId)
  }
  return r
}

/** Change how a queued message is delivered: into the running turn, or by stopping it. */
export async function redeliver(rt: Runtime, inputId: string, delivery: WebDelivery): Promise<void> {
  const h = holder(rt, inputId)
  if (!h) throw new Error("the agent already has that message")
  const { agentId } = h.agent.info
  if (delivery === "interrupt") return rt.interrupt(agentId)
  if (delivery === h.input.mode) return
  // the runtime would queue it again, behind the others: leave it where it is and say so
  const { agent } = h
  if (delivery === "steer" && !agent.waiters.size && !(agent.caps.steer && (agent.session?.steer || agent.sleeping)))
    throw new Error(`${agent.info.name} can't take a message in the middle of a turn: it stays queued`)
  const { text, author: who, attach, images } = h.input
  rt.cancelInput(inputId)
  await rt.userInput(agentId, text, { who, attach, images, mode: delivery })
}

/** All of a waiting message's text, to change it. */
export function pendingText(rt: Runtime, inputId: string, masked: boolean): string {
  const h = holder(rt, inputId)
  if (!h) throw new Error("the agent already has that message")
  const { text } = h.input
  // the page may not see it unmasked, and sending the masked text again would lose what's hidden
  if (masked && maskShown(text) !== text) throw new Error("streamer mode hides part of that message: cancel it and write it again")
  return text
}
