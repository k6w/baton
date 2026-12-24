/**
 * Baton Control Protocol — JSON-RPC 2.0 between clients (TUI, CLI, SDK users) and batond,
 * newline-delimited over a Unix domain socket (or WebSocket).
 */
import type { DetectResult, EffortLevel, ModelDetail } from "./adapter.ts"
import type { AgentInfo, AgentStatus, BatonEvent, BusKind, Delivery, PermissionOption, Question, TaskState, ToolKind } from "./events.ts"

export const CONTROL_PROTOCOL_VERSION = 1

/** Error codes of the control protocol (JSON-RPC `error.code`); `error.data.kind` names them too. */
export const ControlErrorCode = {
  /** Missing / malformed parameters. */
  InvalidParams: -32602,
  /** Generic failure. */
  Failed: -32000,
  /** No such agent / task / run / request. */
  NotFound: -32004,
  /** The thing exists but can't do that now (agent not running, session closed). */
  Unavailable: -32010,
  /** Conflicts with the current state (limits, budget, a merge in progress…). */
  Conflict: -32009,
  /** The client speaks a newer protocol than this daemon. */
  VersionMismatch: -32011,
} as const
export type ControlErrorKind = keyof typeof ControlErrorCode

/** A read-only share link of the web view (the token itself is never listed). */
export interface RemoteShareInfo {
  id: string
  /** Who it's for: viewers show up under this name. */
  name: string
  sharedBy: string
  createdAt: number
  expiresAt: number
  maxViewers: number
  /** Browsers watching through it now. */
  watching?: number
}

/** Speech to text for the message box: what does it, and whether it can start now. */
export interface DictationStatus {
  /** setup: the local engine must be downloaded first (`offer`) · unsupported: no local engine for this platform. */
  state: "ready" | "setup" | "installing" | "unsupported" | "off"
  engine: "local" | "command" | "endpoint"
  /** Only with `setup`: the user chose not to install it. Say so, and show `offer` only when they ask for it. */
  declined?: true
  /** Only with `setup`: nobody on this machine was told about dictation yet (they updated, or installed another way). Mention it once, then `dictation.seen`. */
  news?: true
  /** Where recordings are turned into text: "this machine", "your own command" or the endpoint's host. */
  where: string
  maxSeconds: number
  /** Words can appear while they are spoken (`dictation.live`); otherwise a recording is transcribed when it ends. */
  live?: true
  /** The configured microphone (terminal app only). */
  device?: string
  model?: { id: string; title: string; blurb: string }
  /** The models to choose from and what each would download: `bytes` is what is still missing (0 = already here). Also when ready, unless the config names the model. */
  offer?: {
    dir: string
    engine: { name: string; license: string; source: string }
    models: { id: string; title: string; blurb: string; license: string; source: string; bytes: number; hosts: string[] }[]
  }
  /** A download is running; while `state` is ready, for another model than the one in use. */
  progress?: { done: number; total: number }
  /** Why the last download failed. */
  error?: string
}

/** How a message from the composer reaches a busy agent. */
export type InputDelivery = "auto" | "steer" | "queue"

/** Required params per method (validated before handlers run). */
export const REQUIRED_PARAMS: Partial<Record<string, string[]>> = {
  hello: ["client", "version"],
  "input.submit": ["text"],
  "agent.spawn": ["adapter"],
  "agent.prompt": ["agentId", "text"],
  "agent.interrupt": ["agentId"],
  "agent.kill": ["agentId"],
  "agent.rename": ["agentId"],
  "agent.sleep": ["agentId"],
  "btw.ask": ["question"],
  "btw.close": ["threadId"],
  "dictation.setup": ["consent"],
  "dictation.transcribe": ["wav"],
  "dictation.live": ["id", "at"],
  "process.kill": ["agentId", "pid"],
  "leftovers.resolve": ["batchId", "end"],
  "leftovers.end": ["pid"],
  "agent.takeover": ["agentId"],
  "agent.handback": ["agentId"],
  "run.fork": ["seq"],
  "bus.send": ["to", "body"],
  "permission.respond": ["agentId", "requestId"],
  "question.answer": ["agentId", "requestId"],
  "run.mode": ["mode"],
  "run.autonomy": ["mode"],
  "run.budget": ["usd"],
  "workspace.merge": ["agentId"],
  "workspace.sync": ["agentId"],
  "workspace.diff": ["agentId"],
  "preview.merge": ["agentId"],
  "preview.fork": ["seq"],
  "preview.autonomy": ["mode"],
  "preview.agent": ["agentId"],
  "workspace.revertHunk": ["agentId", "file", "hunkIndex"],
  "review.request": ["agentId"],
  "plan.decide": ["approved"],
  "spec.decide": ["approved"],
  "spec.edit": ["markdown"],
  "task.edit": ["taskId"],
  "task.add": ["title"],
  "run.export": ["runId", "format"],
  "run.resume": ["runId"],
  "run.meta": ["runId"],
  "project.move": ["to"],
  "learn.apply": ["offerId"],
  "learn.dismiss": ["offerId"],
  "learn.undo": ["id"],
  "plandoc.note": ["text"],
  "events.unsubscribe": ["subscriptionId"],
  "agents.pick": ["task"],
  "agents.models": ["adapter"],
}

/** Map an error message to a control error kind (handlers throw plain Errors). */
export function classifyError(message: string): ControlErrorKind {
  if (/^(no|unknown) (agent|task|run|pending|request|workspace|adapter|recipe|subscription)\b|not found|doesn't exist|no such/i.test(message)) return "NotFound"
  if (/not running|is closed|has exited|already (answered|resolved)|not available|disabled/i.test(message)) return "Unavailable"
  if (/limit reached|budget|in progress|conflict|already running|depth limit/i.test(message)) return "Conflict"
  if (/required|invalid|must be|expected|usage:/i.test(message)) return "InvalidParams"
  return "Failed"
}

export interface AgentView extends AgentInfo {
  status: AgentStatus
  statusDetail?: string
  startedAt: number
  /** When the current turn started (for the elapsed timer). */
  turnStartedAt?: number
  usage: {
    input: number
    cachedInput: number
    output: number
    reasoning: number
    costUsd: number
    /** Context window in use / its size / the share in use (0..100), when the agent reports them. */
    contextTokens?: number
    contextLimit?: number
    contextPct?: number
  }
  /** Spent on `/btw` side questions to this agent (also in the run's total; not in `usage`). */
  btwUsd?: number
  toolCalls: number
  diff: { added: number; removed: number }
  sessionId?: string
  /** 0..1 from the agent's plan, if any. */
  progress?: number
  /** The agent's own todo list (its latest plan), in its order. */
  planEntries?: { content: string; status: "pending" | "in_progress" | "completed"; priority?: "high" | "medium" | "low" }[]
  /** Timestamp of the agent's latest event (for stall detection / "last active"). */
  lastEventAt?: number
  /** Conflict prevention paused it: it waits for `agentId`'s overlapping change (`lines`: "a.ts 10-14"). */
  waitingOn?: { agentId: string; files: string[]; lines?: string; since: number }
  /** Watchdog flag (stalled / looping). */
  attention?: { reason: "stalled" | "looping" | "scope"; detail?: string; ts: number }
  lastActivity?: string
  /** Its latest checkpoint ("where I am"): when, whether Baton wrote it (auto), its first lines. */
  checkpoint?: { at: number; auto?: boolean; note: string }
}

export interface PendingApproval {
  agentId: string
  requestId: string
  title: string
  kind?: ToolKind
  detail?: string
  /** Full command text being approved (title may be cut). */
  command?: string
  cwd?: string
  options: PermissionOption[]
  ts: number
  /** The rule "always allow" would save (the agent's own suggestion). */
  rule?: { kinds?: string[]; match?: string }
  /** A plan waiting for approval (`detail` is the plan): approve = carry it out, deny = ask for changes. */
  plan?: boolean
}

/** A question an agent is waiting on the user to answer. */
export interface PendingQuestion {
  agentId: string
  requestId: string
  toolCallId?: string
  questions: Question[]
  ts: number
}

export interface TaskView {
  taskId: string
  title: string
  state: TaskState
  owner?: string
  deps: string[]
  note?: string
  files?: string[]
  acceptance?: string
  /** What the worker must not touch. */
  boundaries?: string[]
  /** Plain-language conditions that make the task done. */
  doneWhen?: string[]
  /** "screenshots": the result must carry UI evidence. */
  evidence?: "screenshots" | "none"
  /** Preferred agent (adapter or profile) set by the user. */
  agent?: string
  /** Position in the plan; tasks without one keep creation order. */
  order?: number
}

export interface BusMessageView {
  messageId: string
  ts: number
  from: string
  to: string
  kind: BusKind
  body: string
  delivery: Delivery
  delivered?: boolean
  /** The message this one answers, when the sender said so. */
  replyTo?: string
  /** A worker result's stored full text (`bus.full`). */
  resultId?: string
  /** Characters cut out of `body`: `bus.full` returns the whole text. */
  omitted?: number
}

export interface Snapshot {
  runId: string
  projectRoot: string
  projectName: string
  branch?: string
  mode: string
  /** The lead model chosen before the lead exists (applies when it starts). */
  leadModel?: string
  /** The lead effort chosen before the lead exists (applies when it starts). */
  leadEffort?: string
  autonomy?: "normal" | "ask" | "auto" | "yolo"
  /** The run budget set for this run (budget.set), when one was. */
  budgetUsd?: number
  /** What the run is about (run.title). */
  title?: string
  orchestratorId?: string
  agents: AgentView[]
  tasks: TaskView[]
  approvals: PendingApproval[]
  /** Open questions to the user. */
  questions?: PendingQuestion[]
  bus: BusMessageView[]
  totals: {
    toolCalls: number
    messages: number
    added: number
    removed: number
    costUsd: number
    input: number
    output: number
  }
  lastSeq: number
  /** Per-agent workspace state (worktree, unmerged files, merge / review status). */
  workspaces?: Record<string, unknown>
  viewers?: { name: string; via: string; readOnly?: boolean }[]
  /** Programs agents left running that wait for the user (leftovers.found not yet resolved). */
  leftovers?: {
    batchId: string
    agentId?: string
    agent: string
    procs: { pid: number; name: string; rss: number; started?: number; ports?: number[] }[]
    ts: number
  }[]
  /** The team's PLAN doc (plan_read / plan_edit), once there is one. */
  planDoc?: PlanDocView
  /** Open "turn this into a rule?" offers (learning from corrections). */
  learnOffers?: LearnOfferView[]
  /** Rate limits / quota per vendor, as the agents last reported them. */
  quota?: QuotaView[]
}

/** A vendor's rate limits / quota as last reported (quota.updated, windows merged by id). */
export interface QuotaView {
  vendor: string
  windows: { id: string; label?: string; usedPct: number; windowMins?: number; resetsAt?: number }[]
  status?: "ok" | "warning" | "limited"
  plan?: string
  ts: number
}

/** One change to the team's PLAN doc: who, when, which section ("*" = the whole doc), the version it made. */
export interface PlanDocEdit {
  version: number
  section: string
  by: string
  at: number
  op: "seed" | "append" | "replace" | "note" | "user"
}

/** The team's PLAN doc as clients see it. `edits`: newest last (the latest 100). */
export interface PlanDocView {
  version: number
  text: string
  edits: PlanDocEdit[]
}

/** An open offer to turn one of the user's corrections into a rule (see `learn.offered`). */
export interface LearnOfferView {
  offerId: string
  /** The proposed rule. */
  text: string
  target: "note" | "skill" | "rule"
  rule?: { key: "commit_forbid" | "commit_require" | "forbid_paths"; value: string }
  skill?: string
  source: { kind: string; quote: string; agent?: string; file?: string; context?: string }
  /** The agent the correction was about (envelope agentId). */
  agentId?: string
  by?: string
  ts: number
}

/** A rule learned from a correction (.baton/learned.json), as `learn.list` returns it. */
export interface LearnedRuleView {
  id: string
  date: string
  text: string
  target: "note" | "skill" | "rule"
  where: string
  source: { kind: string; quote: string; agent?: string; file?: string; context?: string }
}

export interface DigestItem {
  agentId?: string
  agent: string
  detail?: string
  ts: number
}

/** What happened in a run since a moment, and what waits on the user now (kernel `digest()`). */
export interface RunDigest {
  since: number
  until: number
  durationMs: number
  merged: (DigestItem & { files: number })[]
  failed: DigestItem[]
  /** Results that came back ok (worker → lead). */
  completed: DigestItem[]
  reviews: (DigestItem & { verdict: "approve" | "changes_requested"; reviewer: string })[]
  spawned: DigestItem[]
  exited: DigestItem[]
  costUsd: number
  /** Open now (asked at any time, not yet answered). */
  questionsWaiting: DigestItem[]
  approvalsWaiting: DigestItem[]
  planWaiting: boolean
  budget: { scope: string; usedUsd: number; limitUsd: number; exceeded: boolean }[]
  /** Nothing happened and nothing waits. */
  empty: boolean
  /** One line: "In 18 min: 2 merged · 1 failed (codex-2: tests) · $0.84 · 1 question waiting". */
  headline: string
}

export interface SpawnParams {
  adapter: string
  name?: string
  model?: string
  /** Reasoning effort (low … max) for agents that support it. */
  effort?: string
  role?: string
  label?: string
  prompt?: string
  cwd?: string
  parentId?: string
  approval?: "ask" | "auto-edit" | "auto" | "yolo"
  options?: Record<string, unknown>
  /** worktree (own git worktree) | shared (work in `cwd` / the project directly). */
  isolation?: "worktree" | "shared"
  /** Plan task this agent is assigned to. */
  taskId?: string
  /** Difficulty tier → model via [routing] (ignored when model is set). */
  tier?: "small" | "medium" | "large"
  /** Extra instructions for this agent only (added to its system prompt). */
  instructions?: string
  /** Skills it starts with (names from the catalog; it loads them with load_skill). */
  skills?: string[]
  /** Files / globs it owns: claimed for it, so others are warned off. */
  files?: string[]
  /** A command that must pass before its result counts as done (Baton runs it). */
  acceptance?: string
  /** read-only: may not edit files (enforced by Baton's policy, even in yolo). */
  access?: "read-only" | "write"
  /** plan: starts read-only and asks you to approve its plan before it changes anything. */
  mode?: "normal" | "plan"
  /**
   * Auto-review loop: its result goes to a reviewer first; changes requested go back to it until
   * approved (or workspace.review_loop.max_rounds). false opts out of a configured loop.
   */
  review?: boolean
}

export interface ControlMethods {
  hello: {
    /** `user`: the human behind this client (shared runs show who is watching and who did what). */
    params: { client: string; version: number; user?: string }
    result: { daemonVersion: string; protocol: number; runId: string; projectRoot: string; pid: number }
  }
  "state.snapshot": { params: Record<string, never> | undefined; result: Snapshot }
  "events.subscribe": {
    /**
     * `slim` (with `fromSeq: 0` and no filter): for a client that only folds the events into a
     * `RunState`: history comes without the output and tokens that state would drop again.
     */
    params: { fromSeq?: number; types?: string[]; agentId?: string; slim?: boolean }
    /** `replay`: the backlog from `fromSeq` follows in paced pages, ended by `events.replayed`. */
    result: { subscriptionId: string; lastSeq: number; replay?: boolean }
  }
  "events.unsubscribe": { params: { subscriptionId: string }; result: { ok: true } }
  "events.query": {
    /** `runId`: any run of this project (default: the current one). */
    params: { runId?: string; fromSeq?: number; toSeq?: number; types?: string[]; agentId?: string; limit?: number }
    result: { events: BatonEvent[] }
  }
  /** Submit a line from the main input; handles @mentions, /commands and orchestrator routing. */
  "input.submit": {
    /** `delivery` for messages to a busy agent: `steer` into the running turn, `queue` until it ends, `auto` (default) = steer when the adapter can. */
    /** `plain`: the text is a message, never a /command, !interrupt, !!shell or @mention (it starts with pasted content). */
    params: { text: string; delivery?: InputDelivery; plain?: boolean }
    result: {
      routedTo: string[]
      command?: string
      output?: string
      inputIds?: string[]
      /** `!!command`: what ran in the project root and what it printed (`exitCode` null = killed / didn't start). */
      shell?: { command: string; output: string; exitCode: number | null; timedOut: boolean; durationMs: number }
    }
  }
  /** Withdraw a message the agent has not received yet (a queued one; a steer is already with the agent). */
  "input.cancel": { params: { inputId: string }; result: { ok: true } }
  /** Change the text of a message the agent has not received yet. */
  "input.edit": { params: { inputId: string; text: string }; result: { ok: true } }
  "agent.spawn": { params: SpawnParams; result: AgentInfo }
  "agent.prompt": { params: { agentId: string; text: string; delivery?: Delivery; from?: string }; result: { ok: true } }
  "agent.interrupt": { params: { agentId: string }; result: { ok: true } }
  "agent.kill": { params: { agentId: string }; result: { ok: true } }
  "agent.rename": { params: { agentId: string; name?: string; label?: string }; result: { ok: true } }
  /** Take the wheel: park a worker (session closed, nothing wakes it) so the user can drive its native session. */
  "agent.takeover": { params: { agentId: string }; result: { agentId: string; name: string; adapter: string; sessionId: string; cwd: string } }
  /** Give a taken-over worker back to Baton (its session resumes on the next message). */
  "agent.handback": { params: { agentId: string }; result: { ok: boolean } }
  "agents.detect": { params: { refresh?: boolean } | undefined; result: { adapters: (DetectResult & { id: string; displayName: string })[] } }
  /** Models an agent offers (an adapter id or a configured profile): for pickers and completion. */
  "agents.models": { params: { adapter: string }; result: { models: string[]; details?: ModelDetail[]; efforts?: EffortLevel[] } }
  "bus.send": {
    params: { from?: string; to: string; body: string; kind?: BusKind; delivery?: Delivery }
    result: { messageId: string }
  }
  /** `reason`: why the user denied it (told to the agent; Baton may offer to learn a rule from it). */
  "permission.respond": { params: { agentId: string; requestId: string; optionId: string | null; reason?: string }; result: { ok: true } }
  /** Answer an agent's question: question text → label(s) or free text; `answers: null` declines. */
  "question.answer": { params: { agentId: string; requestId: string; answers: Record<string, string> | null }; result: { ok: true } }
  "run.mode": { params: { mode: string }; result: { ok: true } }
  /** Start (or report) the web view. `qr` is the open URL as a QR code drawn in text. */
  "remote.start": {
    params:
      | {
          lan?: boolean
          port?: number
          rotate?: boolean
          tls?: boolean
          tailscale?: boolean
          /** The web view is the session's interface: a session-bound daemon lives as long as a page is open. */
          session?: boolean
          /** The link is for the desktop shortcut: the browser it pairs replaces the one of the last click. */
          launcher?: boolean
        }
      | undefined
    result: {
      url: string
      /** The shared link token in the fragment ("legacy link"); without a fragment once that is revoked. */
      openUrl: string
      lanUrls: string[]
      lan: boolean
      /** The one-time pairing link (`pairUrl`) as a QR code. */
      qr: string[]
      /** Opens the web view and pairs that device; works once, for 10 minutes. */
      pairUrl: string
      /** The same link by 127.0.0.1: opened on the daemon's machine, the browser gets full control. */
      localPairUrl: string
      pairCode: string
      pairExpiresAt: number
      tls?: boolean
      fingerprint?: string
      publicUrl?: string
    }
  }
  "remote.stop": { params: Record<string, never> | undefined; result: { ok: true } }
  /** Devices paired with the web view, and whether the shared (legacy) link still works. */
  "remote.devices": {
    params: Record<string, never> | undefined
    result: {
      devices: { id: string; name: string; createdAt: number; lastSeen: number }[]
      legacy: boolean
      /** Read-only share links still working, and how many browsers watch through each now. */
      shares?: RemoteShareInfo[]
    }
  }
  /** Make a read-only share link (starts the web view if needed). `expires`: "2h", "30m", … */
  "remote.share": {
    params: { name?: string; expires?: string; maxViewers?: number; sharedBy?: string; lan?: boolean; tls?: boolean; tailscale?: boolean } | undefined
    result: { url: string; qr: string[]; share: RemoteShareInfo; expiresIn: string; warnings: string[] }
  }
  /** Sign out one device, one share link, the legacy link, or everything (`all`). */
  "remote.revoke": {
    params: { deviceId?: string; shareId?: string; legacy?: boolean; all?: boolean } | undefined
    result: { ok: boolean; revoked: number }
  }
  "remote.rename": { params: { deviceId: string; name: string }; result: { ok: boolean } }
  /** Serve this Baton team as an A2A agent (other agents send it tasks). */
  "a2a.start": {
    params: { port?: number; host?: string; publicUrl?: string; noToken?: boolean; rotate?: boolean; allowPrivatePush?: boolean } | undefined
    result: { url: string; port: number; token?: string }
  }
  "a2a.stop": { params: Record<string, never> | undefined; result: { ok: true } }
  /** Track record per agent (adapter · model) and task kind, from this project's runs. */
  "scorecards.get": {
    params: Record<string, never> | undefined
    result: {
      rows: {
        key: string
        adapter: string
        model?: string
        kind: string
        agents: number
        merged: number
        mergeFailed: number
        approved: number
        changesRequested: number
        failedTurns: number
        interrupted: number
        costUsd: number
        score: number
        costPerSuccess?: number
      }[]
    }
  }
  "agents.pick": {
    params: { task: string; candidates?: string[] }
    result: { kind: string; picks: { adapter: string; model?: string; tier?: string; score: number; costPerSuccess?: number; why: string }[] }
  }
  /** Set the run-wide autonomy level. `live` = agents switched in place; `pending` = agents that keep their sandbox until restarted. */
  "run.autonomy": { params: { mode: "normal" | "ask" | "auto" | "yolo" }; result: { mode: string; live: string[]; pending: string[] } }
  /** Set (or raise) the run budget for this run only (`/budget <usd>`). */
  "run.budget": { params: { usd: number }; result: { runUsd: number; spentUsd: number } }
  "workspace.merge": { params: { agentId: string }; result: { status: string; files: string[]; detail?: string } }
  "workspace.sync": { params: { agentId: string }; result: { clean: boolean; conflicts: string[] } }
  "workspace.diff": { params: { agentId: string; paths?: string[] }; result: { patch: string } }
  /** Read-only previews for the command palette: what an action would do, nothing changed. */
  "preview.merge": { params: { agentId: string }; result: MergePreview }
  "preview.fork": { params: { runId?: string; seq: number; agents?: string[] }; result: ForkPreview }
  "preview.autonomy": { params: { mode: "normal" | "ask" | "auto" | "yolo" }; result: AutonomyPreview }
  "preview.agent": { params: { agentId: string }; result: AgentPreview }
  /** The full text of a bus message the bus clipped (a long result, a long message). */
  "bus.full": { params: { messageId?: string; resultId?: string }; result: { text: string; resultId?: string; omitted?: number } }
  /**
   * Reject one hunk of a worker's changes: reverse-apply it in the worker's worktree. `file` and
   * `hunkIndex` address it in the `workspace.diff` patch; `expect` (the hunk's body lines as shown)
   * guards against a diff that moved on since.
   */
  "workspace.revertHunk": {
    params: { agentId: string; file: string; hunkIndex: number; expect?: string[] }
    result: { file: string; removed: number; added: number }
  }
  "review.request": { params: { agentId: string; reviewer?: string }; result: { reviewer: string } }
  /**
   * While-you-were-away digest of the current run since `since` (ms epoch): merges, failures,
   * results, reviews, cost, and what waits on you now. `text`: the digest as a few lines.
   */
  "run.digest": { params: { since: number; runId?: string }; result: { digest: RunDigest; text: string } }
  /**
   * Poll the team: the same read-only question to several agents (default: every live worker;
   * `fresh`: that many new read-only agents, stopped afterwards). Resolves when all answered or at the timeout.
   */
  "team.poll": {
    params: { question: string; agents?: string[]; fresh?: number; adapters?: string[]; timeoutMs?: number }
    result: {
      pollId: string
      question: string
      answers: { agent: string; adapter: string; model?: string; status: "answered" | "failed" | "no_answer"; text: string; ms?: number }[]
      /** The answers side by side as markdown. */
      text: string
    }
  }
  "recipes.list": {
    params: Record<string, never> | undefined
    /** `steps`: the numbered steps of the recipe's template, for previews. */
    result: { recipes: { name: string; title: string; description: string; agents: string; source: string; steps: string[] }[] }
  }
  "runs.list": {
    params: { limit?: number } | undefined
    result: {
      runs: {
        runId: string
        startedAt: number
        /** Its last event: a resumed run is as recent as what was last said in it. */
        lastActiveAt: number
        endedAt?: number
        title: string
        agents: number
        adapters: string[]
        costUsd: number
        toolCalls: number
        added: number
        removed: number
        merged: number
        current: boolean
        agentNames: string[]
        /** The name the user gave the run, if any. */
        name?: string
        pinned?: boolean
        /** Its lead was still up when it ended (plain `baton` continues it). */
        unfinished?: boolean
        /** This run continued an earlier run (plain `baton` auto-resumed it). */
        continued?: boolean
        /** Runs folded into this one: earlier parts of the same conversation (older versions resumed into a new run). */
        earlier?: string[]
      }[]
    }
  }
  /** Rename (`name: null` or "" clears it) and/or pin a past run; pinned runs list first. */
  "run.meta": { params: { runId: string; name?: string | null; pinned?: boolean }; result: { name?: string; pinned?: boolean } }
  "run.export": { params: { runId: string; format: "md" | "jsonl" | "html"; redact?: boolean }; result: { text: string } }
  "run.resume": { params: { runId: string }; result: { agents: string[] } }
  /** New workers branched from event `seq` of a run (default: this one): native session forks where the adapter can, else a transcript summary. */
  "run.fork": {
    params: { runId?: string; seq: number; agents?: string[]; note?: string }
    result: { agents: { name: string; mode: "native" | "summary"; from: string }[] }
  }
  /** Worktrees (paths, branches) the daemon's agents are using, adopted ones included: `baton gc` keeps off them. */
  "workspaces.inUse": { params: Record<string, never> | undefined; result: { paths: string[]; branches: string[] } }
  /** `/clean`: free disk (left-over worktrees, merged branches, old artifacts and history); `summary` is one line, `lines` the details. */
  "storage.clean": { params: { dryRun?: boolean } | undefined; result: { summary: string; lines: string[] } }
  "plan.decide": { params: { approved: boolean; notes?: string }; result: { ok: boolean } }
  /** Spec-first: approve the proposed spec and its tests, or request changes (`notes` go back to the lead). */
  "spec.decide": { params: { approved: boolean; notes?: string }; result: { ok: boolean } }
  /** Spec-first: replace the proposed SPEC.md text (the user edited it) before deciding. */
  "spec.edit": { params: { markdown: string }; result: { ok: boolean } }
  "task.edit": {
    params: {
      taskId: string
      title?: string
      description?: string
      acceptance?: string
      deps?: string[]
      agent?: string
      /** Move the task one place up / down in the plan. */
      move?: "up" | "down"
      cancel?: boolean
    }
    result: { ok: true }
  }
  /** Add a task to the plan (the user's own step). */
  "task.add": { params: { title: string; description?: string; deps?: string[]; agent?: string; acceptance?: string }; result: { taskId: string } }
  "config.get": { params: { key?: string } | undefined; result: { config: unknown; provenance?: Record<string, string> } }
  /** Re-read config files (after the settings screen wrote them). */
  "config.reload": { params: Record<string, never> | undefined; result: { errors: string[] } }
  /**
   * Stop the daemon. `update`: Baton was updated — let busy agents finish their turn (up to
   * `drainMs`; `interrupt` stops them right away), remember the run so the next daemon resumes
   * it, and tell clients to reconnect to the new version (`daemon.closing` with reason "update").
   */
  "daemon.shutdown": {
    params: { update?: { version: string; drainMs?: number; interrupt?: boolean } } | undefined
    result: { ok: true; runId?: string; busy?: string[] }
  }
  /**
   * Leave the team running in the background: the daemon stops shutting itself down when its
   * interactive client goes away (`/detach`, `daemon.background`). It lasts until the daemon stops.
   */
  "daemon.detach": { params: Record<string, never> | undefined; result: { ok: true } }
  /** Memory per agent (its process tree), sampled every 10 s while some client keeps asking (`watch`). */
  "resources.snapshot": { params: { watch?: boolean } | undefined; result: ResourcesSnapshot }
  /** Put an idle worker to sleep now (the idle-sleep path: session closed, wakes on the next message). */
  "agent.sleep": { params: { agentId: string }; result: { ok: boolean; reason?: string } }
  /** `/btw`: a side question to an agent's context (default: the lead); the answer streams as btw.* events. */
  "btw.ask": {
    params: { question: string; target?: string; threadId?: string }
    result: { btwId: string; threadId: string; agentId: string; agent: string; path: "fork" | "digest" }
  }
  "btw.close": { params: { threadId: string }; result: { ok: boolean } }
  "dictation.status": { params: Record<string, never> | undefined; result: DictationStatus }
  /** Download the local speech engine. `consent`: the user saw `offer` and agreed; anything but true is refused. */
  "dictation.setup": { params: { consent: boolean; model?: string }; result: DictationStatus }
  /** The user saw that dictation exists: `news` is not in the status again. */
  "dictation.seen": { params: Record<string, never> | undefined; result: { ok: true } }
  "dictation.cancel": { params: Record<string, never> | undefined; result: { ok: boolean } }
  /** Delete the downloaded engine and models. */
  "dictation.remove": { params: Record<string, never> | undefined; result: { freed: number } }
  /** Recording began: load the model while the user speaks. */
  "dictation.warm": { params: Record<string, never> | undefined; result: { ok: true } }
  /** `wav`: base64, 16 kHz mono 16-bit. The text comes back to the caller only: no event, no message. */
  "dictation.transcribe": { params: { wav: string }; result: { text: string } }
  /**
   * Words while they are spoken. `pcm`: base64, the 16 kHz mono 16-bit samples recorded since the last call with this
   * `id`; `at`: the first one's place in the recording (sending a part again is harmless). The answer is all of the text
   * so far: `settled` stays, `tail` may still be corrected. `done`: nothing more comes; `cancel`: drop it.
   */
  "dictation.live": { params: { id: string; at: number; pcm?: string; done?: boolean; cancel?: boolean }; result: { settled: string; tail: string } }
  /** What each agent has running (its process tree without its own CLI): pid, command, memory, cpu, age, port. Same sampler as resources.snapshot. */
  "processes.list": { params: { agent?: string; watch?: boolean } | undefined; result: ProcessesSnapshot }
  /** `/fork`: a new agent whose session is a fork of `source`'s, in a worktree seeded from the source's current files. */
  "agent.fork": { params: { source: string; task?: string; name?: string }; result: { agentId: string; name: string; from: string; mode: "native" } }
  /** `/revive`: bring an exited or sleeping agent of this run back with its session and worktree. */
  "agent.revive": { params: { agent: string }; result: { agentId: string; name: string; state: "woke" | "revived" } }
  /** End one helper process (and its children) in an agent's tree; never the agent's own CLI (use agent.kill). */
  "process.kill": { params: { agentId: string; pid: number }; result: { ok: true; name: string } }
  /**
   * Decide programs an agent left running (the inbox item): `end` lists the pids to end, every
   * other one in the batch keeps running. `remember`: program names whose choice becomes a rule
   * ([resources.leftover_rules] in your config).
   */
  "leftovers.resolve": {
    params: { batchId: string; end: number[]; remember?: string[] }
    result: { ended: number[]; kept: number[]; failed: number[] }
  }
  /** End a program an agent left running that was kept (memory view). */
  "leftovers.end": { params: { pid: number }; result: { ok: boolean; name?: string } }
  /**
   * Is this session running in the wrong place (the home folder, a plain folder above a repo, a
   * folder of several repos)? `cwd`: where the asking client was launched. Ignored roots say nothing.
   */
  "project.check": { params: { cwd?: string } | undefined; result: { warning?: WrongProjectView } }
  /** Don't warn about this root again (remembered per root). */
  "project.ignore": { params: Record<string, never> | undefined; result: { ok: true } }
  /**
   * Re-root the session in `to`: workers are merged (`workers: "merge"`) or stopped ("stop") first —
   * without a choice and with workers running nothing happens and `workers` lists them. On ok the lead,
   * its queued messages and the plan are handed to a daemon started in `to`, and this one stops
   * (`daemon.closing` with reason "move" and `root`); clients reconnect there.
   */
  /**
   * Apply an open learn offer: write the rule to `target` (default the offer's) — a team note, a
   * project skill (`skill`, default house-style) or a house rule ([rules], comments kept). `text`
   * replaces the proposed wording (the user edited it).
   */
  "learn.apply": {
    params: { offerId: string; target?: "note" | "skill" | "rule"; text?: string; skill?: string }
    result: { ok: true; learned: LearnedRuleView; warning?: string }
  }
  /** Dismiss an offer; corrections much like it are not offered again. */
  "learn.dismiss": { params: { offerId: string }; result: { ok: true } }
  /** Rules learned in this project, oldest first, and the writable project skills (append targets). */
  "learn.list": { params: Record<string, never> | undefined; result: { learned: LearnedRuleView[]; skills: string[] } }
  /** Take a learned rule back out (notes line, skill block, [rules] value). */
  "learn.undo": { params: { id: string }; result: { ok: true; learned: LearnedRuleView } }
  /** The team's PLAN doc (seeded when there is none yet). */
  "plandoc.read": { params: Record<string, never> | undefined; result: PlanDocView }
  /**
   * The user edits the PLAN: the whole doc (`text`, e.g. saved from $EDITOR) or one `section`.
   * A stale `baseVersion` (someone changed it meanwhile) returns `ok: false` with the current doc.
   */
  "plandoc.edit": {
    params: { text: string; baseVersion?: number; section?: string; mode?: "append" | "replace" }
    result: { ok: boolean; doc: PlanDocView; error?: string }
  }
  /** The user adds a line to the PLAN's Log. */
  "plandoc.note": { params: { text: string }; result: { ok: true; doc: PlanDocView } }
  /** Write the PLAN to PLAN.md in the project (`force` overwrites a PLAN.md Baton didn't write). */
  "plandoc.export": { params: { force?: boolean } | undefined; result: { ok: boolean; path: string; error?: string } }
  "project.move": {
    params: { to: string; workers?: "merge" | "stop" }
    result: { ok: boolean; to: string; workers?: string[]; error?: string }
  }
}

/** One process in an agent's tree. */
export interface ProcInfo {
  pid: number
  name: string
  /** Resident memory, bytes. */
  rss: number
  /** The agent's own CLI (a root of its tree). */
  root?: boolean
}

/** One process an agent has running (never the agent's own CLI, never Baton's). */
export interface ProcessInfo {
  pid: number
  ppid: number
  name: string
  /** Full command line, where the OS gives it. */
  cmd?: string
  /** Resident memory, bytes. */
  rss: number
  /** CPU share since it started, percent (macOS / Linux; unknown on Windows). */
  cpu?: number
  /** Start time, ms since the epoch. */
  started?: number
  /** TCP ports it listens on. */
  ports?: number[]
}

export interface AgentProcesses {
  agentId: string
  name: string
  status: AgentStatus
  /** Memory of the agent's own CLI (not listed). */
  cliRss: number
  /** Everything it has running below its CLI, biggest first. */
  procs: ProcessInfo[]
}

export interface ProcessesSnapshot {
  /** When the process table was read. */
  at: number
  agents: AgentProcesses[]
  error?: string
}

export interface AgentMemory {
  agentId: string
  name: string
  status: AgentStatus
  /** Sum over the tree, bytes (0 while sleeping or for in-process agents). */
  rss: number
  /** Processes in the tree. */
  count: number
  /** Biggest processes first (at most 8). */
  top: ProcInfo[]
  /** Recent totals, oldest first (one per sample). */
  history: number[]
  /** No OS process of its own (in-process adapter) or not running. */
  noProcess?: boolean
}

/** A program an agent left running that the user kept (or hasn't decided on yet). */
export interface LeftoverInfo {
  pid: number
  name: string
  rss: number
  started?: number
  ports?: number[]
  agentId: string
  agent: string
  /** Waiting in the inbox (not decided yet). */
  pending?: boolean
}

/** `preview.merge`: what merging a worker would land. */
export interface MergePreview {
  /** "none": the agent has no workspace (nothing to merge). */
  mode: "worktree" | "shared" | "none"
  branch?: string
  files: { path: string; added: number; removed: number }[]
  added: number
  removed: number
  /** The merge commit message Baton would write. */
  message: string
  /** House rules (commit / path / size): "none" = no static rules configured. */
  rules: "ok" | "broken" | "none"
  violations: string[]
  /** Conflicts predicted with other worktrees (merge-tree). */
  conflicts: { with: string; files: string[] }[]
  merged?: boolean
}

/** `preview.fork`: the workers a fork at `seq` would start. */
export interface ForkPreview {
  seq: number
  ts?: number
  agents: { name: string; from: string; adapter: string; mode: "native" | "summary" }[]
}

/** `preview.autonomy`: what switching the run-wide autonomy would change. */
export interface AutonomyPreview {
  mode: string
  current: string
  /** Agents switched in place ("name: from → to"). */
  live: string[]
  /** Agents that keep their native sandbox until restarted. */
  pending: string[]
  unchanged: string[]
  /** Approvals waiting now and what the new level decides for them. */
  decided: { agent: string; title: string; decision: "allow" | "deny" | "ask" }[]
  /** The new level for typical requests. */
  rules: { what: string; decision: "allow" | "deny" | "ask" }[]
}

/** `preview.agent`: an agent's state, for kill / sleep / interrupt / message previews. */
export interface AgentPreview {
  name: string
  status: AgentStatus
  /** Has a session (or is asleep and can wake). */
  running: boolean
  /** A turn is in progress. */
  busy: boolean
  sleeping: boolean
  currentTool?: string
  /** How a message typed now would arrive: a new turn, mid-turn (steer), after the turn (queue). */
  delivery: "prompt" | "steer" | "queue" | "none"
  canSteer: boolean
  /** The user's inputs it has not received yet. */
  queuedInputs: number
  /** Bus messages waiting in its inbox. */
  inbox: number
  /** Background shell jobs still open. */
  background: number
  worktree?: { path: string; branch?: string; unmerged: number }
  /** Its process tree, biggest first (empty: no data or no process of its own). */
  processes: { pid: number; name: string; rss: number }[]
}

export interface ResourcesSnapshot {
  /** When the process table was read (0 = never yet). */
  at: number
  /** Available / total machine memory, bytes. */
  free: number
  total: number
  /** resources.min_free_gib (new agents wait below it). */
  minFreeGib: number
  /** The daemon's own resident memory, bytes. */
  daemon: number
  /** Daemon + every agent tree, bytes. */
  baton: number
  agents: AgentMemory[]
  /** Programs agents left running that are still alive ("Left running by agents"). */
  leftovers?: LeftoverInfo[]
  /** Why the table couldn't be read, if it couldn't. */
  error?: string
}

/** See `project.check`. */
export interface WrongProjectView {
  root: string
  reason: "home" | "not-repo" | "many-repos"
  guess?: string
  repos: string[]
  /** One line for a banner. */
  text: string
}

export type ControlMethod = keyof ControlMethods
export type ControlParams<M extends ControlMethod> = ControlMethods[M]["params"]
export type ControlResult<M extends ControlMethod> = ControlMethods[M]["result"]

/** Daemon → client notifications. */
export interface ControlNotifications {
  event: { subscriptionId: string; event: BatonEvent }
  /** reason "update": a new Baton (`version`) takes over; reconnect once this daemon is gone. reason "move": the session moved to `root` (project.move); reconnect there. */
  "daemon.closing": { reason: string; version?: string; root?: string }
  /** A subscription's replay caught up: live events follow. */
  "events.replayed": { subscriptionId: string; lastSeq: number }
}
