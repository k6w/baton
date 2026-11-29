/**
 * `baton move <dir>`: re-root the running session (see packages/daemon/src/move.ts). Workers are
 * merged or stopped first (asked, or --merge / --stop), then the daemon hands the lead, its queued
 * messages and the plan to a daemon in `<dir>`, which this command (or the TUI) connects to.
 */
import { createInterface } from "node:readline"
import { detectWrongProject } from "@batonsh/kernel"
import { type BatonClient, waitForDaemonGone } from "@batonsh/sdk"

export type WorkerChoice = "merge" | "stop"

export interface MoveOutcome {
  ok: boolean
  to: string
  error?: string
  /** Workers that were running (and were merged / stopped, or kept the move from happening). */
  workers?: string[]
}

/**
 * Ask the daemon to move. With workers running and no `workers` choice, `choose` is asked
 * (undefined: cancel); without `choose` the outcome says which workers are in the way.
 */
export async function requestMove(
  client: BatonClient,
  to: string,
  opts: { workers?: WorkerChoice; choose?: (names: string[]) => Promise<WorkerChoice | undefined> } = {},
): Promise<MoveOutcome> {
  const first = await client.call("project.move", { to, ...(opts.workers ? { workers: opts.workers } : {}) })
  if (first.ok || !first.workers?.length || opts.workers || !opts.choose) return first
  const pick = await opts.choose(first.workers)
  if (!pick) return { ...first, error: "cancelled — nothing was moved" }
  return { ...(await client.call("project.move", { to, workers: pick })), workers: first.workers }
}

/** Where to move when no folder is given: the wrong-project detector's best guess. */
export function defaultMoveTarget(root: string, cwd = process.cwd()): string | undefined {
  return detectWrongProject({ root, cwd })?.guess
}

/** Wait until the old root's daemon has stopped (it hands over only once it has). */
export const waitDaemonGone = (root: string, timeoutMs = 30_000) => waitForDaemonGone(root, timeoutMs)

/** Terminal prompt: merge, stop or cancel. */
export async function askWorkers(names: string[], root: string): Promise<WorkerChoice | undefined> {
  if (!process.stdin.isTTY) return undefined
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const list = names.length > 4 ? `${names.slice(0, 4).join(", ")} +${names.length - 4}` : names.join(", ")
  const answer = await new Promise<string>((res) =>
    rl.question(
      `  ${names.length} worker${names.length === 1 ? "" : "s"} (${list}) still work in ${root}.\n  [m]erge their work first · [s]top them · [c]ancel: `,
      res,
    ),
  )
  rl.close()
  const a = answer.trim().toLowerCase()
  return a.startsWith("m") ? "merge" : a.startsWith("s") ? "stop" : undefined
}
