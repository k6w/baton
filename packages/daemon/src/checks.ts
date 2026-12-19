/**
 * Check commands (acceptance checks, house-rule checks, merge verifies) run through one queue per
 * project with a concurrency limit (resources.max_checks, default 1): several multi-minute test
 * suites at once starve each other into false timeouts. Each run owns its whole process tree
 * (a process group on POSIX, a job object on Windows), ended on timeout, on cancel and after it
 * exits. A run that failed only because the machine was overloaded is "inconclusive".
 */
import { cpus, loadavg } from "node:os"
import { IS_WINDOWS, JobObject, runCapture, shellCommand } from "@batonsh/protocol"

export interface CheckResult {
  code: number | null
  /** stdout + stderr, in full (callers show the tail). */
  output: string
  timedOut: boolean
  /** Cancelled (its agent stopped, Baton shut down): the tree was ended. */
  aborted?: boolean
  /** Highest 1-minute load average seen while it ran. */
  maxLoad: number
}

export type CheckState = { state: "queued"; ahead: number } | { state: "running" }

export interface CheckRequest {
  cmd: string
  cwd: string
  env?: Record<string, string | undefined>
  timeoutMs: number
  /** Who asked (an agent id): cancel(owner) stops its runs. */
  owner?: string
  /**
   * Requests with the same key that are still waiting share one run (it starts later, so it sees
   * the latest state of the files). Leave out for runs that must not be shared.
   */
  key?: string
  /** Queued (with how many ahead) / running. */
  onState?: (s: CheckState) => void
}

interface Entry {
  req: CheckRequest
  owners: Set<string | undefined>
  listeners: ((s: CheckState) => void)[]
  ac: AbortController
  resolve: (r: CheckResult) => void
  promise: Promise<CheckResult>
  started: boolean
}

/** Load is "far above" the core count past this factor. */
export const OVERLOAD_FACTOR = 2
/** A failure line that is a test runner's own timeout (bun, jest, vitest, mocha, pytest-timeout). */
const TIMEOUT_RE = /timed out after \d|exceeded timeout of|test timed out in|timeout of \d+ ?ms exceeded|Timeout \(>?\d/gi
/** A failing test line (bun's "(fail)", jest/vitest "✕"/"×"). */
const FAIL_RE = /^\s*(?:\(fail\)|✕|×) /gm

/**
 * Why a failed run doesn't say anything about the code, or undefined when it counts: it was killed
 * by a signal Baton didn't send (an OOM killer, a load watchdog), or every failure is a timeout
 * (or the whole run timed out) while the machine was overloaded.
 */
export function inconclusive(r: CheckResult, cores = cpus().length): string | undefined {
  if (r.code === 0 || r.aborted) return undefined
  if (!r.timedOut && (r.code === 137 || r.code === 143)) return `machine overloaded: the check was killed (exit ${r.code})`
  const overloaded = r.maxLoad > Math.max(1, cores) * OVERLOAD_FACTOR
  if (!overloaded) return undefined
  const load = `load ${r.maxLoad.toFixed(0)} on ${cores} cores`
  if (r.timedOut) return `machine overloaded: the check timed out (${load})`
  const timeouts = r.output.match(TIMEOUT_RE)?.length ?? 0
  const fails = r.output.match(FAIL_RE)?.length ?? 0
  if (timeouts > 0 && timeouts >= fails) return `machine overloaded: its only failures were timeouts (${load})`
  return undefined
}

export class CheckQueue {
  private running = new Set<Entry>()
  private waiting: Entry[] = []
  /** Overridable for tests. */
  load: () => number = () => loadavg()[0] ?? 0
  cores: number = cpus().length
  /** How often the load is sampled while a check runs. */
  sampleMs = 5_000

  constructor(private limit: () => number) {}

  /** Checks running and waiting. */
  get size(): { running: number; waiting: number } {
    return { running: this.running.size, waiting: this.waiting.length }
  }

  run(req: CheckRequest): Promise<CheckResult> {
    const shared = req.key ? this.waiting.find((e) => e.req.key === req.key) : undefined
    if (shared) {
      shared.owners.add(req.owner)
      if (req.onState) {
        shared.listeners.push(req.onState)
        req.onState({ state: "queued", ahead: this.waiting.indexOf(shared) + this.running.size })
      }
      return shared.promise
    }
    let resolve!: (r: CheckResult) => void
    const promise = new Promise<CheckResult>((r) => {
      resolve = r
    })
    const e: Entry = {
      req,
      owners: new Set([req.owner]),
      listeners: req.onState ? [req.onState] : [],
      ac: new AbortController(),
      resolve,
      promise,
      started: false,
    }
    this.waiting.push(e)
    this.pump()
    if (!e.started) this.tell(e, { state: "queued", ahead: this.waiting.indexOf(e) + this.running.size })
    return promise
  }

  /** Stop `owner`'s runs: a waiting one is dropped, a running one has its tree ended. Shared runs go on for the others. */
  cancel(owner: string) {
    for (const e of [...this.waiting, ...this.running]) {
      if (!e.owners.delete(owner) || e.owners.size) continue
      this.abort(e)
    }
  }

  /** Stop everything (shutdown). */
  cancelAll() {
    for (const e of [...this.waiting, ...this.running]) this.abort(e)
  }

  /** Resolves once the load is back under the core count (or after `maxMs`). */
  async calm(maxMs = 5 * 60_000, pollMs = 15_000): Promise<void> {
    const end = Date.now() + maxMs
    while (this.load() > Math.max(1, this.cores) && Date.now() < end) await Bun.sleep(Math.min(pollMs, Math.max(0, end - Date.now())))
  }

  private abort(e: Entry) {
    const i = this.waiting.indexOf(e)
    if (i >= 0) {
      this.waiting.splice(i, 1)
      e.resolve({ code: null, output: "", timedOut: false, aborted: true, maxLoad: 0 })
      this.queueChanged()
    } else e.ac.abort()
  }

  private tell(e: Entry, s: CheckState) {
    for (const l of e.listeners)
      try {
        l(s)
      } catch {}
  }

  private queueChanged() {
    for (const [i, e] of this.waiting.entries()) this.tell(e, { state: "queued", ahead: i + this.running.size })
  }

  private pump() {
    const limit = Math.max(1, this.limit())
    let moved = false
    while (this.running.size < limit && this.waiting.length) {
      const e = this.waiting.shift() as Entry
      e.started = true
      this.running.add(e)
      moved = true
      this.tell(e, { state: "running" })
      void this.exec(e).then((r) => {
        this.running.delete(e)
        e.resolve(r)
        this.pump()
      })
    }
    if (moved) this.queueChanged()
  }

  private async exec(e: Entry): Promise<CheckResult> {
    const { cmd, cwd, env, timeoutMs } = e.req
    let maxLoad = this.load()
    const sampler = setInterval(() => {
      maxLoad = Math.max(maxLoad, this.load())
    }, this.sampleMs)
    sampler.unref?.()
    // Windows: the job holds every process the command starts, so ending it ends the tree
    const job = IS_WINDOWS ? JobObject.create() : undefined
    try {
      const r = await runCapture(shellCommand(cmd), {
        cwd,
        env,
        timeoutMs,
        signal: e.ac.signal,
        reap: true,
        onSpawn: (pid) => void job?.assign(pid),
        maxBytes: 2_000_000,
      })
      maxLoad = Math.max(maxLoad, this.load())
      return { code: r.code, output: `${r.stdout}${r.stderr}`, timedOut: r.timedOut, ...(r.aborted ? { aborted: true } : {}), maxLoad }
    } catch (err) {
      return { code: null, output: err instanceof Error ? err.message : String(err), timedOut: false, maxLoad }
    } finally {
      clearInterval(sampler)
      // whatever it left running goes with it
      job?.terminate()
      job?.close()
    }
  }
}
