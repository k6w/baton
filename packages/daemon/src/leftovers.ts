/**
 * Programs an agent leaves running. Ending an agent ends its process tree; what detached from
 * that tree (Windows `start` / Start-Process, POSIX nohup & / setsid, daemonizing tools — a
 * Blender it opened, a dev server) survives. Once an agent stops (kill, finish + stop, sleep, run
 * end, Baton exit) this finds what is still alive — from its Job Object on Windows, the
 * BATON_AGENT_ID marker on Linux, and processes working inside its own worktree — and asks:
 * one inbox item per stop, nothing ended while undecided. Per-program rules
 * ([resources.leftover_rules]) and resources.leftovers = "end" | "keep" decide without asking.
 * Kept programs are listed in the memory view until they exit or are ended there.
 */
import type { AgentEvent, Leftover, LeftoverInfo, ProcDetail, ProcRow } from "@batonsh/protocol"
import { ancestry, buildTrees, findLeftovers, newId } from "@batonsh/protocol"

export type LeftoverAction = "end" | "keep"

/** What the manager needs from a Windows Job Object (protocol's JobObject). */
export interface JobLike {
  assign(pid: number): boolean
  pids(): number[]
  close(): void
}

export interface LeftoverDeps {
  /**
   * The process table with start times; with `paths`, also command lines and cwd where the OS
   * gives them. `maxAgeMs`: a cached listing at most this old will do.
   */
  readDetails(o?: { paths?: boolean; maxAgeMs?: number }): Promise<ProcDetail[]>
  /** pid → TCP ports it listens on. */
  readPorts(): Promise<Map<number, number[]>>
  /** End one process (not its tree). */
  end(pid: number): Promise<boolean>
  mode(): "ask" | "end" | "keep"
  rules(): Record<string, LeftoverAction>
  /** Remember a rule for a program (written to the user's config). */
  saveRule(program: string, action: LeftoverAction): void
  emit(ev: AgentEvent, agentId?: string): void
  /** Root pids of the other agents still running (their processes are never someone's leftovers). */
  livePids(exceptAgentId: string): number[]
  /** A Job Object for a new agent (undefined: none here). */
  createJob?(): JobLike | undefined
  /** Wait this long after the tree kill before looking (default 1.5 s). */
  settleMs?: number
  /** While the agent's own CLI is still exiting, look again for up to this long (default 10 s). */
  rootWaitMs?: number
  now?: () => number
}

interface Tracked {
  job?: JobLike
  since: number
  /** It had OS processes at some point (agents without any can't leave programs behind). */
  hadPids: boolean
  /** Its CLI pids since the last stop (their tree is being ended: not leftovers while that runs). */
  roots: Set<number>
}

interface Held extends Leftover {
  agentId: string
  agent: string
}

interface Batch {
  batchId: string
  agentId: string
  agent: string
  procs: Held[]
}

export interface CollectInfo {
  name: string
  /** Its own worktree (never the project root: the user works there too). */
  worktree?: string
  /** It is gone for good (not asleep): its job is let go. */
  final: boolean
  /** Baton is exiting: nobody can answer, undecided programs are left running. */
  exiting?: boolean
}

/** Program names as rules know them: `Blender` / `blender.exe` → `blender`. */
export function programKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\.exe$/, "")
}

export class LeftoverManager {
  private readonly tracked = new Map<string, Tracked>()
  private readonly pending = new Map<string, Batch>()
  private readonly kept = new Map<number, Held>()
  private readonly now: () => number

  constructor(private readonly deps: LeftoverDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Note an agent's current OS pids (its CLI): on Windows they go into the agent's job. */
  track(agentId: string, pids: number[]): void {
    let t = this.tracked.get(agentId)
    if (!t) {
      t = { since: this.now(), hadPids: false, roots: new Set() }
      this.tracked.set(agentId, t)
    }
    if (!pids.length) return
    t.hadPids = true
    for (const p of pids) t.roots.add(p)
    t.job ??= this.deps.createJob?.()
    for (const p of pids) t.job?.assign(p)
  }

  /** Pending batches and kept programs: already handled, never listed again. */
  private handled(): Set<number> {
    const s = new Set<number>(this.kept.keys())
    for (const b of this.pending.values()) for (const p of b.procs) s.add(p.pid)
    return s
  }

  /**
   * After `agentId` stopped and its tree was ended: what it left running, handled by rule /
   * config, the rest put to the user as one inbox item. Returns what was found.
   */
  async collect(agentId: string, info: CollectInfo): Promise<Leftover[]> {
    const t = this.tracked.get(agentId)
    if (!t?.hadPids) {
      if (info.final) this.forget(agentId)
      return []
    }
    const settle = this.deps.settleMs ?? 1500
    await Bun.sleep(settle)
    let found: Leftover[] = []
    // command lines and cwds only matter for matching a worktree (the costly part of a listing);
    // agents stopping together share a listing taken after the settle
    const read = (wait: number) => this.deps.readDetails({ paths: !!info.worktree, maxAgeMs: Math.min(wait, 500) })
    try {
      let rows = await read(settle)
      // the tree kill may still be running (taskkill is asynchronous): give the CLI time to go
      // first, looking again less and less often
      const waitUntil = Date.now() + (this.deps.rootWaitMs ?? 10_000)
      let wait = Math.max(settle, 250)
      while (rows.some((r) => t.roots.has(r.pid)) && Date.now() < waitUntil) {
        await Bun.sleep(Math.min(wait, Math.max(0, waitUntil - Date.now())))
        rows = await read(wait)
        wait *= 2
      }
      t.roots.clear()
      const exclude = this.handled()
      for (const p of ancestry(rows)) exclude.add(p)
      const others = buildTrees(rows, new Map([["live", this.deps.livePids(agentId)]])).get("live")
      for (const p of others?.procs ?? []) exclude.add(p.pid)
      for (const [id, o] of this.tracked) if (id !== agentId) for (const p of o.job?.pids() ?? []) exclude.add(p)
      const input = { rows, agentId, jobPids: t.job?.pids() ?? [], worktree: info.worktree, since: t.since, exclude }
      found = findLeftovers(input)
      if (found.length) {
        const ports = await this.deps.readPorts().catch(() => new Map<number, number[]>())
        found = findLeftovers({ ...input, ports })
      }
    } catch {
      found = []
    }
    if (info.final) this.forget(agentId)
    if (!found.length) return []
    const held: Held[] = found.map((p) => ({ ...p, agentId, agent: info.name }))
    const rules = this.deps.rules()
    const mode = this.deps.mode()
    const byRule: Record<LeftoverAction, Held[]> = { end: [], keep: [] }
    const byConfig: Record<LeftoverAction, Held[]> = { end: [], keep: [] }
    const ask: Held[] = []
    for (const p of held) {
      const rule = rules[programKey(p.name)]
      if (rule === "end" || rule === "keep") byRule[rule].push(p)
      else if (mode === "end" || mode === "keep") byConfig[mode].push(p)
      else ask.push(p)
    }
    for (const p of [...byRule.keep, ...byConfig.keep]) this.kept.set(p.pid, p)
    const autoEnded = await Promise.all([...byRule.end, ...byConfig.end].map((p) => this.deps.end(p.pid).catch(() => false)))
    const parts: string[] = []
    const names = (l: Held[]) => l.map((p) => p.name).join(", ")
    if (byRule.end.length) parts.push(`ended ${names(byRule.end)} (rule)`)
    if (byRule.keep.length) parts.push(`kept ${names(byRule.keep)} (rule)`)
    if (byConfig.end.length) parts.push(`ended ${names(byConfig.end)} (resources.leftovers = "end")`)
    if (byConfig.keep.length) parts.push(`kept ${names(byConfig.keep)} (resources.leftovers = "keep")`)
    if (autoEnded.some((ok) => !ok)) parts.push("some could not be ended")
    if (ask.length && info.exiting) {
      for (const p of ask) this.kept.set(p.pid, p)
      parts.push(`left ${names(ask)} running (Baton exited before anyone decided)`)
    }
    if (parts.length) this.deps.emit({ type: "orch.note", data: { level: "info", text: `${info.name} left programs running: ${parts.join("; ")}` } }, agentId)
    if (ask.length && !info.exiting) {
      const batchId = newId("lo")
      this.pending.set(batchId, { batchId, agentId, agent: info.name, procs: ask })
      this.deps.emit(
        {
          type: "leftovers.found",
          data: {
            batchId,
            agent: info.name,
            procs: ask.map((p) => ({
              pid: p.pid,
              name: p.name,
              rss: p.rss,
              ...(p.started !== undefined ? { started: p.started } : {}),
              ...(p.ports?.length ? { ports: p.ports } : {}),
            })),
          },
        },
        agentId,
      )
    }
    return found
  }

  /** Let go of an agent's job (its programs keep running). */
  forget(agentId: string): void {
    this.tracked.get(agentId)?.job?.close()
    this.tracked.delete(agentId)
  }

  /** Is `p` still the process it was (same pid, name and start time — not a reused pid)? */
  private same(p: Held, rows: ProcDetail[]): boolean {
    const r = rows.find((x) => x.pid === p.pid)
    if (!r || programKey(r.name) !== programKey(p.name)) return false
    return p.started === undefined || r.started === undefined || Math.abs(r.started - p.started) < 2000
  }

  /** The user decided a batch: `end` the listed pids, keep the rest; `remember` turns choices into rules. */
  async resolve(batchId: string, end: number[], remember: string[] = []): Promise<{ ended: number[]; kept: number[]; failed: number[] }> {
    const b = this.pending.get(batchId)
    if (!b) throw new Error(`no programs waiting for a decision under ${batchId} (already decided?)`)
    this.pending.delete(batchId)
    const want = new Set(end)
    const toEnd = b.procs.filter((p) => want.has(p.pid))
    const toKeep = b.procs.filter((p) => !want.has(p.pid))
    const ended: number[] = []
    const failed: number[] = []
    if (toEnd.length) {
      const rows = await this.deps.readDetails({ paths: false, maxAgeMs: 1000 }).catch(() => [] as ProcDetail[])
      for (const p of toEnd) {
        // the table couldn't be read: can't tell it is still the same program, so leave it
        if (!rows.length) {
          failed.push(p.pid)
          continue
        }
        // gone already (or the pid is someone else's now): nothing to end
        if (!this.same(p, rows)) {
          ended.push(p.pid)
          continue
        }
        if (await this.deps.end(p.pid).catch(() => false)) ended.push(p.pid)
        else failed.push(p.pid)
      }
    }
    for (const p of toKeep) this.kept.set(p.pid, p)
    for (const p of b.procs.filter((x) => failed.includes(x.pid))) this.kept.set(p.pid, p)
    for (const name of new Set(remember.map(programKey))) {
      const mine = b.procs.filter((p) => programKey(p.name) === name)
      if (!mine.length) continue
      this.deps.saveRule(name, mine.some((p) => want.has(p.pid)) ? "end" : "keep")
    }
    const kept = toKeep.map((p) => p.pid)
    this.deps.emit({ type: "leftovers.resolved", data: { batchId, ended, kept: [...kept, ...failed], by: "user" } }, b.agentId)
    return { ended, kept, failed }
  }

  /** End a kept program (memory view). */
  async endKept(pid: number): Promise<{ ok: boolean; name?: string }> {
    const p = this.kept.get(pid)
    if (!p) throw new Error(`process ${pid} is not one an agent left running`)
    const rows = await this.deps.readDetails({ paths: false, maxAgeMs: 1000 }).catch(() => [] as ProcDetail[])
    if (!rows.length) return { ok: false, name: p.name }
    if (!this.same(p, rows)) {
      this.kept.delete(pid)
      return { ok: true, name: p.name }
    }
    const ok = await this.deps.end(pid).catch(() => false)
    if (ok) this.kept.delete(pid)
    return { ok, name: p.name }
  }

  /**
   * After a process-table sample: drop kept programs that exited, resolve batches whose programs
   * all exited on their own. `rows` empty = the table couldn't be read (nothing is dropped).
   */
  prune(rows: ProcRow[]): void {
    if (!rows.length) return
    const alive = new Map(rows.map((r) => [r.pid, r]))
    const live = (p: Held) => {
      const r = alive.get(p.pid)
      return !!r && programKey(r.name) === programKey(p.name)
    }
    for (const [pid, p] of this.kept) if (!live(p)) this.kept.delete(pid)
    for (const [id, b] of this.pending)
      if (!b.procs.some(live)) {
        this.pending.delete(id)
        this.deps.emit({ type: "leftovers.resolved", data: { batchId: id, ended: [], kept: [], by: "gone" } }, b.agentId)
      }
  }

  /** For the memory view: kept programs, then the ones still waiting in the inbox (live per `rows`). */
  list(rows: ProcRow[]): LeftoverInfo[] {
    const alive = new Map(rows.map((r) => [r.pid, r]))
    const view = (p: Held, pending: boolean): LeftoverInfo => ({
      pid: p.pid,
      name: p.name,
      rss: alive.get(p.pid)?.rss ?? p.rss,
      agentId: p.agentId,
      agent: p.agent,
      ...(p.started !== undefined ? { started: p.started } : {}),
      ...(p.ports?.length ? { ports: p.ports } : {}),
      ...(pending ? { pending: true } : {}),
    })
    const out = [...this.kept.values()].map((p) => view(p, false))
    for (const b of this.pending.values()) for (const p of b.procs) out.push(view(p, true))
    return rows.length ? out.filter((p) => alive.has(p.pid)) : out
  }

  /** Waiting batches (tests). */
  pendingBatches(): string[] {
    return [...this.pending.keys()]
  }

  /** Let go of every job (Baton exiting): nothing in them is ended. */
  close(): void {
    for (const id of [...this.tracked.keys()]) this.forget(id)
  }
}
