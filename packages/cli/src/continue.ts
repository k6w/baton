/**
 * Which past run `baton` (no task, no flags) continues, and how runs are listed. Reopening
 * Baton in a project whose last run was left with its lead up continues that run: the lead
 * comes back with its own session, so "continue" continues.
 */

export interface RunListing {
  runId: string
  startedAt: number
  /** Its last event (older daemons don't say). */
  lastActiveAt?: number
  title: string
  agents: number
  added: number
  removed: number
  current: boolean
  name?: string
  pinned?: boolean
  unfinished?: boolean
  continued?: boolean
  /** Earlier parts of the same conversation, folded into this entry. */
  earlier?: string[]
}

const activity = (r: RunListing) => r.lastActiveAt ?? r.startedAt

/**
 * The latest run that had agents (the list puts pinned runs first: this goes by time). The daemon
 * may have continued it already: it is the current one then, not the one before it.
 */
export function lastRun<R extends RunListing>(runs: R[]): R | undefined {
  return [...runs].filter((r) => r.agents > 0).sort((a, b) => activity(b) - activity(a))[0]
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
