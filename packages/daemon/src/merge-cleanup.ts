/**
 * What a merge leaves behind, and when it goes (`workspace.kill_merged`): the merged worker, and a
 * reviewer Baton started once everything it reviewed is merged or gone. Neither goes while it is
 * busy or still owes something (it is looked at again until it is idle), and neither goes at all once
 * the user or another agent gave it something new to do.
 */
import { type AgentRuntime, isAck, type Runtime } from "./runtime.ts"
import type { WorkspaceManager } from "./workspace.ts"

/** How often an agent that is still busy is looked at again. */
const RECHECK_MS = 250

export class MergeCleanup {
  /** Merged workers still waiting to be idle. */
  private pending = new Set<string>()
  /** Authors whose work was merged (and not undone or sent back to review since). */
  private merged = new Set<string>()
  /** Reviewers Baton started → the authors they reviewed. */
  private reviewers = new Map<string, Set<string>>()
  /** Reviewers whose review loop is over: they go when idle, merged or not. */
  private dismissed = new Set<string>()
  /** Agents given something new to do: they stay. */
  private newWork = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined

  constructor(
    private rt: Runtime,
    private workspaces: WorkspaceManager,
    private closeReviewsBy: (reviewerId: string) => void,
  ) {
    rt.store.subscribe((e) => {
      if (e.runId !== rt.runId) return
      // a task that reaches the agent without a prompt (read_inbox, wait_for_results)
      if (e.type === "bus.message" && e.data.from !== "baton" && (e.data.kind === "request" || (e.data.kind === "chat" && !isAck(e.data.body)))) {
        if (!this.aboutReview(e.data.from, e.data.to)) this.newWork.add(e.data.to)
      }
      // an author that is gone frees its reviewer
      else if (e.type === "agent.exited" && this.reviewers.size) this.schedule()
    })
  }

  /** Something is about to prompt the agent. Baton's own notes are not new work. */
  prompted(agentId: string, from: string | undefined): void {
    if (from && from !== "baton" && !this.aboutReview(from, agentId)) this.newWork.add(agentId)
  }

  /** A reviewer and its author talking about the review is not new work for either. */
  private aboutReview(a: string, b: string): boolean {
    return !!(this.reviewers.get(a)?.has(b) || this.reviewers.get(b)?.has(a))
  }

  /**
   * `reviewerId` is about to review `authorId`. Returns what to call once its task is handed over:
   * that prompt is not "other work". `started`: Baton started this reviewer for the review.
   */
  reviewing(authorId: string, reviewerId: string | undefined): (reviewerId: string, started: boolean) => void {
    const had = !!reviewerId && this.newWork.has(reviewerId)
    return (id, started) => {
      this.merged.delete(authorId)
      if (!had) this.newWork.delete(id)
      if (started) this.reviewers.set(id, new Set())
      this.reviewers.get(id)?.add(authorId)
    }
  }

  /** The agent's work just landed. */
  async landed(agent: AgentRuntime): Promise<void> {
    const id = agent.info.agentId
    this.merged.add(id)
    this.newWork.delete(id)
    // a task already waiting for it counts too
    if (agent.inbox.some((m) => !m.quiet && m.from !== "baton" && !this.aboutReview(m.from, id) && (m.kind === "request" || m.kind === "chat")))
      this.newWork.add(id)
    this.pending.add(id)
    await this.check()
  }

  /** The merge was undone: its work is not in the project any more. */
  undone(agentId: string): void {
    this.merged.delete(agentId)
    this.pending.delete(agentId)
  }

  /** A review loop is over: stop the reviewer it started, unless someone has other plans for it. */
  dismiss(reviewerId: string): void {
    const a = this.alive(reviewerId)
    if (!a || a.held || this.newWork.has(reviewerId)) {
      this.reviewers.delete(reviewerId)
      return
    }
    // a message still waiting for it: decide once that is delivered (it may be the user's)
    if (a.inputs.length) {
      this.dismissed.add(reviewerId)
      this.schedule()
      return
    }
    void this.rt.kill(reviewerId).catch(() => {})
  }

  private alive(id: string): AgentRuntime | undefined {
    const a = this.rt.agents.get(id)
    return a && !a.closing ? a : undefined
  }

  private idle(a: AgentRuntime): boolean {
    return !(a.busy || a.finishing || a.prompting || a.waiters.size || a.inputs.length || a.resultTo.size || a.inbox.some((m) => !m.quiet))
  }

  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.check()
    }, RECHECK_MS)
    this.timer.unref?.()
  }

  private async check(): Promise<void> {
    // one look at a time (two could stop an agent twice)
    while (this.running) await this.running
    this.running = this.sweep().catch((e) => {
      this.rt.emit({ type: "log", data: { level: "debug", message: `merge clean-up: ${e instanceof Error ? e.message : e}` } })
    })
    await this.running
    this.running = undefined
  }

  private async sweep(): Promise<void> {
    // false keeps merged workers and their reviewers; a finished loop's reviewer goes all the same
    const keep = !this.rt.config.workspace.kill_merged
    if (keep) this.pending.clear()
    for (const id of [...this.pending]) await this.retireWorker(id)
    let waiting = false
    for (const [id, authors] of [...this.reviewers]) {
      const a = this.alive(id)
      if (!a || a.held || this.newWork.has(id)) {
        this.reviewers.delete(id)
        this.dismissed.delete(id)
        continue
      }
      const over = this.dismissed.has(id)
      if (!over && (keep || ![...authors].every((x) => this.merged.has(x) || !this.alive(x)))) continue
      if (!this.idle(a) || this.rt.reviewLoops.isOpenReviewer(id)) {
        waiting = true
        continue
      }
      this.reviewers.delete(id)
      this.dismissed.delete(id)
      // a review nobody needs any more is not reported as one that failed to happen
      this.closeReviewsBy(id)
      if (!over) this.note(a, `${a.info.name}: everything it reviewed is merged or gone: stopping it (workspace.kill_merged)`)
      void this.rt.kill(id).catch(() => {})
    }
    if (waiting || this.pending.size) this.schedule()
  }

  private async retireWorker(id: string): Promise<void> {
    const a = this.alive(id)
    // the lead stays; so does a worker the user took over or that was given something new
    if (!a || a.info.isOrchestrator || a.held || this.newWork.has(id) || this.workspaces.byAgent.get(id)?.mode !== "worktree") {
      this.pending.delete(id)
      return
    }
    const free = () =>
      this.idle(a) &&
      !this.rt.reviewLoops.get(id) &&
      // its reviewer is still at work in this folder
      ![...this.reviewers].some(([r, authors]) => authors.has(id) && !this.newWork.has(r) && this.alive(r)?.busy)
    if (!free()) return
    const left = await this.workspaces.refresh(id, { exact: true }).catch(() => undefined)
    if (!this.pending.has(id)) return
    // changes since the merge are unmerged work
    if (!left || left.files.length) {
      this.pending.delete(id)
      return
    }
    if (a.closing || a.held || this.newWork.has(id) || !free()) return
    this.pending.delete(id)
    this.note(a, `${a.info.name}'s work is merged: stopping it (workspace.kill_merged)`)
    void this.rt.kill(id).catch(() => {})
  }

  private note(a: AgentRuntime, text: string): void {
    this.rt.emit({ type: "orch.note", data: { level: "info", text } }, a.info.agentId)
  }
}
