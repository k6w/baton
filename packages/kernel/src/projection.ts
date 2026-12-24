/**
 * Projections: fold BEP events into the live run state (agents, bus, tasks, approvals,
 * totals) and per-agent activity feeds. The daemon and every client run the same reducer,
 * so a client that replays the event log sees exactly what the daemon sees.
 */
import type {
  AgentView,
  BatonEvent,
  BusMessageView,
  DiffHunkLine,
  LearnOfferView,
  PendingApproval,
  PendingQuestion,
  PlanDocView,
  Question,
  QuotaView,
  Snapshot,
  TaskView,
  ToolKind,
  ToolStatus,
} from "@batonsh/protocol"
import { type AgentEta, type EtaPrior, estimateEta, forecastRun, MAX_SAMPLES, type RunForecast, type Sample } from "./forecast.ts"

/** One program in a leftovers batch. */
export interface LeftoverProcView {
  pid: number
  name: string
  rss: number
  started?: number
  ports?: number[]
}

/** Programs one agent left running, waiting in the inbox. */
export interface LeftoverBatch {
  batchId: string
  agentId?: string
  agent: string
  procs: LeftoverProcView[]
  ts: number
}

export type FeedItem =
  | { kind: "message"; id: string; role: "assistant" | "thought"; text: string; done: boolean; ts: number }
  /** `inputId`: typed by the user, delivered by the daemon (`input.delivered`) · `to`: set by views that merge feeds (who got it). */
  | { kind: "user"; id: string; text: string; from?: string; inputId?: string; to?: string; ts: number }
  | {
      kind: "tool"
      id: string
      toolKind: ToolKind
      name: string
      title: string
      status: ToolStatus
      summary?: string
      parentId?: string
      input?: unknown
      diffs: { path: string; lines: DiffHunkLine[]; added: number; removed: number }[]
      output?: string
      exitCode?: number | null
      ts: number
    }
  | {
      kind: "bus"
      id: string
      from: string
      to: string
      body: string
      direction: "in" | "out"
      ts: number
      /** The bus message (for `bus.full`); set when the body was clipped or carries a result. */
      messageId?: string
      resultId?: string
      /** Characters cut out of `body`. */
      omitted?: number
    }
  | { kind: "permission"; id: string; title: string; resolved?: string; ts: number }
  /** `answers` once answered; `resolved` = how it ended ("answered by ana", "declined"). */
  | { kind: "question"; id: string; questions: Question[]; answers?: Record<string, string>; resolved?: string; ts: number }
  | { kind: "error"; id: string; text: string; ts: number }
  | { kind: "note"; id: string; text: string; ts: number }
  /** The agent's todo list as it changed (its plan): one item per update, the latest one updated in place. */
  | { kind: "todo"; id: string; entries: NonNullable<AgentView["planEntries"]>; ts: number }

/** The user's input the agent has not received yet (`input.pending` … `input.delivered`). */
export interface PendingInput {
  inputId: string
  agentId: string
  text: string
  /** steer: handed to the running turn · queue: held by the daemon until the turn ends (cancellable). */
  mode: "steer" | "queue"
  author?: string
  ts: number
}

export interface WorkspaceView {
  mode: "worktree" | "shared"
  path: string
  branch?: string
  files: { path: string; added: number; removed: number }[]
  added: number
  removed: number
  merge?: { status: "queued" | "verifying" | "merged" | "failed" | "conflict" | "undone"; detail?: string; files?: string[]; ts: number }
  conflicts: { with: string; files: string[]; kind: "merge" | "lease" }[]
  review?: { status: "requested" | "approve" | "changes_requested"; reviewer: string; notes?: string }
  leases: { leaseId: string; globs: string[]; exclusive: boolean }[]
  port?: number
}

export interface AgentFeed {
  items: FeedItem[]
  index: Map<string, FeedItem>
}

const MAX_FEED = 400
/** The event (seq) that made each feed item: where to look for what came before it. */
const itemSeqs = new WeakMap<FeedItem, number>()
export const itemSeq = (it: FeedItem): number | undefined => itemSeqs.get(it)
/** An agent that's gone keeps only its latest items (its card and history). */
const MAX_FEED_EXITED = 100
const MAX_BUS = 1000
/** Tool output kept per feed item (the tail): the screen shows a few lines of it. */
export const MAX_ITEM_OUTPUT = 32 * 1024
/** Diff lines kept per file per tool call; counts stay exact. */
export const MAX_DIFF_LINES = 2000

/** How long a delivered input's text may still turn up as a turn's prompt (a steer run as the next turn). */
const ECHO_MS = 10 * 60_000

/** What an item keeps of an output. */
export const tailOf = (s: string) => (s.length > MAX_ITEM_OUTPUT ? s.slice(-MAX_ITEM_OUTPUT) : s)

export interface SpecView {
  specId: string
  status: "proposed" | "approved" | "changes_requested" | "superseded" | "green"
  markdown: string
  tests: { path: string; content: string }[]
  command: string
  red?: { status: "red" | "passed" | "suspicious" | "skipped"; exitCode?: number | null; output?: string; note: string }
  notes?: string
  protected?: string[]
  ts: number
}

export class RunState {
  runId = ""
  projectRoot = ""
  projectName = ""
  branch: string | undefined
  mode = "orchestrator"
  /** What the run is about (run.title): from the first task, the lead or the user. */
  title = ""
  titleBy?: "auto" | "lead" | "resume" | "user"
  /** The model the lead will start with, chosen before it exists. */
  leadModel: string | undefined
  /** The effort the lead will start with, chosen before it exists. */
  leadEffort: string | undefined
  /** Run-wide autonomy level (normal = per-agent settings). */
  autonomy: "normal" | "ask" | "auto" | "yolo" = "normal"
  /** The run budget set for this run (`/budget`, an approved raise); undefined: the config's. */
  budgetUsd?: number
  /** What the run had cost when the user last resumed it: its budget counts from there. */
  private costAtResume = 0
  /** Spent since the run was started or last resumed by the user (a restart in between changes nothing): what its budget is measured against (`totals` is the whole run). */
  get budgetSpentUsd(): number {
    return Math.max(0, this.totals.costUsd - this.costAtResume)
  }
  /** Who is watching (shared runs). */
  viewers: { name: string; via: string; readOnly?: boolean }[] = []
  /** agentId → person whose message starts that agent's next turn. */
  private pendingAuthor = new Map<string, { author: string; ts: number }>()
  orchestratorId: string | undefined
  /** agentId → the user's inputs it has not received yet, oldest first. */
  pendingInputs = new Map<string, PendingInput[]>()
  /** Bumped on every input.* event (UIs that show pending inputs across agents key on it). */
  inputVersion = 0
  /** agentId → delivered input texts whose turn.started echo is not to be shown again. */
  private echoes = new Map<string, { text: string; ts: number }[]>()
  agents = new Map<string, AgentView>()
  feeds = new Map<string, AgentFeed>()
  tasks = new Map<string, TaskView>()
  approvals = new Map<string, PendingApproval>()
  /** Open questions to the user, by request id. */
  questions = new Map<string, PendingQuestion>()
  workspaces = new Map<string, WorkspaceView>()
  /** Open "turn this correction into a rule?" offers, by offer id. */
  learnOffers = new Map<string, LearnOfferView>()
  /** The team's PLAN doc (plandoc.updated), once there is one. */
  planDoc: PlanDocView | undefined
  plan: { planId: string; status: "proposed" | "approved" | "rejected"; notes?: string } | undefined
  /** Spec-first: the latest spec the lead proposed (its tests, the red run, the decision). */
  spec: SpecView | undefined
  /** Budget stops that still need the user's attention. */
  budgetHits: { scope: string; usedUsd: number; limitUsd: number; ts: number; agentId?: string }[] = []
  /** Programs agents left running, waiting for the user to end or keep them (by batch id). */
  leftovers = new Map<string, LeftoverBatch>()
  /** Rate limits / quota per vendor (quota.updated), as last reported. */
  quota = new Map<string, QuotaView>()
  bus: BusMessageView[] = []
  lastSeq = 0
  totals = { toolCalls: 0, messages: 0, added: 0, removed: 0, costUsd: 0, input: 0, output: 0 }
  /** Bumped on every applied event; per-agent versions let UIs re-render selectively. */
  version = 0
  agentVersions = new Map<string, number>()
  /** Items kept per feed; views that read a stretch of the log on their own lift it. */
  maxFeed = MAX_FEED
  /** agentId → items its feed no longer holds (they are still in the event log). */
  feedDropped = new Map<string, number>()
  /** agentId → the newest event (seq) behind one of those. */
  feedDroppedTo = new Map<string, number>()
  /** Agents that stopped keep only their latest items (live state); exports and replays turn this off. */
  trimExited = true
  busVersion = 0
  /** Bus messages excluding heartbeats/progress (status bar "msgs"). */
  busChatCount = 0
  /** Recent activity timestamps for sparklines. */
  activity: number[] = []

  /** Samples and priors behind the forecasts (the daemon sets `budgetUsd` / `priors`). */
  forecaster = new Forecaster()

  /** Run-wide spend rate, projected total and per-agent ETAs, as of now. */
  get forecast(): RunForecast {
    return this.forecaster.forecast(this)
  }

  /** One agent's ETA, as of now. */
  etaOf(agentId: string, now?: number): AgentEta {
    return this.forecaster.eta(this, agentId, now)
  }

  /** Back to an empty state (replay seeking backwards); the forecaster keeps its budget and priors. */
  reset(): void {
    const { budgetUsd, priors } = this.forecaster
    const fresh = new RunState()
    for (const k of Object.keys(this) as (keyof this)[]) delete this[k]
    Object.assign(this, fresh)
    this.forecaster.budgetUsd = budgetUsd
    this.forecaster.priors = priors
  }

  static fromSnapshot(s: Snapshot): RunState {
    const r = new RunState()
    r.runId = s.runId
    r.projectRoot = s.projectRoot
    r.projectName = s.projectName
    r.branch = s.branch
    r.mode = s.mode
    if (s.budgetUsd) r.budgetUsd = s.budgetUsd
    if (s.title) r.title = s.title
    r.leadModel = s.leadModel
    r.leadEffort = s.leadEffort
    r.orchestratorId = s.orchestratorId
    for (const a of s.agents) r.agents.set(a.agentId, { ...a })
    for (const t of s.tasks) r.tasks.set(t.taskId, { ...t })
    for (const p of s.approvals) r.approvals.set(p.requestId, { ...p })
    for (const q of s.questions ?? []) r.questions.set(q.requestId, { ...q })
    for (const o of s.learnOffers ?? []) r.learnOffers.set(o.offerId, { ...o })
    for (const b of s.leftovers ?? []) r.leftovers.set(b.batchId, { ...b })
    for (const q of s.quota ?? []) r.quota.set(q.vendor, { ...q, windows: q.windows.map((w) => ({ ...w })) })
    if (s.planDoc) r.planDoc = { ...s.planDoc, edits: [...s.planDoc.edits] }
    r.bus = [...s.bus]
    r.totals = { ...s.totals }
    r.lastSeq = s.lastSeq
    return r
  }

  feed(agentId: string): AgentFeed {
    let f = this.feeds.get(agentId)
    if (!f) {
      f = { items: [], index: new Map() }
      this.feeds.set(agentId, f)
    }
    return f
  }

  private push(agentId: string, item: FeedItem) {
    const f = this.feed(agentId)
    f.items.push(item)
    f.index.set(item.id, item)
    itemSeqs.set(item, this.lastSeq)
    this.trim(agentId, f, this.maxFeed)
  }

  /** Drop a feed's oldest items beyond `max`. */
  private trim(agentId: string, f: AgentFeed, max: number) {
    const over = f.items.length - max
    if (over <= 0) return
    let to = this.feedDroppedTo.get(agentId) ?? 0
    for (const r of f.items.splice(0, over)) {
      f.index.delete(r.id)
      to = Math.max(to, itemSeqs.get(r) ?? 0)
    }
    this.feedDroppedTo.set(agentId, to)
    this.feedDropped.set(agentId, (this.feedDropped.get(agentId) ?? 0) + over)
  }

  /** A turn's prompt is the text of inputs already shown as delivered (one, or several sent as one prompt). */
  private isEcho(agentId: string, prompt: string, ts: number): boolean {
    const echoes = (this.echoes.get(agentId) ?? []).filter((x) => ts - x.ts < ECHO_MS)
    if (!echoes.length) return false
    const want = prompt.trim()
    const one = echoes.findIndex((x) => x.text === want)
    if (one >= 0) echoes.splice(one, 1)
    else if (echoes.map((x) => x.text).join("\n\n") === want) echoes.length = 0
    else {
      this.echoes.set(agentId, echoes)
      return false
    }
    this.echoes.set(agentId, echoes)
    return true
  }

  /** The user's pending inputs (queued first-come, first-served), for one agent or every agent. */
  pending(agentId?: string): PendingInput[] {
    if (agentId) return this.pendingInputs.get(agentId) ?? []
    return [...this.pendingInputs.values()].flat().sort((a, b) => a.ts - b.ts)
  }

  private bump(agentId?: string) {
    this.version++
    if (agentId) this.agentVersions.set(agentId, (this.agentVersions.get(agentId) ?? 0) + 1)
  }

  apply(e: BatonEvent): void {
    // another run in the same daemon: a new chat (/new), or a past run that is resumed and replaces
    // the one on screen — its log then starts over, below the seqs seen so far
    if (this.runId && e.runId && this.runId !== e.runId) this.leaveRun()
    if (!e.live) {
      if (e.seq <= this.lastSeq && this.lastSeq !== 0) return
      this.lastSeq = e.seq
    }
    this.fold(e)
    this.forecaster.observe(this, e)
  }

  /** Start from an empty chat, keeping what belongs to the project (and versions: they only ever go up). */
  private leaveRun(): void {
    const { projectRoot, projectName, branch, mode, autonomy, viewers, version, agentVersions, trimExited, maxFeed, budgetUsd } = this
    this.reset()
    Object.assign(this, { projectRoot, projectName, branch, mode, autonomy, viewers, version: version + 1, agentVersions, trimExited, maxFeed, budgetUsd })
  }

  private fold(e: BatonEvent): void {
    if (!this.runId) this.runId = e.runId
    const aid = e.agentId
    const agent = aid ? this.agents.get(aid) : undefined
    if (agent && e.type !== "agent.attention") {
      agent.lastEventAt = e.ts
      if (
        agent.attention &&
        agent.attention.reason !== "scope" &&
        (e.type === "tool.call" || e.type === "turn.started" || e.type === "turn.completed" || e.type === "message.delta")
      ) {
        if (!(agent.attention.reason === "looping" && e.type === "tool.call")) agent.attention = undefined
      }
    }

    switch (e.type) {
      case "run.started":
        this.projectRoot = e.data.cwd
        this.mode = e.data.mode
        break
      case "run.resumed":
        if (e.data.byUser) this.costAtResume = this.totals.costUsd
        break
      case "orch.model":
        this.leadModel = e.data.model
        break
      case "orch.effort":
        this.leadEffort = e.data.effort
        break
      case "orch.mode":
        this.mode = e.data.mode
        break
      case "run.autonomy":
        this.autonomy = e.data.mode
        break
      case "budget.set":
        this.budgetUsd = e.data.runUsd
        break
      case "run.title":
        this.title = e.data.title
        this.titleBy = e.data.by
        break
      case "run.presence":
        this.viewers = e.data.viewers
        break
      case "user.input":
        this.pendingAuthor.set(e.data.agentId, { author: e.data.author, ts: e.ts })
        break
      case "input.pending": {
        if (!aid) break
        const list = this.pendingInputs.get(aid) ?? []
        list.push({
          inputId: e.data.inputId,
          agentId: aid,
          text: e.data.text,
          mode: e.data.mode,
          ts: e.ts,
          ...(e.data.author ? { author: e.data.author } : {}),
        })
        this.pendingInputs.set(aid, list)
        this.inputVersion++
        break
      }
      case "input.updated": {
        const p = aid ? this.pendingInputs.get(aid)?.find((x) => x.inputId === e.data.inputId) : undefined
        if (p) {
          if (e.data.text !== undefined) p.text = e.data.text
          if (e.data.mode) p.mode = e.data.mode
        }
        this.inputVersion++
        break
      }
      case "input.cancelled":
      case "input.delivered": {
        if (!aid) break
        const list = this.pendingInputs.get(aid) ?? []
        const i = list.findIndex((x) => x.inputId === e.data.inputId)
        const p = i >= 0 ? list.splice(i, 1)[0] : undefined
        if (!list.length) this.pendingInputs.delete(aid)
        this.inputVersion++
        if (e.type === "input.delivered" && p) {
          // the message moves to where the agent received it, as a plain user line
          this.push(aid, { kind: "user", id: `u_${p.inputId}`, text: p.text, inputId: p.inputId, ts: e.ts, ...(p.author ? { from: p.author } : {}) })
          if (e.data.via !== "wait") {
            const echoes = (this.echoes.get(aid) ?? []).filter((x) => e.ts - x.ts < ECHO_MS)
            echoes.push({ text: p.text.trim(), ts: e.ts })
            this.echoes.set(aid, echoes)
          }
        }
        break
      }
      case "agent.spawned": {
        const d = e.data
        this.agents.set(d.agentId, {
          ...d,
          status: "starting",
          startedAt: e.ts,
          usage: { input: 0, cachedInput: 0, output: 0, reasoning: 0, costUsd: 0 },
          toolCalls: 0,
          diff: { added: 0, removed: 0 },
        })
        if (d.isOrchestrator) this.orchestratorId = d.agentId
        // the same agent again: it was resumed, and its feed goes on below what it said before
        if (agent && this.feeds.get(d.agentId)?.items.length)
          this.push(d.agentId, { kind: "note", id: `n_${e.id}`, text: "↑ earlier in this conversation", ts: e.ts })
        this.bump(d.agentId)
        return
      }
      case "agent.updated":
        if (agent) Object.assign(agent, stripUndefined(e.data))
        break
      case "agent.session":
        if (agent) agent.sessionId = e.data.sessionId
        break
      case "agent.checkpoint":
        if (agent) agent.checkpoint = { at: e.ts, note: e.data.note, ...(e.data.auto ? { auto: true } : {}) }
        // the agent's own checkpoints show in its feed (Baton's automatic ones only on the card)
        if (aid && !e.data.auto) this.push(aid, { kind: "note", id: `n_${e.id}`, text: `checkpoint: ${e.data.note.split("\n")[0]!.slice(0, 160)}`, ts: e.ts })
        break
      case "agent.status":
        if (agent) {
          agent.status = e.data.status
          agent.statusDetail = e.data.detail
          if (e.data.status !== "busy" && e.data.status !== "awaiting_approval") agent.turnStartedAt = undefined
        }
        break
      case "agent.exited":
        if (agent) {
          agent.status = "exited"
          agent.statusDetail = e.data.reason
          agent.turnStartedAt = undefined
          agent.waitingOn = undefined
        }
        for (const [k, p] of this.approvals) if (p.agentId === aid) this.approvals.delete(k)
        for (const [k, q] of this.questions)
          if (q.agentId === aid) {
            this.questions.delete(k)
            const it = this.feed(aid).index.get(k)
            if (it && it.kind === "question" && !it.resolved) it.resolved = "cancelled"
          }
        if (aid && this.pendingInputs.delete(aid)) this.inputVersion++
        // (a lead's conversation stays whole: resuming the run goes on with it)
        if (aid && this.trimExited && !agent?.isOrchestrator) {
          const f = this.feeds.get(aid)
          if (f) this.trim(aid, f, MAX_FEED_EXITED)
        }
        break
      case "agent.history": {
        if (!aid) break
        const f = this.feed(aid)
        const old = (e.data.items as FeedItem[]).map((it) => ({ ...it, id: `h_${it.id}` }) as FeedItem)
        const marker: FeedItem = { kind: "note", id: `n_${e.id}`, text: "↑ earlier, from the resumed run", ts: e.ts }
        f.items.unshift(...old, marker)
        for (const it of [...old, marker]) {
          f.index.set(it.id, it)
          itemSeqs.set(it, e.seq)
        }
        this.trim(aid, f, this.maxFeed)
        break
      }
      case "turn.started":
        if (agent) {
          agent.turnStartedAt = e.ts
          agent.status = "busy"
        }
        if (aid && e.data.prompt && this.isEcho(aid, e.data.prompt, e.ts)) {
          // already shown where the daemon delivered it (input.delivered)
        } else if (aid && e.data.prompt) {
          const pa = this.pendingAuthor.get(aid)
          const from = pa && e.ts - pa.ts < 30_000 ? pa.author : undefined
          this.pendingAuthor.delete(aid)
          this.push(aid, { kind: "user", id: `u_${e.id}`, text: e.data.prompt, ts: e.ts, ...(from ? { from } : {}) })
        }
        break
      case "turn.completed":
      case "turn.interrupted":
        if (agent) agent.turnStartedAt = undefined
        if (aid) {
          // close dangling streamed messages
          for (const it of this.feed(aid).items) if (it.kind === "message" && !it.done) it.done = true
          if (e.type === "turn.interrupted") this.push(aid, { kind: "note", id: `n_${e.id}`, text: "Interrupted", ts: e.ts })
        }
        break
      case "message.delta": {
        if (!aid) break
        if (e.data.role === "user") break
        const f = this.feed(aid)
        const existing = f.index.get(e.data.messageId)
        if (existing && existing.kind === "message") existing.text += e.data.text
        else this.push(aid, { kind: "message", id: e.data.messageId, role: e.data.role, text: e.data.text, done: false, ts: e.ts })
        if (agent) agent.lastActivity = "writing"
        break
      }
      case "message.completed": {
        if (!aid || e.data.role === "user") break
        const f = this.feed(aid)
        const existing = f.index.get(e.data.messageId)
        if (existing && existing.kind === "message") {
          existing.text = e.data.text
          existing.done = true
        } else this.push(aid, { kind: "message", id: e.data.messageId, role: e.data.role, text: e.data.text, done: true, ts: e.ts })
        if (e.data.role === "assistant") this.totals.messages++
        break
      }
      case "tool.call": {
        if (!aid) break
        const f = this.feed(aid)
        if (f.index.has(e.data.toolCallId)) break
        this.push(aid, {
          kind: "tool",
          id: e.data.toolCallId,
          toolKind: e.data.kind,
          name: e.data.name,
          title: e.data.title,
          status: e.data.status,
          parentId: e.data.parentToolCallId,
          input: e.data.rawInput,
          diffs: [],
          ts: e.ts,
        })
        this.totals.toolCalls++
        if (agent) {
          agent.toolCalls++
          agent.lastActivity = e.data.title
        }
        this.activity.push(e.ts)
        if (this.activity.length > 600) this.activity.splice(0, this.activity.length - 600)
        break
      }
      case "tool.update": {
        if (!aid) break
        const it = this.feed(aid).index.get(e.data.toolCallId)
        if (it?.kind !== "tool") break
        if (e.data.status) it.status = e.data.status
        if (e.data.title) it.title = e.data.title
        if (e.data.summary) it.summary = e.data.summary
        for (const c of e.data.content ?? []) {
          if (c.type === "diff") {
            const lines = c.lines ?? []
            const added = c.added ?? lines.filter((l) => l.kind === "add").length
            const removed = c.removed ?? lines.filter((l) => l.kind === "del").length
            const prev = it.diffs.findIndex((d) => d.path === c.path)
            if (prev >= 0) {
              const old = it.diffs[prev]!
              this.totals.added -= old.added
              this.totals.removed -= old.removed
              if (agent) {
                agent.diff.added -= old.added
                agent.diff.removed -= old.removed
              }
              it.diffs.splice(prev, 1)
            }
            it.diffs.push({ path: c.path, lines: lines.length > MAX_DIFF_LINES ? lines.slice(0, MAX_DIFF_LINES) : lines, added, removed })
            this.totals.added += added
            this.totals.removed += removed
            if (agent) {
              agent.diff.added += added
              agent.diff.removed += removed
            }
          } else if (c.type === "terminal") {
            it.output = tailOf(c.output)
            if (c.exitCode !== undefined) it.exitCode = c.exitCode
          } else if (c.type === "text" && !it.summary) {
            it.output = tailOf((it.output ?? "") + c.text)
          }
        }
        break
      }
      case "plan.updated":
        if (agent) {
          const entries = e.data.entries.map((x) => ({ ...x }))
          const total = entries.length
          const done = entries.filter((x) => x.status === "completed").length
          agent.progress = total ? done / total : undefined
          const same = JSON.stringify(entries) === JSON.stringify(agent.planEntries ?? [])
          agent.planEntries = total ? entries : undefined
          if (aid && !same && total) {
            const f = this.feed(aid)
            const last = f.items[f.items.length - 1]
            // back-to-back updates (status ticks while nothing else happened) edit one list
            if (last?.kind === "todo") last.entries = entries
            else this.push(aid, { kind: "todo", id: `td_${e.id}`, entries, ts: e.ts })
          }
        }
        break
      case "quota.updated": {
        // sparse updates: windows merge by id, absent fields keep what was known
        const prev = this.quota.get(e.data.vendor)
        const windows = new Map((prev?.windows ?? []).map((w) => [w.id, w]))
        for (const w of e.data.windows) windows.set(w.id, { ...windows.get(w.id), ...stripUndefined(w), id: w.id, usedPct: w.usedPct })
        this.quota.set(e.data.vendor, {
          vendor: e.data.vendor,
          windows: [...windows.values()],
          ...(e.data.status ? { status: e.data.status } : prev?.status ? { status: prev.status } : {}),
          ...(e.data.plan ? { plan: e.data.plan } : prev?.plan ? { plan: prev.plan } : {}),
          ts: e.ts,
        })
        break
      }
      case "usage.updated":
        if (agent) {
          const u = agent.usage
          const before = { ...u }
          if (e.data.mode === "delta") {
            u.input += e.data.input
            u.cachedInput += e.data.cachedInput
            u.output += e.data.output
            u.reasoning += e.data.reasoning
            u.costUsd += e.data.costUsd ?? 0
          } else {
            u.input = e.data.input
            u.cachedInput = e.data.cachedInput
            u.output = e.data.output
            u.reasoning = e.data.reasoning
            if (e.data.costUsd !== undefined) u.costUsd = e.data.costUsd
          }
          // the context window: absolute numbers, whatever the mode
          if (e.data.contextTokens !== undefined) u.contextTokens = e.data.contextTokens
          if (e.data.contextLimit !== undefined) u.contextLimit = e.data.contextLimit
          if (u.contextTokens !== undefined && u.contextLimit) u.contextPct = Math.min(100, Math.round((u.contextTokens / u.contextLimit) * 100))
          this.totals.input += u.input - before.input
          this.totals.output += u.output - before.output
          this.totals.costUsd += u.costUsd - before.costUsd
        }
        break
      case "permission.requested":
        if (aid) {
          this.approvals.set(e.data.requestId, {
            agentId: aid,
            requestId: e.data.requestId,
            title: e.data.title,
            kind: e.data.kind,
            detail: e.data.detail,
            ...(e.data.command !== undefined ? { command: e.data.command } : {}),
            ...(e.data.cwd !== undefined ? { cwd: e.data.cwd } : {}),
            options: e.data.options,
            ts: e.ts,
            ...(e.data.rule ? { rule: e.data.rule } : {}),
            ...(e.data.plan ? { plan: true } : {}),
          })
          this.push(aid, { kind: "permission", id: e.data.requestId, title: e.data.title, ts: e.ts })
        }
        break
      case "permission.resolved": {
        this.approvals.delete(e.data.requestId)
        if (aid) {
          const it = this.feed(aid).index.get(e.data.requestId)
          if (it && it.kind === "permission") it.resolved = `${e.data.kind ?? "cancelled"} (${e.data.who ? `by ${e.data.who}` : e.data.by})`
        }
        break
      }
      case "question.requested":
        if (aid) {
          const q = {
            agentId: aid,
            requestId: e.data.requestId,
            questions: e.data.questions,
            ts: e.ts,
            ...(e.data.toolCallId ? { toolCallId: e.data.toolCallId } : {}),
          }
          this.questions.set(e.data.requestId, q)
          this.push(aid, { kind: "question", id: e.data.requestId, questions: e.data.questions, ts: e.ts })
        }
        break
      case "question.answered": {
        this.questions.delete(e.data.requestId)
        if (aid) {
          const it = this.feed(aid).index.get(e.data.requestId)
          if (it && it.kind === "question") {
            if (e.data.by === "user") {
              it.answers = e.data.answers
              it.resolved = e.data.who ? `answered by ${e.data.who}` : "answered"
            } else it.resolved = e.data.by === "timeout" ? "timed out" : "declined"
          }
        }
        break
      }
      case "bus.message": {
        const d = e.data
        this.bus.push({
          messageId: d.messageId,
          ts: e.ts,
          from: d.from,
          to: d.to,
          kind: d.kind,
          body: d.body,
          delivery: d.delivery,
          ...(d.replyTo ? { replyTo: d.replyTo } : {}),
          ...(d.resultId ? { resultId: d.resultId } : {}),
          ...(d.omitted ? { omitted: d.omitted } : {}),
        })
        if (this.bus.length > MAX_BUS) this.bus.splice(0, this.bus.length - MAX_BUS)
        this.busVersion++
        if (d.kind !== "heartbeat" && d.kind !== "progress") {
          this.busChatCount++
          const full =
            d.resultId || d.omitted
              ? { messageId: d.messageId, ...(d.resultId ? { resultId: d.resultId } : {}), ...(d.omitted ? { omitted: d.omitted } : {}) }
              : {}
          if (this.agents.has(d.from))
            this.push(d.from, { kind: "bus", id: `bo_${d.messageId}`, from: d.from, to: d.to, body: d.body, direction: "out", ts: e.ts, ...full })
          if (this.agents.has(d.to))
            this.push(d.to, { kind: "bus", id: `bi_${d.messageId}`, from: d.from, to: d.to, body: d.body, direction: "in", ts: e.ts, ...full })
          if (d.from !== d.to && this.agents.has(d.from)) this.bump(d.from)
          if (this.agents.has(d.to)) this.bump(d.to)
        }
        this.bump()
        return
      }
      case "bus.delivered": {
        const m = this.bus.findLast((b) => b.messageId === e.data.messageId)
        if (m) m.delivered = true
        this.busVersion++
        break
      }
      case "task.created":
        this.tasks.set(e.data.taskId, {
          taskId: e.data.taskId,
          title: e.data.title,
          state: "submitted",
          owner: e.data.owner,
          deps: e.data.deps,
          note: e.data.description,
          files: e.data.files,
          acceptance: e.data.acceptance,
          ...(e.data.boundaries?.length ? { boundaries: e.data.boundaries } : {}),
          ...(e.data.doneWhen?.length ? { doneWhen: e.data.doneWhen } : {}),
          ...(e.data.evidence ? { evidence: e.data.evidence } : {}),
          order: this.tasks.size,
        })
        break
      case "task.state": {
        const t = this.tasks.get(e.data.taskId)
        if (t) {
          t.state = e.data.state
          if (e.data.owner) t.owner = e.data.owner
          if (e.data.note) t.note = e.data.note
        }
        break
      }
      case "agent.attention":
        if (agent) agent.attention = e.data.reason === "clear" ? undefined : { reason: e.data.reason, detail: e.data.detail, ts: e.ts }
        break
      case "leftovers.found":
        this.leftovers.set(e.data.batchId, { batchId: e.data.batchId, agentId: aid, agent: e.data.agent, procs: e.data.procs, ts: e.ts })
        break
      case "leftovers.resolved":
        this.leftovers.delete(e.data.batchId)
        break
      case "budget.exceeded":
        this.budgetHits.push({ scope: e.data.scope, usedUsd: e.data.usedUsd, limitUsd: e.data.limitUsd, ts: e.ts, agentId: aid })
        break
      case "workspace.created":
        if (aid) {
          this.workspaces.set(aid, {
            mode: e.data.mode,
            path: e.data.path,
            branch: e.data.branch,
            files: [],
            added: 0,
            removed: 0,
            conflicts: [],
            leases: [],
            port: e.data.ports?.[0],
          })
          if (agent) agent.cwd = e.data.path
        }
        break
      case "workspace.changed": {
        const w = aid ? this.workspaces.get(aid) : undefined
        if (w) {
          w.files = e.data.files
          w.added = e.data.added
          w.removed = e.data.removed
          const paths = new Set(e.data.files.map((f) => f.path))
          w.conflicts = w.conflicts.filter((c) => c.files.some((f) => paths.has(f)))
          if (w.merge?.status === "merged" && e.data.files.length) w.merge = undefined
        }
        break
      }
      case "workspace.conflict": {
        const w = aid ? this.workspaces.get(aid) : undefined
        if (w) {
          w.conflicts = w.conflicts.filter((c) => !(c.with === e.data.with && c.kind === e.data.kind))
          w.conflicts.push({ with: e.data.with, files: e.data.files, kind: e.data.kind })
        }
        if (aid) {
          const other = this.agents.get(e.data.with)?.name ?? "another agent"
          this.push(aid, {
            kind: "note",
            id: `c_${e.id}`,
            text: `${e.data.kind === "lease" ? "claimed by" : "conflicts with"} ${other}: ${e.data.files.join(", ")}`,
            ts: e.ts,
          })
        }
        break
      }
      case "workspace.yield": {
        if (!agent || !aid) break
        const other = this.agents.get(e.data.with)?.name ?? "another agent"
        if (e.data.state === "waiting") {
          agent.waitingOn = { agentId: e.data.with, files: e.data.files, lines: e.data.lines, since: e.ts }
          this.push(aid, { kind: "note", id: `y_${e.id}`, text: `waiting on ${other}: ${e.data.lines ?? e.data.files.join(", ")}`, ts: e.ts })
        } else {
          agent.waitingOn = undefined
          this.push(aid, { kind: "note", id: `y_${e.id}`, text: `resumed — ${e.data.detail ?? `${other} no longer overlaps`}`, ts: e.ts })
        }
        break
      }
      case "workspace.merge": {
        const w = aid ? this.workspaces.get(aid) : undefined
        if (w) {
          w.merge = { status: e.data.status, detail: e.data.detail, files: e.data.files, ts: e.ts }
          if (e.data.status === "merged") w.conflicts = []
        }
        if (aid && e.data.status === "undone")
          this.push(aid, { kind: "note", id: `m_${e.id}`, text: `merge undone — ${e.data.files?.join(", ") ?? ""} unmerged again`, ts: e.ts })
        if (aid && (e.data.status === "merged" || e.data.status === "failed" || e.data.status === "conflict")) {
          const text =
            e.data.status === "merged"
              ? e.data.files?.length
                ? `merged ${e.data.files.length} file${e.data.files.length === 1 ? "" : "s"} (+${e.data.added ?? 0} −${e.data.removed ?? 0}) into the project`
                : "nothing to merge"
              : `merge ${e.data.status}: ${e.data.detail ?? ""}`
          this.push(aid, { kind: e.data.status === "merged" ? "note" : "error", id: `m_${e.id}`, text, ts: e.ts })
        }
        break
      }
      case "workspace.removed":
        if (aid) this.workspaces.delete(aid)
        break
      case "workspace.reverted":
        if (aid) this.push(aid, { kind: "note", id: `rv_${e.id}`, text: `you rejected a change in ${e.data.file} (reverted)`, ts: e.ts })
        break
      case "learn.offered": {
        const d = e.data
        this.learnOffers.set(d.offerId, {
          offerId: d.offerId,
          text: d.text,
          target: d.target,
          source: d.source,
          ts: this.learnOffers.get(d.offerId)?.ts ?? e.ts,
          ...(d.rule ? { rule: d.rule } : {}),
          ...(d.skill ? { skill: d.skill } : {}),
          ...(d.by ? { by: d.by } : {}),
          ...(aid ? { agentId: aid } : {}),
        })
        break
      }
      case "learn.resolved": {
        this.learnOffers.delete(e.data.offerId)
        const where = this.orchestratorId ?? aid
        if (where && e.data.status !== "dismissed" && e.data.text)
          this.push(where, {
            kind: "note",
            id: `l_${e.id}`,
            text: e.data.status === "applied" ? `learned: ${e.data.text}${e.data.where ? ` (${e.data.where})` : ""}` : `unlearned: ${e.data.text}`,
            ts: e.ts,
          })
        break
      }
      case "lease.claimed": {
        const w = aid ? this.workspaces.get(aid) : undefined
        if (w) w.leases.push({ leaseId: e.data.leaseId, globs: e.data.globs, exclusive: e.data.exclusive })
        break
      }
      case "lease.released":
        for (const w of this.workspaces.values()) w.leases = w.leases.filter((l) => l.leaseId !== e.data.leaseId)
        break
      case "review.requested": {
        const w = aid ? this.workspaces.get(aid) : undefined
        if (w) w.review = { status: "requested", reviewer: e.data.reviewer }
        break
      }
      case "review.verdict": {
        const w = this.workspaces.get(e.data.author)
        if (w) w.review = { status: e.data.verdict, reviewer: e.data.reviewer, notes: e.data.notes }
        if (aid)
          this.push(aid, {
            kind: "note",
            id: `r_${e.id}`,
            text: `review: ${e.data.verdict === "approve" ? "approved" : "changes requested"} — ${e.data.notes.split("\n")[0]}`,
            ts: e.ts,
          })
        break
      }
      case "task.updated": {
        const t = this.tasks.get(e.data.taskId)
        if (t) {
          if (e.data.title) t.title = e.data.title
          if (e.data.description) t.note = e.data.description
          if (e.data.acceptance !== undefined) t.acceptance = e.data.acceptance || undefined
          if (e.data.deps) t.deps = e.data.deps
          if (e.data.agent !== undefined) t.agent = e.data.agent || undefined
          if (e.data.order !== undefined) t.order = e.data.order
        }
        break
      }
      case "task.plan":
        this.plan = { planId: e.data.planId, status: e.data.status, notes: e.data.notes }
        break
      case "task.spec": {
        const d = e.data
        // a status update (approved, green, …) keeps what the proposal brought
        const prev = this.spec?.specId === d.specId ? this.spec : undefined
        this.spec = {
          specId: d.specId,
          status: d.status,
          markdown: d.markdown ?? prev?.markdown ?? "",
          tests: d.tests ?? prev?.tests ?? [],
          command: d.command ?? prev?.command ?? "",
          red: d.red ?? prev?.red,
          notes: d.notes,
          protected: d.protected ?? prev?.protected,
          ts: prev?.ts ?? e.ts,
        }
        break
      }
      case "plandoc.updated": {
        const d = e.data
        const edit = { version: d.version, section: d.section, by: d.by, at: e.ts, op: d.op }
        this.planDoc = { version: d.version, text: d.text, edits: [...(this.planDoc?.edits ?? []), edit].slice(-100) }
        break
      }
      case "error":
        if (aid) this.push(aid, { kind: "error", id: `e_${e.id}`, text: e.data.message, ts: e.ts })
        break
      case "orch.note":
        if (aid) this.push(aid, { kind: "note", id: `n_${e.id}`, text: e.data.text, ts: e.ts })
        break
      // `/btw` side answers never enter the agent's feed; only their cost counts (under the agent, as btw)
      case "btw.answered": {
        const c = e.data.costUsd ?? 0
        const target = this.agents.get(e.data.agentId)
        if (c > 0) {
          this.totals.costUsd += c
          if (target) target.btwUsd = (target.btwUsd ?? 0) + c
        }
        break
      }
      default:
        break
    }
    this.bump(aid)
  }

  snapshot(): Snapshot {
    return {
      runId: this.runId,
      projectRoot: this.projectRoot,
      projectName: this.projectName,
      branch: this.branch,
      mode: this.mode,
      leadModel: this.leadModel,
      leadEffort: this.leadEffort,
      autonomy: this.autonomy,
      ...(this.budgetUsd ? { budgetUsd: this.budgetUsd } : {}),
      ...(this.title ? { title: this.title } : {}),
      orchestratorId: this.orchestratorId,
      agents: [...this.agents.values()],
      tasks: [...this.tasks.values()],
      approvals: [...this.approvals.values()],
      questions: [...this.questions.values()],
      learnOffers: [...this.learnOffers.values()],
      ...(this.planDoc ? { planDoc: { ...this.planDoc, edits: [...this.planDoc.edits] } } : {}),
      bus: this.bus.slice(-200),
      totals: { ...this.totals },
      lastSeq: this.lastSeq,
      workspaces: Object.fromEntries(this.workspaces),
      viewers: this.viewers,
      ...(this.leftovers.size ? { leftovers: [...this.leftovers.values()] } : {}),
      ...(this.quota.size ? { quota: [...this.quota.values()] } : {}),
    }
  }

  /** Tasks in plan order (user reordering first, creation order otherwise). */
  orderedTasks(): TaskView[] {
    return [...this.tasks.values()]
      .map((t, i) => ({ t, k: t.order ?? i }))
      .sort((a, b) => a.k - b.k)
      .map((x) => x.t)
  }

  running(): AgentView[] {
    return [...this.agents.values()].filter((a) => a.status === "busy" || a.status === "awaiting_approval")
  }

  /** Workers in spawn order (everything but the orchestrator). */
  workers(): AgentView[] {
    return [...this.agents.values()].filter((a) => !a.isOrchestrator && a.status !== "exited")
  }

  findAgent(ref: string): AgentView | undefined {
    if (this.agents.has(ref)) return this.agents.get(ref)
    const lower = ref.toLowerCase()
    for (const a of this.agents.values()) if (a.name.toLowerCase() === lower && a.status !== "exited") return a
    for (const a of this.agents.values()) if (a.name.toLowerCase() === lower) return a
    return undefined
  }
}

function stripUndefined<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Partial<T> = {}
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v
  return out
}

/** Forecast samples kept from the event stream (fed by RunState.apply; the math is in forecast.ts). */
export class Forecaster {
  cost: Sample[] = []
  progress = new Map<string, Sample[]>()
  /** When each agent's current work began (spawn, or the turn after it was idle). */
  workStart = new Map<string, number>()
  /** Typical durations by adapter (set by the daemon from earlier runs). */
  priors = new Map<string, EtaPrior>()
  budgetUsd?: number

  observe(state: RunState, e: BatonEvent): void {
    const id = e.agentId
    switch (e.type) {
      case "agent.spawned":
        if (id) this.workStart.set(id, e.ts)
        break
      case "turn.started": {
        if (!id) break
        // a new piece of work after the last one finished: progress starts over
        const s = this.progress.get(id)
        if (!this.workStart.has(id) || (s?.at(-1)?.value ?? 0) >= 1) {
          this.workStart.set(id, e.ts)
          this.progress.delete(id)
        }
        break
      }
      case "plan.updated": {
        if (!id) break
        const total = e.data.entries.length
        if (!total) break
        const done = e.data.entries.filter((x) => x.status === "completed").length
        push(this.progressOf(id), { ts: e.ts, value: done / total })
        break
      }
      case "usage.updated":
        push(this.cost, { ts: e.ts, value: state.totals.costUsd })
        break
    }
  }

  private progressOf(id: string): Sample[] {
    let s = this.progress.get(id)
    if (!s) {
      s = []
      this.progress.set(id, s)
    }
    return s
  }

  eta(state: RunState, agentId: string, now = Date.now()): AgentEta {
    const a = state.agents.get(agentId)
    const start = this.workStart.get(agentId) ?? a?.startedAt ?? now
    return estimateEta(this.progress.get(agentId) ?? [], now, start, a ? this.priors.get(a.adapter) : undefined)
  }

  forecast(state: RunState, now = Date.now()): RunForecast {
    const agents: Record<string, AgentEta> = {}
    const busy: AgentEta[] = []
    for (const [id, a] of state.agents) {
      if (a.status === "exited") continue
      const e = this.eta(state, id, now)
      agents[id] = e
      if (a.status === "busy" || a.status === "awaiting_approval") busy.push(e)
    }
    return forecastRun({
      costSamples: this.cost,
      costUsd: state.totals.costUsd,
      budgetSpentUsd: state.budgetSpentUsd,
      now,
      budgetUsd: this.budgetUsd,
      busy,
      agents,
    })
  }
}

function push(list: Sample[], s: Sample) {
  const last = list.at(-1)
  if (last && last.value === s.value) return
  list.push(s)
  if (list.length > MAX_SAMPLES) list.splice(0, list.length - MAX_SAMPLES)
}
