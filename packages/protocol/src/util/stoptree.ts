/**
 * Ending a process and everything it started, for when a polite stop did not work (a daemon
 * that hangs while stopping its agents). Agents run detached (their own process groups), so a
 * signal to the daemon's group would miss them: find every descendant by parent pid instead.
 */
import { killProcessTree } from "./proc.ts"
import { buildTrees, readProcessTable } from "./proctree.ts"

/** Every process below `pid` (children, their children, …), `pid` itself not included. */
export async function descendantPids(pid: number): Promise<number[]> {
  const rows = await readProcessTable().catch(() => [])
  const tree = buildTrees(rows, new Map([["root", [pid]]])).get("root")
  return (tree?.procs ?? []).map((p) => p.pid).filter((p) => p !== pid)
}

/**
 * SIGKILL every descendant of `pid` and, with `self`, `pid` too (last, so nothing is respawned
 * meanwhile). Windows: taskkill /T ends a tree by itself; the list only makes sure of stragglers.
 * Returns the pids that were signalled.
 */
export async function killTreeBelow(pid: number, opts: { self?: boolean } = {}): Promise<number[]> {
  const below = (await descendantPids(pid)).filter((p) => p !== process.pid)
  await Promise.all(below.map((p) => killProcessTree(p, "SIGKILL")))
  if (opts.self) await killProcessTree(pid, "SIGKILL")
  return opts.self ? [...below, pid] : below
}
