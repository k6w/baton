/**
 * Restarting the daemon on a new Baton without losing the run (`baton update`):
 *
 *   1. the updater asks the running daemon to shut down for an update (daemon.shutdown { update })
 *   2. it lets busy agents finish their turn (or interrupts them), then writes a resume marker
 *      and stops; run.ended lists the agents still running, with their sessions and worktrees
 *   3. clients get daemon.closing { reason: "update", version } and reconnect once it is gone
 *   4. the next daemon (the new binary) takes the marker and resumes that run
 *
 * Running daemons also register themselves in the state dir, so `baton update --all` can find
 * every project that has one.
 */
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { projectPaths, stateDir } from "@batonsh/kernel"
import type { Runtime } from "./runtime.ts"

/** A marker older than this is from an update that never got its restart: ignored. */
const MARKER_MAX_AGE_MS = 30 * 60 * 1000

export interface ResumeMarker {
  runId: string
  /** The version the updater installed. */
  version: string
  at: number
}

export const resumeMarkerPath = (root: string) => join(projectPaths(root).run, "resume-after-update.json")

export function writeResumeMarker(root: string, m: Omit<ResumeMarker, "at">): void {
  const path = resumeMarkerPath(root)
  mkdirSync(projectPaths(root).run, { recursive: true })
  writeFileSync(path, JSON.stringify({ ...m, at: Date.now() } satisfies ResumeMarker))
}

/** Read and remove the marker (one daemon resumes the run, once). */
export function takeResumeMarker(root: string, now = Date.now()): ResumeMarker | undefined {
  const path = resumeMarkerPath(root)
  if (!existsSync(path)) return undefined
  let m: ResumeMarker | undefined
  try {
    m = JSON.parse(readFileSync(path, "utf8")) as ResumeMarker
  } catch {}
  rmSync(path, { force: true })
  if (!m?.runId || typeof m.at !== "number" || now - m.at > MARKER_MAX_AGE_MS) return undefined
  return m
}

const busyAgents = (rt: Runtime) => [...rt.agents.values()].filter((a) => a.busy && !a.closing)

/**
 * Let agents finish the turn they are in: wait until none is busy, up to `drainMs`.
 * With `interrupt` (or once the wait is over) the ones still busy are interrupted — they come
 * back with their sessions after the restart. Returns the names that were busy at the start.
 */
export async function drainAgents(rt: Runtime, opts: { drainMs?: number; interrupt?: boolean } = {}): Promise<string[]> {
  const busy = busyAgents(rt).map((a) => a.info.name)
  const stop = () => Promise.all(busyAgents(rt).map((a) => rt.interrupt(a.info.agentId).catch(() => {})))
  if (opts.interrupt) await stop()
  const deadline = Date.now() + (opts.drainMs ?? 120_000)
  while (busyAgents(rt).length && Date.now() < deadline) await Bun.sleep(100)
  if (busyAgents(rt).length) await stop()
  return busy
}

// ── registry of running daemons (for --all) ──

export interface DaemonEntry {
  root: string
  pid: number
  version: string
  startedAt: number
}

const registryDir = () => join(stateDir(), "daemons")
const entryPath = (root: string) => join(registryDir(), `${createHash("sha1").update(resolve(root).toLowerCase()).digest("hex").slice(0, 16)}.json`)

export function registerDaemon(e: DaemonEntry): void {
  try {
    mkdirSync(registryDir(), { recursive: true })
    writeFileSync(entryPath(e.root), JSON.stringify(e))
  } catch {}
}

export function unregisterDaemon(root: string, pid = process.pid): void {
  try {
    const path = entryPath(root)
    if ((JSON.parse(readFileSync(path, "utf8")) as DaemonEntry).pid === pid) rmSync(path, { force: true })
  } catch {}
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The daemons that are running now (entries of dead ones are cleaned up). */
export function listDaemons(): DaemonEntry[] {
  const dir = registryDir()
  if (!existsSync(dir)) return []
  const out: DaemonEntry[] = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue
    try {
      const e = JSON.parse(readFileSync(join(dir, f), "utf8")) as DaemonEntry
      if (e.pid && pidAlive(e.pid)) out.push(e)
      else rmSync(join(dir, f), { force: true })
    } catch {
      rmSync(join(dir, f), { force: true })
    }
  }
  return out
}
