import type { Runtime } from "./runtime.ts"

/** Agents (by name) with worktree changes that were never merged. */
export function unmergedAgents(rt: Runtime): string[] {
  const out: string[] = []
  for (const [agentId, w] of rt.state.workspaces) {
    const a = rt.state.agents.get(agentId)
    if (!a || a.status === "exited") continue
    if (w.mode === "worktree" && w.files.length > 0 && w.merge?.status !== "merged") out.push(a.name)
  }
  return out
}

/** Runtimes in the middle of /new: input is refused until the new run has started (a lead must not start in the old run). */
const switching = new WeakSet<Runtime>()
export const isStartingNewChat = (rt: Runtime) => switching.has(rt)

/**
 * `/new`: end this conversation and start an empty one. The agents are stopped (the run is
 * closed so /history lists it and /resume brings the same agents back) and a new run begins in
 * the same daemon: the next prompt starts a fresh lead with no earlier context.
 * Unmerged worktree changes need `force`; the worktrees themselves are kept by `workspace.cleanup`.
 */
export async function startNewChat(rt: Runtime, force: boolean): Promise<string> {
  const live = [...rt.agents.values()].filter((a) => !a.closing)
  if (!live.length && !rt.state.feed(rt.state.orchestratorId ?? "").items.length) return "this chat is already new"
  const unmerged = unmergedAgents(rt)
  if (unmerged.length && !force)
    return `${unmerged.join(", ")} ${unmerged.length === 1 ? "has" : "have"} unmerged changes. /merge ${unmerged.length === 1 ? unmerged[0] : "all"} first, or /new force to leave anyway (worktrees stay recoverable via /resume)`
  switching.add(rt)
  let oldRun: string
  try {
    const agents = live.map((a) => a.info.agentId)
    await Promise.allSettled(agents.map((id) => rt.kill(id)))
    rt.emit({ type: "run.ended", data: { reason: "new", agents } })
    rt.spec.forget()
    oldRun = rt.runId
    rt.runId = rt.store.createRun(rt.projectRoot)
    rt.emit({ type: "run.started", data: { cwd: rt.projectRoot, mode: rt.state.mode } })
    if (rt.autonomy !== "normal") rt.emit({ type: "run.autonomy", data: { mode: rt.autonomy } })
  } finally {
    switching.delete(rt)
  }
  return `new chat · the previous one is in /history (${oldRun.slice(-6)}) — /resume brings it back${unmerged.length ? `\nunmerged work stays in the worktrees of ${unmerged.join(", ")}` : ""}`
}
