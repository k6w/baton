import type { Runtime } from "./runtime.ts"

/**
 * Agents (by name) with worktree changes that were never merged. Agents that already exited count too:
 * their work waits on their branch (`exited` + `branch`).
 */
export function unmergedAgents(rt: Runtime): { name: string; exited: boolean; branch?: string }[] {
  const out: { name: string; exited: boolean; branch?: string }[] = []
  for (const [agentId, w] of rt.state.workspaces) {
    const a = rt.state.agents.get(agentId)
    if (!a) continue
    if (w.mode === "worktree" && w.files.length > 0 && w.merge?.status !== "merged")
      out.push({ name: a.name, exited: a.status === "exited", ...(w.branch ? { branch: w.branch } : {}) })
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
  // from here until the new run has started no input may start a lead in the old run
  if (switching.has(rt)) return "a new chat is already starting"
  switching.add(rt)
  try {
    await rt.leadResuming
    await rt.leadStartSettled() // a lead still spawning for the first prompt comes up (and is ended below) first
    const live = [...rt.agents.values()].filter((a) => !a.closing)
    if (!live.length && !rt.state.feed(rt.state.orchestratorId ?? "").items.length) return "this chat is already new"
    const unmerged = unmergedAgents(rt)
    const label = (u: (typeof unmerged)[number]) => (u.exited ? `${u.name} (exited${u.branch ? `, work on branch ${u.branch}` : ""})` : u.name)
    if (unmerged.length && !force)
      return `${unmerged.map(label).join(", ")} ${unmerged.length === 1 ? "has" : "have"} unmerged changes. /merge ${unmerged.length === 1 ? unmerged[0]!.name : "all"} first, or /new force to leave anyway (worktrees stay recoverable via /resume)`
    const agents = rt.agentsToResume()
    await Promise.allSettled(live.map((a) => rt.kill(a.info.agentId)))
    rt.emit({ type: "run.ended", data: { reason: "new", agents } })
    const oldRun = rt.runId
    rt.enterRun(rt.store.createRun(rt.projectRoot))
    rt.emit({ type: "run.started", data: { cwd: rt.projectRoot, mode: rt.state.mode } })
    if (rt.autonomy !== "normal") rt.emit({ type: "run.autonomy", data: { mode: rt.autonomy } })
    return `new chat · the previous one is in /history (${oldRun.slice(-6)}) — /resume brings it back${unmerged.length ? `\nunmerged work stays in ${unmerged.map(label).join(", ")}` : ""}`
  } finally {
    switching.delete(rt)
  }
}
