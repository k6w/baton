/**
 * Baton Event Protocol (BEP).
 *
 * A superset of the Agent Client Protocol (ACP) session-update model. Every adapter
 * translates its native event stream into these events; the daemon appends them to the
 * event store and streams them to clients. Field names follow ACP where ACP has a concept.
 */
import { z } from "zod"

export const BEP_VERSION = 1

// ───────────────────────────── shared pieces ─────────────────────────────

export const AgentStatus = z.enum([
  "starting",
  "ready", // idle, waiting for work
  "busy", // running a turn
  "awaiting_approval",
  "sleeping", // idle: session closed to save memory, resumes on the next message
  "error",
  "exited",
])
export type AgentStatus = z.infer<typeof AgentStatus>

export const ToolKind = z.enum([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "delegate", // spawning / messaging another agent (Task tool, spawn_agent, …)
  "other",
])
export type ToolKind = z.infer<typeof ToolKind>

export const ToolStatus = z.enum(["pending", "in_progress", "completed", "failed"])
export type ToolStatus = z.infer<typeof ToolStatus>

export const DiffHunkLine = z.object({
  kind: z.enum(["add", "del", "ctx"]),
  text: z.string(),
  oldLine: z.number().int().optional(),
  newLine: z.number().int().optional(),
})
export type DiffHunkLine = z.infer<typeof DiffHunkLine>

export const ToolContent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("diff"),
    path: z.string(),
    oldText: z.string().nullable().optional(),
    newText: z.string().optional(),
    /** Pre-computed lines (adapters may supply them; otherwise computed from old/new). */
    lines: z.array(DiffHunkLine).optional(),
    added: z.number().int().optional(),
    removed: z.number().int().optional(),
  }),
  z.object({
    type: z.literal("terminal"),
    terminalId: z.string().optional(),
    command: z.string().optional(),
    output: z.string(),
    exitCode: z.number().int().nullable().optional(),
  }),
])
export type ToolContent = z.infer<typeof ToolContent>

export const Location = z.object({ path: z.string(), line: z.number().int().optional() })

export const PermissionOptionKind = z.enum(["allow_once", "allow_always", "reject_once", "reject_always"])
export type PermissionOptionKind = z.infer<typeof PermissionOptionKind>

export const PermissionOption = z.object({
  optionId: z.string(),
  name: z.string(),
  kind: PermissionOptionKind,
})
export type PermissionOption = z.infer<typeof PermissionOption>

/** A multiple-choice question an agent asks the user (Claude Code's AskUserQuestion; generic for other adapters). */
export const Question = z.object({
  /** The full question; also the key of its answer. */
  question: z.string(),
  /** Short chip label (≤12 chars). */
  header: z.string().default(""),
  options: z.array(z.object({ label: z.string(), description: z.string().default(""), preview: z.string().optional() })),
  /** More than one option may be picked (answers join them with ", "). A free-text "Other" answer is always allowed. */
  multiSelect: z.boolean().default(false),
})
export type Question = z.infer<typeof Question>

/** One question's answer as the agent gets it: the picked labels (in option order) joined with ", ", the user's own text last. */
export function questionAnswer(q: { options: readonly { label: string }[] }, picked: readonly string[], other?: string): string {
  const labels = q.options.map((o) => o.label).filter((l) => picked.includes(l))
  const text = other?.trim()
  return [...labels, ...(text ? [text] : [])].join(", ")
}

export const Usage = z.object({
  input: z.number().nonnegative().default(0),
  cachedInput: z.number().nonnegative().default(0),
  output: z.number().nonnegative().default(0),
  reasoning: z.number().nonnegative().default(0),
  costUsd: z.number().nonnegative().optional(),
  /** Tokens in the agent's context window now (its latest request's prompt), when the agent reports it. */
  contextTokens: z.number().nonnegative().optional(),
  /** The model's context window size, when the agent reports it. */
  contextLimit: z.number().positive().optional(),
  /** "reported" = adapter got exact numbers, "estimated" = computed by baton. */
  source: z.enum(["reported", "estimated"]).default("reported"),
  /** cumulative = numbers are session totals; delta = add to running totals. */
  mode: z.enum(["cumulative", "delta"]).default("cumulative"),
})
export type Usage = z.infer<typeof Usage>

/** One rate-limit / quota window a vendor reports (e.g. Codex's 5 h window, Claude's weekly limit). */
export const QuotaWindow = z.object({
  /** Stable key within the vendor ("five_hour", "primary", …): later updates merge by it. */
  id: z.string(),
  /** Short human name ("5 h window", "weekly"). */
  label: z.string().optional(),
  /** Share of the window used, 0..100. */
  usedPct: z.number().min(0).max(100),
  windowMins: z.number().positive().optional(),
  /** When the window resets (epoch ms). */
  resetsAt: z.number().optional(),
})
export type QuotaWindow = z.infer<typeof QuotaWindow>

export const TaskState = z.enum(["submitted", "working", "input_required", "auth_required", "completed", "failed", "canceled", "rejected"])
export type TaskState = z.infer<typeof TaskState>

export const BusKind = z.enum(["chat", "request", "reply", "heartbeat", "progress", "result", "lease", "system"])
export type BusKind = z.infer<typeof BusKind>

export const Delivery = z.enum(["steer", "queue", "interrupt"])
export type Delivery = z.infer<typeof Delivery>

export const AgentInfo = z.object({
  agentId: z.string(),
  name: z.string(),
  adapter: z.string(),
  role: z.string().optional(),
  model: z.string().optional(),
  /** Reasoning effort the agent runs at, when one was set (low … max). */
  effort: z.string().optional(),
  provider: z.string().optional(),
  cwd: z.string(),
  version: z.string().optional(),
  approval: z.string().optional(),
  label: z.string().optional(), // short task label shown on the card ("find typo")
  parentId: z.string().optional(), // spawned by (orchestrator or another agent)
  isOrchestrator: z.boolean().optional(),
  /** Skills the agent was given (names; it loads them with load_skill). */
  skills: z.array(z.string()).optional(),
  /** read-only: Baton denies its file edits, whatever the autonomy level. */
  access: z.enum(["read-only", "write"]).optional(),
  /** A command Baton runs before the agent's result counts as done. */
  acceptance: z.string().optional(),
  /** plan: read-only until the user approves its plan (/plan <agent> on|off). */
  mode: z.enum(["normal", "plan"]).optional(),
  /** In plan mode: the approval it goes back to once its plan is approved. */
  planApproval: z.string().optional(),
})
export type AgentInfo = z.infer<typeof AgentInfo>

// ───────────────────────────── event payloads ─────────────────────────────

export const EventSchemas = {
  // run lifecycle
  "run.started": z.object({ title: z.string().optional(), cwd: z.string(), mode: z.string() }),
  "run.ended": z.object({
    reason: z.string().optional(),
    /** Agents still running when the run ended (by id): what resuming the run brings back. */
    agents: z.array(z.string()).optional(),
  }),
  /** The daemon continued this run from a previous session. */
  "run.resumed": z.object({
    cwd: z.string(),
    /** The user opened a past run again (its budget counts from here), not Baton after a restart. */
    byUser: z.boolean().optional(),
  }),

  // agent lifecycle
  "agent.spawned": AgentInfo,
  "agent.status": z.object({ status: AgentStatus, detail: z.string().optional() }),
  "agent.updated": AgentInfo.partial(),
  /** Watchdog findings: an agent may need a nudge. Cleared by its next turn/tool activity. */
  "agent.attention": z.object({ reason: z.enum(["stalled", "looping", "scope", "clear"]), detail: z.string().optional() }),
  "agent.exited": z.object({ code: z.number().nullable().optional(), reason: z.string().optional() }),
  "agent.session": z.object({ sessionId: z.string() }), // native resume id
  /**
   * "Where I am" saved for a respawn or a fresh session: written by the agent (checkpoint tool)
   * or, `auto`, by Baton from what it saw (todo list, last message, files). The full text lives in
   * the run state dir (.baton/run/checkpoints); this carries what the screen shows.
   */
  "agent.checkpoint": z.object({ note: z.string(), auto: z.boolean().optional(), reason: z.string().optional() }),

  // turns
  "turn.started": z.object({ turnId: z.string(), prompt: z.string().optional() }),
  "turn.completed": z.object({
    turnId: z.string(),
    stopReason: z.string().optional(),
    /** Background jobs (shells, tasks) the agent started that are still running as the turn ends, when the adapter knows. */
    background: z.number().int().nonnegative().optional(),
  }),
  "turn.interrupted": z.object({ turnId: z.string().optional() }),

  // content
  "message.delta": z.object({
    messageId: z.string(),
    role: z.enum(["assistant", "user", "thought"]),
    text: z.string(),
  }),
  "message.completed": z.object({
    messageId: z.string(),
    role: z.enum(["assistant", "user", "thought"]),
    text: z.string(),
  }),

  // tools
  "tool.call": z.object({
    toolCallId: z.string(),
    parentToolCallId: z.string().optional(),
    kind: ToolKind,
    /** Tool name as the agent calls it ("Read", "Bash", "apply_patch"). */
    name: z.string(),
    /** One-line human title ("Read(src/app.ts)", "Ran git diff --stat"). */
    title: z.string(),
    status: ToolStatus.default("pending"),
    locations: z.array(Location).optional(),
    rawInput: z.unknown().optional(),
  }),
  "tool.update": z.object({
    toolCallId: z.string(),
    status: ToolStatus.optional(),
    title: z.string().optional(),
    content: z.array(ToolContent).optional(),
    /** Short result summary shown under the call ("Read 314 lines"). */
    summary: z.string().optional(),
    rawOutput: z.unknown().optional(),
  }),

  // agent's own todo list
  "plan.updated": z.object({
    entries: z.array(
      z.object({
        content: z.string(),
        status: z.enum(["pending", "in_progress", "completed"]),
        priority: z.enum(["high", "medium", "low"]).optional(),
      }),
    ),
  }),

  "usage.updated": Usage,
  /**
   * The vendor account's rate limits / quota, as the agent reports them (sparse: windows merge by
   * id). `limited`: requests are refused until a window resets.
   */
  "quota.updated": z.object({
    vendor: z.string(),
    windows: z.array(QuotaWindow),
    status: z.enum(["ok", "warning", "limited"]).optional(),
    plan: z.string().optional(),
  }),

  // permissions
  "permission.requested": z.object({
    requestId: z.string(),
    toolCallId: z.string().optional(),
    title: z.string(),
    kind: ToolKind.optional(),
    detail: z.string().optional(),
    /** The full command being approved (the title may be cut to one line). */
    command: z.string().optional(),
    /** Where the command runs. */
    cwd: z.string().optional(),
    options: z.array(PermissionOption),
    /** The rule "always allow" would save (the agent's own suggestion, e.g. Claude's `Bash(npm test:*)`). */
    rule: z.object({ kinds: z.array(z.string()).optional(), match: z.string().optional() }).optional(),
    /** It asks to leave plan mode: `detail` is the plan (approve = carry it out). */
    plan: z.boolean().optional(),
  }),
  "permission.resolved": z.object({
    requestId: z.string(),
    optionId: z.string().nullable(),
    kind: PermissionOptionKind.nullable(),
    by: z.enum(["user", "policy", "timeout", "cancelled"]),
    /** The person who answered (shared runs). */
    who: z.string().optional(),
    /** Why the user denied it, when they said (passed on to the agent; a correction Baton can learn from). */
    reason: z.string().optional(),
  }),

  // questions to the user (always the user's to answer, whatever the autonomy level)
  "question.requested": z.object({
    requestId: z.string(),
    toolCallId: z.string().optional(),
    questions: z.array(Question).min(1),
  }),
  "question.answered": z.object({
    requestId: z.string(),
    /** question text → chosen label(s) joined with ", ", or the user's own text. Empty when not answered. */
    answers: z.record(z.string(), z.string()).prefault({}),
    by: z.enum(["user", "cancelled", "timeout"]),
    who: z.string().optional(),
  }),

  // inter-agent bus
  "bus.message": z.object({
    messageId: z.string(),
    from: z.string(), // agentId | "user" | "baton"
    to: z.string(), // agentId | "*" | "#topic" | "role:<name>"
    kind: BusKind,
    body: z.string(),
    threadId: z.string().optional(),
    replyTo: z.string().optional(),
    delivery: Delivery.default("queue"),
    priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
    /** A worker result's stored full text (read_result / control `bus.full`). */
    resultId: z.string().optional(),
    /** Characters cut out of `body`; the full text is stored (read_result / read_message / `bus.full`). */
    omitted: z.number().optional(),
  }),
  "bus.delivered": z.object({ messageId: z.string(), to: z.string(), via: z.string() }),

  // tasks (A2A states)
  "task.created": z.object({
    taskId: z.string(),
    title: z.string(),
    description: z.string().optional(),
    deps: z.array(z.string()).prefault([]),
    files: z.array(z.string()).optional(),
    acceptance: z.string().optional(),
    owner: z.string().optional(),
    /** What the worker must not touch ("don't change src/api"). */
    boundaries: z.array(z.string()).optional(),
    /** Plain-language conditions that make the task done. */
    doneWhen: z.array(z.string()).optional(),
    /** "screenshots": the worker's result must show UI evidence (screenshot paths). */
    evidence: z.enum(["screenshots", "none"]).optional(),
  }),
  "task.state": z.object({
    taskId: z.string(),
    state: TaskState,
    owner: z.string().optional(),
    note: z.string().optional(),
  }),

  "task.updated": z.object({
    taskId: z.string(),
    title: z.string().optional(),
    description: z.string().optional(),
    acceptance: z.string().optional(),
    deps: z.array(z.string()).optional(),
    /** Preferred agent (adapter or profile) chosen by the user for this task. */
    agent: z.string().optional(),
    /** Position in the plan (user reordering). */
    order: z.number().optional(),
  }),
  "task.plan": z.object({
    planId: z.string(),
    status: z.enum(["proposed", "approved", "rejected"]),
    notes: z.string().optional(),
  }),
  /**
   * Spec-first: the lead's spec (SPEC.md) with its acceptance tests and the red run (the tests
   * run once in a staging worktree before any work: they should fail). One card, one decision.
   */
  "task.spec": z.object({
    specId: z.string(),
    status: z.enum(["proposed", "approved", "changes_requested", "superseded", "green"]),
    markdown: z.string().optional(),
    tests: z.array(z.object({ path: z.string(), content: z.string() })).optional(),
    command: z.string().optional(),
    red: z
      .object({
        /** red: failed as it should · passed: already passes (tests nothing new) · suspicious: failed, maybe for the wrong reason · skipped: not run. */
        status: z.enum(["red", "passed", "suspicious", "skipped"]),
        exitCode: z.number().nullable().optional(),
        output: z.string().optional(),
        note: z.string(),
      })
      .optional(),
    notes: z.string().optional(),
    /** Paths workers may not change once it is approved (the tests and SPEC.md). */
    protected: z.array(z.string()).optional(),
  }),
  /**
   * The team's PLAN doc changed (plan_edit / plan_note / a seed / the user). Carries the whole doc
   * (capped at 64 KB) so every view renders it live. `section` "*" = the whole doc was replaced.
   */
  "plandoc.updated": z.object({
    version: z.number().int(),
    section: z.string(),
    by: z.string(),
    op: z.enum(["seed", "append", "replace", "note", "user"]),
    text: z.string(),
  }),

  // workspaces (git worktree per agent)
  "workspace.created": z.object({
    path: z.string(),
    branch: z.string().optional(),
    base: z.string().optional(),
    mode: z.enum(["worktree", "shared"]),
    ports: z.array(z.number()).optional(),
  }),
  "workspace.changed": z.object({
    files: z.array(z.object({ path: z.string(), added: z.number(), removed: z.number() })),
    added: z.number(),
    removed: z.number(),
  }),
  "workspace.conflict": z.object({
    with: z.string(), // other agentId
    files: z.array(z.string()),
    kind: z.enum(["merge", "lease"]),
  }),
  /**
   * Conflict prevention: this agent yields to `with` (same lines changed) and waits, or is resumed.
   * `lines`: where, e.g. "a.ts 10-14"; `detail`: why it yields / what changed when it resumes.
   */
  "workspace.yield": z.object({
    with: z.string(), // other agentId
    state: z.enum(["waiting", "resumed"]),
    files: z.array(z.string()),
    lines: z.string().optional(),
    detail: z.string().optional(),
  }),
  "workspace.merge": z.object({
    status: z.enum(["queued", "verifying", "merged", "failed", "conflict", "undone"]),
    commit: z.string().optional(),
    files: z.array(z.string()).optional(),
    added: z.number().optional(),
    removed: z.number().optional(),
    detail: z.string().optional(),
    /** Undo bookkeeping (merged: the whole record; undone: `after` names the merge taken back). */
    undo: z.object({ before: z.string().optional(), after: z.string(), prevBase: z.string().optional(), landed: z.string().optional() }).optional(),
  }),
  "workspace.removed": z.object({ kept: z.boolean(), reason: z.string().optional() }),
  /** The user rejected one hunk of the agent's diff (reverted in its worktree). `lines`: the hunk's "+…" / "-…" lines. */
  "workspace.reverted": z.object({ file: z.string(), lines: z.array(z.string()).prefault([]) }),

  // file leases
  "lease.claimed": z.object({ leaseId: z.string(), globs: z.array(z.string()), exclusive: z.boolean(), expiresAt: z.number() }),
  "lease.released": z.object({ leaseId: z.string() }),

  // reviews
  "review.requested": z.object({ reviewId: z.string(), author: z.string(), reviewer: z.string() }),
  "review.verdict": z.object({
    reviewId: z.string(),
    author: z.string(),
    reviewer: z.string(),
    verdict: z.enum(["approve", "changes_requested"]),
    notes: z.string(),
  }),

  // learning from the user's corrections
  /**
   * Baton offers to turn a correction into a durable rule (a team note, a project skill line, or
   * a house rule). Sent again with the same offerId when the lead refines it (propose_rule).
   */
  "learn.offered": z.object({
    offerId: z.string(),
    text: z.string(),
    target: z.enum(["note", "skill", "rule"]),
    rule: z.object({ key: z.enum(["commit_forbid", "commit_require", "forbid_paths"]), value: z.string() }).optional(),
    /** For target "skill": the skill folder (default house-style). */
    skill: z.string().optional(),
    source: z.object({
      kind: z.enum(["message", "redirect", "remember", "edit", "deny", "hunk", "review", "plan"]),
      quote: z.string(),
      agent: z.string().optional(),
      file: z.string().optional(),
      /** "you told codex-1, in src/app.ts" */
      context: z.string().optional(),
    }),
    /** Who refined the text (the lead's name), when not Baton's own proposal. */
    by: z.string().optional(),
  }),
  /** The offer is settled: applied (`learnedId`, `where`), dismissed (don't ask again), or undone later. */
  "learn.resolved": z.object({
    offerId: z.string(),
    status: z.enum(["applied", "dismissed", "undone"]),
    text: z.string().optional(),
    target: z.enum(["note", "skill", "rule"]).optional(),
    where: z.string().optional(),
    learnedId: z.string().optional(),
  }),

  // budget
  "budget.warn": z.object({ scope: z.string(), usedUsd: z.number(), limitUsd: z.number() }),
  "budget.exceeded": z.object({ scope: z.string(), usedUsd: z.number(), limitUsd: z.number() }),
  /** The run budget was set or raised for this run (`/budget`, or an approved raise). */
  "budget.set": z.object({ runUsd: z.number(), previousUsd: z.number().optional(), by: z.string().optional() }),

  // programs an agent left running (envelope agentId)
  /** Still alive after the agent stopped and its tree was ended: waiting for the user to end or keep them. */
  "leftovers.found": z.object({
    batchId: z.string(),
    agent: z.string(),
    procs: z.array(z.object({ pid: z.number(), name: z.string(), rss: z.number(), started: z.number().optional(), ports: z.array(z.number()).optional() })),
  }),
  /** Decided: `by` user (the inbox), rule ([resources.leftover_rules]), config (resources.leftovers) or gone (they all exited). */
  "leftovers.resolved": z.object({
    batchId: z.string(),
    ended: z.array(z.number()),
    kept: z.array(z.number()),
    by: z.enum(["user", "rule", "config", "gone"]),
  }),

  // routing
  /** Baton picked the worker's model itself (no model / tier in the spawn): what and why. */
  "routing.decision": z.object({
    kind: z.string(),
    basis: z.enum(["track-record", "no-data"]),
    adapter: z.string(),
    model: z.string().optional(),
    tier: z.enum(["small", "medium", "large"]).optional(),
    why: z.string(),
  }),
  /** A worker's acceptance check ran (envelope agentId): `failures` in a row so far. */
  "acceptance.result": z.object({ passed: z.boolean(), command: z.string(), failures: z.number() }),
  /** A cheap-routed worker kept failing acceptance: retry suggested (auto false) or started on the next tier. */
  "routing.escalated": z.object({
    fromTier: z.enum(["small", "medium", "large"]),
    toTier: z.enum(["small", "medium", "large"]),
    auto: z.boolean(),
    retryAgentId: z.string().optional(),
  }),

  // orchestrator / misc
  "orch.mode": z.object({ mode: z.string() }),
  /** The model the lead will start with (chosen before it exists); empty once the lead has started. */
  "orch.model": z.object({ model: z.string().optional() }),
  /** The reasoning effort the lead will start with (chosen before it exists); empty once the lead has started. */
  "orch.effort": z.object({ effort: z.string().optional() }),
  /** Run-wide autonomy level (applies to every agent, including ones already running). */
  "run.autonomy": z.object({ mode: z.enum(["normal", "ask", "auto", "yolo"]) }),
  /**
   * What the run is about: `auto` from the first task, `lead` refined by the lead (set_title),
   * `resume` carried over from the run it continues, `user` a name the user gave it.
   */
  "run.title": z.object({ title: z.string(), by: z.enum(["auto", "lead", "resume", "user"]) }),
  /** Who is watching this run (TUIs, web views, scripts). */
  "run.presence": z.object({ viewers: z.array(z.object({ name: z.string(), via: z.string(), readOnly: z.boolean().optional() })) }),
  /** A named person sent text to an agent (shared runs): attributes that agent's next turn. */
  "user.input": z.object({ author: z.string(), agentId: z.string(), text: z.string() }),
  /**
   * The user's input to an agent (envelope agentId), accepted by the daemon but not yet seen by
   * the agent. `steer`: handed to the running turn, the agent picks it up at its next step ·
   * `queue`: held by the daemon until the turn ends (cancellable / editable until then).
   * Clients show it as pending until `input.delivered`, then as a plain user message at that point.
   */
  "input.pending": z.object({
    inputId: z.string(),
    text: z.string(),
    mode: z.enum(["steer", "queue"]),
    author: z.string().optional(),
    /** Attached images: name, stored path, type and size (never the bytes). */
    images: z.array(z.object({ path: z.string(), name: z.string(), mediaType: z.string(), size: z.number() })).optional(),
  }),
  /** A pending input was edited, or switched between steer and queue. */
  "input.updated": z.object({ inputId: z.string(), text: z.string().optional(), mode: z.enum(["steer", "queue"]).optional() }),
  /**
   * The agent received it: `prompt` (it started a turn), `steer` (taken up mid-turn), `wait`
   * (returned inside its blocking wait_for_results / read_inbox call).
   */
  "input.delivered": z.object({ inputId: z.string(), via: z.enum(["prompt", "steer", "wait"]) }),
  /** Withdrawn before delivery (by the user, or the agent went away). */
  "input.cancelled": z.object({ inputId: z.string(), reason: z.string().optional() }),
  "orch.note": z.object({ text: z.string(), level: z.enum(["info", "warn", "error"]).default("info") }),
  /**
   * `/btw` side questions: shown to the user only, never part of the target agent's feed or
   * session. Emitted without an envelope agentId (`data.agentId` names the target), so nothing
   * that follows an agent's events (feed, checkpoints, delivery) ever sees them. `btw.delta` is live-only.
   */
  "btw.asked": z.object({
    btwId: z.string(),
    threadId: z.string(),
    agentId: z.string(),
    agent: z.string(),
    question: z.string(),
    /** fork = the agent's own context (a discarded fork); digest = a summary Baton built of it. */
    path: z.enum(["fork", "digest"]),
    author: z.string().optional(),
  }),
  "btw.delta": z.object({ btwId: z.string(), threadId: z.string(), text: z.string() }),
  "btw.answered": z.object({
    btwId: z.string(),
    threadId: z.string(),
    agentId: z.string(),
    text: z.string(),
    error: z.string().optional(),
    costUsd: z.number().nonnegative().optional(),
    ms: z.number().nonnegative().optional(),
    /** Fell back to the digest (the fork failed). */
    path: z.enum(["fork", "digest"]).optional(),
  }),
  "btw.closed": z.object({ threadId: z.string() }),
  /** A resumed agent's earlier conversation (feed items from the run it came from), shown above its new work. */
  "agent.history": z.object({ fromRun: z.string(), items: z.array(z.record(z.string(), z.unknown())) }),
  error: z.object({ message: z.string(), detail: z.string().optional(), fatal: z.boolean().optional() }),
  log: z.object({ level: z.enum(["debug", "info", "warn", "error"]), message: z.string() }),
} as const

export type EventType = keyof typeof EventSchemas
export type EventData<T extends EventType> = z.infer<(typeof EventSchemas)[T]>
/** Input form (defaults optional) — what producers emit. */
export type EventInput<T extends EventType> = z.input<(typeof EventSchemas)[T]>

/** An event as produced by an adapter (no envelope yet). */
export type AgentEvent = { [K in EventType]: { type: K; data: EventInput<K>; raw?: unknown } }[EventType]

/** A stored, enveloped event. */
export type BatonEvent<T extends EventType = EventType> = {
  [K in T]: {
    id: string
    seq: number
    ts: number
    runId: string
    agentId?: string
    taskId?: string
    type: K
    data: EventData<K>
    raw?: unknown
    /**
     * Shown live but never stored (streaming command output): `seq` is the last stored event's,
     * so it is neither replayed nor counted as progress. A later stored event supersedes it.
     */
    live?: true
  }
}[T]

export const EVENT_TYPES = Object.keys(EventSchemas) as EventType[]

export function parseEventData<T extends EventType>(type: T, data: unknown): EventData<T> {
  const schema = EventSchemas[type]
  if (!schema) throw new Error(`unknown event type: ${type}`)
  return schema.parse(data) as EventData<T>
}

/** Glob-ish matcher for event type filters: "tool.*", "bus.message", "*". */
export function matchesType(type: string, patterns: readonly string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return true
  for (const p of patterns) {
    if (p === "*" || p === type) return true
    if (p.endsWith(".*") && type.startsWith(p.slice(0, -1))) return true
  }
  return false
}

/** JSON Schema export of every event payload (for non-TS SDKs and docs). */
export function eventJsonSchema(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, s] of Object.entries(EventSchemas)) out[k] = z.toJSONSchema(s, { io: "input" })
  return out
}
