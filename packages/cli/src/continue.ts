/**
 * Which past run `baton` (no task, no flags) continues, and how runs are listed. Reopening
 * Baton in a project whose last run was left with its lead up continues that run: the lead
 * comes back with its own session, so "continue" continues.
 */

export interface RunListing {
  runId: string
  startedAt: number
  title: string
  agents: number
  added: number
  removed: number
  current: boolean
  name?: string
  pinned?: boolean
  unfinished?: boolean
  continued?: boolean
}

/** The latest past run that had agents (the list puts pinned runs first: this goes by time). */
export function lastRun<R extends RunListing>(runs: R[]): R | undefined {
  return [...runs].filter((r) => !r.current && r.agents > 0).sort((a, b) => b.startedAt - a.startedAt)[0]
}

/**
 * The run plain `baton` continues: the latest one, if its lead was still up when it ended.
 * None when the daemon still runs this project with agents (its run simply goes on).
 */
export function runToContinue<R extends RunListing>(runs: R[]): R | undefined {
  if (runs.some((r) => r.current && r.agents > 0)) return undefined
  const last = lastRun(runs)
  return last?.unfinished ? last : undefined
}

/** What a run is called: the user's name for it, else its title. */
export function runLabel(r: Pick<RunListing, "name" | "title">): string {
  return r.name || r.title
}
