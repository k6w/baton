/**
 * `/compact <agent|orchestrator> [instructions]` and `/clear <agent|orchestrator>`: context control
 * for a running agent. Compact asks the agent to summarise its conversation (freeing context);
 * clear drops the conversation for a fresh context in the same session: same agent, worktree,
 * system prompt and Baton task. Both go through the adapter's optional `AgentSession.compact` /
 * `clear`; adapters without them answer "not supported by <agent>".
 */
import type { InputResult } from "./input.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"

export const CONTEXT_COMMANDS = {
  compact: "/compact <name|orchestrator> [instructions] — summarise an agent's conversation to free context (agents that support it)",
  clear: "/clear <name|orchestrator> — fresh context for an agent: same agent, worktree and task, conversation dropped",
} as const

export type ContextCommand = keyof typeof CONTEXT_COMMANDS

function target(rt: Runtime, cmd: ContextCommand, ref: string | undefined): AgentRuntime {
  if (!ref) throw new Error(`usage: ${CONTEXT_COMMANDS[cmd]}`)
  const a = rt.findAgent(ref)
  if (!a) {
    if (/^@?(orchestrator|lead)$/i.test(ref)) throw new Error(`the orchestrator hasn't started yet: nothing to ${cmd}`)
    throw new Error(`no agent "${ref}"`)
  }
  return a
}

/** The adapter's name for "not supported" answers ("Codex", "OpenCode"…). */
const vendor = (a: AgentRuntime) => a.adapter.displayName || a.info.adapter

/** Runs `/compact` or `/clear` (`args`: the words after the command). */
export async function runContextCommand(rt: Runtime, cmd: ContextCommand, args: string[]): Promise<InputResult> {
  const a = target(rt, cmd, args[0])
  const name = a.info.name
  const fn = cmd === "compact" ? a.session?.compact : a.session?.clear
  if (!a.session) throw new Error(`${name} isn't running (no session to ${cmd})`)
  if (!fn) return { routedTo: [], command: cmd, output: `/${cmd} is not supported by ${vendor(a)} (${name})` }
  // mid-turn the agent's own loop owns the conversation: compacting/clearing under it would lose work
  if (a.busy) throw new Error(`${name} is working: wait for its turn to end, or interrupt it (!${name}) first`)
  if (cmd === "compact") {
    const instructions = args.slice(1).join(" ").trim()
    await a.session.compact!(instructions || undefined)
    rt.checkpoints.contextReset(a.info.agentId)
    rt.emit({ type: "log", data: { level: "info", message: `/compact ${name}${instructions ? `: ${instructions}` : ""}` } }, a.info.agentId)
    // Claude and Codex compact in a turn of their own: this returns once it has started
    return { routedTo: [name], command: cmd, output: `${name}: compacting its context (ctx on its card drops when done)` }
  }
  await a.session.clear!()
  rt.checkpoints.contextReset(a.info.agentId)
  // nothing from before survives: the card's context meter and checkpoint state start over
  rt.emit({ type: "log", data: { level: "info", message: `/clear ${name}: fresh context` } }, a.info.agentId)
  return {
    routedTo: [name],
    command: cmd,
    output: `${name}: context cleared — same agent, worktree and task; it no longer remembers the conversation, so tell it what to do next`,
  }
}
