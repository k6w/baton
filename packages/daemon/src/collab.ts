import { addNote } from "@batonsh/kernel"
/**
 * Collaboration layer on top of the runtime: per-agent workspaces (git worktrees), predicted
 * conflicts, the merge queue, file leases, cross-vendor reviews and the task plan.
 */
import type { BatonEvent, TaskState } from "@batonsh/protocol"
import { deferred, newId } from "@batonsh/protocol"
import type { Hunk } from "./git.ts"
import { MergeCleanup } from "./merge-cleanup.ts"
import { staticRulesActive, staticViolations } from "./rules.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"
import { matchGlob, outsideScope } from "./scope.ts"
import { holdStop } from "./stop-guard.ts"
import { type MergeOutcome, mergeMessage, type Overlap, type Removal, type Workspace, WorkspaceManager } from "./workspace.ts"

/** Conflict prevention: `agentId` yields to `to` until its overlapping change is merged (or stops overlapping). */
interface Pause {
  agentId: string
  to: string
  files: string[]
  lines: string
  since: number
}

interface Lease {
  leaseId: string
  agentId: string
  globs: string[]
  exclusive: boolean
  expiresAt: number
}

interface Review {
  reviewId: string
  author: string
  reviewer: string
  requester?: string
  /** Signature of the author's changes when the review was requested. */
  signature: string
  verdict?: "approve" | "changes_requested"
  notes?: string
  /** The reviewer stopped (failed, exited) without a verdict. */
  abandoned?: boolean
}

export interface PlanTask {
  id?: string
  title: string
  description?: string
  deps?: string[]
  files?: string[]
  acceptance?: string
  /** What the worker must not touch. */
  boundaries?: string[]
  /** Plain-language conditions that make it done. */
  done_when?: string[]
  /** "screenshots": the worker's result must show UI evidence. */
  evidence?: "screenshots" | "none"
}

const VENDOR_ORDER = ["codex", "claude", "opencode", "gemini", "cursor", "copilot", "goose", "qwen", "kiro", "droid"]

function vendorOf(adapter: string): string {
  return adapter.replace(/-(acp|cli|stream)$/, "")
}

/** While an agent works, its workspace is refreshed this long after its last change (trailing)… */
const REFRESH_BUSY_MS = 3000
/** …but at least this often. */
const REFRESH_MAX_WAIT_MS = 10_000
/** Waits between the tries to delete a worktree folder something still holds. */
const REMOVE_RETRY_MS = [500, 1500, 4000, 10_000, 30_000]

/** Identity of the reviewed content: the snapshot's git tree hash (exact bytes, not just +/- counts). */
function signature(ws: Workspace | undefined): string {
  return ws?.tree ?? `files:${(ws?.files ?? []).map((f) => `${f.path}:${f.added}:${f.removed}`).join("|")}`
}

export class Collaboration {
  readonly workspaces: WorkspaceManager
  /** Stops merged workers and their reviewers. */
  readonly cleanup: MergeCleanup
  private leases = new Map<string, Lease>()
  private reviews = new Map<string, Review>()
  private refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Agent pairs (sorted ids) the lead was already told conflict. */
  private conflictNotified = new Set<string>()
  /** Paused workers (conflict prevention), by the yielding agent. */
  private pauses = new Map<string, Pause>()
  /** agentId → path → when that path first showed up in its changes (who started editing later). */
  private firstEdit = new Map<string, Map<string, number>>()
  private taskOwners = new Map<string, string>() // agentId -> taskId
  private planWaiter: ReturnType<typeof deferred<{ approved: boolean; notes?: string }>> | undefined
  private planId: string | undefined

  constructor(private rt: Runtime) {
    this.workspaces = new WorkspaceManager(rt.projectRoot, rt.config.workspace, rt.runId)
    this.cleanup = new MergeCleanup(rt, this.workspaces, (id) => this.closeReviewsBy(id))
  }

  // ───────────────────────────── workspaces ─────────────────────────────

  /** Create the agent's workspace; returns the directory the agent should work in. */
  /**
   * Create the agent's workspace; returns the directory the agent should work in. A failing
   * worktree (or setup command) fails the spawn — silently letting the agent edit the project
   * directly would bypass review and merge.
   */
  async prepare(agent: AgentRuntime, isolation: "worktree" | "shared", seedFrom?: string): Promise<string> {
    const ws = await this.workspaces.create(agent.info.agentId, agent.info.name, isolation, seedFrom)
    this.rt.emit({ type: "workspace.created", data: { path: ws.path, branch: ws.branch, base: ws.base, mode: ws.mode, ports: ws.ports } }, agent.info.agentId)
    return ws.path
  }

  /** Re-attach a worktree left behind by an earlier run (resume). */
  adopt(agent: AgentRuntime, ws: { path: string; branch?: string; base?: string }): string {
    const w = this.workspaces.adopt(agent.info.agentId, agent.info.name, ws.path, ws.branch, ws.base)
    this.rt.emit({ type: "workspace.created", data: { path: w.path, branch: w.branch, base: w.base, mode: "worktree" } }, agent.info.agentId)
    this.scheduleRefresh(agent.info.agentId, 200)
    return w.path
  }

  onEvent(agent: AgentRuntime, e: BatonEvent): void {
    const id = agent.info.agentId
    switch (e.type) {
      case "tool.update": {
        const touched = (e.data.content ?? []).filter((c) => c.type === "diff").map((c) => (c.type === "diff" ? c.path : ""))
        if (touched.length) this.checkLeases(agent, touched)
        // while the agent works: trailing, and only when its worktree actually changed (see scheduleRefresh)
        if (touched.length || e.data.status === "completed") this.scheduleRefresh(id, REFRESH_BUSY_MS, true)
        break
      }
      case "turn.started":
        this.scopeSent.delete(id)
        break
      case "turn.completed":
      case "turn.interrupted":
        this.scheduleRefresh(id, 300)
        break
    }
  }

  /** A review loop ended: any review still open by this reviewer is over (the loop reported it). */
  closeReviewsBy(reviewerId: string) {
    for (const r of this.reviews.values()) if (r.reviewer === reviewerId && !r.verdict) r.abandoned = true
  }

  /** Result of a dispatched task → task state. */
  onResult(agent: AgentRuntime, outcome: "ok" | "failed" | "interrupted") {
    // a reviewer that stops without a verdict reviewed nothing: say so plainly (leads tend to assume approval)
    const open = [...this.reviews.values()].find((r) => r.reviewer === agent.info.agentId && !r.verdict && !r.abandoned)
    if (open && (outcome !== "ok" || agent.closing) && !this.rt.reviewLoops.isOpenReviewer(agent.info.agentId)) {
      open.abandoned = true
      const author = this.rt.agents.get(open.author)?.info.name ?? "the agent"
      this.notifyLead(
        `Review of ${author} by ${agent.info.name} did NOT happen: its turn ${outcome === "ok" ? "ended" : outcome} before submit_review — there is no verdict. Request another review (request_review with a different reviewer) before merging.`,
        "result",
      )
    }
    const taskId = this.taskOwners.get(agent.info.agentId)
    if (!taskId) return
    const task = this.rt.state.tasks.get(taskId)
    if (task?.state !== "working") return
    const state: TaskState = outcome === "ok" ? "completed" : outcome === "failed" ? "failed" : "input_required"
    this.rt.emit({ type: "task.state", data: { taskId, state, owner: agent.info.agentId } })
    this.taskOwners.delete(agent.info.agentId)
  }

  /** When the first refresh still waiting was asked for, per agent (a busy agent still gets one every REFRESH_MAX_WAIT_MS). */
  private refreshAsked = new Map<string, number>()
  /** A refresh still waiting is a full one (not `ifChanged`). */
  private refreshFull = new Set<string>()

  /**
   * Refresh the agent's workspace after `delay`; a later call restarts the wait (trailing), but a
   * busy agent is never left unrefreshed longer than REFRESH_MAX_WAIT_MS. `ifChanged`: the git
   * snapshot is skipped when nothing in the worktree changed since the last one (the tool calls
   * that only read). A full refresh asked for meanwhile (turn end, resume) wins.
   */
  private scheduleRefresh(agentId: string, delay = 1200, ifChanged = false) {
    const ws = this.workspaces.byAgent.get(agentId)
    if (ws?.mode !== "worktree") return
    const prev = this.refreshTimers.get(agentId)
    if (prev) clearTimeout(prev)
    const now = Date.now()
    const asked = this.refreshAsked.get(agentId) ?? now
    this.refreshAsked.set(agentId, asked)
    if (!ifChanged) this.refreshFull.add(agentId)
    const t = setTimeout(
      () => {
        this.refreshTimers.delete(agentId)
        this.refreshAsked.delete(agentId)
        const full = this.refreshFull.delete(agentId)
        void this.refresh(agentId, undefined, { ifChanged: !full })
      },
      Math.max(0, Math.min(delay, asked + REFRESH_MAX_WAIT_MS - now)),
    )
    t.unref?.()
    this.refreshTimers.set(agentId, t)
  }

  /** `before`: the workspace's signature from before a change made outside this refresh (e.g. a hunk revert that refreshed it already). */
  async refresh(agentId: string, before = signature(this.workspaces.byAgent.get(agentId)), opts: { ifChanged?: boolean } = {}): Promise<Workspace | undefined> {
    let ws: Workspace | undefined
    try {
      ws = await this.workspaces.refresh(agentId, opts)
    } catch (e) {
      this.rt.emit({ type: "log", data: { level: "debug", message: `workspace refresh: ${e instanceof Error ? e.message : e}` } }, agentId)
      return undefined
    }
    if (!ws) return undefined
    this.noteFirstEdits(agentId, ws)
    if (signature(ws) !== before) {
      const added = ws.files.reduce((n, f) => n + f.added, 0)
      const removed = ws.files.reduce((n, f) => n + f.removed, 0)
      this.rt.emit({ type: "workspace.changed", data: { files: ws.files, added, removed } }, agentId)
      await this.checkScope(agentId, ws)
      if (this.rt.config.workspace.conflict_check) await this.checkConflicts(agentId)
    }
    this.flushScope(agentId)
    return ws
  }

  /** Out-of-scope files found but not announced yet, per agent (announced at the turn's end, in one message). */
  private scopePending = new Map<string, { files: Set<string>; scope: string }>()
  /** Out-of-scope files already announced, per agent: never announced again. */
  private scopeReported = new Map<string, Set<string>>()
  /** Agents already announced to during their current turn. */
  private scopeSent = new Set<string>()
  private scopeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** A worker still busy this long after the first stray file is told about it anyway (once per turn). */
  scopeDebounceMs = 60_000

  /**
   * Changed files outside the agent's task scope. Not flagged: tests/benches/snapshots of claimed
   * code, new files in a package or folder it has a claim in, lockfiles and generated files, files
   * the task brief names (see scope.ts). What is left is collected and announced once per turn.
   */
  private async checkScope(agentId: string, ws: Workspace) {
    const taskId = this.taskOwners.get(agentId) ?? [...this.rt.state.tasks.values()].find((t) => t.owner === agentId)?.taskId
    if (!taskId) return
    const created = this.rt.store
      .query({ runId: this.rt.runId, types: ["task.created"] })
      .findLast((e) => e.type === "task.created" && e.data.taskId === taskId)
    const task = created?.type === "task.created" ? created.data : undefined
    const globs = task?.files
    if (!task || !globs?.length) return
    this.expire()
    const claims = [...globs, ...[...this.leases.values()].filter((l) => l.agentId === agentId).flatMap((l) => l.globs)]
    const known = new Set([...(this.scopeReported.get(agentId) ?? []), ...(this.scopePending.get(agentId)?.files ?? [])])
    const probe = ws.files.map((f) => f.path)
    const added = probe.some((p) => !known.has(p) && !claims.some((g) => matchGlob(g, p))) ? await this.workspaces.addedFiles(agentId) : new Set<string>()
    const outside = outsideScope({
      files: ws.files.map((f) => ({ path: f.path, isNew: added.has(f.path) })),
      claims,
      brief: [task.title, task.description, task.acceptance].filter(Boolean).join("\n"),
      packageRoot: (dir) => this.workspaces.packageRootOf(agentId, dir),
    }).filter((p) => !known.has(p))
    if (!outside.length) return
    const pending = this.scopePending.get(agentId) ?? { files: new Set<string>(), scope: scopeSummary(globs) }
    for (const p of outside) pending.files.add(p)
    this.scopePending.set(agentId, pending)
    // a worker that is still going is told at its turn's end — or after a pause, once per turn
    if (this.rt.agents.get(agentId)?.busy && !this.scopeSent.has(agentId) && !this.scopeTimers.has(agentId)) {
      const t = setTimeout(() => {
        this.scopeTimers.delete(agentId)
        this.flushScope(agentId, true)
      }, this.scopeDebounceMs)
      t.unref?.()
      this.scopeTimers.set(agentId, t)
    }
  }

  /** Announce what has been collected (one message to the lead, one attention flag) when the agent is between turns. */
  private flushScope(agentId: string, force = false) {
    const pending = this.scopePending.get(agentId)
    if (!pending?.files.size) return
    const busy = !!this.rt.agents.get(agentId)?.busy
    if (!force && busy) return
    if (busy && this.scopeSent.has(agentId)) return
    const timer = this.scopeTimers.get(agentId)
    if (timer) clearTimeout(timer)
    this.scopeTimers.delete(agentId)
    this.scopePending.delete(agentId)
    const reported = this.scopeReported.get(agentId) ?? new Set<string>()
    for (const p of pending.files) reported.add(p)
    this.scopeReported.set(agentId, reported)
    if (busy) this.scopeSent.add(agentId)
    const name = this.rt.agents.get(agentId)?.info.name ?? "agent"
    const files = listShort([...pending.files])
    this.rt.emit({ type: "agent.attention", data: { reason: "scope", detail: `${files} — outside ${pending.scope}` } }, agentId)
    this.notifyLead(`${name} changed files outside its task scope (${pending.scope}): ${files}. Check whether that's intended before merging.`)
  }

  /**
   * Predicted conflicts of this agent with the others. The lead hears about a pair once; again only
   * after the pair was clear in between. Not reported: pairs with a side that is stopped, changes
   * that don't share a line (git calls neighbouring edits a conflict, but nothing is lost: the
   * state shows it, the lead isn't alarmed), and identical changes (git merges those cleanly).
   */
  private async checkConflicts(agentId: string) {
    const found = await this.workspaces.conflictsFor(agentId).catch(() => undefined)
    const mode = this.rt.config.workspace.conflict_prevention
    const me = this.alive(agentId)
    // pairs still on the same lines, or not known (a failed check never counts as "resolved")
    const still = new Set<string>()
    for (const c of found ?? []) {
      const key = [agentId, c.with].sort().join("|")
      const other = this.alive(c.with)
      const ov = await this.workspaces.overlap(agentId, c.with, c.files).catch(() => undefined)
      const sharesLines = !!ov && ov.files.length > 0
      const same = sharesLines && ov.lines >= this.rt.config.workspace.conflict_min_lines
      if (same || (mode !== "off" && !ov)) still.add(c.with)
      if (!me || !other) continue
      if (this.conflictNotified.has(key)) continue
      this.conflictNotified.add(key)
      this.rt.emit({ type: "workspace.conflict", data: { with: c.with, files: c.files, kind: "merge" } }, agentId)
      this.rt.emit({ type: "workspace.conflict", data: { with: agentId, files: c.files, kind: "merge" } }, c.with)
      if (ov && !sharesLines) continue
      if (same && ov && mode !== "off" && this.preventConflict(agentId, c.with, ov, mode)) continue
      const a = this.rt.agents.get(agentId)?.info.name
      const b = this.rt.agents.get(c.with)?.info.name
      this.notifyLead(
        `Conflict ahead: ${a} and ${b} both changed ${c.files.join(", ")} in incompatible ways. Merge one, then \`sync\` the other (or reassign the files).`,
      )
    }
    // a pair that no longer conflicts is resolved: a later conflict is news again
    if (found) {
      const now = new Set(found.map((c) => [agentId, c.with].sort().join("|")))
      for (const key of [...this.conflictNotified]) if (key.split("|").includes(agentId) && !now.has(key)) this.conflictNotified.delete(key)
    }
    // a pause whose pair no longer overlaps (one side reworked its change): resume it
    if (found)
      for (const p of [...this.pauses.values()]) {
        const other = p.agentId === agentId ? p.to : p.to === agentId ? p.agentId : undefined
        if (other && !still.has(other)) await this.resumePaused(p, "no-overlap")
      }
  }

  // ───────────────────────────── conflict prevention ─────────────────────────────

  private noteFirstEdits(agentId: string, ws: Workspace) {
    const seen = this.firstEdit.get(agentId) ?? new Map<string, number>()
    const now = Date.now()
    const paths = new Set(ws.files.map((f) => f.path))
    for (const p of paths) if (!seen.has(p)) seen.set(p, now)
    for (const p of [...seen.keys()]) if (!paths.has(p)) seen.delete(p)
    this.firstEdit.set(agentId, seen)
  }

  private alive(id: string): AgentRuntime | undefined {
    const a = this.rt.agents.get(id)
    return a && !a.closing && this.rt.state.agents.get(id)?.status !== "exited" ? a : undefined
  }

  /**
   * Which of two agents yields on an overlap: never the lead; then `conflict_priority` (role or
   * name, highest first); then the one whose file claim doesn't cover the files; then the one that
   * started editing them later (a tie: the one started later).
   */
  pickYielder(a: string, b: string, files: string[]): { yielder: string; why: string } {
    const lead = this.rt.orchestrator()?.info.agentId
    if (a === lead) return { yielder: b, why: "the other side is the lead" }
    if (b === lead) return { yielder: a, why: "the other side is the lead" }
    const prio = this.rt.config.workspace.conflict_priority
    if (prio.length) {
      const rank = (id: string) => {
        const info = this.rt.agents.get(id)?.info
        const i = prio.findIndex((p) => p === info?.role || p === info?.name)
        return i < 0 ? prio.length : i
      }
      if (rank(a) !== rank(b)) return { yielder: rank(a) > rank(b) ? a : b, why: "it has the lower conflict_priority" }
    }
    this.expire()
    const covers = (id: string) => files.every((f) => [...this.leases.values()].some((l) => l.agentId === id && l.globs.some((g) => matchGlob(g, f))))
    const ca = covers(a)
    const cb = covers(b)
    if (ca !== cb) return { yielder: ca ? b : a, why: "its file claim doesn't cover that code" }
    const first = (id: string) => Math.min(...files.map((f) => this.firstEdit.get(id)?.get(f) ?? Number.POSITIVE_INFINITY))
    const fa = first(a)
    const fb = first(b)
    if (fa !== fb) return { yielder: fa > fb ? a : b, why: "it started editing there later" }
    const sa = this.rt.state.agents.get(a)?.startedAt ?? 0
    const sb = this.rt.state.agents.get(b)?.startedAt ?? 0
    return { yielder: sa >= sb ? a : b, why: "it started later" }
  }

  /**
   * Two agents changed the same lines. "pause": the one that yields is told to stop and wait (and
   * marked waiting); the lead gets both hunks and the options. "warn": only the lead is told.
   * True when the lead was told (the caller skips its plain conflict notice).
   */
  private preventConflict(agentId: string, otherId: string, ov: Overlap, mode: "pause" | "warn"): boolean {
    const a = this.alive(agentId)
    const b = this.alive(otherId)
    // only between workers still at it: a finished pair is the merge queue's business
    if (!a || !b || (!a.busy && !b.busy)) return false
    const { yielder, why } = this.pickYielder(
      agentId,
      otherId,
      ov.files.map((f) => f.path),
    )
    const winner = yielder === agentId ? otherId : agentId
    const y = (yielder === agentId ? a : b) as AgentRuntime
    const w = (yielder === agentId ? b : a) as AgentRuntime
    const yside = yielder === agentId ? "mine" : "theirs"
    // the winner already waits on the yielder (each edited the other's lines): don't deadlock them
    const cycle = this.pauses.get(winner)?.to === yielder
    const pausing = mode === "pause" && !cycle && !this.pauses.has(yielder)
    const where = ov.files.map((f) => `${f.path} ${f.ranges.map(([s, e]) => (s === e ? `line ${s}` : `lines ${s}-${e}`)).join(", ")}`).join("; ")
    const head = pausing
      ? `Conflict ahead: ${y.info.name} and ${w.info.name} are changing the same lines (${where}). I paused ${y.info.name} (${why}); it waits for ${w.info.name}.`
      : `Conflict ahead: ${y.info.name} and ${w.info.name} are changing the same lines (${where}).${mode === "warn" ? " Nobody was paused (conflict_prevention = warn)." : ""}`
    const options = pausing
      ? `Options: let ${w.info.name} finish and merge it (I then sync ${y.info.name} and resume it); reassign the code to one of them; or merge both in either order and \`sync\` the second.`
      : `Options: let ${w.info.name} finish, merge it, then \`sync\` ${y.info.name}; reassign the code to one of them; or merge both in either order and \`sync\` the second.`
    this.rt.emit({ type: "orch.note", data: { level: "warn", text: `${head} ${options}` } }, yielder)
    this.notifyLead(`${head}\n\n${overlapReport(ov, yside, y.info.name, w.info.name)}\n\n${options}`)
    if (!pausing) return true
    const files = ov.files.map((f) => f.path)
    this.pauses.set(yielder, { agentId: yielder, to: winner, files, lines: where, since: Date.now() })
    this.rt.emit({ type: "workspace.yield", data: { with: winner, state: "waiting", files, lines: where, detail: why } }, yielder)
    const summary = summarize(ov, yside === "mine" ? "theirs" : "mine", w.info.label)
    try {
      this.rt.send({
        from: "baton",
        to: yielder,
        kind: "system",
        delivery: "steer",
        body: `Stop editing ${where}: ${w.info.name} is changing the same code (${summary}). Finish your current step, don't touch those lines, and wait — I'll tell you when it's merged.`,
      })
    } catch {}
    // can't take a steer mid-turn: the message waits for the turn's end, unless asked to cut it short
    if (y.busy && !y.caps.steer && this.rt.config.workspace.conflict_interrupt) void this.rt.interrupt(yielder).catch(() => {})
    return true
  }

  /** The agent this one is paused for (conflict prevention), if any. */
  pausedOn(agentId: string): string | undefined {
    return this.pauses.get(agentId)?.to
  }

  /**
   * The winner's work landed (or stopped overlapping, or the winner is gone): sync the paused
   * worker's worktree when something was merged, then resume it with what changed.
   */
  private async resumePaused(p: Pause, why: "merged" | "no-overlap" | "gone") {
    if (this.pauses.get(p.agentId) !== p) return
    this.pauses.delete(p.agentId)
    if (!this.alive(p.agentId)) return
    const other = this.rt.agents.get(p.to)?.info.name ?? this.rt.state.agents.get(p.to)?.name ?? "the other agent"
    let body: string
    let detail: string
    if (why === "merged") {
      let r: { clean: boolean; conflicts: string[] } | undefined
      let err: string | undefined
      try {
        r = await this.workspaces.sync(p.agentId)
      } catch (e) {
        err = e instanceof Error ? e.message : String(e)
      }
      this.scheduleRefresh(p.agentId, 0)
      detail = err ? `${other}'s change is merged (sync failed: ${err})` : `${other}'s change is merged and synced in`
      body = !r
        ? `${other}'s change to ${p.files.join(", ")} is merged, but syncing your worktree failed (${err}). Ask the lead to \`sync\` you before you touch ${p.lines} again.`
        : r.clean
          ? `${other}'s change to ${p.files.join(", ")} is merged and now in your worktree (${p.lines} may read differently). Re-read those lines, then continue your task.`
          : `${other}'s change to ${p.files.join(", ")} is merged into your worktree with conflict markers in: ${r.conflicts.join(", ")}. Resolve them keeping both intents, then continue your task.`
    } else {
      detail = why === "gone" ? `${other} stopped` : `${other}'s change no longer overlaps`
      body = `${detail}: you can edit ${p.lines} again. Re-read those lines first, then continue your task.`
    }
    this.rt.emit({ type: "workspace.yield", data: { with: p.to, state: "resumed", files: p.files, lines: p.lines, detail } }, p.agentId)
    try {
      this.rt.send({ from: "baton", to: p.agentId, kind: "system", delivery: "queue", body })
    } catch {}
    this.notifyLead(`Resumed ${this.rt.agents.get(p.agentId)?.info.name ?? "the paused worker"}: ${detail}.`)
  }

  private notifyLead(body: string, kind: "system" | "result" = "system") {
    const lead = this.rt.orchestrator()
    if (!lead) return
    try {
      this.rt.send({ from: "baton", to: lead.info.agentId, body, kind, delivery: "queue" })
    } catch {}
  }

  async diff(agentId: string, paths: string[] = []): Promise<string> {
    return this.workspaces.patch(agentId, paths)
  }

  /** The user rejected one hunk: revert it in the worker's worktree and tell the worker not to redo it. */
  async revertHunk(agentId: string, file: string, hunkIndex: number, expect?: string[]): Promise<{ file: string; removed: number; added: number }> {
    const agent = this.rt.agents.get(agentId)
    if (!agent) throw new Error("no such agent")
    // the revert refreshes the workspace itself: compare against the stats from before it, or no change is announced
    const before = signature(this.workspaces.byAgent.get(agentId))
    const r = await this.workspaces.revertHunk(agentId, file, hunkIndex, expect)
    this.rt.emit({ type: "workspace.reverted", data: { file, lines: (expect ?? []).filter((l) => l[0] === "+" || l[0] === "-").slice(0, 40) } }, agentId)
    await this.refresh(agentId, before)
    const sample = (expect ?? [])
      .filter((l) => l[0] === "+" || l[0] === "-")
      .slice(0, 6)
      .join("\n")
    try {
      this.rt.send({
        from: "baton",
        to: agentId,
        body: `The user rejected one of your changes in ${file} and reverted it in your worktree. Don't reintroduce it.${sample ? `\n${sample}` : ""}`,
        kind: "system",
        delivery: "queue",
      })
    } catch {}
    return r
  }

  /** What the worktree breaks of the house rules' commit / path / size rules (empty: nothing). */
  private async ruleViolations(ws: Workspace, agentName: string, label?: string): Promise<string[]> {
    const rules = this.rt.houseRules()
    if (!staticRulesActive(rules) || ws.mode !== "worktree" || !ws.files.length) return []
    return staticViolations(rules as NonNullable<typeof rules>, ws, mergeMessage(agentName, label))
  }

  /**
   * `requester`: the agent asking (the lead's merge tool); none = the user. A worktree that breaks
   * the house rules is refused; `force` (or a merge the user started) asks the user in the inbox,
   * and only their yes lands it — for exactly the state they were shown.
   */
  async merge(agentId: string, requester?: string, opts: { force?: boolean } = {}): Promise<MergeOutcome> {
    const agent = this.rt.agents.get(agentId)
    if (!agent) throw new Error("no such agent")
    const fail = (detail: string, files: MergeOutcome["files"] = []): MergeOutcome => {
      this.rt.emit({ type: "workspace.merge", data: { status: "failed", files: files.map((f) => f.path), detail } }, agentId)
      return { status: "failed", files, detail }
    }
    // house rules: checked (and, when asked to, approved by the user) before the merge queues, so a
    // question waiting in the inbox never holds up everyone else's merges
    let userOk: string | undefined
    const pre = await this.workspaces.refresh(agentId, { exact: true })
    const pending = pre ? await this.ruleViolations(pre, agent.info.name, agent.info.label) : []
    if (pending.length) {
      const what = `house rules: ${pending.join("; ")}`
      if (requester && !opts.force)
        return fail(`${what} — have ${agent.info.name} fix it in its worktree (or merge with force: true, which asks the user to approve)`, pre?.files)
      const yes = await this.rt.askUser(agentId, `merge ${agent.info.name} although it breaks the house rules?`, pending.join("\n"))
      if (!yes) return fail(`${what} — the user didn't approve merging it anyway`, pre?.files)
      userOk = `${signature(pre)}\0${pending.join("\n")}`
    }
    this.rt.emit({ type: "workspace.merge", data: { status: "queued" } }, agentId)
    // the review gate runs inside the merge queue against the exact tree being merged, so edits
    // made after the approval (or while queued) can't slip through
    const gate = async (ws: Workspace): Promise<string | undefined> => {
      // the user is editing that worktree in the take-over CLI
      if (agent.held)
        return `${agent.info.name} is taken over by ${agent.held.by ?? "the user"}: hand it back first (ctrl+] in its window, or /handback ${agent.info.name}), then merge`
      const v = await this.ruleViolations(ws, agent.info.name, agent.info.label)
      if (v.length && userOk !== `${signature(ws)}\0${v.join("\n")}`)
        return `house rules: ${v.join("; ")}${userOk ? " (the worktree changed since the user approved it — merge again)" : ""}`
      if (this.rt.config.workspace.review !== "required" || !ws.files.length) return undefined
      const sig = signature(ws)
      const approved = [...this.reviews.values()].some((r) => r.author === agentId && r.verdict === "approve" && r.signature === sig)
      return approved ? undefined : "workspace.review = required: get an approving review of the current changes first (request_review)"
    }
    const r = await this.workspaces.merge(agentId, {
      label: agent.info.label,
      onStage: () => this.rt.emit({ type: "workspace.merge", data: { status: "verifying" } }, agentId),
      gate,
    })
    const added = r.files.reduce((n, f) => n + f.added, 0)
    const removed = r.files.reduce((n, f) => n + f.removed, 0)
    const files = r.files.map((f) => f.path)
    if (r.status === "merged") {
      this.rt.emit(
        { type: "workspace.merge", data: { status: "merged", commit: r.commit, files, added, removed, ...(r.undo ? { undo: r.undo } : {}) } },
        agentId,
      )
      this.rt.emit({ type: "workspace.changed", data: { files: [], added: 0, removed: 0 } }, agentId)
      // whoever was paused for this work: sync and resume it
      for (const p of [...this.pauses.values()]) if (p.to === agentId) await this.resumePaused(p, "merged")
      // merged changes can resolve or create conflicts for everyone else
      for (const other of this.workspaces.byAgent.keys()) if (other !== agentId) this.scheduleRefresh(other, 200)
      await this.cleanup.landed(agent)
    } else if (r.status === "empty") {
      // nothing to wait for any more
      for (const p of [...this.pauses.values()]) if (p.to === agentId) await this.resumePaused(p, "no-overlap")
      this.rt.emit({ type: "workspace.merge", data: { status: "merged", files: [], added: 0, removed: 0, detail: "nothing to merge" } }, agentId)
    } else {
      this.rt.emit(
        { type: "workspace.merge", data: { status: r.status === "conflict" ? "conflict" : "failed", files: r.conflicts ?? files, detail: r.detail } },
        agentId,
      )
      if (requester !== this.rt.orchestrator()?.info.agentId) this.notifyLead(`Merge of ${agent.info.name} ${r.status}: ${r.detail ?? ""}`)
    }
    return r
  }

  async undoMerge(agentId?: string) {
    const r = await this.workspaces.undoMerge(agentId)
    if (r.ok && r.agentId) this.cleanup.undone(r.agentId)
    // the worker may be gone (stopped after its merge): the record still names it
    if (r.ok && r.agentId && this.rt.state.agents.has(r.agentId)) {
      this.rt.emit({ type: "workspace.merge", data: { status: "undone", files: r.files, ...(r.after ? { undo: { after: r.after } } : {}) } }, r.agentId)
      this.scheduleRefresh(r.agentId, 0)
    }
    return r
  }

  async sync(agentId: string): Promise<{ clean: boolean; conflicts: string[] }> {
    const r = await this.workspaces.sync(agentId)
    this.scheduleRefresh(agentId, 0)
    if (!r.clean) {
      const agent = this.rt.agents.get(agentId)
      if (agent) {
        try {
          this.rt.send({
            from: "baton",
            to: agentId,
            kind: "request",
            delivery: "queue",
            body: `The project changed under you; I merged it into your workspace. Resolve the conflict markers in: ${r.conflicts.join(", ")}. Keep both intents; then report.`,
          })
        } catch {}
      }
    }
    return r
  }

  async remove(agentId: string) {
    const timer = this.refreshTimers.get(agentId)
    if (timer) clearTimeout(timer)
    this.refreshTimers.delete(agentId)
    this.refreshAsked.delete(agentId)
    this.refreshFull.delete(agentId)
    for (const [id, l] of this.leases) if (l.agentId === agentId) this.releaseLease(id)
    this.pauses.delete(agentId)
    this.firstEdit.delete(agentId)
    this.scopePending.delete(agentId)
    this.scopeReported.delete(agentId)
    this.scopeSent.delete(agentId)
    const st = this.scopeTimers.get(agentId)
    if (st) clearTimeout(st)
    this.scopeTimers.delete(agentId)
    for (const k of [...this.conflictNotified]) if (k.split("|").includes(agentId)) this.conflictNotified.delete(k)
    for (const p of [...this.pauses.values()]) if (p.to === agentId) await this.resumePaused(p, "gone")
    // saving its work (a WIP commit) must not be cut off by the daemon's hard stop at shutdown
    const release = holdStop(this.rt, `saving ${this.rt.agents.get(agentId)?.info.name ?? agentId}'s work`)
    const r = await this.workspaces
      .remove(agentId)
      .catch((e): Removal => ({ kept: true, reason: String(e) }))
      .finally(release)
    if (r.retry) this.retryRemoval(agentId, r.retry)
    if (this.rt.state.workspaces.has(agentId)) this.rt.emit({ type: "workspace.removed", data: { kept: r.kept, reason: r.reason } }, agentId)
    // "cleanup = never" is the user's own setting: nothing to warn about
    if (r.kept && r.reason && this.rt.config.workspace.cleanup !== "never")
      this.rt.emit({ type: "orch.note", data: { level: "warn", text: r.reason } }, agentId)
  }

  /**
   * A program (often one the agent started, or its reviewer) still had a file in the folder open:
   * try again as it lets go. Still held after the last try: the next sweep finishes the job.
   */
  private retryRemoval(agentId: string, retry: NonNullable<Removal["retry"]>, attempt = 0) {
    const delay = REMOVE_RETRY_MS[attempt]
    if (delay === undefined) return
    setTimeout(async () => {
      const r = await retry().catch((e): Removal => ({ kept: true, reason: String(e) }))
      if (r.retry) return this.retryRemoval(agentId, r.retry, attempt + 1)
      try {
        if (this.rt.state.workspaces.has(agentId)) this.rt.emit({ type: "workspace.removed", data: { kept: r.kept, reason: r.reason } }, agentId)
      } catch {} // the daemon is shutting down
    }, delay).unref?.()
  }

  // ───────────────────────────── leases ─────────────────────────────

  claim(agentId: string, globs: string[], exclusive = true, ttlS = 1800): { ok: boolean; leaseId?: string; conflicts: { agent: string; globs: string[] }[] } {
    this.expire()
    const conflicts: { agent: string; globs: string[] }[] = []
    for (const l of this.leases.values()) {
      if (l.agentId === agentId || (!l.exclusive && !exclusive)) continue
      const overlap = globs.filter((g) => l.globs.some((h) => globsOverlap(g, h)))
      if (overlap.length) conflicts.push({ agent: this.rt.agents.get(l.agentId)?.info.name ?? l.agentId, globs: overlap })
    }
    if (conflicts.length && exclusive) return { ok: false, conflicts }
    const leaseId = newId("lease")
    const expiresAt = Date.now() + ttlS * 1000
    this.leases.set(leaseId, { leaseId, agentId, globs, exclusive, expiresAt })
    this.rt.emit({ type: "lease.claimed", data: { leaseId, globs, exclusive, expiresAt } }, agentId)
    return { ok: true, leaseId, conflicts }
  }

  release(agentId: string, globs?: string[]): number {
    let n = 0
    for (const [id, l] of this.leases) {
      if (l.agentId !== agentId) continue
      if (globs && !l.globs.some((g) => globs.includes(g))) continue
      this.releaseLease(id)
      n++
    }
    return n
  }

  private releaseLease(id: string) {
    const l = this.leases.get(id)
    if (!l) return
    this.leases.delete(id)
    for (const k of [...this.leaseWarned]) if (k.includes(`|${id}|`)) this.leaseWarned.delete(k)
    this.rt.emit({ type: "lease.released", data: { leaseId: id } }, l.agentId)
  }

  private expire() {
    const now = Date.now()
    for (const [id, l] of this.leases) if (l.expiresAt < now) this.releaseLease(id)
  }

  /** An agent edited files someone else holds an exclusive lease on. */
  private leaseWarned = new Set<string>()

  private checkLeases(agent: AgentRuntime, paths: string[]) {
    this.expire()
    for (const l of this.leases.values()) {
      if (l.agentId === agent.info.agentId || !l.exclusive || !this.alive(l.agentId)) continue
      // warn once per (agent, lease, file) — every further edit of the same file would otherwise re-steer
      const hit = paths.filter((p) => l.globs.some((g) => matchGlob(g, p))).filter((p) => !this.leaseWarned.has(`${agent.info.agentId}|${l.leaseId}|${p}`))
      if (!hit.length) continue
      for (const p of hit) this.leaseWarned.add(`${agent.info.agentId}|${l.leaseId}|${p}`)
      const holder = this.rt.agents.get(l.agentId)?.info.name ?? "another agent"
      this.rt.emit({ type: "workspace.conflict", data: { with: l.agentId, files: hit, kind: "lease" } }, agent.info.agentId)
      try {
        this.rt.send({
          from: "baton",
          to: agent.info.agentId,
          kind: "system",
          delivery: "steer",
          body: `${hit.join(", ")} is claimed by ${holder}. Coordinate with them (send_message) before changing it.`,
        })
      } catch {}
    }
  }

  // ───────────────────────────── reviews ─────────────────────────────

  async pickReviewer(author: AgentRuntime, preferred?: string): Promise<string> {
    if (preferred) return preferred
    if (this.rt.config.workspace.reviewer) return this.rt.config.workspace.reviewer
    const authorVendor = vendorOf(author.info.adapter)
    // only agents that can actually run here (installed and signed in); confirmed sign-ins before
    // ones whose status is unknown (they may not even be able to call submit_review)
    const usable: { id: string; sure: boolean }[] = []
    for (const id of VENDOR_ORDER)
      if (vendorOf(id) !== authorVendor && id !== "mock" && this.rt.registry.get(id) && !(await this.rt.registry.unusable(id)))
        usable.push({ id, sure: (await this.rt.registry.detect(id))?.auth === "ok" })
    return (usable.find((u) => u.sure) ?? usable[0])?.id ?? author.info.adapter
  }

  /** The latest review of an agent's work, and whether it covers the current changes. */
  async reviewState(agentId: string): Promise<{ state: "none" | "pending" | "unfinished" | "approved" | "changes_requested" | "stale"; reviewer?: string }> {
    const r = [...this.reviews.values()].reverse().find((x) => x.author === agentId)
    if (!r) return { state: "none" }
    await this.refresh(agentId)
    const reviewer = this.rt.state.agents.get(r.reviewer)?.name ?? r.reviewer
    if (!r.verdict) return { state: r.abandoned ? "unfinished" : "pending", reviewer }
    if (r.signature !== signature(this.workspaces.byAgent.get(agentId))) return { state: "stale", reviewer }
    return { state: r.verdict === "approve" ? "approved" : "changes_requested", reviewer }
  }

  async requestReview(
    authorId: string,
    opts: {
      reviewer?: string
      requester?: string
      /** Model for a newly started reviewer (review loops: a different model when no other vendor is here). */
      model?: string
      /** Review loop round: said in the task, with what the previous round asked for. */
      round?: { n: number; max: number; previous?: string }
    } = {},
  ): Promise<{ reviewId: string; reviewer: string }> {
    const author = this.rt.agents.get(authorId)
    if (!author) throw new Error("no such agent")
    const ws = await this.refresh(authorId)
    const wsAny = this.workspaces.byAgent.get(authorId)
    // an agent working in place (shared) is reviewed where it works
    if (!wsAny && !opts.round) throw new Error(`${author.info.name} has no workspace`)
    const reviewCwd = wsAny?.path ?? author.info.cwd
    const existing = opts.reviewer ? this.rt.findAgent(opts.reviewer) : undefined
    const reviewId = newId("rev")
    const files = (ws?.files ?? []).map((f) => `- ${f.path} (+${f.added} −${f.removed})`).join("\n") || "- (no changes detected yet)"
    // Inline the patch: reviewers may run sandboxed (no access to the main repo's git metadata).
    const patch = await this.workspaces.patch(authorId).catch(() => "")
    const shown = patch.length > 40_000 ? `${patch.slice(0, 40_000)}\n… [truncated; ${patch.length} bytes total]` : patch
    const task = `Review the changes ${author.info.name} made${author.info.label ? ` for "${author.info.label}"` : ""}. You are in its workspace (the changed files are on disk here).
Changed files:
${files}

${shown ? `The diff:\n\`\`\`diff\n${shown}\n\`\`\`` : "(no diff available — inspect the files directly)"}

Check correctness, edge cases and tests (run them if the project has any). Do NOT modify files.
When done, call the baton tool submit_review with verdict "approve" or "changes_requested" and specific, actionable notes.${
      opts.round
        ? `\n\nThis is review round ${opts.round.n} of at most ${opts.round.max}.${opts.round.previous ? ` Last round you asked for:\n${opts.round.previous.slice(0, 2000)}\nCheck those points were addressed; approve when the work is right (don't hold it back for nits).` : ""}`
        : ""
    }`
    let reviewerId: string
    const handedOver = this.cleanup.reviewing(authorId, existing?.info.agentId)
    if (existing) {
      reviewerId = existing.info.agentId
      await this.rt.promptAgent(reviewerId, task, { from: opts.requester })
    } else {
      const adapter = await this.pickReviewer(author, opts.reviewer)
      const info = await this.rt.spawn({
        adapter,
        label: `review ${author.info.name}`,
        // the built-in (or your) reviewer role: read-only, with review instructions
        role: "reviewer",
        parentId: opts.requester,
        // an explicit model wins; else workspace.reviewer_model, but only for the configured reviewer agent
        ...(opts.model
          ? { model: opts.model }
          : adapter === this.rt.config.workspace.reviewer && this.rt.config.workspace.reviewer_model
            ? { model: this.rt.config.workspace.reviewer_model }
            : {}),
        ...(adapter === this.rt.config.workspace.reviewer && this.rt.config.workspace.reviewer_effort
          ? { effort: this.rt.config.workspace.reviewer_effort }
          : {}),
        cwd: reviewCwd,
        isolation: "shared",
        prompt: task,
      })
      reviewerId = info.agentId
    }
    handedOver(reviewerId, !existing)
    this.reviews.set(reviewId, { reviewId, author: authorId, reviewer: reviewerId, requester: opts.requester, signature: signature(ws) })
    this.rt.emit({ type: "review.requested", data: { reviewId, author: authorId, reviewer: reviewerId } }, authorId)
    return { reviewId, reviewer: this.rt.agents.get(reviewerId)?.info.name ?? reviewerId }
  }

  submitReview(reviewerId: string, verdict: "approve" | "changes_requested", notes: string): { author: string } {
    const review = [...this.reviews.values()].reverse().find((r) => r.reviewer === reviewerId && !r.verdict)
    if (!review) throw new Error("no open review is assigned to you")
    review.verdict = verdict
    review.notes = notes
    this.rt.emit({ type: "review.verdict", data: { reviewId: review.reviewId, author: review.author, reviewer: reviewerId, verdict, notes } }, review.author)
    const author = this.rt.agents.get(review.author)
    const reviewer = this.rt.agents.get(reviewerId)?.info.name ?? "reviewer"
    // what one reviewer had to point out, the next worker shouldn't repeat
    if (verdict === "changes_requested" && this.rt.config.features.notes && this.rt.config.notes.reviews) {
      const finding = notes
        .split("\n")
        .map((l) => l.replace(/^[-*\d.)\s]+/, "").trim())
        .find((l) => l.length > 12)
      if (finding) addNote(this.rt.projectRoot, reviewerName(this.rt, reviewerId), `review finding: ${finding.slice(0, 220)}`)
    }
    // a review loop takes the verdict from here (it sends the author its round and the lead one combined result)
    if (this.rt.reviewLoops.onVerdict(review.author, reviewerId, verdict, notes)) return { author: author?.info.name ?? review.author }
    if (verdict === "changes_requested" && author && !author.closing) {
      try {
        this.rt.send({ from: reviewerId, to: review.author, kind: "request", delivery: "queue", body: `Review from ${reviewer}: changes requested.\n${notes}` })
      } catch {}
    }
    const verdictText = `Review of ${author?.info.name ?? "agent"} by ${reviewer}: ${verdict === "approve" ? "APPROVED" : "changes requested"}\n${notes}`
    const lead = this.rt.orchestrator()
    const reviewerRt = this.rt.agents.get(reviewerId)
    // the lead dispatched this reviewer: the verdict goes out with the reviewer's own result
    // (one message, which also ends wait_for_results on the reviewer) — not twice
    if (lead && reviewerRt && !reviewerRt.closing && reviewerRt.resultTo.has(lead.info.agentId)) reviewerRt.reviewNote = verdictText
    else this.notifyLead(verdictText, "result")
    return { author: author?.info.name ?? review.author }
  }

  // ───────────────────────────── tasks ─────────────────────────────

  async plan(tasks: PlanTask[], timeoutMs = 15 * 60_000, signal?: AbortSignal): Promise<{ approved: boolean; notes?: string; ids: string[] }> {
    const ids: string[] = []
    for (const t of tasks) {
      const taskId = t.id ?? `t${this.rt.state.tasks.size + ids.length + 1}`
      ids.push(taskId)
      this.rt.emit({
        type: "task.created",
        data: {
          taskId,
          title: t.title,
          description: t.description,
          deps: t.deps ?? [],
          files: t.files,
          acceptance: t.acceptance,
          ...(t.boundaries?.length ? { boundaries: t.boundaries } : {}),
          ...(t.done_when?.length ? { doneWhen: t.done_when } : {}),
          ...(t.evidence ? { evidence: t.evidence } : {}),
        },
      })
    }
    if (!this.rt.config.orchestrator.plan_approval) return { approved: true, ids }
    // a newer plan supersedes one still waiting for the user
    if (this.planWaiter && this.planId) this.settlePlan(this.planId, false, "superseded by a newer plan")
    const planId = newId("plan")
    const waiter = deferred<{ approved: boolean; notes?: string }>()
    this.planId = planId
    this.planWaiter = waiter
    this.rt.emit({ type: "task.plan", data: { planId, status: "proposed" } })
    const t = setTimeout(() => this.settlePlan(planId, false, "no answer from the user (timed out)"), timeoutMs)
    const onAbort = () => this.settlePlan(planId, false, "the requesting agent disconnected")
    signal?.addEventListener("abort", onAbort, { once: true })
    const r = await waiter.promise
    clearTimeout(t)
    signal?.removeEventListener("abort", onAbort)
    return { ...r, ids }
  }

  decidePlan(approved: boolean, notes?: string): boolean {
    if (!this.planWaiter || !this.planId) return false
    return this.settlePlan(this.planId, approved, notes)
  }

  private settlePlan(planId: string, approved: boolean, notes?: string): boolean {
    if (this.planId !== planId || !this.planWaiter) return false
    const w = this.planWaiter
    this.planWaiter = undefined
    this.planId = undefined
    this.rt.emit({ type: "task.plan", data: { planId, status: approved ? "approved" : "rejected", notes } })
    w.resolve({ approved, notes })
    return true
  }

  assignTask(taskId: string, agentId: string) {
    if (!this.rt.state.tasks.has(taskId)) return
    this.taskOwners.set(agentId, taskId)
    this.rt.emit({ type: "task.state", data: { taskId, state: "working", owner: agentId } })
    // the team's PLAN says who does what
    try {
      this.rt.planDoc.syncTasks()
    } catch {}
  }

  updateTask(taskId: string, state: TaskState, note?: string) {
    if (!this.rt.state.tasks.has(taskId)) throw new Error(`no task "${taskId}"`)
    this.rt.emit({ type: "task.state", data: { taskId, state, note } })
  }
}

/** Both sides' overlapping hunks, for the lead (clipped). `yside`: which side of `ov` is the yielder's. */
function overlapReport(ov: Overlap, yside: "mine" | "theirs", yname: string, wname: string): string {
  const show = (name: string, hunks: Hunk[]) =>
    hunks
      .slice(0, 4)
      .map((h) => {
        const more = h.lines.length > 12 ? `\n… +${h.lines.length - 12} lines` : ""
        return `# ${name} @@ -${h.start},${h.count}\n${h.lines.slice(0, 12).join("\n")}${more}`
      })
      .join("\n")
  return ov.files
    .slice(0, 6)
    .map((f) => {
      const y = yside === "mine" ? f.mine : f.theirs
      const w = yside === "mine" ? f.theirs : f.mine
      return `${f.path} (${f.lines} overlapping line${f.lines === 1 ? "" : "s"}):\n\`\`\`diff\n${show(wname, w)}\n${show(yname, y)}\n\`\`\``
    })
    .join("\n")
}

/** One line on what a side does there: its task label, its +/- and first added line. */
function summarize(ov: Overlap, side: "mine" | "theirs", label?: string): string {
  const lines = ov.files.flatMap((f) => (side === "mine" ? f.mine : f.theirs)).flatMap((h) => h.lines)
  const added = lines.filter((l) => l[0] === "+").length
  const removed = lines.filter((l) => l[0] === "-").length
  const first = lines.find((l) => l[0] === "+" && l.slice(1).trim())
  const sample = first ? `: "${first.slice(1).trim().slice(0, 60)}"` : ""
  return `${label ? `${label}; ` : ""}+${added} −${removed}${sample}`
}

/** At most a few items, then "+N more". */
function listShort(items: string[], max = 8): string {
  return items.length > max ? `${items.slice(0, max).join(", ")} +${items.length - max} more` : items.join(", ")
}

/** A task's file globs, shortened: a few are listed, many are just counted. */
export function scopeSummary(globs: string[]): string {
  return globs.length <= 3 ? globs.join(", ") : `its ${globs.length} claimed paths`
}

const reviewerName = (rt: Runtime, id: string) => rt.agents.get(id)?.info.name ?? "reviewer"

export { matchGlob }

function globsOverlap(a: string, b: string): boolean {
  const lit = (g: string) => g.replace(/^\.\//, "").split(/[*?]/)[0] ?? ""
  const la = lit(a)
  const lb = lit(b)
  return la.startsWith(lb) || lb.startsWith(la) || matchGlob(a, lb) || matchGlob(b, la)
}
