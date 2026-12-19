/**
 * One cached process listing shared by everyone who needs one (the memory view, the leftover
 * sweep after each agent exit, ending a kept program). A listing is an OS call — PowerShell + CIM
 * on Windows, `ps` (+ `lsof`) on macOS — so callers within a few seconds of each other get the
 * same one, and calls made while one is being read wait for it instead of starting another.
 */
import { type CommandRunner, type ProcDetail, readProcessDetails, runCommand } from "./procsweep.ts"
import { type ProcRow, readProcessTable } from "./proctree.ts"

/** How old a listing may be by default. */
export const PROC_CACHE_MS = 3000

interface Entry<T> {
  /** When the read began: a listing is as old as its start. */
  at: number
  promise: Promise<T>
}

export interface ProcessSamplerOptions {
  platform?: NodeJS.Platform
  run?: CommandRunner
  ttlMs?: number
  now?: () => number
}

export class ProcessSampler {
  private readonly platform: NodeJS.Platform
  private readonly run: CommandRunner
  private readonly ttl: number
  private readonly now: () => number
  private table?: Entry<ProcRow[]>
  /** Listings with paths (cwd, executable, command line) and without. */
  private full?: Entry<ProcDetail[]>
  private lite?: Entry<ProcDetail[]>
  /** OS listings made (tests). */
  reads = 0

  constructor(o: ProcessSamplerOptions = {}) {
    this.platform = o.platform ?? process.platform
    this.run = o.run ?? runCommand
    this.ttl = o.ttlMs ?? PROC_CACHE_MS
    this.now = o.now ?? Date.now
  }

  private fresh<T>(e: Entry<T> | undefined, maxAgeMs: number): e is Entry<T> {
    return !!e && this.now() - e.at <= maxAgeMs
  }

  private start<T extends unknown[]>(read: () => Promise<T>, drop: () => void): Entry<T> {
    this.reads++
    const e: Entry<T> = {
      at: this.now(),
      promise: read().then(
        (rows) => {
          // an empty listing is a failed one: the next caller tries again
          if (!rows.length) drop()
          return rows
        },
        (err) => {
          drop()
          throw err
        },
      ),
    }
    return e
  }

  /** Every process (pid, ppid, memory, name): the memory view. Any detailed listing fresh enough serves. */
  processTable(maxAgeMs = this.ttl): Promise<ProcRow[]> {
    for (const e of [this.table, this.full, this.lite]) if (this.fresh<ProcRow[]>(e, maxAgeMs)) return e.promise
    const e = this.start(
      () => readProcessTable(this.platform, (cmd) => this.run(cmd)),
      () => {
        if (this.table === e) this.table = undefined
      },
    )
    this.table = e
    return e.promise
  }

  /** Every process with start times; `paths` adds cwd, executable and command line (costly). */
  details(o: { paths?: boolean; maxAgeMs?: number } = {}): Promise<ProcDetail[]> {
    const paths = o.paths ?? true
    const maxAge = o.maxAgeMs ?? this.ttl
    if (this.fresh(this.full, maxAge)) return this.full.promise
    if (!paths && this.fresh(this.lite, maxAge)) return this.lite.promise
    const e = this.start(
      () => readProcessDetails(this.platform, { paths, run: this.run }),
      () => {
        if (this.full === e) this.full = undefined
        if (this.lite === e) this.lite = undefined
      },
    )
    if (paths) this.full = e
    else this.lite = e
    return e.promise
  }
}
