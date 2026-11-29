/** Which bus message "open full result" opens: a worker's newest result (or any clipped message). */
import type { RunState } from "@batonsh/kernel"
import type { FullResultRef } from "./state.ts"

/** The newest result on the bus, from `agent` when given (a name or id); undefined when there is none. */
export function latestResult(run: RunState, agent?: string): FullResultRef | undefined {
  const who = agent ? run.findAgent(agent.replace(/^@/, "")) : undefined
  if (agent && !who) return undefined
  const m = run.bus.findLast((b) => b.kind === "result" && (!who || b.from === who.agentId))
  return m ? { messageId: m.messageId, ...(m.resultId ? { resultId: m.resultId } : {}), from: m.from, ts: m.ts } : undefined
}

/** Every agent with a result on the bus, newest first (the palette lists them). */
export function resultsByAgent(run: RunState): FullResultRef[] {
  const seen = new Set<string>()
  const out: FullResultRef[] = []
  for (let i = run.bus.length - 1; i >= 0; i--) {
    const m = run.bus[i]!
    if (m.kind !== "result" || seen.has(m.from)) continue
    seen.add(m.from)
    out.push({ messageId: m.messageId, ...(m.resultId ? { resultId: m.resultId } : {}), from: m.from, ts: m.ts })
  }
  return out
}

/** The newest messages (not results) the bus clipped, newest first. */
export function clippedMessages(run: RunState, max = 5): (FullResultRef & { to: string })[] {
  const out: (FullResultRef & { to: string })[] = []
  for (let i = run.bus.length - 1; i >= 0 && out.length < max; i--) {
    const m = run.bus[i]!
    if (m.kind === "result" || !m.omitted) continue
    out.push({ messageId: m.messageId, from: m.from, to: m.to, ts: m.ts })
  }
  return out
}
