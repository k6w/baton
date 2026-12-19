/**
 * Memory per agent: the process tree each session started (CLI, MCP servers, shells, dev servers,
 * browsers…), read from one OS process table per sample for every agent at once. Sampling runs
 * only while someone watches (a client with the memory view or a `{mem}` status line asks every
 * few seconds with `watch`), plus a one-off read when free memory runs low.
 */
import type { AgentMemory, AgentStatus, LeftoverInfo, ProcRow, ProcTree, ResourcesSnapshot } from "@batonsh/protocol"
import { buildTrees } from "@batonsh/protocol"
import type { AgentRuntime, Runtime } from "./runtime.ts"

const GIB = 1024 ** 3
const HISTORY = 30
const TOP = 8

export interface ResourceAgent {
  agentId: string
  name: string
  status: AgentStatus
  /** Root pids of its session (empty: sleeping, exited, or in-process). */
  pids: number[]
}

export interface ResourceDeps {
  agents(): ResourceAgent[]
  readTable(): Promise<ProcRow[]>
  free(): number
  total(): number
  minFreeGib(): number
  daemonRss(): number
  /** Warn the lead. */
  note(text: string): void
  now?: () => number
  /** Sample period while watched (default 10 s). */
  intervalMs?: number
  /** Stop sampling this long after the last `watch` request (default 30 s). */
  idleMs?: number
  /** Re-warn about low memory at most this often while it stays low (default 10 min). */
  warnEveryMs?: number
  /** Programs agents left running, alive per the last sample ("Left running by agents"). */
  leftovers?: (rows: ProcRow[]) => LeftoverInfo[]
  /** Every fresh sample (leftovers drop what exited). */
  onSample?: (rows: ProcRow[]) => void
  /** Timer factory (tests). */
  every?: (fn: () => void, ms: number) => () => void
}

const defaultEvery = (fn: () => void, ms: number) => {
  const t = setInterval(fn, ms)
  t.unref?.()
  return () => clearInterval(t)
}

export function formatGb(bytes: number): string {
  const gb = bytes / GIB
  if (gb >= 10) return `${gb.toFixed(0)} GB`
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

export class ResourceMonitor {
  private at = 0
  private trees = new Map<string, ProcTree>()
  private roots = new Map<string, number[]>()
  private rows: ProcRow[] = []
  private history = new Map<string, number[]>()
  private inFlight: Promise<void> | undefined
  private lastDemand = Number.NEGATIVE_INFINITY
  private stopTimer: (() => void) | undefined
  private error: string | undefined
  private warnedAt: number | undefined
  /** Samples taken (tests). */
  samples = 0
  private readonly now: () => number
  private readonly intervalMs: number
  private readonly idleMs: number

  constructor(private readonly deps: ResourceDeps) {
    this.now = deps.now ?? Date.now
    this.intervalMs = deps.intervalMs ?? 10_000
    this.idleMs = deps.idleMs ?? 30_000
  }

  /** Whether the periodic sampler is running. */
  get watching(): boolean {
    return !!this.stopTimer
  }

  /** The current numbers; `watch` keeps the sampler going (and samples now if the last one is stale). */
  async snapshot(watch = false): Promise<ResourcesSnapshot> {
    const now = this.now()
    if (watch) {
      this.lastDemand = now
      if (!this.stopTimer) this.stopTimer = (this.deps.every ?? defaultEvery)(() => void this.tick(), this.intervalMs)
    }
    if (now - this.at >= this.intervalMs) await this.sample()
    return this.compose()
  }

  /** One timer tick: sample, or stop when nobody asked for a while. */
  async tick(): Promise<void> {
    if (this.now() - this.lastDemand > this.idleMs) {
      this.stopTimer?.()
      this.stopTimer = undefined
      return
    }
    await this.sample()
  }

  /** Read the process table once (concurrent callers share it). */
  sample(): Promise<void> {
    this.inFlight ??= this.doSample().finally(() => {
      this.inFlight = undefined
    })
    return this.inFlight
  }

  private async doSample(): Promise<void> {
    const agents = this.deps.agents()
    const roots = new Map(agents.map((a) => [a.agentId, a.pids]))
    let rows: ProcRow[] = []
    try {
      rows = await this.deps.readTable()
      this.error = rows.length ? undefined : "the process table could not be read"
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
    }
    this.samples++
    this.at = this.now()
    this.roots = roots
    this.rows = rows
    this.trees = buildTrees(rows, roots)
    try {
      this.deps.onSample?.(rows)
    } catch {}
    const live = new Set(roots.keys())
    for (const id of this.history.keys()) if (!live.has(id)) this.history.delete(id)
    for (const [id, t] of this.trees) {
      const h = this.history.get(id) ?? []
      h.push(t.rss)
      if (h.length > HISTORY) h.splice(0, h.length - HISTORY)
      this.history.set(id, h)
    }
  }

  private compose(): ResourcesSnapshot {
    const agents: AgentMemory[] = this.deps.agents().map((a) => {
      const t = this.trees.get(a.agentId)
      const roots = new Set(this.roots.get(a.agentId) ?? [])
      const rss = a.pids.length ? (t?.rss ?? 0) : 0
      return {
        agentId: a.agentId,
        name: a.name,
        status: a.status,
        rss,
        count: a.pids.length ? (t?.procs.length ?? 0) : 0,
        top: a.pids.length
          ? (t?.procs ?? []).slice(0, TOP).map((p) => ({ pid: p.pid, name: p.name, rss: p.rss, ...(roots.has(p.pid) ? { root: true } : {}) }))
          : [],
        history: [...(this.history.get(a.agentId) ?? [])],
        ...(a.pids.length ? {} : { noProcess: true }),
      }
    })
    agents.sort((a, b) => b.rss - a.rss)
    const daemon = this.deps.daemonRss()
    const leftovers = this.deps.leftovers?.(this.rows) ?? []
    return {
      at: this.at,
      free: this.deps.free(),
      total: this.deps.total(),
      minFreeGib: this.deps.minFreeGib(),
      daemon,
      baton: daemon + agents.reduce((s, a) => s + a.rss, 0),
      agents,
      ...(leftovers.length ? { leftovers } : {}),
      ...(this.error ? { error: this.error } : {}),
    }
  }

  /** The last sample's trees as they are (no new read): what each agent has running, and the whole table. */
  treeView(): {
    at: number
    rows: ProcRow[]
    error?: string
    agents: { agentId: string; name: string; status: AgentStatus; roots: number[]; procs: ProcRow[] }[]
  } {
    return {
      at: this.at,
      rows: this.rows,
      ...(this.error ? { error: this.error } : {}),
      agents: this.deps.agents().map((a) => ({
        agentId: a.agentId,
        name: a.name,
        status: a.status,
        roots: this.roots.get(a.agentId) ?? a.pids,
        procs: a.pids.length ? (this.trees.get(a.agentId)?.procs ?? []) : [],
      })),
    }
  }

  /**
   * Whether `pid` is a helper in `agentId`'s tree (re-reading the table if it isn't in the last
   * sample). Throws for the agent's own CLI and for pids outside its tree.
   */
  async helper(agentId: string, pid: number): Promise<{ name: string }> {
    const find = () => this.trees.get(agentId)?.procs.find((p) => p.pid === pid)
    let p = find()
    if (!p) {
      await this.sample()
      p = find()
    }
    if (!p) throw new Error(`no process ${pid} in that agent's tree`)
    if (this.roots.get(agentId)?.includes(pid)) throw new Error(`process ${pid} (${p.name}) is the agent's own CLI: stop the agent instead (agent.kill)`)
    return { name: p.name }
  }

  /**
   * Warn the lead once free memory drops below 1.5 × resources.min_free_gib, naming the biggest
   * agents; again every `warnEveryMs` while it stays low, and re-armed once it recovers.
   * Returns the warning when one went out.
   */
  async checkLow(): Promise<string | undefined> {
    const min = this.deps.minFreeGib()
    if (!(min > 0)) return undefined
    const threshold = 1.5 * min * GIB
    const free = this.deps.free()
    const now = this.now()
    if (free >= threshold) {
      this.warnedAt = undefined
      return undefined
    }
    if (this.warnedAt !== undefined && now - this.warnedAt < (this.deps.warnEveryMs ?? 10 * 60_000)) return undefined
    this.warnedAt = now
    if (now - this.at >= this.intervalMs) await this.sample()
    const snap = this.compose()
    const big = snap.agents.filter((a) => a.rss > 0).slice(0, 3)
    const names = big.map((a) => {
      const helper = a.top.find((p) => !p.root)
      return `${a.name} ${formatGb(a.rss)}${helper ? ` (largest helper: ${helper.name} ${formatGb(helper.rss)})` : ""}`
    })
    const text = `Low memory: ${formatGb(free)} free of ${formatGb(snap.total)} (warning below 1.5 × resources.min_free_gib = ${formatGb(threshold)}).${
      names.length ? ` Biggest agents: ${names.join(", ")}.` : ""
    } Let idle workers sleep or stop some before spawning more (/mem shows every agent's processes).`
    this.deps.note(text)
    return text
  }

  close(): void {
    this.stopTimer?.()
    this.stopTimer = undefined
  }
}

/** Why `a` can't go to sleep right now (for the memory view's sleep action). */
export function sleepRefusal(rt: Runtime, a: AgentRuntime): string {
  if (a.info.isOrchestrator) return "the lead never sleeps"
  if (a.closing) return "it is stopping"
  if (a.waking) return "it is waking up"
  if (!a.caps.resume || !a.startCfg) return `${a.info.adapter} sessions can't be resumed, so it can't sleep`
  if (a.busy || a.openTools.size > 0 || a.finishing) return "it is working; sleep it once its turn ends"
  if (a.blocked > 0 || a.waiters.size > 0) return "it is waiting on something"
  if (a.inputs.length || a.inbox.some((m) => !m.quiet)) return "messages are waiting for it"
  if (rt.state.agents.get(a.info.agentId)?.status !== "ready") return `it is ${rt.state.agents.get(a.info.agentId)?.status ?? "not ready"}`
  return "it can't sleep right now (pending approval, question or merge)"
}

/** Put an idle worker to sleep now, the idle-sleep path (memory view: TUI `s`, web Sleep). */
export async function sleepNow(rt: Runtime, agentId: string): Promise<{ ok: boolean; reason?: string }> {
  const a = rt.agents.get(agentId)
  if (!a) throw new Error(`no agent ${agentId}`)
  if (a.sleeping) return { ok: true }
  if (await rt.sleepAgent(agentId)) return { ok: true }
  return { ok: false, reason: sleepRefusal(rt, a) }
}
