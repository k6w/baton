/**
 * The Baton runtime: owns the event store, the live run state, every agent session, the
 * bus (inboxes + delivery), the approval policy and budgets. Transport layers (control
 * socket, MCP server) are thin wrappers around this class.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { totalmem as osTotalmem } from "node:os"
import { dirname, join } from "node:path"
import {
  type BatonConfig,
  cleanTitle,
  configDir,
  EventStore,
  gitBranch,
  HOUSE_STYLE,
  type LoadConfigOptions,
  loadRoles,
  loadSkills,
  nextTier,
  notesBlock,
  projectName,
  type Role,
  RunState,
  readSkill,
  resolveSecret,
  type Skill,
  setTomlValue,
  titleFromTask,
} from "@batonsh/kernel"
import {
  type AdapterCapabilities,
  type AgentAdapter,
  type AgentEvent,
  type AgentInfo,
  type AgentSession,
  type ApprovalMode,
  availableMemory,
  type BatonEvent,
  type BusKind,
  type Delivery,
  deferred,
  type EffortLevel,
  endProcess,
  imageFallbackText,
  imageMeta,
  JobObject,
  killProcessTree,
  newId,
  type PermissionOption,
  ProcessSampler,
  type ProcRow,
  type PromptImage,
  type PromptInput,
  readListeningPorts,
  resolveEffort,
  type SessionConfig,
  type SpawnParams,
  type ToolContent,
  type ToolKind,
  terminateProcess,
} from "@batonsh/protocol"
import { editedImages, imagePrompt } from "./attachments.ts"
import { BackgroundJobs, NUDGE, pendingWork } from "./background.ts"
import { Checkpoints } from "./checkpoints.ts"
import { CheckQueue, type CheckResult, type CheckState, inconclusive } from "./checks.ts"
import { Collaboration } from "./collab.ts"
import { extraBool } from "./extra-config.ts"
import { inlineFileMentions } from "./file-mentions.ts"
import { watchForecast } from "./forecast-watch.ts"
import { clipWithPointer, readStoredMessage, readStoredResult, resultIds, saveMessage, saveResult } from "./full-text.ts"
import { checkEvidence, claimsPassed, doneMeansBlock, needsEvidence } from "./gates.ts"
import { type HookAgent, HookRunner, toolNameOf } from "./hooks.ts"
import { Learning } from "./learn.ts"
import { type LeftoverDeps, LeftoverManager } from "./leftovers.ts"
import { userMcpServers } from "./mcp-servers.ts"
import { SharedPlan } from "./plan-doc.ts"
import { onPermissionAnswered, onPlanEvent, planAtSpawn, planCap, planKind, planPrompt, planResultText, registerPlan, resolveOwnPlan } from "./planmode.ts"
import { identityBlock, loadPlaybook } from "./playbooks.ts"
import { type Autonomy, PolicyEngine, pickOption } from "./policy.ts"
import { AdapterRegistry } from "./registry.ts"
import { readReport, reportLines, type StoredReport } from "./reports.ts"
import { ResourceMonitor } from "./resources.ts"
import { ReviewLoops } from "./review-loop.ts"
import { rewindBeforeTurn } from "./rewind.ts"
import { houseRulesBlock, type Rules, rulesActive, staticRulesActive, staticViolations, withProtected } from "./rules.ts"
import { ScreenManager } from "./screen/manager.ts"
import { SPEC_FIRST_BLOCK, SpecFlow, specWorkerBlock } from "./spec.ts"
import { prepareStyle } from "./styles.ts"
import { noticeStaleHolds } from "./takeover.ts"

/** A worker whose model Baton chose (cost-aware routing): enough to retry it one tier up. */
export interface RoutedSpawn {
  kind: string
  basis: "track-record" | "no-data"
  tier?: "small" | "medium" | "large"
  why: string
  /** The spawn as asked (minus model / tier): an escalated retry repeats it. */
  retry: SpawnParams
}

export interface AgentRuntime {
  info: AgentInfo
  adapter: AgentAdapter
  caps: AdapterCapabilities
  session?: AgentSession
  token: string
  inbox: InboxMessage[]
  /** The user's inputs it has not received yet, oldest first (mirrors the `input.*` events). */
  inputs: UserInput[]
  /** Agents waiting on this agent's next turn result (dispatchers). */
  resultTo: Set<string>
  /** Pending wait_for_results / read_inbox long-polls. */
  waiters: Set<() => void>
  /** Timestamps of auto-delivered prompts (loop protection). */
  deliveries: number[]
  lastProgressSent?: number
  /** Watchdog bookkeeping. */
  lastEventAt: number
  lastToolTitle?: string
  toolRepeats: number
  /** The latest repeat of `lastToolTitle` and its output: a different output is progress. */
  loopCallId?: string
  loopOutput?: string
  flagged?: "stalled" | "looping"
  lastAssistantText: string
  turnDiff: { added: number; removed: number }
  /** "toolCallId|path" → that edit's stats (updates repeat a tool's content: count each once). */
  turnEdits: Map<string, { added: number; removed: number }>
  /** Why the last turn failed, when Baton knows better than the agent's own summary. */
  failReason?: string
  /** Acceptance check outcome to append to the next result. */
  acceptanceNote?: string
  /** House rules outcome (format, checks, commits, paths) to append to the next result. */
  rulesNote?: string
  /** A review verdict submitted this turn: goes out with the reviewer's own result (once). */
  reviewNote?: string
  /** The last non-empty summary of any turn (a follow-up turn without one falls back to it). */
  lastSummary?: string
  /** Approval answers decided before the session existed (asked during adapter.start): sent once it does. */
  earlyAnswers?: { requestId: string; optionId: string | null; by: "user" | "policy" | "timeout" | "cancelled"; who?: string }[]
  /** Turn ended, result not out yet (acceptance check running): messages wait for the result. */
  finishing?: boolean
  /** Failed acceptance checks in a row (the worker gets two more tries). */
  acceptanceTries?: number
  /** Its acceptance check came back inconclusive (machine overloaded) and Baton is re-running it once. */
  acceptanceRetried?: boolean
  /** Baton chose its model (cost-aware routing): the tier, and how to start a retry one tier up. */
  routed?: RoutedSpawn
  /** Its result must list screenshots that exist (frontend / visual-qa role, or a task with evidence: "screenshots"). */
  needsEvidence?: boolean
  /** Sent back once already for missing UI evidence (the next miss is reported to the lead). */
  evidenceAsked?: boolean
  /** UI evidence outcome to append to the next result. */
  evidenceNote?: string
  /** Reports it submitted (submit_report) since its last result: linked (or inlined) in the next one. */
  reports?: StoredReport[]
  busy: boolean
  closing: boolean
  /** Aborts an adapter.start still in flight (kill() during start). */
  startAbort?: AbortController
  budgetWarned: boolean
  /** Per-agent budget exceeded: no new prompts until the budget is raised. */
  budgetStopped?: boolean
  /** Blocking baton tool calls in flight (wait_for_results, plan_tasks, asks) — not a stall. */
  blocked: number
  /** Tool calls started but not finished (long commands aren't stalls either). */
  openTools: Set<string>
  /** Retry timer for messages held back by the delivery rate limit. */
  flushTimer?: ReturnType<typeof setTimeout>
  /** Approval the agent would have without a run-wide autonomy override. */
  baseApproval: ApprovalMode
  /** agent.exited side effects (results, tasks) — started once, awaited by kill(). */
  exitHandled?: Promise<void>
  /** Its workspace removed and leftovers swept (runs in the background after the exit). */
  cleanedUp?: Promise<void>
  /** Its session closed (or its process tree force-ended): kill() doesn't wait for it, close() does. */
  sessionClosed?: Promise<void>
  /** An adapter start (spawn or wake) is under way: settles once its session is either kept or being closed. */
  startSettled?: Promise<void>
  /** Running commands' latest output: shown live (throttled), stored once with the result. */
  liveOutput: Map<string, { content: ToolContent; dirty: boolean; timer?: ReturnType<typeof setTimeout> }>
  /** What the session was started with (a sleeping agent wakes with it plus its resume id). */
  startCfg?: SessionConfig
  /** Session generation: events from a session closed for sleep are dropped. */
  gen: number
  /** Idle sleep: session closed to save memory, worktree / claims / name kept. */
  sleeping?: { resumeId: string; since: number }
  /** A wake in flight (everyone who needs the session awaits the same one). */
  waking?: Promise<void>
  /** When it last went idle (turn ended / woke up). */
  idleSince: number
  /** The close of the session it slept from (a wake waits for it). */
  sleepClose?: Promise<void>
  /** Taken over by the user (takeover.ts): asleep, and nothing wakes it until it is handed back. */
  held?: {
    since: number
    by?: string
    /** Connection whose take-over window drives it (gone: nobody is at the wheel). */
    conn?: string
    /** Told the lead / user it's been held with no window open. */
    staleNoticed?: boolean
  }
  /** Prompts on their way into the session (sent, turn not started yet): take-over waits for them. */
  prompting?: number
  /** Background shell jobs it started (run_in_background) that haven't ended. */
  bg: BackgroundJobs
  /** Nudged once already to wait for its background job (the next unfinished result goes out provisional). */
  bgNudged?: boolean
  /** Why its next result is provisional (it ended its turn with work still running). */
  provisional?: string
  /** Came back in a fresh session (no resume, or it failed): its next prompt carries this checkpoint brief. */
  restoreBrief?: { runId: string; agentId: string }
  /** The agent it continues (resumed from another run): read_checkpoint falls back to its checkpoints. */
  restoredFrom?: { runId: string; agentId: string }
}

/** How often a running command's output is sent to the screen. */
const LIVE_OUTPUT_MS = 250

type ToolUpdate = Extract<AgentEvent, { type: "tool.update" }>["data"]

/** What a turn said and changed, captured when it ends (the result may go out later). */
interface TurnSnapshot {
  text: string
  diff: { added: number; removed: number }
}

/** The shell command of a tool call (its input when given, else its title). */
export function commandOf(call: { title: string; rawInput?: unknown }): string {
  const raw = call.rawInput as { command?: unknown; cmd?: unknown } | undefined
  const c = raw && typeof raw === "object" ? (raw.command ?? raw.cmd) : undefined
  if (typeof c === "string" && c.trim()) return c.trim()
  if (Array.isArray(c) && c.length) return c.map(String).join(" ")
  return call.title
    .replace(/^(?:Run|Ran|Running)\s+/, "")
    .replace(/^Bash\((.*)\)$/s, "$1")
    .trim()
}

const READ_ONLY = new Set([
  "cd",
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "less",
  "wc",
  "rg",
  "grep",
  "egrep",
  "find",
  "fd",
  "tree",
  "stat",
  "file",
  "which",
  "echo",
  "true",
  "realpath",
  "dirname",
  "basename",
])
const READ_ONLY_GIT = new Set(["status", "diff", "log", "show", "branch", "rev-parse", "ls-files", "blame"])

/** Navigation / inspection only (cd, ls, cat, rg, git status|diff|log …): never a sign of a loop. */
export function isReadOnlyCommand(command: string): boolean {
  let cmd = command.trim()
  const wrapped = /^(?:\/\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(cmd)
  if (wrapped) cmd = wrapped[2] as string
  const parts = cmd
    .split(/&&|\|\||;|\||\n/)
    .map((p) => p.trim().replace(/^(?:\w+=\S*\s+)+/, ""))
    .filter(Boolean)
  if (!parts.length) return false
  return parts.every((p) => {
    const [w, sub, ...rest] = p.split(/\s+/)
    if (!w) return true
    if (w === "git") return !!sub && READ_ONLY_GIT.has(sub)
    if (w === "sed") return sub === "-n" && !rest.some((a) => a.startsWith("-i"))
    return READ_ONLY.has(w)
  })
}

/**
 * A running command's output so far — nothing else. Agents send one per chunk with all the
 * output yet; storing each made logs of gigabytes, so these are shown live and not stored.
 */
/** `text` cut to at most `max` characters: its first and last halves around an "… N chars omitted …" marker. */
export function clipMiddle(text: string, max: number): string {
  return clipWithPointer(text, max).text
}

function isOutputProgress(d: ToolUpdate): boolean {
  return (
    (d.status === undefined || d.status === "in_progress") &&
    !d.title &&
    !d.summary &&
    d.content?.length === 1 &&
    d.content[0]!.type === "terminal" &&
    // native and ACP agents say "still running" with exitCode: null
    d.content[0]!.exitCode == null
  )
}

/** One message the user typed to an agent, from `input.pending` until `input.delivered`. */
export interface UserInput {
  inputId: string
  text: string
  mode: "steer" | "queue"
  author?: string
  /** Appended to what the agent receives (inlined @file mentions), not to what the user sees. */
  attach?: string
  /** Attached images (attachments.ts). */
  images?: PromptImage[]
  /** Given to the adapter (a steer, or a prompt in flight): no longer cancellable. */
  handed: boolean
  /** A steer the agent has passed a step boundary since (all tools done): it reads it with its next step. */
  boundary?: boolean
}

export interface InboxMessage {
  messageId: string
  from: string
  fromName: string
  kind: BusKind
  body: string
  ts: number
  /** Doesn't start a turn or end a wait: read along with the next real message (acks, chatter). */
  quiet?: boolean
  /** Ends any wait (wait_for_results) right away, whatever it waits for (e.g. a worker blocked on an approval). */
  urgent?: boolean
  /** A result's stored full text (read_result). */
  resultId?: string
  /** Characters cut out of `body` (read_result / read_message has them). */
  omitted?: number
}

export interface RuntimeOptions {
  projectRoot: string
  config: BatonConfig
  storePath?: string
  /** Where agent detection results persist between daemon starts (the daemon passes it; tests don't). */
  detectCachePath?: string
  /** Continue an existing run instead of creating a new one. */
  continueRunId?: string
  /** Base URL of the MCP server (set by the daemon once it's listening). */
  mcpBaseUrl?: string
  /** Free / total system memory in bytes (tests inject these). */
  freemem?: () => number
  totalmem?: () => number
  /** The OS process table (tests inject fixtures). */
  readProcessTable?: () => Promise<ProcRow[]>
  /** Leftover-program tracking overrides (tests inject process lists, a fake job, a fake end). */
  leftovers?: Partial<LeftoverDeps>
  /** How `config` was loaded (its overrides …): re-reading a config file (rules) loads it the same way. */
  configLoad?: LoadConfigOptions
}

const GIB = 1024 ** 3

const MAX_AUTO_DELIVERIES_PER_MIN = 20
/** How long an adapter that ran out of quota is kept out of new spawns. */
const QUOTA_COOLDOWN_MS = 30 * 60_000
/** Worker↔worker chat messages within PAIR_WINDOW_MS before further ones stop waking the other side. */
const MAX_PAIR_CHAT = 6
const PAIR_WINDOW_MS = 5 * 60_000

const ACK =
  /^(?:ok(?:ay)?|thanks?(?: you)?|thx|ty|ack(?:nowledged)?|got it|received|noted|confirmed|understood|great|perfect|sounds good|all good|closing (?:this )?out|closed out|nothing further|no further action)\b/i

/** A message that needs no answer: "Thanks, acknowledged." / "Got it — closing out." */
/** Out of quota / credits / plan usage: retrying won't help for a long while. */
const QUOTA =
  /usage (?:limit|exceeded|cap)|free usage|quota|insufficient[_ ]?(?:quota|credits?|balance|funds)|credit balance|out of credits|billing|payment required|\b402\b|subscribe to|upgrade your plan|usage_limit|resource[_ ]exhausted/i

export function isQuotaError(text: string): boolean {
  return QUOTA.test(text)
}

export function isAck(body: string): boolean {
  const t = body.trim()
  return t.length <= 160 && !t.includes("?") && ACK.test(t)
}

/** agent.exited reason for agents of a daemon that died, recorded when its run continues. */
export const DAEMON_RESTARTED = "daemon restarted"

/** What spawn() takes: the public SpawnParams plus the daemon's own (resume, orchestrator, routing). */
export type SpawnArgs = SpawnParams & {
  isOrchestrator?: boolean
  /** Native session id to resume (history → resume). */
  resumeId?: string
  /** Re-attach an existing worktree instead of creating one. */
  adoptWorkspace?: { path: string; branch?: string; base?: string }
  /** It continues this agent (resume): if its session starts fresh, the first prompt carries its checkpoint brief. */
  restore?: { runId: string; agentId: string }
  /** Baton routed it (no model / tier asked for): recorded for escalation and learning. */
  routed?: RoutedSpawn
  /** `/fork`: its worktree starts from this agent's current one. */
  seedFrom?: string
}

export type LeadParams = SpawnParams & Pick<SpawnArgs, "resumeId" | "restore">

export class Runtime {
  readonly store: EventStore
  readonly state = new RunState()
  readonly registry: AdapterRegistry
  /** The background detect after startup. */
  private warmTimer?: ReturnType<typeof setTimeout>
  readonly agents = new Map<string, AgentRuntime>()
  readonly policy: PolicyEngine
  /** User hooks (`[[hooks]]` in config). */
  readonly hooks: HookRunner
  runId: string
  config: BatonConfig
  mcpBaseUrl: string | undefined
  private counters = new Map<string, number>()
  /** Names handed out to spawns that haven't registered their agent yet (lowercase). */
  private pendingNames = new Set<string>()
  /** Acceptance checks, house-rule checks and merge verifies: one queue, resources.max_checks at a time. */
  readonly checks = new CheckQueue(() => this.config.resources.max_checks ?? 1)
  /** How long kill() lets a session close gracefully before its process tree is force-ended. */
  killGraceMs = 2000
  /** "a|b" (sorted agent ids) → timestamps of chat between two workers. */
  private pairChat = new Map<string, number[]>()
  private heartbeatTimer?: ReturnType<typeof setInterval>
  private watchdogTimer?: ReturnType<typeof setInterval>
  private runWarned = false
  /** Run budget exceeded: no new prompts or auto-deliveries until the budget is raised. */
  runStopped = false
  /** The run budget set for this run (/budget, an approved raise): survives config reloads. */
  private runBudgetOverride?: number
  /** Run-wide autonomy (normal = per-agent settings). */
  autonomy: Autonomy = "normal"
  private closed = false
  readonly projectRoot: string
  /** How the config was loaded (see RuntimeOptions.configLoad). */
  readonly configLoad: LoadConfigOptions
  readonly collab: Collaboration
  /** Learning from the user's corrections ("turn this into a rule?"). */
  readonly learning: Learning
  /** Auto-review loops (author ↔ reviewer until approved). */
  readonly reviewLoops: ReviewLoops
  /** Workers' headless browsers and off-screen terminals (screen tools). */
  readonly screens = new ScreenManager()
  private freemem: () => number
  private totalmem: () => number
  /** Memory per agent process tree (the memory view, low-memory warnings). */
  readonly resources: ResourceMonitor
  /** Programs agents left running once they stopped (one inbox item each stop, kept ones in /mem). */
  readonly leftovers: LeftoverManager
  /** Leftover sweeps still running (Baton waits for them before it exits). */
  private leftoverSweeps = new Set<Promise<unknown>>()
  /** close() has begun: leftovers are no longer asked about. */
  private shuttingDown = false
  /** Worker checkpoints ("where I am"): prompting, automatic snapshots, the fresh-session brief. */
  readonly checkpoints: Checkpoints
  /** Spec-first: the spec the lead proposes, the red run, the approval, its protected tests. */
  readonly spec: SpecFlow
  /** The cached process listing (memory view, leftover sweep, /ps). */
  readonly procs: ProcessSampler
  /** The team's PLAN doc (plan_read / plan_edit / plan_note, the Plan pane). */
  readonly planDoc: SharedPlan

  constructor(opts: RuntimeOptions) {
    this.registry = new AdapterRegistry(opts.detectCachePath ? { cachePath: opts.detectCachePath } : {})
    this.freemem = opts.freemem ?? availableMemory
    this.totalmem = opts.totalmem ?? osTotalmem
    // one cached process listing for the memory view and the leftover sweep (an OS call each)
    const procs = new ProcessSampler()
    this.procs = procs
    this.leftovers = new LeftoverManager({
      readDetails: (o) => procs.details(o),
      readPorts: () => readListeningPorts(),
      end: (pid) => endProcess(pid, { terminate: terminateProcess }),
      mode: () => this.config.resources.leftovers,
      rules: () => this.config.resources.leftover_rules,
      saveRule: (program, action) => this.saveLeftoverRule(program, action),
      emit: (ev, agentId) => void this.emit(ev, agentId),
      livePids: (except) => [...this.agents.values()].filter((a) => !a.closing && a.info.agentId !== except).flatMap((a) => a.session?.pids?.() ?? []),
      createJob: () => JobObject.create(),
      ...opts.leftovers,
    })
    this.resources = new ResourceMonitor({
      agents: () =>
        [...this.agents.values()]
          .filter((a) => !a.closing)
          .map((a) => {
            const pids = a.session?.pids?.() ?? []
            this.leftovers.track(a.info.agentId, pids)
            return {
              agentId: a.info.agentId,
              name: a.info.name,
              status: this.state.agents.get(a.info.agentId)?.status ?? "starting",
              pids,
            }
          }),
      leftovers: (rows) => this.leftovers.list(rows),
      onSample: (rows) => this.leftovers.prune(rows),
      readTable: opts.readProcessTable ?? (() => procs.processTable()),
      free: () => this.freemem(),
      total: () => this.totalmem(),
      minFreeGib: () => this.config.resources.min_free_gib,
      daemonRss: () => process.memoryUsage.rss(),
      note: (text) => this.emit({ type: "orch.note", data: { level: "warn", text } }, this.orchestrator()?.info.agentId),
    })
    this.projectRoot = opts.projectRoot
    this.configLoad = opts.configLoad ?? { projectRoot: opts.projectRoot }
    this.config = opts.config
    this.mcpBaseUrl = opts.mcpBaseUrl
    this.store = new EventStore(opts.storePath ?? ":memory:")
    this.policy = new PolicyEngine(opts.config.policy.preset, opts.config.policy.rules)
    this.hooks = new HookRunner({
      projectRoot: opts.projectRoot,
      runId: () => this.runId,
      note: (agentId, level, text) => this.emit({ type: "orch.note", data: { level, text } }, agentId ?? this.orchestrator()?.info.agentId),
    })
    this.runId = opts.continueRunId ?? this.store.createRun(opts.projectRoot)
    this.collab = new Collaboration(this)
    // merge verifies wait their turn with the acceptance checks (one test suite at a time)
    this.collab.workspaces.verifyRunner = async (cmd, cwd, timeoutMs) => {
      const r = await this.checks.run({ cmd, cwd, timeoutMs })
      const note = r.timedOut ? `\n(timed out after ${Math.round(timeoutMs / 1000)}s)` : ""
      return { code: r.timedOut ? -1 : (r.code ?? -1), output: `${r.output}${note}` }
    }
    this.reviewLoops = new ReviewLoops(this)
    this.checkpoints = new Checkpoints(this)
    this.spec = new SpecFlow(this)
    this.planDoc = new SharedPlan(this)
    this.state.projectRoot = opts.projectRoot
    this.state.projectName = opts.config.project.name ?? projectName(opts.projectRoot)
    // read from .git/HEAD: five git processes here held up every daemon start
    this.state.branch = gitBranch(opts.projectRoot)
    this.store.subscribe((e) => this.state.apply(e))
    this.learning = new Learning(this)
    this.store.subscribe((e) => this.learning.observe(e))
    watchForecast(this)
    if (opts.continueRunId) this.replayRun()
    else {
      this.emit({ type: "run.started", data: { cwd: opts.projectRoot, mode: opts.config.orchestrator.mode } })
    }
    if (opts.config.policy.autonomy !== "normal") {
      this.autonomy = opts.config.policy.autonomy
      this.policy.setAutonomy(this.autonomy)
      this.emit({ type: "run.autonomy", data: { mode: this.autonomy } })
    }
    this.watchdogTimer = setInterval(() => {
      this.watchdog()
      noticeStaleHolds(this)
      this.checkpoints.tick()
      void this.sleepIdle()
      void this.resources.checkLow().catch(() => {})
    }, 30_000)
    this.watchdogTimer.unref?.()
    if (opts.config.bus.heartbeat_s > 0) {
      this.heartbeatTimer = setInterval(() => this.heartbeat(), opts.config.bus.heartbeat_s * 1000)
      this.heartbeatTimer.unref?.()
    }
  }

  /** Restore the state of `this.runId` from its events: from here on they go on in the same log. */
  private replayRun(byUser = false) {
    for (const e of this.store.query({ runId: this.runId })) this.state.apply(e)
    this.emit({ type: "run.resumed", data: { cwd: this.projectRoot, ...(byUser ? { byUser } : {}) } })
    // agents the replay brought back that never exited belonged to a daemon that died: none of
    // them runs now (resuming the run starts them again), so their cards go
    for (const [id, a] of [...this.state.agents])
      if (a.status !== "exited") this.emit({ type: "agent.exited", data: { code: null, reason: DAEMON_RESTARTED } }, id)
    // the level in effect is the daemon's, not the one the run had back then
    if (this.state.autonomy !== this.autonomy) this.emit({ type: "run.autonomy", data: { mode: this.autonomy } })
  }

  /** What belongs to one run and not to the next one (/new, resuming another run). */
  enterRun(runId: string) {
    this.runId = runId
    this.collab.workspaces.runId = runId
    this.spec.forget()
    this.leadToRetry = undefined
    this.runStopped = false
    this.runWarned = false
  }

  /**
   * Go on with a past run: it becomes this daemon's run, with its id, its events and the state they
   * add up to; clients get its log from the start (control.ts). The agents of the run that is left
   * must be gone by now. `byUser`: they picked it (its budget starts over), not Baton after a restart.
   */
  openRun(runId: string, byUser: boolean) {
    this.enterRun(runId)
    this.replayRun(byUser)
  }

  /** What resuming this run brings back, for run.ended: the agents that are up, and a lead that should be but could not start. */
  agentsToResume(): string[] {
    const live = [...this.agents.values()].filter((a) => !a.closing).map((a) => a.info.agentId)
    const lead = this.orchestrator() ? undefined : this.leadToRetry?.restore?.agentId
    return lead ? [...live, lead] : live
  }

  async init(): Promise<void> {
    await this.registry.loadBuiltins()
    // warm the detect cache in the background (welcome screen, /agents, spawn defaults) — after
    // startup: cached adapters cost nothing, the others spawn their CLIs
    this.warmTimer = setTimeout(() => void this.registry.detectAll().catch(() => {}), 1500)
    this.warmTimer.unref?.()
    for (const err of this.registry.loadErrors) this.emit({ type: "log", data: { level: "warn", message: `adapter load: ${err}` } })
  }

  emit(ev: AgentEvent, agentId?: string): BatonEvent {
    return this.store.append(this.runId, ev, { agentId })
  }

  // ───────────────────────────── agents ─────────────────────────────

  private allocateName(adapter: string, requested?: string, self?: AgentRuntime): string {
    const taken = new Set([...this.agents.values()].filter((a) => !a.closing && a !== self).map((a) => a.info.name.toLowerCase()))
    // spawns still starting (awaiting detect) hold theirs: two at once must not both get "claude-1"
    for (const n of this.pendingNames) taken.add(n)
    // reserved addresses on the bus
    for (const r of ["orchestrator", "lead", "user", "baton", "all"]) taken.add(r)
    if (requested) {
      requested = requested.trim().replace(/^@/, "").replace(/\s+/g, "-") || adapter
      let name = requested
      let i = 2
      while (taken.has(name.toLowerCase())) name = `${requested}-${i++}`
      return name
    }
    const pattern = this.config.agent_style[adapter]?.name_pattern ?? "{adapter}-{n}"
    let n = this.counters.get(adapter) ?? 0
    let name: string
    do {
      n++
      name = pattern.replace("{adapter}", adapter).replace("{n}", String(n))
    } while (taken.has(name.toLowerCase()))
    this.counters.set(adapter, n)
    return name
  }

  /** Resolve a configured agent profile ("reviewer") or a raw adapter id ("codex"). */
  /** Roles and skills, read fresh (cheap: a few small files) so edits apply to the next spawn. */
  /** Switched off in [features] → empty, so nothing offers or applies them. */
  roles() {
    return this.config.features.roles ? loadRoles(this.projectRoot, this.config) : new Map<string, Role>()
  }

  skills() {
    return this.config.features.skills ? loadSkills(this.projectRoot, this.config) : new Map<string, Skill>()
  }

  /**
   * `disallowedTools` for a session: what a profile and the spawn ask for, plus — for a Claude lead —
   * Agent and Task, which it never gets (it delegates through spawn_agent only: Claude Code's own
   * subagents would run outside Baton, with no worktree, budget, transcript or review). Lists add up,
   * so a profile can't hand them back by setting its own list.
   */
  private disallowedTools(adapterId: string, lead: boolean, ...sources: (Record<string, unknown> | undefined)[]): { disallowedTools?: string[] } {
    const all = new Set<string>(lead && adapterId === "claude" ? ["Agent", "Task"] : [])
    for (const o of sources) {
      const v = o?.disallowedTools
      if (Array.isArray(v)) for (const t of v) if (typeof t === "string") all.add(t)
    }
    return all.size ? { disallowedTools: [...all] } : {}
  }

  /** The skills section of a worker's instructions: a menu (load_skill) or, without the bus, the full text. */
  private skillsBlock(names: string[], inline: boolean): string {
    const catalog = this.skills()
    const list = names.map((n) => catalog.get(n)).filter((x): x is Skill => !!x)
    if (inline) {
      let text = "\n## Skills\n"
      for (const s of list) {
        const body = readSkill(s)
        if (text.length + body.length > 24_000) break
        text += `\n${body}\n`
      }
      return text
    }
    return `\n## Skills\nYou have these skills. Load one with the load_skill tool before you start the part of the work it covers:\n${list.map((s) => `- ${s.name}: ${s.description}`).join("\n")}`
  }

  private resolveProfile(ref: string): { adapterId: string; profile?: BatonConfig["agents"][string] } {
    const profile = this.config.agents[ref]
    if (profile) return { adapterId: profile.adapter, profile }
    return { adapterId: ref }
  }

  async spawn(params: SpawnArgs): Promise<AgentInfo> {
    const reserved: string[] = []
    try {
      return await this.spawnAgent(params, reserved)
    } finally {
      for (const n of reserved) this.pendingNames.delete(n)
    }
  }

  private async spawnAgent(params: SpawnArgs, reserved: string[]): Promise<AgentInfo> {
    // a role supplies defaults (adapter, model, tier, access, acceptance, skills); explicit params win
    const role = params.role && !params.isOrchestrator ? this.roles().get(params.role.toLowerCase()) : undefined
    const adapterRef = params.adapter || role?.adapter || this.config.defaults.worker
    const { adapterId, profile } = this.resolveProfile(adapterRef)
    const adapter = this.registry.get(adapterId)
    if (!adapter)
      throw new Error(
        `unknown adapter "${adapterId}". Known: ${this.registry
          .list()
          .map((a) => a.id)
          .join(", ")}`,
      )
    const live = [...this.agents.values()].filter((a) => !a.closing).length
    if (!params.isOrchestrator && live >= this.config.budget.max_agents)
      throw new Error(`agent limit reached (${this.config.budget.max_agents}); raise budget.max_agents`)
    if (!params.isOrchestrator) {
      const low = lowMemory(this.freemem(), this.config.resources.min_free_gib)
      if (low) throw new Error(low)
    }
    if (params.parentId) {
      let depth = 0
      let p: string | undefined = params.parentId
      while (p) {
        const parent = this.agents.get(p)
        if (!parent || parent.info.isOrchestrator) break
        depth++
        p = parent.info.parentId
      }
      if (depth >= this.config.budget.max_depth) throw new Error(`spawn depth limit reached (${this.config.budget.max_depth})`)
    }

    // an agent resumed in its own run is the same agent: its feed, worktree and checkpoints go on
    const again = params.restore?.runId === this.runId ? params.restore.agentId : undefined
    const agentId = again && (this.agents.get(again)?.closing ?? true) ? again : newId("ag")
    const name = params.isOrchestrator ? "orchestrator" : this.allocateName(adapterId, params.name ?? (profile ? adapterRef : undefined))
    if (!params.isOrchestrator) {
      this.pendingNames.add(name.toLowerCase())
      reserved.push(name.toLowerCase())
    }
    let detected = await this.registry.detect(adapterId)
    // fail fast and clearly instead of starting a session that dies with "Not logged in" (a profile
    // with its own env / provider brings its own credentials)
    // (also: an adapter that just ran out of quota)
    if ((detected?.auth === "missing" || this.registry.cooling(adapterId)) && !profile?.env && !profile?.provider) {
      const why = await this.registry.unusable(adapterId)
      if (why) {
        const others = (await this.registry.detectAll())
          .filter((d) => d.installed && d.auth !== "missing" && !this.registry.cooling(d.id) && d.id !== adapterId && d.id !== "mock" && d.id !== "a2a")
          .map((d) => d.id)
        throw new Error(`${why}${others.length ? `. Ready to use: ${others.join(", ")}` : ""}`)
      }
      detected = await this.registry.detect(adapterId)
    }
    // a read-only role's instructions say "never edit": write access on top would contradict them
    if (params.access === "write" && role?.access === "read-only")
      throw new Error(
        `role "${role.name}" is read-only (its instructions forbid edits) — drop access: "write", or give a writing role (or no role) with instructions for this work`,
      )
    const access = params.access ?? role?.access ?? "write"
    const baseApproval = params.approval ?? profile?.approval ?? (params.isOrchestrator ? this.config.orchestrator.approval : this.config.defaults.approval)
    // plan mode: refused here when the adapter can't be held read-only
    const plan = planAtSpawn(this, params, adapter, adapter.capabilities(detected))
    const approval = plan === "policy" ? "ask" : capApproval(effectiveApproval(baseApproval, this.autonomy), access)
    const tier = params.tier ?? role?.tier
    const tierModel = tier ? this.config.routing[adapterId]?.[tier] : undefined
    // defaults.model belongs to the default worker's agent: other agents keep their own default
    const workerModel = !params.isOrchestrator && adapterRef === this.config.defaults.worker ? this.config.defaults.model : undefined
    const model =
      params.model ?? role?.model ?? profile?.model ?? tierModel ?? (params.isOrchestrator ? this.config.orchestrator.model : workerModel || undefined)
    // reasoning effort: explicit > role > profile > the orchestrator / default-worker setting; only for agents that have it
    const workerEffort = !params.isOrchestrator && adapterRef === this.config.defaults.worker ? this.config.defaults.effort : undefined
    const wantedEffort =
      params.effort ?? role?.effort ?? profile?.effort ?? (params.isOrchestrator ? this.config.orchestrator.effort : workerEffort) ?? undefined
    const { level: effort, problem: effortProblem } = resolveEffort(wantedEffort, wantedEffort ? await this.registry.effortsFor(adapterId, model) : undefined)
    // skills: the role's plus any asked for; unknown names are reported, not fatal
    const catalog = this.skills()
    // the house style the user taught the team (learned from corrections) comes with every worker
    const houseStyle = !params.isOrchestrator && this.config.features.skills && catalog.get(HOUSE_STYLE)?.source === "project" ? [HOUSE_STYLE] : []
    const wanted = [...new Set([...(role?.skills ?? []), ...(params.skills ?? []), ...houseStyle].map((x) => x.toLowerCase()))]
    const skills = wanted.filter((x) => catalog.has(x))
    // only worth a warning when skills are on; a role's skills are often built-in ones, so with
    // built-ins switched off their absence is expected (only the ones asked for by name are reported)
    const asked = new Set((params.skills ?? []).map((x) => x.toLowerCase()))
    const missingSkills = !this.config.features.skills ? [] : wanted.filter((x) => !catalog.has(x) && (asked.has(x) || this.config.skills.builtin))
    // the plan task it works on brings its own done-conditions, boundaries and acceptance check
    const task = params.taskId ? this.state.tasks.get(params.taskId) : undefined
    const acceptance = this.config.features.acceptance
      ? params.acceptance?.trim() ||
        task?.acceptance?.trim() ||
        // spec-first: the approved acceptance tests are every writing worker's check
        (!params.isOrchestrator && access !== "read-only" ? this.spec.acceptance() : undefined) ||
        role?.acceptance?.trim() ||
        undefined
      : undefined
    const evidence = !params.isOrchestrator && this.config.features.ui_evidence !== false && needsEvidence(role?.name ?? params.role, task?.evidence)
    const info: AgentInfo = {
      agentId,
      name,
      adapter: adapterId,
      role: params.role ?? profile?.role,
      model,
      ...(effort ? { effort } : {}),
      cwd: params.cwd ?? this.projectRoot,
      version: detected?.version,
      approval,
      label: params.label ?? profile?.label,
      parentId: params.parentId,
      isOrchestrator: params.isOrchestrator,
      ...(skills.length ? { skills } : {}),
      ...(access === "read-only" ? { access } : {}),
      ...(acceptance ? { acceptance } : {}),
      ...(plan ? { mode: "plan" as const, ...(plan === "policy" ? { planApproval: baseApproval } : {}) } : {}),
    }
    const rt: AgentRuntime = {
      info,
      adapter,
      caps: adapter.capabilities(detected),
      token: newId("tok"),
      inbox: [],
      inputs: [],
      resultTo: new Set(),
      waiters: new Set(),
      deliveries: [],
      lastAssistantText: "",
      turnDiff: { added: 0, removed: 0 },
      turnEdits: new Map(),
      busy: false,
      closing: false,
      budgetWarned: false,
      baseApproval,
      lastEventAt: Date.now(),
      toolRepeats: 0,
      blocked: 0,
      openTools: new Set(),
      liveOutput: new Map(),
      gen: 0,
      idleSince: Date.now(),
      bg: new BackgroundJobs(),
      ...(evidence ? { needsEvidence: true } : {}),
      ...(params.routed ? { routed: params.routed } : {}),
    }
    this.agents.set(agentId, rt)
    this.reviewLoops.setWanted(agentId, params.review)
    this.policy.setAccess(agentId, access)
    registerPlan(this, agentId, plan)
    this.emit({ type: "agent.spawned", data: info }, agentId)
    if (params.routed)
      this.emit(
        {
          type: "routing.decision",
          data: {
            kind: params.routed.kind,
            basis: params.routed.basis,
            adapter: adapterId,
            ...(model ? { model } : {}),
            ...(params.routed.tier ? { tier: params.routed.tier } : {}),
            why: params.routed.why,
          },
        },
        agentId,
      )
    if (effortProblem)
      this.emit(
        { type: "log", data: { level: "warn", message: `[${name}] effort ${wantedEffort}: ${adapter.displayName} ${effortProblem}; started without it` } },
        agentId,
      )
    if (missingSkills.length)
      this.emit({ type: "log", data: { level: "warn", message: `[${name}] unknown skills: ${missingSkills.join(", ")} (baton skills lists them)` } }, agentId)

    const peers = [...this.agents.values()].filter((a) => a !== rt && !a.closing).map((a) => a.info.name)
    const rolePrompt = role?.prompt || (info.role && this.config.features.roles ? this.config.roles[info.role]?.prompt : undefined)
    const playbook = loadPlaybook(params.isOrchestrator ? this.config.orchestrator.mode : "worker", this.projectRoot, this.config.features)
    // agents that can't reach Baton's bus (no MCP: remote A2A agents, plain CLIs) get a short brief
    // instead of a playbook full of tools they don't have
    const busless = !rt.caps.mcp && !params.isOrchestrator
    const systemPrompt = [
      busless
        ? `You are "${name}", one of several coding agents working on this project in a Baton session. Do the task you are given, then finish with a short summary of what you changed and how you verified it.`
        : playbook,
      busless ? undefined : identityBlock({ name, adapter: adapterId, isOrchestrator: params.isOrchestrator, peers }),
      params.isOrchestrator ? this.config.orchestrator.instructions : undefined,
      params.isOrchestrator ? workspacePolicy(this.config) : undefined,
      params.isOrchestrator && this.config.orchestrator.spec_first ? SPEC_FIRST_BLOCK : undefined,
      rolePrompt ? `\n## Your role: ${info.role}\n${rolePrompt}` : undefined,
      access === "read-only"
        ? "\n## Read-only\nYou may read files and run commands, but not edit files: Baton refuses your edits. Report what should change instead; anything longer than a screen goes in submit_report(title, markdown), not a file."
        : undefined,
      params.instructions?.trim() ? `\n## Instructions for you\n${params.instructions.trim()}` : undefined,
      doneMeansBlock({ acceptance, doneWhen: task?.doneWhen, boundaries: task?.boundaries, evidence }),
      params.isOrchestrator || access === "read-only" ? undefined : specWorkerBlock(this.spec.approved),
      params.isOrchestrator || access === "read-only" ? undefined : houseRulesBlock(this.houseRules(), this.learning.learnedHouseRules()),
      skills.length ? this.skillsBlock(skills, busless) : undefined,
      this.config.features.notes ? notesBlock(this.projectRoot, this.config.notes.max) : undefined,
      busless ? undefined : this.planDoc.spawnBlock(),
    ]
      .filter(Boolean)
      .join("\n")

    try {
      return await this.startAgent(rt, params, { adapter, profile, model, approval, systemPrompt })
    } catch (e) {
      // whatever failed after agent.spawned: the card must not stay up as a live agent
      if (this.state.agents.get(agentId)?.status !== "exited") {
        const message = e instanceof Error ? e.message : String(e)
        rt.closing = true
        this.emit({ type: "agent.exited", data: { code: null, reason: message } }, agentId)
        // it can fail after its session started (a first prompt that throws): that CLI must not run on
        if (rt.session) void this.closeSession(rt, rt.session)
        await this.onExited(rt, message)
      }
      throw e
    }
  }

  /** The part of spawn() after agent.spawned: provider, workspace, the adapter session, first prompt. */
  private async startAgent(
    rt: AgentRuntime,
    params: SpawnArgs,
    s: {
      adapter: AgentAdapter
      profile: BatonConfig["agents"][string] | undefined
      model: string | undefined
      approval: ApprovalMode
      systemPrompt: string
    },
  ): Promise<AgentInfo> {
    const { adapter, profile, model, approval, systemPrompt } = s
    const info = rt.info
    const { agentId, name } = info
    const providerId = profile?.provider
    const providerCfg = providerId ? this.config.providers[providerId] : undefined
    const provider = providerCfg
      ? {
          id: providerId as string,
          kind: providerCfg.kind,
          baseUrl: providerCfg.base_url,
          apiKey: await resolveSecret(providerCfg.api_key),
          headers: providerCfg.headers,
        }
      : undefined

    // workers get their own git worktree; the orchestrator (and explicit cwd) work in place
    const isolation = params.isolation ?? (params.isOrchestrator || params.cwd ? "shared" : this.config.workspace.isolation)
    if (params.adoptWorkspace) info.cwd = this.collab.adopt(rt, params.adoptWorkspace)
    else if (isolation === "worktree") {
      try {
        info.cwd = await this.collab.prepare(rt, "worktree", params.seedFrom)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        rt.closing = true
        this.emit({ type: "error", data: { message: `workspace for ${name}: ${message}`, fatal: true } }, agentId)
        this.emit({ type: "agent.exited", data: { code: null, reason: message } }, agentId)
        await this.onExited(rt, message)
        throw new Error(`could not create a worktree for ${name}: ${message}`)
      }
    } else this.emit({ type: "workspace.created", data: { path: info.cwd, mode: "shared" } }, agentId)
    if (params.taskId) this.collab.assignTask(params.taskId, agentId)
    // the files it owns: claimed for it, so others are warned off (and told who to talk to)
    if (params.files?.length) {
      const c = this.collab.claim(agentId, params.files)
      if (!c.ok)
        this.emit(
          {
            type: "orch.note",
            data: { level: "warn", text: `${name}: ${c.conflicts.map((x) => `${x.globs.join(", ")} already claimed by ${x.agent}`).join("; ")}` },
          },
          agentId,
        )
    }

    const ac = new AbortController()
    rt.startAbort = ac
    let session: AgentSession
    // the user's own MCP servers (config, .mcp.json, ~/.claude.json) next to Baton's bus
    const userMcp = await userMcpServers(
      this,
      { name, adapter: adapter.id, profile: params.adapter, role: params.role, isOrchestrator: !!params.isOrchestrator },
      rt.caps,
      agentId,
    )
    const startCfg: SessionConfig = {
      agentId,
      name,
      cwd: info.cwd,
      model: model && providerCfg?.models?.[model] ? providerCfg.models[model] : model,
      ...(rt.info.effort ? { effort: rt.info.effort as EffortLevel } : {}),
      provider,
      systemPrompt,
      // identity travels as a bearer header, not in the URL (URLs end up in process lists and logs)
      mcpServers: [
        ...(this.mcpBaseUrl && rt.caps.mcp ? [{ name: "baton", url: `${this.mcpBaseUrl}/mcp`, headers: { Authorization: `Bearer ${rt.token}` } }] : []),
        ...userMcp,
      ],
      approval,
      env: { ...this.collab.workspaces.env(agentId), ...profile?.env, BATON_AGENT: name, BATON_AGENT_ID: agentId, BATON_PROJECT_ROOT: this.projectRoot },
      command: profile?.command,
      args: profile?.args,
      resumeId: params.resumeId,
      ...(planKind(this, agentId) === "native" ? { plan: true } : {}),
      // the lead's directory also receives merges — don't attribute those to its own commands
      options: {
        ...(params.isOrchestrator ? { shellDiffs: false } : {}),
        // the lead delegates through spawn_agent only: Claude Code's own subagents would run outside Baton
        // (no worktree, budget, transcript or review), so the orchestrator session doesn't get them at all
        ...profile?.options,
        ...params.options,
        ...this.disallowedTools(adapter.id, !!params.isOrchestrator, profile?.options, params.options),
      },
    }
    rt.startCfg = { ...startCfg, resumeId: undefined }
    const settled = this.startGate(rt)
    try {
      session = await adapter.start(startCfg, this.sessionContext(rt, ac.signal))
    } catch (e) {
      settled()
      rt.startAbort = undefined
      rt.earlyAnswers = undefined
      const message = e instanceof Error ? e.message : String(e)
      // killed while starting (the abort may be why start failed): kill() already reported the exit
      if (rt.closing) throw new Error(`${name} was stopped while starting`)
      this.emit({ type: "error", data: { message: `failed to start ${name}: ${message}`, fatal: true } }, agentId)
      rt.closing = true
      this.emit({ type: "agent.exited", data: { code: null, reason: message } }, agentId)
      await this.onExited(rt, message)
      throw new Error(`failed to start ${name}: ${message}`)
    }
    rt.startAbort = undefined
    if (rt.closing) {
      // killed (or exited) while the adapter was starting: nobody else would ever close this session
      rt.earlyAnswers = undefined
      this.closeLateSession(rt, session)
      settled()
      throw new Error(`${name} was stopped while starting`)
    }
    rt.session = session
    this.leftovers.track(agentId, session.pids?.() ?? [])
    settled()
    if (params.restore) {
      rt.restoredFrom = params.restore
      this.freshSession(rt, params.resumeId, params.restore)
      // recorded now: Claude Code only names its session with the first turn, and an agent that is
      // resumed, never prompted and closed again must still have it for the next resume
      const sessionId = session.resumeId()
      if (sessionId && this.state.agents.get(agentId)?.sessionId !== sessionId) this.emit({ type: "agent.session", data: { sessionId } }, agentId)
    }
    // approvals answered while the adapter was starting: deliver them now that there is a session
    for (const a of rt.earlyAnswers?.splice(0) ?? []) await this.resolvePermission(agentId, a.requestId, a.optionId, a.by, a.who)
    rt.earlyAnswers = undefined
    if (this.state.agents.get(agentId)?.status === "starting") this.emit({ type: "agent.status", data: { status: "ready" } }, agentId)
    if (params.prompt) await this.promptAgent(agentId, params.prompt, { from: params.parentId ?? "user", expectResult: !!params.parentId })
    // messages that arrived while the agent was starting
    else queueMicrotask(() => this.flushInbox(rt))
    return info
  }

  /** Adapter context for one session of `rt`: events of a session closed for sleep are dropped. */
  private sessionContext(rt: AgentRuntime, signal: AbortSignal) {
    const gen = rt.gen
    const agentId = rt.info.agentId
    return {
      signal,
      log: (level: "debug" | "info" | "warn" | "error", message: string) =>
        this.emit({ type: "log", data: { level, message: `[${rt.info.name}] ${message}` } }, agentId),
      emit: (ev: AgentEvent) => {
        if (rt.gen === gen) this.onAgentEvent(rt, ev)
      },
    }
  }

  // ───────────────────────────── idle sleep ─────────────────────────────

  /** Whether `rt` could be put to sleep now (ignoring how long it has been idle). */
  canSleep(rt: AgentRuntime, opts: { keepQueued?: boolean } = {}): boolean {
    if (rt.info.isOrchestrator || !rt.session || rt.closing || rt.sleeping || rt.waking) return false
    if (rt.busy || rt.finishing || rt.blocked > 0 || rt.waiters.size > 0 || rt.openTools.size > 0) return false
    if (!rt.caps.resume || !rt.startCfg) return false
    if (!opts.keepQueued && (rt.inputs.length || rt.inbox.some((m) => !m.quiet))) return false
    if (rt.earlyAnswers?.length) return false
    const id = rt.info.agentId
    if (this.state.agents.get(id)?.status !== "ready") return false
    for (const p of this.state.approvals.values()) if (p.agentId === id) return false
    for (const a of this.asks.values()) if (a.agentId === id) return false
    const merge = this.state.workspaces.get(id)?.merge?.status
    if (merge === "queued" || merge === "verifying") return false
    return true
  }

  /**
   * Close an idle worker's session to free its memory; worktree, claims, name and inbox stay.
   * The next prompt resumes the native session (wake). False if it can't sleep now.
   */
  async sleepAgent(agentId: string, now = Date.now(), opts: { keepQueued?: boolean } = {}): Promise<boolean> {
    const rt = this.agents.get(agentId)
    if (!rt || !this.canSleep(rt, opts)) return false
    const session = rt.session as AgentSession
    const resumeId = session.resumeId()
    if (!resumeId) return false
    rt.gen++
    rt.session = undefined
    rt.sleeping = { resumeId, since: now }
    void this.screens.closeAgent(agentId)
    this.emit({ type: "agent.status", data: { status: "sleeping", detail: "idle: session closed to save memory, wakes on the next message" } }, agentId)
    const closing = Promise.race([session.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]).then(() => {})
    rt.sleepClose = closing
    await closing
    if (rt.sleepClose === closing) rt.sleepClose = undefined
    this.sweepLeftovers(rt, false)
    return true
  }

  /**
   * A session that was meant to resume `wanted` but started fresh (the adapter can't resume, the
   * native session is gone, or it fell back to a new one): its next prompt gets the checkpoint brief.
   */
  private freshSession(rt: AgentRuntime, wanted: string | undefined, from: { runId: string; agentId: string }) {
    const got = rt.session?.resumeId()
    if (wanted && rt.caps.resume && got === wanted) return
    rt.restoreBrief = from
    // the lead's pane is where you'd type "continue": say plainly that this is a new conversation
    const text = rt.info.isOrchestrator
      ? `The lead's earlier ${rt.adapter.displayName ?? rt.info.adapter} session ${wanted ? "could not be resumed (it is gone, or the CLI started a new one)" : "had no session to resume"}: it starts a new one and does not remember what is above. Your next message comes with a brief of this conversation, so it can carry on from there.`
      : `${rt.info.name} started a fresh session (${wanted ? "its session could not be resumed" : "no session to resume"}): its next message comes with its latest checkpoint, worktree state and original task`
    this.emit({ type: "orch.note", data: { level: rt.info.isOrchestrator ? "warn" : "info", text } }, rt.info.agentId)
  }

  /** Resume a sleeping agent's session (once, however many callers need it). */
  wake(rt: AgentRuntime): Promise<void> {
    if (!rt.sleeping) return Promise.resolve()
    rt.waking ??= this.doWake(rt).finally(() => {
      rt.waking = undefined
    })
    return rt.waking
  }

  private async doWake(rt: AgentRuntime): Promise<void> {
    const s = rt.sleeping
    const cfg = rt.startCfg
    if (!s || !cfg) return
    const agentId = rt.info.agentId
    await rt.sleepClose
    // the run's autonomy may have changed while it slept
    const approval = planCap(this, agentId, capApproval(effectiveApproval(rt.baseApproval, this.autonomy), rt.info.access ?? "write"))
    if (approval !== rt.info.approval) {
      rt.info.approval = approval
      this.emit({ type: "agent.updated", data: { approval } }, agentId)
    }
    this.emit({ type: "agent.status", data: { status: "starting", detail: "waking up" } }, agentId)
    const ac = new AbortController()
    rt.startAbort = ac
    let session: AgentSession
    const settled = this.startGate(rt)
    try {
      session = await rt.adapter.start(
        { ...cfg, name: rt.info.name, approval, resumeId: s.resumeId, plan: planKind(this, agentId) === "native" },
        this.sessionContext(rt, ac.signal),
      )
    } catch (e) {
      settled()
      rt.startAbort = undefined
      const message = e instanceof Error ? e.message : String(e)
      if (rt.closing) throw new Error(`${rt.info.name} was stopped while waking`)
      rt.closing = true
      rt.sleeping = undefined
      this.emit({ type: "error", data: { message: `failed to wake ${rt.info.name}: ${message}`, fatal: true } }, agentId)
      this.emit({ type: "agent.exited", data: { code: null, reason: message } }, agentId)
      await this.onExited(rt, message)
      throw new Error(`failed to wake ${rt.info.name}: ${message}`)
    }
    rt.startAbort = undefined
    if (rt.closing) {
      this.closeLateSession(rt, session)
      settled()
      throw new Error(`${rt.info.name} was stopped while waking`)
    }
    rt.sleeping = undefined
    rt.session = session
    this.leftovers.track(agentId, session.pids?.() ?? [])
    settled()
    this.freshSession(rt, s.resumeId, { runId: this.runId, agentId })
    rt.idleSince = rt.lastEventAt = Date.now()
    const st = this.state.agents.get(agentId)?.status
    if (st === "starting" || st === "sleeping") this.emit({ type: "agent.status", data: { status: "ready" } }, agentId)
  }

  /**
   * Put idle workers to sleep: every one idle longer than resources.idle_sleep_s, and — above the
   * warm cap (one per warm_per_gib of RAM, at least warm_min) — the longest-idle ones first.
   * Runs on the watchdog timer. Returns the names put to sleep.
   */
  async sleepIdle(now = Date.now()): Promise<string[]> {
    const r = this.config.resources
    if (this.closed || r.idle_sleep_s <= 0) return []
    const idleMs = r.idle_sleep_s * 1000
    const candidates = [...this.agents.values()].filter((a) => this.canSleep(a)).sort((a, b) => a.idleSince - b.idleSince)
    const pick = new Set(candidates.filter((a) => now - a.idleSince >= idleMs))
    let warm = candidates.length - pick.size
    const cap = warmCap(this.totalmem(), r.warm_per_gib, r.warm_min)
    // the cap still leaves a worker a short grace after its turn (the lead usually answers right away)
    const grace = Math.min(idleMs, 30_000)
    for (const a of candidates) {
      if (warm <= cap) break
      if (pick.has(a) || now - a.idleSince < grace) continue
      pick.add(a)
      warm--
    }
    const slept: string[] = []
    for (const a of pick) if (await this.sleepAgent(a.info.agentId, now)) slept.push(a.info.name)
    return slept
  }

  /** Deliver what waited while the agent was held (taken over): inputs first, then its inbox. */
  deliverWaiting(agentId: string): void {
    const rt = this.agents.get(agentId)
    if (rt && !rt.held && !rt.closing) this.flushInbox(rt)
  }

  /** Has a session, or can get one back (sleeping). */
  private reachable(rt: AgentRuntime): boolean {
    return !!rt.session || !!rt.sleeping
  }

  /** Requests the runtime already resolved — adapters echo their own `permission.resolved`. */
  private resolvedRequests = new Set<string>()

  private onAgentEvent(rt: AgentRuntime, ev: AgentEvent) {
    if (this.closed) return
    const agentId = rt.info.agentId
    // an earlier session of an agent that has been resumed since
    if (this.agents.get(agentId) !== rt) return
    // already reported gone (killed: kill() says so first): the adapter's own exit and anything
    // it sends while shutting down would bring the card back or record the exit twice
    if (this.state.agents.get(agentId)?.status === "exited") return
    if (ev.type === "permission.resolved" && this.resolvedRequests.has(ev.data.requestId)) return
    // the user's answer is recorded already; a cancel the adapter reports afterwards changes nothing
    if (ev.type === "question.answered" && !this.state.questions.has(ev.data.requestId)) return
    if (ev.type === "tool.update") {
      if (isOutputProgress(ev.data)) return rt.closing ? undefined : this.liveOutput(rt, ev.data)
      const last = rt.liveOutput.get(ev.data.toolCallId)
      const term = ev.data.content?.find((c) => c.type === "terminal")
      // a stored update with output is newer than what's live: the result mustn't fall back to it
      if (last && term && ev.data.status !== "completed" && ev.data.status !== "failed") last.content = term
      if (last && (ev.data.status === "completed" || ev.data.status === "failed")) {
        clearTimeout(last.timer)
        rt.liveOutput.delete(ev.data.toolCallId)
        // the result keeps the output it ended with when the agent doesn't repeat it
        if (!ev.data.content?.some((c) => c.type === "terminal")) ev = { ...ev, data: { ...ev.data, content: [...(ev.data.content ?? []), last.content] } }
      }
    }
    if (rt.inputs.length) this.inputTriggers(rt, ev)
    let stored: BatonEvent
    try {
      stored = this.emit(ev, agentId)
    } catch (e) {
      this.emit({ type: "log", data: { level: "warn", message: `[${rt.info.name}] invalid event ${ev.type}: ${e instanceof Error ? e.message : e}` } }, agentId)
      return
    }
    rt.lastEventAt = stored.ts
    this.hooks.onEvent(this.hookAgent(rt), stored.type, stored.data as unknown as Record<string, unknown>)
    if (rt.flagged === "stalled") rt.flagged = undefined
    if (stored.type === "tool.call") {
      rt.bg.call(stored.data)
      this.loopCheck(rt, stored.data)
      if (stored.data.status === "pending" || stored.data.status === "in_progress") rt.openTools.add(stored.data.toolCallId)
    } else if (stored.type === "tool.update") {
      const done = stored.data.status === "completed" || stored.data.status === "failed"
      if (done) rt.openTools.delete(stored.data.toolCallId)
      rt.bg.update({ toolCallId: stored.data.toolCallId, status: stored.data.status, output: toolText(stored.data) })
      // every tool is back: a steer handed meanwhile goes into the agent's next step
      if (done && rt.openTools.size === 0) for (const i of rt.inputs) if (i.handed) i.boundary = true
      this.loopProgress(rt, stored.data, done)
    }
    switch (stored.type) {
      case "turn.started":
        rt.busy = true
        rt.lastAssistantText = ""
        rt.turnDiff = { added: 0, removed: 0 }
        rt.turnEdits.clear()
        break
      case "message.completed":
        if (stored.data.role === "assistant" && stored.data.text.trim()) {
          rt.lastAssistantText = stored.data.text
          rt.lastSummary = stored.data.text
        }
        break
      case "tool.update":
        for (const c of stored.data.content ?? [])
          if (c.type === "diff") rt.turnEdits.set(`${stored.data.toolCallId}|${c.path}`, { added: c.added ?? 0, removed: c.removed ?? 0 })
        rt.turnDiff = { added: 0, removed: 0 }
        for (const d of rt.turnEdits.values()) {
          rt.turnDiff.added += d.added
          rt.turnDiff.removed += d.removed
        }
        break
      case "turn.completed":
      case "turn.interrupted":
        rt.busy = false
        rt.openTools.clear()
        this.storeLiveOutput(rt)
        // a steer the turn never got to: the agent has it now (adapters run it next, or folded it in)
        for (const i of rt.inputs.filter((x) => x.handed)) this.inputDelivered(rt, i, "steer")
        {
          const outcome = stored.type === "turn.interrupted" ? "interrupted" : stored.data.stopReason === "error" ? "failed" : "ok"
          // what this turn said and changed: a follow-up turn starting meanwhile mustn't replace it
          const snap: TurnSnapshot = { text: rt.lastAssistantText, diff: { ...rt.turnDiff } }
          if (stored.type === "turn.completed") rt.bg.reported = stored.data.background
          // "waiting for the test run to finish" with a background job still going is not a result:
          // the worker is nudged once to wait for it; a second such result goes out provisional
          if (outcome === "ok" && rt.resultTo.size && !rt.closing && this.holdForBackground(rt, snap)) {
            queueMicrotask(() => this.flushInbox(rt))
            break
          }
          // a worker with an acceptance check is done only when the check passes; messages that
          // arrive meanwhile wait for its result, then start a turn of their own
          // (house rules first: the formatter may change files the acceptance check then sees)
          const rules = this.rulesFor(rt)
          if (outcome === "ok" && (rt.info.acceptance || rt.needsEvidence || rules) && rt.resultTo.size && !rt.closing) {
            rt.finishing = true
            void this.finishChecks(rt, snap, rules)
              .catch(() => {})
              .finally(() => {
                rt.finishing = false
                queueMicrotask(() => this.flushInbox(rt))
              })
          } else this.reportResult(rt, outcome, snap)
        }
        queueMicrotask(() => this.flushInbox(rt))
        break
      case "agent.status":
        this.leftovers.track(agentId, rt.session?.pids?.() ?? [])
        if (stored.data.status === "ready") {
          rt.busy = false
          rt.idleSince = Date.now()
          queueMicrotask(() => this.flushInbox(rt))
        } else if (stored.data.status === "busy") {
          rt.busy = true
          // agents retry forever on an exhausted plan ("retrying (attempt 3): Free usage exceeded")
          if (stored.data.detail && /retry/i.test(stored.data.detail) && isQuotaError(stored.data.detail)) this.outOfQuota(rt, stored.data.detail)
        }
        break
      case "permission.requested":
        this.routePermission(rt, stored.data.requestId, stored.data.title, stored.data.kind, stored.data.detail, stored.data.options, stored.data.toolCallId)
        break
      case "question.requested": {
        // only the user answers questions: no policy, no autonomy level, no timeout
        const q = stored.data.questions
        const more = q.length > 1 ? ` (and ${q.length - 1} more)` : ""
        this.notifyApproval(rt, stored.data.requestId, `answer a question: ${q[0]?.question ?? ""}${more}`, undefined)
        break
      }
      case "usage.updated":
        this.checkBudget(rt)
        break
      case "error":
        if (/not logged in|authenticat|unauthori[sz]ed|\b401\b|invalid api key|please run \/login/i.test(stored.data.message)) {
          this.registry.forget(rt.info.adapter)
          this.authHint(rt)
        } else if (isQuotaError(stored.data.message)) this.outOfQuota(rt, stored.data.message)
        break
      case "agent.exited":
        rt.closing = true
        this.checkpoints.forget(agentId)
        this.collab.onEvent(rt, stored)
        onPlanEvent(this, rt, stored)
        void this.onExited(rt, stored.data.reason ?? (stored.data.code ? `exit code ${stored.data.code}` : "exited"))
        return
    }
    this.checkpoints.onEvent(rt, stored)
    this.collab.onEvent(rt, stored)
    onPlanEvent(this, rt, stored)
  }

  /** Store the last output of commands that never reported a result (the turn ended without one). */
  private storeLiveOutput(rt: AgentRuntime) {
    for (const [toolCallId, o] of rt.liveOutput) {
      clearTimeout(o.timer)
      this.emit({ type: "tool.update", data: { toolCallId, content: [o.content] } }, rt.info.agentId)
    }
    rt.liveOutput.clear()
  }

  /** Show a running command's latest output: right away, then at most every LIVE_OUTPUT_MS. */
  private liveOutput(rt: AgentRuntime, d: ToolUpdate) {
    rt.lastEventAt = Date.now()
    if (rt.flagged === "stalled") rt.flagged = undefined
    const id = d.toolCallId
    let entry = rt.liveOutput.get(id)
    if (!entry) {
      entry = { content: d.content![0]!, dirty: true }
      rt.liveOutput.set(id, entry)
    } else {
      entry.content = d.content![0]!
      entry.dirty = true
    }
    if (entry.timer) return
    const e = entry
    const flush = () => {
      e.timer = undefined
      if (this.closed || rt.liveOutput.get(id) !== e || !e.dirty) return
      e.dirty = false
      this.store.append(
        this.runId,
        { type: "tool.update", data: { toolCallId: id, content: [e.content] } },
        { agentId: rt.info.agentId, live: true, trusted: true },
      )
      e.timer = setTimeout(flush, LIVE_OUTPUT_MS)
    }
    flush()
  }

  /**
   * Everything that has to happen once an agent is gone — crashed, killed or failed to start:
   * dispatchers get a failed result (so wait_for_results returns), its task fails, pending
   * asks resolve, long-polls wake, and its workspace + leases are released.
   */
  private onExited(rt: AgentRuntime, reason: string): Promise<void> {
    rt.exitHandled ??= this.handleExit(rt, reason)
    return rt.exitHandled
  }

  private async handleExit(rt: AgentRuntime, reason: string): Promise<void> {
    rt.closing = true
    // where it worked, before its workspace is let go (the leftover sweep looks there)
    const ws = this.collab.workspaces.byAgent.get(rt.info.agentId)
    const worktree = ws?.mode === "worktree" ? (ws.root ?? ws.path) : undefined
    const wasBusy = rt.busy
    rt.busy = false
    if (rt.flushTimer) clearTimeout(rt.flushTimer)
    if (!this.closed) this.storeLiveOutput(rt)
    for (const o of rt.liveOutput.values()) clearTimeout(o.timer)
    rt.liveOutput.clear()
    for (const w of [...rt.waiters]) w()
    this.policy.forgetAgent(rt.info.agentId)
    // its checks (queued or running, with their process trees) go with it
    this.checks.cancel(rt.info.agentId)
    await this.screens.closeAgent(rt.info.agentId).catch(() => {})
    for (const [id, ask] of this.asks) if (ask.agentId === rt.info.agentId) void this.resolvePermission(rt.info.agentId, id, "no", "cancelled")
    for (const i of rt.inputs.splice(0))
      if (!this.closed) this.emit({ type: "input.cancelled", data: { inputId: i.inputId, reason: `${rt.info.name} exited` } }, rt.info.agentId)
    if (wasBusy || rt.resultTo.size) {
      if (!rt.lastAssistantText.trim()) rt.lastAssistantText = `(${rt.info.name} exited: ${reason})`
      this.reportResult(rt, "failed")
    } else this.collab.onResult(rt, "failed")
    if (!this.closed) this.reviewLoops.onReviewerExit(rt, reason)
    rt.inbox.length = 0
    rt.deliveries.length = 0
    rt.turnEdits.clear()
    rt.openTools.clear()
    // removing a worktree runs git: nobody waits for it (kill answers without it)
    rt.cleanedUp = (async () => {
      // the leftover sweep looks at what the session's tree left behind: after it ended
      // killed while its adapter was starting: the late session's close comes first
      if (rt.startSettled) await rt.startSettled
      if (rt.sleepClose) await rt.sleepClose
      if (rt.sessionClosed) await rt.sessionClosed
      if (!this.closed) await this.collab.remove(rt.info.agentId).catch(() => {})
      // the entry stays (names, reviews and results still refer to it); what it held goes
      rt.session = undefined
      this.sweepLeftovers(rt, true, worktree)
    })()
  }

  private authHinted = new Set<string>()

  /**
   * The agent's plan / credits ran out: stop the retry loop, say so plainly (to the lead and the
   * user), and keep this adapter out of new spawns and reviews for a while.
   */
  private outOfQuota(rt: AgentRuntime, detail: string) {
    if (rt.failReason) return
    const why = detail.replace(/^retrying \(attempt \d+\):\s*/i, "").slice(0, 200)
    rt.failReason = `${rt.info.adapter} is out of quota: ${why}`
    this.registry.markUnavailable(rt.info.adapter, `out of quota (${why})`, QUOTA_COOLDOWN_MS)
    this.emit({ type: "orch.note", data: { level: "warn", text: `${rt.info.name}: ${rt.failReason} — stopped its turn; use another agent` } }, rt.info.agentId)
    if (rt.busy) void rt.session?.interrupt().catch(() => {})
  }

  /** One actionable note per adapter when it fails on authentication. */
  private authHint(rt: AgentRuntime) {
    if (this.authHinted.has(rt.info.adapter)) return
    this.authHinted.add(rt.info.adapter)
    void this.registry.detect(rt.info.adapter).then((d) => {
      const hint = d?.authHint ?? `log in to ${rt.info.adapter} in a terminal`
      const others = ["codex", "claude", "opencode", "gemini", "cursor"].filter((a) => a !== rt.info.adapter)
      const switchHint = rt.info.isOrchestrator
        ? ` — or use another orchestrator: set [orchestrator] agent = "${others[0]}" in .baton/config.toml, or start with --orchestrator ${others[0]}`
        : ""
      this.emit({ type: "orch.note", data: { level: "warn", text: `${rt.info.adapter} is not authenticated: ${hint}${switchHint}` } }, rt.info.agentId)
    })
  }

  /**
   * Send input to an agent. `expectResult` (default: the sender dispatched work — i.e. it is
   * the orchestrator or the agent's parent) makes the agent's next turn result flow back to
   * the sender as a `result` bus message.
   */
  async promptAgent(
    agentId: string,
    text: string,
    opts: { from?: string; delivery?: Delivery; expectResult?: boolean; images?: PromptImage[] } = {},
  ): Promise<void> {
    const rt = this.agents.get(agentId)
    const heldError = (a: AgentRuntime) =>
      new Error(`${a.info.name} is taken over by ${a.held?.by ?? "the user"}: hand it back first (messages wait until then)`)
    if (rt?.held) throw heldError(rt)
    if (rt?.sleeping && !rt.closing) await this.wake(rt)
    // taken over while it was waking: the message waits (callers put it back) instead of going into a session about to close
    if (rt?.held) throw heldError(rt)
    if (!rt?.session || rt.closing) throw new Error(`agent ${agentId} is not running`)
    this.collab.cleanup.prompted(agentId, opts.from)
    if ((this.runStopped || rt.budgetStopped) && opts.from !== "user")
      throw new Error(`budget exceeded — ${rt.info.name} gets no new work until the budget is raised (budget.run_usd / budget.per_agent_usd)`)
    const fromAgent = opts.from ? this.agents.get(opts.from) : undefined
    const dispatcher = !!fromAgent && (fromAgent.info.isOrchestrator || rt.info.parentId === fromAgent.info.agentId)
    if (fromAgent && (opts.expectResult ?? dispatcher)) rt.resultTo.add(fromAgent.info.agentId)
    // what the user typed: hooks get this, not the brief / style / plan notes Baton puts in front of it
    const typed = text
    // images: as images to an adapter that takes them, else their saved paths in the text
    const pics = imagePrompt(text, opts.images, rt.caps)
    text = pics.text
    const withPics = (i: PromptInput): PromptInput => (pics.images ? { ...i, images: pics.images } : i)
    // a fresh session that should have continued an earlier one: it gets where it was first
    if (rt.restoreBrief) {
      const from = rt.restoreBrief
      rt.restoreBrief = undefined
      const brief = await this.checkpoints.brief(rt, from).catch(() => undefined)
      if (brief) text = `${brief}\n\n---\n\n${text}`
    }
    const styled = prepareStyle(this, rt, text)
    text = styled.text
    const input = { text: planPrompt(this, agentId, text), from: fromAgent?.info.name ?? opts.from }
    if (!fromAgent && opts.from !== "baton") this.hooks.fire({ event: "user_prompt", agent: this.hookAgent(rt), prompt: typed })
    const delivery = opts.delivery ?? "queue"
    if (!rt.session || rt.closing) {
      styled.rollback()
      throw new Error(`agent ${agentId} is not running`)
    }
    const session = rt.session
    rt.prompting = (rt.prompting ?? 0) + 1
    try {
      // only awaited when a snapshot is really taken: a prompt is otherwise delivered in the same tick
      const snap = rewindBeforeTurn(this, rt, text, delivery)
      if (snap) await snap
      if (delivery === "interrupt" && rt.busy) {
        await session.interrupt()
        await session.prompt(withPics(input))
      } else if (delivery === "steer" && rt.busy && rt.caps.steer && session.steer) {
        await session.steer(withPics(input))
      } else {
        await session.prompt(withPics(input))
      }
    } catch (e) {
      // not delivered: the next prompt must carry the style note again
      styled.rollback()
      throw e
    } finally {
      rt.prompting = Math.max(0, (rt.prompting ?? 1) - 1)
    }
  }

  async interrupt(agentId: string): Promise<void> {
    const rt = this.agents.get(agentId)
    if (!rt?.session) return
    await rt.session.interrupt()
  }

  /**
   * Stop an agent. It is reported gone at once; its session closes in the background (a grace of
   * killGraceMs, then its process tree is force-ended) and its workspace is cleaned up after.
   */
  async kill(agentId: string): Promise<void> {
    const rt = this.agents.get(agentId)
    if (!rt || rt.closing) return
    rt.closing = true
    rt.startAbort?.abort()
    if (this.state.agents.get(agentId)?.status !== "exited") this.emit({ type: "agent.exited", data: { code: 0, reason: "killed" } }, agentId)
    if (rt.session) this.closeSession(rt, rt.session)
    await this.onExited(rt, "killed")
  }

  /** Mark an adapter start under way; call the result once the session is kept or being closed. */
  private startGate(rt: AgentRuntime): () => void {
    let done!: () => void
    rt.startSettled = new Promise<void>((r) => {
      done = r
    })
    return done
  }

  /** A session that started after its agent was killed: track what it runs, then close it. */
  private closeLateSession(rt: AgentRuntime, session: AgentSession) {
    this.leftovers.track(rt.info.agentId, session.pids?.() ?? [])
    void this.closeSession(rt, session)
  }

  /** Close a session in the background: gracefully for killGraceMs, then end its process tree. */
  private closeSession(rt: AgentRuntime, session: AgentSession): Promise<void> {
    if (rt.sessionClosed) return rt.sessionClosed
    const pids = session.pids?.() ?? []
    const grace = this.killGraceMs
    rt.sessionClosed = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const closed = await Promise.race([
        Promise.resolve()
          .then(() => session.close())
          .then(
            () => true,
            () => true,
          ),
        new Promise<false>((r) => {
          timer = setTimeout(() => r(false), grace)
        }),
      ])
      clearTimeout(timer)
      if (!closed) await Promise.all(pids.map((pid) => killProcessTree(pid, "SIGKILL").catch(() => {})))
    })()
    return rt.sessionClosed
  }

  /** After an agent stopped (its tree already ended): look for what it left running. */
  private sweepLeftovers(rt: AgentRuntime, final: boolean, worktree?: string) {
    const ws = this.collab.workspaces.byAgent.get(rt.info.agentId)
    const dir = worktree ?? (ws?.mode === "worktree" ? (ws.root ?? ws.path) : undefined)
    const p: Promise<unknown> = this.leftovers
      .collect(rt.info.agentId, { name: rt.info.name, worktree: dir, final, exiting: this.shuttingDown })
      .catch(() => [])
      .finally(() => this.leftoverSweeps.delete(p))
    this.leftoverSweeps.add(p)
  }

  /** "Remember for blender": [resources.leftover_rules] in the user's config, and in effect right away. */
  private saveLeftoverRule(program: string, action: "end" | "keep") {
    this.config.resources.leftover_rules = { ...this.config.resources.leftover_rules, [program]: action }
    const path = join(configDir(), "config.toml")
    try {
      mkdirSync(dirname(path), { recursive: true })
      const text = existsSync(path) ? readFileSync(path, "utf8") : ""
      const key = /^[A-Za-z0-9_-]+$/.test(program) ? program : JSON.stringify(program)
      writeFileSync(path, setTomlValue(text, `resources.leftover_rules.${key}`, action))
      this.emit({
        type: "orch.note",
        data: { level: "info", text: `Remembered: ${action} ${program} when an agent leaves it running (resources.leftover_rules in ${path})` },
      })
    } catch (e) {
      this.emit({ type: "log", data: { level: "warn", message: `could not save the rule for ${program}: ${e instanceof Error ? e.message : String(e)}` } })
    }
  }

  /** Why a new heavy process (worker, headless browser) should wait for memory, or undefined. */
  lowMemoryNow(): string | undefined {
    return lowMemory(this.freemem(), this.config.resources.min_free_gib)
  }

  rename(agentId: string, name?: string, label?: string) {
    const rt = this.agents.get(agentId)
    if (!rt) return
    // the orchestrator keeps its address; renaming to the current name is a no-op
    if (name?.trim() && !rt.info.isOrchestrator && name.trim().toLowerCase() !== rt.info.name.toLowerCase())
      rt.info.name = this.allocateName(rt.info.adapter, name, rt)
    if (label !== undefined) rt.info.label = label
    this.emit({ type: "agent.updated", data: { name: rt.info.name, label: rt.info.label } }, agentId)
  }

  findAgent(ref: string): AgentRuntime | undefined {
    const clean = ref.replace(/^@/, "")
    if (clean === "orchestrator" || clean === "lead") {
      const o = this.orchestrator()
      if (o) return o
    }
    const v = this.state.findAgent(clean)
    const hit = v ? this.agents.get(v.agentId) : undefined
    if (hit && !hit.closing) return hit
    // a live agent may have reused the name of an exited one
    const lower = clean.toLowerCase()
    for (const a of this.agents.values()) if (!a.closing && a.info.name.toLowerCase() === lower) return a
    return undefined
  }

  orchestrator(): AgentRuntime | undefined {
    for (const a of this.agents.values()) if (a.info.isOrchestrator && !a.closing) return a
    return undefined
  }

  /** Set while a run is being resumed, until its lead is up: input waits for that lead instead of starting a fresh one. */
  leadResuming?: Promise<void>
  /** The resumed run's lead that could not start (logged out, offline): the next prompt tries it again. */
  leadToRetry?: LeadParams

  async ensureOrchestrator(): Promise<AgentRuntime> {
    await this.leadResuming
    const existing = this.orchestrator()
    if (existing) return existing
    if (!this.config.orchestrator.enabled) throw new Error("orchestrator is disabled (orchestrator.enabled = false)")
    const retry = this.leadToRetry
    if (retry) {
      // fails again (still logged out): kept for the next prompt, the conversation isn't given up for
      // that. A session that is really gone doesn't fail: it starts fresh, with a brief (freshSession)
      const lead = await this.spawnLead(retry)
      this.leadToRetry = undefined
      return lead
    }
    return this.spawnLead({ adapter: this.config.orchestrator.agent, label: this.config.orchestrator.mode })
  }

  /** A lead being started: whoever else needs one (a task, a resume) waits for it instead of starting a second. */
  private leadStarting?: Promise<AgentInfo>

  /** Resolves once a lead that is being started has come up (or failed); /new waits for it before ending the run. */
  async leadStartSettled(): Promise<void> {
    await this.leadStarting?.catch(() => {})
  }

  /** Start the lead, unless one is running or already starting (then that one). */
  async spawnLead(params: LeadParams): Promise<AgentRuntime> {
    for (;;) {
      const existing = this.orchestrator()
      if (existing) return existing
      if (!this.leadStarting) break
      await this.leadStarting.catch(() => {})
    }
    // a model chosen before the lead existed (/model orchestrator <model>) is used once, then forgotten
    const pending = this.state.leadModel
    if (pending) this.emit({ type: "orch.model", data: {} })
    const pendingEffort = this.state.leadEffort
    if (pendingEffort) this.emit({ type: "orch.effort", data: {} })
    const starting = this.spawn({ ...params, model: params.model ?? pending, effort: params.effort ?? pendingEffort, isOrchestrator: true })
    this.leadStarting = starting
    try {
      const info = await starting
      return this.agents.get(info.agentId) as AgentRuntime
    } catch (e) {
      if (pending) this.emit({ type: "orch.model", data: { model: pending } }) // the choice survives a failed start
      if (pendingEffort) this.emit({ type: "orch.effort", data: { effort: pendingEffort } })
      throw e
    } finally {
      if (this.leadStarting === starting) this.leadStarting = undefined
    }
  }

  // ───────────────────────────── bus ─────────────────────────────

  /** Resolve a bus address to agent runtimes. */
  resolveRecipients(to: string, from?: string): AgentRuntime[] {
    const live = [...this.agents.values()].filter((a) => !a.closing)
    if (to === "*" || to === "all") return live.filter((a) => a.info.agentId !== from)
    if (to.startsWith("role:")) return live.filter((a) => a.info.role === to.slice(5))
    if (to.startsWith("adapter:")) return live.filter((a) => a.info.adapter === to.slice(8))
    const one = this.findAgent(to)
    return one ? [one] : []
  }

  /**
   * The whole text of a bus message the bus clipped, or of a stored result: by result id, else by
   * message id (a result's stored text, a long message's stored text, else the body as sent).
   */
  fullText(p: { messageId?: string; resultId?: string }): { text: string; resultId?: string; omitted?: number } | undefined {
    const m = p.messageId ? this.state.bus.findLast((b) => b.messageId === p.messageId) : undefined
    const resultId = p.resultId ?? m?.resultId
    if (resultId) {
      const text = readStoredResult(this.projectRoot, this.runId, resultId)
      if (text !== undefined) return { text, resultId, ...(m?.omitted ? { omitted: m.omitted } : {}) }
    }
    if (!p.messageId) return undefined
    const stored = readStoredMessage(this.projectRoot, this.runId, p.messageId)
    if (stored !== undefined) return { text: stored, ...(m?.omitted ? { omitted: m.omitted } : {}) }
    return m ? { text: m.body } : undefined
  }

  /** A worker's stored result: `ref` is a result id, or an agent name (its latest result). */
  storedResult(ref: string): { id: string; text: string; all: string[] } | undefined {
    const latest = (name: string) => {
      const all = resultIds(this.projectRoot, this.runId, name)
      const id = all.at(-1)
      const text = id && readStoredResult(this.projectRoot, this.runId, id)
      return id && text !== undefined ? { id, text, all } : undefined
    }
    // a live agent's name first ("claude" must not read result "claude-5" of an agent named claude)
    const agent = this.findAgent(ref)
    if (agent) return latest(agent.info.name)
    const direct = readStoredResult(this.projectRoot, this.runId, ref)
    if (direct !== undefined) return { id: ref, text: direct, all: [ref] }
    return latest(ref)
  }

  /** Send a bus message. Returns the message id; throws if nobody matches `to`. */
  send(params: {
    from: string
    to: string
    body: string
    kind?: BusKind
    delivery?: Delivery
    replyTo?: string
    urgent?: boolean
    /** The full text of a (clipped) result, stored by reportResult. */
    resultId?: string
    /** Characters reportResult already cut out of `body`. */
    omitted?: number
  }): string {
    const sender = this.agents.get(params.from)
    const fromName = sender?.info.name ?? params.from
    const kind = params.kind ?? "chat"
    const recipients = this.resolveRecipients(params.to, params.from)
    if (recipients.length === 0) throw new Error(`no agent matches "${params.to}"`)
    if (this.config.bus.contact === "tree" && sender && !sender.info.isOrchestrator) {
      for (const r of recipients) {
        const ok =
          r.info.isOrchestrator ||
          r.info.parentId === sender.info.agentId ||
          sender.info.parentId === r.info.agentId ||
          r.info.parentId === sender.info.parentId
        if (!ok) throw new Error(`bus.contact = "tree": ${fromName} may not message ${r.info.name}`)
      }
    }
    const messageId = newId("msg")
    // too long for the bus: the full text is stored and the clipped body says how to read it
    let body = params.body
    let omitted = params.omitted
    if (body.length > this.config.bus.max_body) {
      let how: string | undefined
      try {
        saveMessage(this.projectRoot, this.runId, messageId, body)
        how = `read_message("${messageId}") for the full text`
      } catch {}
      const c = clipWithPointer(body, this.config.bus.max_body, how)
      body = c.text
      omitted = (omitted ?? 0) + c.omitted
    }
    const full = { ...(params.resultId ? { resultId: params.resultId } : {}), ...(omitted ? { omitted } : {}) }
    const toLabel = recipients.length === 1 ? (recipients[0] as AgentRuntime).info.agentId : params.to
    this.emit({
      type: "bus.message",
      data: {
        messageId,
        from: sender?.info.agentId ?? params.from,
        to: toLabel,
        kind,
        body,
        delivery: params.delivery ?? "queue",
        replyTo: params.replyTo,
        ...full,
      },
    })
    if (kind === "heartbeat" || kind === "progress") return messageId
    for (const r of recipients) {
      const quiet = this.isChatter(sender, r, kind, body)
      this.deliver(
        r,
        {
          messageId,
          from: params.from,
          fromName,
          kind,
          body,
          ts: Date.now(),
          ...(quiet ? { quiet } : {}),
          ...(params.urgent ? { urgent: true } : {}),
          ...full,
        },
        params.delivery ?? "queue",
      )
    }
    return messageId
  }

  /**
   * Agents politely ping-pong ("Thanks!" → "Acknowledged." → "Closing out." …), each message
   * buying the other a full turn. Acknowledgments, and worker↔worker chat beyond a few rounds,
   * are delivered quietly: they wait in the inbox for the next real message.
   */
  private isChatter(sender: AgentRuntime | undefined, to: AgentRuntime, kind: BusKind, body: string): boolean {
    if (!sender || (kind !== "chat" && kind !== "reply")) return false
    if (isAck(body)) return true
    if (sender.info.isOrchestrator || to.info.isOrchestrator) return false
    const key = [sender.info.agentId, to.info.agentId].sort().join("|")
    const now = Date.now()
    const ts = (this.pairChat.get(key) ?? []).filter((t) => now - t < PAIR_WINDOW_MS)
    ts.push(now)
    this.pairChat.set(key, ts)
    if (ts.length === MAX_PAIR_CHAT + 1)
      this.notifyLeadAbout(
        to,
        `${sender.info.name} and ${to.info.name} keep messaging each other (${MAX_PAIR_CHAT}+ messages in 5 min) — further chat between them no longer starts turns until you step in.`,
      )
    return ts.length > MAX_PAIR_CHAT
  }

  private formatForAgent(msgs: InboxMessage[]): string {
    if (msgs.length === 1) {
      const m = msgs[0] as InboxMessage
      if (m.from === "user") return m.body
      return `[baton] ${m.kind === "result" ? "Result" : "Message"} from ${m.fromName}:\n${m.body}\n\n(Reply with the baton send_message tool, to: "${m.fromName}" — only if there's something to say: don't answer thanks or acknowledgments.)`
    }
    return `[baton] ${msgs.length} messages:\n\n${msgs.map((m) => `— from ${m.fromName} (${m.kind}):\n${m.body}`).join("\n\n")}\n\n(Reply with the baton send_message tool where needed — don't answer thanks or acknowledgments.)`
  }

  private deliver(rt: AgentRuntime, msg: InboxMessage, delivery: Delivery) {
    if (!this.reachable(rt) || rt.closing || msg.quiet || rt.finishing) {
      rt.inbox.push(msg)
      return
    }
    // A pending wait_for_results / read_inbox long-poll consumes messages directly.
    if (rt.waiters.size > 0) {
      rt.inbox.push(msg)
      for (const w of [...rt.waiters]) w()
      return
    }
    const text = this.formatForAgent([msg])
    const from = msg.from
    // requests expect an answer; results/replies never trigger another result
    const expectResult = msg.kind === "request" ? true : msg.kind === "result" || msg.kind === "reply" ? false : undefined
    // a failed prompt (agent died, budget stop, adapter error) keeps the message for later
    const send = (via: Delivery | "prompt", d?: Delivery) =>
      this.promptAgent(rt.info.agentId, text, { from, delivery: d, expectResult }).then(
        () => this.markDelivered(msg.messageId, rt, via),
        () => {
          rt.inbox.push(msg)
        },
      )
    if (rt.busy) {
      if (delivery === "interrupt") return void send("interrupt", "interrupt")
      if (delivery === "steer" && rt.caps.steer) return void send("steer", "steer")
      rt.inbox.push(msg)
      return
    }
    if (this.runStopped || rt.budgetStopped || !this.allowAutoDelivery(rt)) {
      rt.inbox.push(msg)
      return
    }
    void send("prompt")
  }

  private allowAutoDelivery(rt: AgentRuntime): boolean {
    const now = Date.now()
    rt.deliveries = rt.deliveries.filter((t) => now - t < 60_000)
    if (rt.deliveries.length >= MAX_AUTO_DELIVERIES_PER_MIN) {
      if (!rt.flushTimer) {
        this.emit({ type: "orch.note", data: { text: `${rt.info.name}: message rate limit hit — holding messages in inbox`, level: "warn" } }, rt.info.agentId)
        // retry once the oldest delivery leaves the window
        const wait = 60_000 - (now - (rt.deliveries[0] ?? now)) + 50
        rt.flushTimer = setTimeout(() => {
          rt.flushTimer = undefined
          this.flushInbox(rt)
        }, wait)
        rt.flushTimer.unref?.()
      }
      return false
    }
    rt.deliveries.push(now)
    return true
  }

  private markDelivered(messageId: string, rt: AgentRuntime, via: string) {
    this.emit({ type: "bus.delivered", data: { messageId, to: rt.info.agentId, via } })
  }

  private flushInbox(rt: AgentRuntime) {
    if (rt.held) return
    if (this.flushInputs(rt)) return
    if (rt.busy || rt.finishing || rt.closing || !this.reachable(rt) || rt.waiters.size > 0 || !rt.inbox.some((m) => !m.quiet)) return
    if (this.runStopped || rt.budgetStopped) return
    if (!this.allowAutoDelivery(rt)) return
    const msgs = rt.inbox.splice(0)
    const only = msgs.length === 1 ? (msgs[0] as InboxMessage) : undefined
    const expectResult = only ? (only.kind === "request" ? true : only.kind === "result" || only.kind === "reply" ? false : undefined) : false
    // batched: every request in the batch still gets its answer routed back to its sender
    if (!only)
      for (const m of msgs) {
        const sender = this.agents.get(m.from)
        if (m.kind === "request" && sender && !sender.closing) rt.resultTo.add(sender.info.agentId)
      }
    void this.promptAgent(rt.info.agentId, this.formatForAgent(msgs), { from: only?.from, expectResult }).then(
      () => {
        for (const m of msgs) this.markDelivered(m.messageId, rt, "prompt")
      },
      () => {
        rt.inbox.unshift(...msgs)
      },
    )
  }

  drainInbox(agentId: string): InboxMessage[] {
    const rt = this.agents.get(agentId)
    if (!rt) return []
    const msgs = rt.inbox.splice(0)
    for (const m of msgs) this.markDelivered(m.messageId, rt, "inbox")
    return msgs
  }

  /**
   * Long-poll for inbox messages (used by wait_for_results / read_inbox). When `signal`
   * aborts (the agent's MCP request went away) nothing is consumed: messages stay in the
   * inbox and are delivered normally.
   */
  async waitInbox(agentId: string, timeoutMs: number, until?: (inbox: InboxMessage[]) => boolean, signal?: AbortSignal): Promise<InboxMessage[]> {
    const rt = this.agents.get(agentId)
    if (!rt) return []
    // the user's input ends any wait: the agent answers them first
    const ready = () => rt.inputs.length > 0 || (rt.inbox.some((m) => !m.quiet) && (!until || until(rt.inbox) || rt.inbox.some((m) => m.urgent)))
    if (!ready()) {
      const d = deferred<void>()
      const w = () => {
        if (ready() || rt.closing) d.resolve()
      }
      const onAbort = () => d.resolve()
      rt.waiters.add(w)
      rt.blocked++
      signal?.addEventListener("abort", onAbort, { once: true })
      const t = setTimeout(() => d.resolve(), timeoutMs)
      if (signal?.aborted) d.resolve()
      await d.promise
      clearTimeout(t)
      signal?.removeEventListener("abort", onAbort)
      rt.waiters.delete(w)
      rt.blocked--
    }
    if (signal?.aborted) {
      queueMicrotask(() => {
        this.steerHeld(rt)
        this.flushInbox(rt)
      })
      return []
    }
    return this.drainInbox(agentId)
  }

  // ───────────────────────────── the user's input ─────────────────────────────

  /**
   * The user's message to an agent. Idle: it starts a turn. Blocked in wait_for_results /
   * read_inbox: the wait returns with it (see takeInputsForWait). Busy: steered into the turn
   * when the adapter can, else held until the turn ends (cancellable and editable until then).
   * Every step is an `input.*` event, so any client can show what is still pending.
   */
  async userInput(
    agentId: string,
    text: string,
    opts: { who?: string; mode?: "steer" | "queue"; attach?: string; images?: PromptImage[] } = {},
  ): Promise<string> {
    const rt = this.agents.get(agentId)
    if (!rt || !this.reachable(rt) || rt.closing) throw new Error(`agent ${agentId} is not running`)
    // a sleeping agent is idle: its input goes in as a prompt (which wakes it)
    const canSteer = !!rt.caps.steer && (!!rt.session?.steer || !!rt.sleeping)
    const waiting = rt.waiters.size > 0
    const idle = !rt.busy && !rt.finishing && !waiting
    // a steer asked of an agent that can't take one waits for its turn to end, and says so
    const mode: UserInput["mode"] = waiting ? "steer" : opts.mode === "queue" || !canSteer ? "queue" : "steer"
    // the run is named after the first thing asked of it
    if (!this.state.title) this.setTitle(titleFromTask(text), "auto")
    const input: UserInput = {
      inputId: newId("in"),
      text,
      mode,
      handed: false,
      ...(opts.who ? { author: opts.who } : {}),
      ...(opts.attach ? { attach: opts.attach } : {}),
      ...(opts.images?.length ? { images: opts.images } : {}),
    }
    rt.inputs.push(input)
    this.emit(
      {
        type: "input.pending",
        data: {
          inputId: input.inputId,
          text,
          mode,
          ...(opts.who ? { author: opts.who } : {}),
          ...(input.images ? { images: input.images.map(imageMeta) } : {}),
        },
      },
      agentId,
    )
    if (waiting) for (const w of [...rt.waiters]) w()
    else if (idle) this.flushInputs(rt)
    else if (mode === "steer" && canSteer) await this.handSteer(rt, input)
    return input.inputId
  }

  /** Hand a steer to the running turn; if the adapter refuses, it waits for the turn to end instead. */
  private async handSteer(rt: AgentRuntime, input: UserInput) {
    input.handed = true
    try {
      await this.promptAgent(rt.info.agentId, input.text + (input.attach ?? ""), { from: "user", delivery: "steer", images: input.images })
    } catch {
      if (!rt.inputs.includes(input)) return
      input.handed = false
      input.mode = "queue"
      this.emit({ type: "input.updated", data: { inputId: input.inputId, mode: "queue" } }, rt.info.agentId)
      queueMicrotask(() => this.flushInbox(rt))
    }
  }

  /** Steer inputs that were meant for a wait that went away (its request was cancelled). */
  private steerHeld(rt: AgentRuntime) {
    if (!rt.busy || rt.closing || rt.waiters.size > 0 || !rt.caps.steer || !rt.session?.steer) return
    for (const i of rt.inputs) if (!i.handed && i.mode === "steer") void this.handSteer(rt, i)
  }

  /** Held inputs to an idle agent: one prompt (several queued messages go together). True if one was sent. */
  private flushInputs(rt: AgentRuntime): boolean {
    const held = rt.inputs.filter((i) => !i.handed)
    if (rt.held || !held.length || rt.busy || rt.finishing || rt.closing || !this.reachable(rt) || rt.waiters.size > 0) return false
    for (const i of held) i.handed = true
    const images = held.flatMap((i) => i.images ?? [])
    void this.promptAgent(rt.info.agentId, held.map((i) => i.text + (i.attach ?? "")).join("\n\n"), {
      from: "user",
      ...(images.length ? { images } : {}),
    }).then(
      () => {
        for (const i of held) this.inputDelivered(rt, i, "prompt")
      },
      (e) => {
        // taken over meanwhile: they wait for the hand-back
        if (rt.held) {
          for (const i of held) i.handed = false
          return
        }
        for (const i of held)
          if (rt.inputs.includes(i)) {
            rt.inputs.splice(rt.inputs.indexOf(i), 1)
            this.emit({ type: "input.cancelled", data: { inputId: i.inputId, reason: e instanceof Error ? e.message : String(e) } }, rt.info.agentId)
          }
      },
    )
    return true
  }

  /** Mark it received (once): clients move it to this point of the conversation. */
  private inputDelivered(rt: AgentRuntime, input: UserInput, via: "prompt" | "steer" | "wait") {
    const at = rt.inputs.indexOf(input)
    if (at < 0) return
    rt.inputs.splice(at, 1)
    this.emit({ type: "input.delivered", data: { inputId: input.inputId, via } }, rt.info.agentId)
  }

  /** Before an agent event is stored: inputs it shows the agent has received are delivered first (so they sit above it). */
  private inputTriggers(rt: AgentRuntime, ev: AgentEvent) {
    if (ev.type === "turn.started") {
      for (const i of rt.inputs.filter((x) => x.handed)) this.inputDelivered(rt, i, "prompt")
      return
    }
    const step =
      (ev.type === "tool.call" && !ev.data.parentToolCallId) || ((ev.type === "message.delta" || ev.type === "message.completed") && ev.data.role !== "user")
    if (step && rt.openTools.size === 0) for (const i of rt.inputs.filter((x) => x.handed && x.boundary)) this.inputDelivered(rt, i, "steer")
  }

  /**
   * For a wait that ended: the user's messages to return inside it (delivered now), and how many
   * steered ones the agent will read right after the tool result.
   */
  takeInputsForWait(agentId: string): { messages: { text: string; author?: string }[]; following: number } {
    const rt = this.agents.get(agentId)
    if (!rt) return { messages: [], following: 0 }
    const held = rt.inputs.filter((i) => !i.handed)
    for (const i of held) this.inputDelivered(rt, i, "wait")
    return {
      messages: held.map((i) => ({ text: i.text + (i.attach ?? "") + imageFallbackText(i.images), ...(i.author ? { author: i.author } : {}) })),
      following: rt.inputs.length,
    }
  }

  /** Withdraw a message the agent has not received yet (only while the daemon still holds it). */
  cancelInput(inputId: string): void {
    const { rt, input } = this.heldInput(inputId)
    rt.inputs.splice(rt.inputs.indexOf(input), 1)
    this.emit({ type: "input.cancelled", data: { inputId, reason: "cancelled" } }, rt.info.agentId)
  }

  /** Change a message the agent has not received yet. */
  editInput(inputId: string, text: string): void {
    const t = text.trim()
    if (!t) throw new Error("message is empty")
    const { rt, input } = this.heldInput(inputId)
    const names = [...this.agents.values()].map((a) => a.info.name)
    const img = editedImages(t, input.images, this.projectRoot, names)
    input.text = img.text
    input.images = img.images.length ? img.images : undefined
    input.attach = inlineFileMentions(img.text, this.projectRoot, names) || undefined
    this.emit({ type: "input.updated", data: { inputId, text: img.text } }, rt.info.agentId)
  }

  private heldInput(inputId: string): { rt: AgentRuntime; input: UserInput } {
    for (const rt of this.agents.values()) {
      const input = rt.inputs.find((i) => i.inputId === inputId)
      if (!input) continue
      if (input.handed) throw new Error(`${rt.info.name} already has that message, it can't be taken back`)
      return { rt, input }
    }
    throw new Error("that message was already delivered")
  }

  /** Track a blocking tool call so the watchdog doesn't flag the agent as stalled. */
  async whileBlocked<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    const rt = this.agents.get(agentId)
    if (rt) rt.blocked++
    try {
      return await fn()
    } finally {
      if (rt) {
        rt.blocked--
        rt.lastEventAt = Date.now()
      }
    }
  }

  private reportResult(rt: AgentRuntime, outcome: "ok" | "failed" | "interrupted", snap?: TurnSnapshot) {
    // a review loop's reviewer finishing (with or without its verdict)
    this.reviewLoops.onReviewerTurn(rt, outcome, (snap?.text ?? rt.lastAssistantText).trim())
    this.collab.onResult(rt, outcome)
    const review = rt.reviewNote
    rt.reviewNote = undefined
    if (rt.resultTo.size === 0) return
    const targets = [...rt.resultTo]
    rt.resultTo.clear()
    // captured now: the next turn may start (and reset these) before the workspace refresh below is done
    const turnDiff = { ...(snap?.diff ?? rt.turnDiff) }
    const summary = (snap?.text ?? rt.lastAssistantText).trim()
    // a follow-up turn that ended without a message (e.g. it only replied via send_message)
    const fallback = rt.lastSummary?.trim() ? `(no new summary this turn — ${rt.info.name}'s last summary:)\n${rt.lastSummary.trim()}` : "(no summary)"
    let text = rt.failReason
      ? `${rt.failReason}. It cannot work until that is resolved — give its task to a different agent (another adapter).`
      : summary || fallback
    if (rt.provisional && outcome === "ok" && !rt.failReason)
      text = `⚠ PROVISIONAL: ${rt.info.name} ended its turn while ${rt.provisional} — this may not be its final result. Ask it for the outcome (or wait for its next message) before acting on it.\n\n${text}`
    rt.provisional = undefined
    text = planResultText(this, rt, text, outcome)
    // a review verdict travels with the reviewer's own result: the lead gets it once
    // (a fail reason is never dropped; a summary that only repeats the verdict is)
    if (review) text = rt.failReason || !summary || !review.includes(summary) ? `${review}\n\n${text}` : review
    // Baton's own checks beat the worker's word: a summary that says "tests pass" over a failed
    // acceptance run gets a warning on top, so the lead can't miss the contradiction
    if (rt.acceptanceNote?.startsWith("acceptance ✗") && summary && claimsPassed(summary))
      text = `⚠ ${rt.info.name}'s summary says its tests/checks passed, but Baton's acceptance run FAILED (see "acceptance ✗" below) — trust Baton's run.\n\n${text}`
    // long reports (submit_report) travel as a link the lead can read_report; short ones inline
    if (rt.reports?.length) {
      text += `\n${reportLines(rt.reports, 3000, (id) => readReport(this.projectRoot, this.runId, id))}`
      rt.reports = undefined
    }
    const check = [rt.rulesNote, rt.acceptanceNote, rt.evidenceNote]
      .filter(Boolean)
      .map((x) => `\n${x}`)
      .join("")
    rt.rulesNote = undefined
    rt.acceptanceNote = undefined
    rt.evidenceNote = undefined
    const send = (d: { added: number; removed: number }, worktree: boolean) => {
      const diff = d.added || d.removed ? ` (+${d.added} −${d.removed})` : ""
      const where =
        worktree && (d.added || d.removed)
          ? `\n[changes are in ${rt.info.name}'s own worktree — call merge("${rt.info.name}") to bring them into the project]`
          : ""
      // the whole message must fit bus.max_body (send() cuts the end off otherwise — and the end of a
      // summary is usually the verdict): the text keeps its beginning and its end
      const head = `result ${outcome}${diff}\n`
      const room = Math.max(1000, Math.min(12_000, this.config.bus.max_body - head.length - check.length - where.length))
      // every result is kept whole (read_result); the bus carries its head and tail and says how to read the rest
      let resultId: string | undefined
      try {
        resultId = saveResult(this.projectRoot, this.runId, rt.info.name, `${head}${text}${check}${where}`)
      } catch {}
      const how = resultId ? `read_result("${rt.info.name}") for the full text (result_id "${resultId}")` : undefined
      const clipped = clipWithPointer(text, room, how)
      const omitted = clipped.omitted || undefined
      const body = `${head}${clipped.text}${check}${where}`
      // review loop: the lead gets one combined result once the reviewer approved (or rounds ran out)
      if (this.reviewLoops.onAuthorResult(rt, outcome, body, targets)) return
      for (const t of targets) {
        if (!this.agents.get(t) || this.agents.get(t)?.closing) continue
        try {
          this.send({ from: rt.info.agentId, to: t, body, kind: "result", delivery: "queue", resultId, omitted })
        } catch {}
      }
    }
    // a worktree's real diff (every file, however it was written: shell, scripts, generators) — the
    // sum of the edit tools' own diffs misses most of it
    if (this.collab.workspaces.byAgent.get(rt.info.agentId)?.mode === "worktree")
      void this.collab
        .refresh(rt.info.agentId)
        .catch(() => undefined)
        .then((w) => send(w ? stat(w.files) : turnDiff, true))
    else send(turnDiff, false)
  }

  /**
   * Background-job awareness: true when this turn's result is held back because the worker is
   * still waiting on something it started (it's nudged once). The second time the result goes out,
   * marked provisional for the lead.
   */
  private holdForBackground(rt: AgentRuntime, snap: TurnSnapshot): boolean {
    if (!extraBool(this.projectRoot, this.config, "workspace.background_nudge", true)) return false
    const p = pendingWork(snap.text, rt.bg.size)
    if (!p.pending) {
      rt.bgNudged = false
      return false
    }
    if (rt.bgNudged) {
      rt.bgNudged = false
      rt.provisional = p.why
      this.emit({ type: "orch.note", data: { level: "warn", text: `${rt.info.name}'s result is provisional: ${p.why}` } }, rt.info.agentId)
      return false
    }
    try {
      this.send({ from: "baton", to: rt.info.agentId, kind: "chat", body: NUDGE })
    } catch {
      return false
    }
    rt.bgNudged = true
    this.emit(
      {
        type: "orch.note",
        data: { level: "info", text: `${rt.info.name} ended its turn with work still running (${p.why}) — asked it to wait and report its final result` },
      },
      rt.info.agentId,
    )
    return true
  }

  /**
   * The gates after the acceptance check: a worker that must show UI evidence lists screenshots
   * that exist. Missing → it is sent back once (the result waits for its next turn); missing again
   * → the result goes to the lead with the problem spelled out.
   */
  private passGates(rt: AgentRuntime, snap: TurnSnapshot): void {
    if (rt.needsEvidence && this.config.features.ui_evidence !== false) {
      const ev = checkEvidence(snap.text, rt.info.cwd)
      if (!ev.ok) {
        if (!rt.evidenceAsked) {
          rt.evidenceAsked = true
          try {
            this.send({
              from: "baton",
              to: rt.info.agentId,
              kind: "chat",
              body: `Your result is missing UI evidence: ${ev.problem}.\n\nTake the screenshots (the visual-qa / ui-evidence skills show how), then finish again with an **Evidence** section listing their paths — relative to your worktree or absolute, files that exist on disk.`,
            })
            rt.acceptanceNote = undefined
            return
          } catch {}
        }
        rt.evidenceNote = `UI evidence ✗ ${rt.info.name}'s result has ${ev.problem} — its UI work is unproven`
      } else rt.evidenceNote = `UI evidence ✓ ${ev.found.length} screenshot(s)${ev.missing.length ? ` (missing: ${ev.missing.slice(0, 4).join(", ")})` : ""}`
      rt.evidenceAsked = false
    }
    this.reportResult(rt, "ok", snap)
  }

  /** The house rules, with the approved spec's files added to forbid_paths. */
  houseRules(): Rules | undefined {
    return withProtected(this.config.rules, this.spec.protectedPaths())
  }

  /** The house rules that apply to this agent's results (workers that can write; not the lead). */
  private rulesFor(rt: AgentRuntime): Rules | undefined {
    const r = this.houseRules()
    if (!rulesActive(r) || rt.info.isOrchestrator || rt.info.access === "read-only") return undefined
    return r
  }

  /** The gates a finished turn goes through, in order: house rules, acceptance check, UI evidence. */
  private async finishChecks(rt: AgentRuntime, snap: TurnSnapshot, rules?: Rules): Promise<void> {
    if (rules && !(await this.checkRules(rt, snap, rules))) return
    if (rt.info.acceptance) return this.checkAcceptance(rt, snap)
    rt.acceptanceTries = 0
    return this.passGates(rt, snap)
  }

  /**
   * Run a check command in the agent's workspace through the project's check queue. While it waits,
   * its tool call and the agent's status say so (a "ready" worker with nothing happening is waiting
   * for its check, not stuck).
   */
  private async runCheck(rt: AgentRuntime, cmd: string, toolCallId: string, title: string, what: string): Promise<CheckResult> {
    const id = rt.info.agentId
    const show = (s: CheckState) => {
      if (rt.closing) return
      const detail = s.state === "queued" ? `${what} queued (${s.ahead} ahead)` : `running its ${what}`
      this.emit({ type: "tool.update", data: { toolCallId, title: s.state === "queued" ? `${title} (queued, ${s.ahead} ahead)` : title } }, id)
      const st = this.state.agents.get(id)?.status
      if (st === "ready" || st === "busy") this.emit({ type: "agent.status", data: { status: st, detail } }, id)
    }
    const r = await this.checks.run({
      cmd,
      cwd: rt.info.cwd,
      env: this.collab.workspaces.env(id),
      timeoutMs: 10 * 60_000,
      owner: id,
      key: `${cmd}\0${rt.info.cwd}`,
      onState: show,
    })
    const st = this.state.agents.get(id)?.status
    if (!rt.closing && (st === "ready" || st === "busy")) this.emit({ type: "agent.status", data: { status: st } }, id)
    return r
  }

  /** One house-rule command in the agent's workspace, shown as a tool call (through the policy, like the acceptance check). */
  private async runRuleCommand(
    rt: AgentRuntime,
    cmd: string,
    what: string,
  ): Promise<{ ok: boolean; skipped?: boolean; aborted?: boolean; code: number | null; output: string }> {
    const id = rt.info.agentId
    let d = this.policy.decide({ agentId: id, agentName: rt.info.name, adapter: rt.info.adapter, title: `Bash(${cmd})`, kind: "execute", detail: cmd })
    if (d === "ask") d = (await this.askUser(id, `run ${rt.info.name}'s house-rule ${what}?`, cmd)) ? "allow" : "deny"
    if (d === "deny") return { ok: true, skipped: true, code: null, output: "" }
    const toolCallId = newId("rule")
    const title = `House rules: ${cmd}`
    this.emit({ type: "tool.call", data: { toolCallId, kind: "execute", name: "house-rules", title, status: "in_progress" } }, id)
    const r = await this.runCheck(rt, cmd, toolCallId, title, "house-rule check")
    // stopped meanwhile (killed, shutdown): that says nothing about the work, and nobody is left to tell
    if (rt.closing || r.aborted) return { ok: false, aborted: true, code: r.code, output: "" }
    const output = r.output.trim().split("\n").slice(-40).join("\n")
    const ok = r.code === 0
    this.emit(
      {
        type: "tool.update",
        data: {
          toolCallId,
          status: ok ? "completed" : "failed",
          content: [{ type: "terminal", terminalId: toolCallId, command: cmd, output, exitCode: r.code }],
          summary: ok ? "passed" : `failed (exit ${r.code ?? "timeout"})`,
        },
      },
      id,
    )
    return { ok, code: r.code, output }
  }

  /**
   * House rules: the formatter (its changes stay), the checks, then commit messages, forbidden
   * paths and the diff size. True → on to the acceptance check. A failure sends the worker the
   * exact output (sharing the acceptance check's retry budget); out of tries → the lead gets a
   * failed result saying "house rules failed: …".
   */
  private async checkRules(rt: AgentRuntime, snap: TurnSnapshot, rules: Rules): Promise<boolean> {
    const id = rt.info.agentId
    const problems: string[] = []
    const ran: string[] = []
    const skipped: string[] = []
    const cmds = [...(rules.format ? [{ cmd: rules.format, what: "formatter" }] : []), ...rules.checks.map((cmd) => ({ cmd, what: "check" }))]
    for (const { cmd, what } of cmds) {
      const r = await this.runRuleCommand(rt, cmd, what)
      if (rt.closing || r.aborted) return false
      if (r.skipped) skipped.push(cmd)
      else if (r.ok) ran.push(what === "formatter" ? "format" : `\`${cmd}\``)
      else problems.push(`${what} \`${cmd}\` exited ${r.code ?? "(timed out)"}:\n${r.output}`)
    }
    const ws = this.collab.workspaces.byAgent.get(id)
    if (ws?.mode === "worktree" && staticRulesActive(rules)) {
      const fresh = (await this.collab.refresh(id).catch(() => undefined)) ?? ws
      problems.push(...(await staticViolations(rules, fresh).catch((e: unknown) => [`couldn't check the rules: ${e instanceof Error ? e.message : e}`])))
      ran.push("commits/paths")
    }
    if (rt.closing) return false
    const notRun = skipped.length ? ` (not run, not allowed: ${skipped.map((c) => `\`${c}\``).join(", ")})` : ""
    if (!problems.length) {
      rt.rulesNote = `house rules ✓ ${ran.length ? ran.join(", ") : "nothing ran"}${notRun}`
      return true
    }
    rt.acceptanceTries = (rt.acceptanceTries ?? 0) + 1
    if (rt.acceptanceTries <= 2) {
      try {
        this.send({
          from: "baton",
          to: id,
          kind: "chat",
          body: `House rules failed — your result doesn't count yet:\n\n${problems.join("\n\n")}\n\nFix it (reword commits with git commit --amend / git rebase, revert changes to forbidden files), run the checks yourself, then finish again.`,
        })
        rt.rulesNote = undefined
        return false
      } catch {}
    }
    rt.acceptanceTries = 0
    rt.rulesNote = `house rules failed: ${problems.map((p) => p.split("\n").slice(0, 16).join("\n")).join("\n")}${notRun}`
    this.reportResult(rt, "failed", snap)
    return false
  }

  /**
   * Run the worker's acceptance check in its workspace (through the policy, like any command).
   * Pass → its result goes out with "acceptance ✓". Fail → the worker gets the output and two
   * more tries; after that the result goes out as failed.
   */
  private async checkAcceptance(rt: AgentRuntime, snap: TurnSnapshot): Promise<void> {
    const cmd = rt.info.acceptance as string
    const id = rt.info.agentId
    let d = this.policy.decide({ agentId: id, agentName: rt.info.name, adapter: rt.info.adapter, title: `Bash(${cmd})`, kind: "execute", detail: cmd })
    if (d === "ask") d = (await this.askUser(id, `run ${rt.info.name}'s acceptance check?`, cmd)) ? "allow" : "deny"
    if (d === "deny") {
      rt.acceptanceNote = `acceptance check \`${cmd}\` was not run (not allowed)`
      return this.passGates(rt, snap)
    }
    const toolCallId = newId("acc")
    const title = `Acceptance: ${cmd}`
    this.emit({ type: "tool.call", data: { toolCallId, kind: "execute", name: "acceptance", title, status: "in_progress" } }, id)
    const r = await this.runCheck(rt, cmd, toolCallId, title, "acceptance check")
    if (rt.closing || r.aborted) return
    const output = r.output.trim().split("\n").slice(-40).join("\n")
    const ok = r.code === 0
    // failed only because the machine was overloaded: says nothing about the work, so it costs no try
    const why = ok ? undefined : inconclusive(r, this.checks.cores)
    this.emit(
      {
        type: "tool.update",
        data: {
          toolCallId,
          status: ok ? "completed" : "failed",
          content: [{ type: "terminal", terminalId: toolCallId, command: cmd, output, exitCode: r.code }],
          summary: ok ? "passed" : why ? `inconclusive: ${why}` : `failed (exit ${r.code ?? "timeout"})`,
        },
      },
      id,
    )
    if (why && !rt.acceptanceRetried) {
      rt.acceptanceRetried = true
      const text = `${rt.info.name}'s acceptance check \`${cmd}\` was inconclusive (${why}). It doesn't count as one of its tries: Baton runs it again once the load drops.`
      this.emit({ type: "orch.note", data: { level: "warn", text } }, id)
      this.notifyLeadAbout(rt, text)
      await this.checks.calm()
      if (rt.closing) return
      return this.checkAcceptance(rt, snap)
    }
    const overloadNote = why ? ` — inconclusive again (${why}), so it counts this time` : ""
    rt.acceptanceRetried = false
    if (ok) {
      this.emit({ type: "acceptance.result", data: { passed: true, command: cmd, failures: rt.acceptanceTries ?? 0 } }, id)
      rt.acceptanceTries = 0
      rt.acceptanceNote = `acceptance ✓ \`${cmd}\` passed`
      return this.passGates(rt, snap)
    }
    rt.acceptanceTries = (rt.acceptanceTries ?? 0) + 1
    this.emit({ type: "acceptance.result", data: { passed: false, command: cmd, failures: rt.acceptanceTries } }, id)
    // a cheap-routed worker failing twice: suggest (or start) a retry on the next tier up
    if (rt.acceptanceTries === 2 && (await this.escalate(rt, cmd, output, snap))) return
    if (rt.acceptanceTries <= 2) {
      try {
        this.send({
          from: "baton",
          to: id,
          kind: "chat",
          body: `Your acceptance check failed: \`${cmd}\` exited ${r.code ?? "(timed out)"}${overloadNote}.\n\n${output}\n\nFix it, run the check yourself, then finish again.`,
        })
        return
      } catch {}
    }
    rt.acceptanceTries = 0
    rt.acceptanceNote = `acceptance ✗ \`${cmd}\` still failing (exit ${r.code ?? "timeout"})${overloadNote}:\n${output.split("\n").slice(-15).join("\n")}`
    this.reportResult(rt, "failed", snap)
  }

  /**
   * The same command N times in a row with nothing changing in between → the agent is probably
   * looping. Navigation / read-only commands (cd, ls, cat, git status …) don't count; a file edit
   * or a repeat with different output is progress and restarts the count.
   */
  private loopCheck(rt: AgentRuntime, call: { toolCallId: string; kind: string; title: string; rawInput?: unknown }) {
    const n = this.config.watchdog.loop_repeats
    const cmd = commandOf(call)
    if (call.kind === "execute" && isReadOnlyCommand(cmd)) return
    const key = `${call.kind}|${call.title}|${cmd}`
    if (rt.lastToolTitle === key) rt.toolRepeats++
    else {
      rt.lastToolTitle = key
      rt.toolRepeats = 1
      rt.loopOutput = undefined
      this.clearLooping(rt)
    }
    rt.loopCallId = call.toolCallId
    if (n > 0 && rt.toolRepeats === n) {
      rt.flagged = "looping"
      const shown = cmd.length > 120 ? `${cmd.slice(0, 120)}…` : cmd
      const detail = `\`${shown}\` ×${n} with no file changes or new output`
      this.emit({ type: "agent.attention", data: { reason: "looping", detail } }, rt.info.agentId)
      this.notifyLeadAbout(rt, `${rt.info.name} may be stuck in a loop (${detail}).`)
    }
  }

  /** File changes, or a repeated command whose output differs, are progress: the loop count restarts. */
  private loopProgress(rt: AgentRuntime, d: ToolUpdate, done: boolean) {
    if (d.content?.some((c) => c.type === "diff")) {
      rt.lastToolTitle = undefined
      rt.toolRepeats = 0
      rt.loopOutput = undefined
      this.clearLooping(rt)
      return
    }
    if (!done || d.toolCallId !== rt.loopCallId) return
    // what the command produced — not ids, which differ on every call
    const shown = (d.content ?? []).map((c) => (c.type === "terminal" ? [c.output, c.exitCode] : c.type === "text" ? c.text : c.type))
    const out = JSON.stringify([d.status, d.summary ?? "", shown])
    if (rt.loopOutput !== undefined && out !== rt.loopOutput) {
      rt.toolRepeats = 1
      this.clearLooping(rt)
    }
    rt.loopOutput = out
  }

  private clearLooping(rt: AgentRuntime) {
    if (rt.flagged !== "looping") return
    rt.flagged = undefined
    this.emit({ type: "agent.attention", data: { reason: "clear" } }, rt.info.agentId)
  }

  /** Busy agents that went silent. Runs on the heartbeat timer (and every 30s). */
  watchdog(now = Date.now()) {
    const stall = this.config.watchdog.stall_s * 1000
    if (stall <= 0) return
    for (const rt of this.agents.values()) {
      if (!rt.busy || rt.closing || rt.flagged === "stalled" || rt.blocked > 0) continue
      if (this.state.agents.get(rt.info.agentId)?.status === "awaiting_approval") continue
      // a running command (build, test suite) is quiet but alive: give it 3× the patience
      if (now - rt.lastEventAt < (rt.openTools.size > 0 ? stall * 3 : stall)) continue
      rt.flagged = "stalled"
      const mins = Math.round((now - rt.lastEventAt) / 60000)
      const last = this.state.agents.get(rt.info.agentId)?.statusDetail
      this.emit({ type: "agent.attention", data: { reason: "stalled", detail: `no activity for ${mins}m${last ? ` (${last})` : ""}` } }, rt.info.agentId)
      this.notifyLeadAbout(rt, `${rt.info.name} has shown no activity for ${mins} minutes${last ? ` — its last status: "${last.slice(0, 200)}"` : ""}.`)
    }
  }

  private notifyLeadAbout(rt: AgentRuntime, text: string, opts: { advice?: boolean; urgent?: boolean } = {}) {
    const lead = this.orchestrator()
    if (!lead || lead === rt) return
    try {
      this.send({
        from: "baton",
        to: lead.info.agentId,
        body: opts.advice === false ? text : `${text} Consider nudging it (send_message), interrupting, or reassigning the task.`,
        kind: "system",
        urgent: opts.urgent,
      })
    } catch {}
  }

  /** How long a worker's approval may wait before the lead is reminded (then again, a few times). */
  approvalRemindMs = 120_000

  /**
   * A worker is blocked on an approval only the user can give: tell the lead right away (waking
   * wait_for_results), and again while it stays pending.
   */
  private notifyApproval(rt: AgentRuntime, requestId: string, title: string, detail: string | undefined, round = 0) {
    if (this.closed || rt.closing || (!this.state.approvals.has(requestId) && !this.state.questions.has(requestId))) return
    const lead = this.orchestrator()
    if (!lead || lead === rt) return
    const extra = detail?.trim() && !title.includes(detail.trim()) ? `: ${detail.trim()}` : ""
    const what = `${title}${extra}`.replace(/\s+/g, " ")
    const ask = what.length > 300 ? `${what.slice(0, 300)}…` : what
    const mins = Math.max(1, Math.round((round * this.approvalRemindMs) / 60_000))
    const lead_ = round === 0 ? `${rt.info.name} is blocked waiting for approval` : `${rt.info.name} is STILL blocked waiting for approval (${mins}+ min)`
    this.notifyLeadAbout(
      rt,
      `${lead_} — it asks to: ${ask} (request ${requestId}). Only the user can answer it (approvals inbox): tell them, or interrupt / reassign the task.`,
      { advice: false, urgent: true },
    )
    if (round < 5) setTimeout(() => this.notifyApproval(rt, requestId, title, detail, round + 1), this.approvalRemindMs).unref?.()
  }

  private heartbeat() {
    for (const rt of this.agents.values()) {
      if (rt.closing || rt.info.isOrchestrator || !rt.busy) continue
      const target = rt.info.parentId ?? this.orchestrator()?.info.agentId
      if (!target) continue
      const view = this.state.agents.get(rt.info.agentId)
      const pct = view?.progress !== undefined ? Math.round(view.progress * 100) : undefined
      const kind: BusKind = pct !== undefined && pct !== rt.lastProgressSent ? "progress" : "heartbeat"
      if (kind === "progress") rt.lastProgressSent = pct
      try {
        this.send({ from: rt.info.agentId, to: target, body: kind === "progress" ? `${pct}% done` : "heartbeat", kind })
      } catch {}
    }
  }

  // ───────────────────────────── approvals ─────────────────────────────

  private routePermission(
    rt: AgentRuntime,
    requestId: string,
    title: string,
    kind: ToolKind | undefined,
    detail: string | undefined,
    options: PermissionOption[],
    toolId?: string,
  ) {
    if (this.hooks.has("pre_tool")) {
      const call = toolId ? this.hooks.toolCall(toolId) : undefined
      void this.hooks
        .preTool({
          event: "pre_tool",
          agent: this.hookAgent(rt),
          toolName: call?.name ?? toolNameOf(title),
          toolInput: call?.rawInput ?? (detail !== undefined ? { command: detail, title } : { title }),
          toolUseId: toolId,
        })
        .then((v) => {
          if (!v) return this.routePermission2(rt, requestId, title, kind, detail, options)
          this.emit({ type: "orch.note", data: { level: "warn", text: `${rt.info.name}: hook ${v.by} blocked "${title}": ${v.blocked}` } }, rt.info.agentId)
          const opt = pickOption(options, "deny")
          void this.resolvePermission(rt.info.agentId, requestId, opt?.optionId ?? null, "policy").then(() => {
            try {
              this.send({ from: "baton", to: rt.info.agentId, body: `A pre_tool hook blocked "${title}": ${v.blocked}`, kind: "system", delivery: "steer" })
            } catch {}
          })
        })
        .catch(() => this.routePermission2(rt, requestId, title, kind, detail, options))
      return
    }
    this.routePermission2(rt, requestId, title, kind, detail, options)
  }

  private hookAgent(rt: AgentRuntime): HookAgent {
    return { agentId: rt.info.agentId, name: rt.info.name, adapter: rt.info.adapter, cwd: rt.info.cwd }
  }

  private routePermission2(
    rt: AgentRuntime,
    requestId: string,
    title: string,
    kind: ToolKind | undefined,
    detail: string | undefined,
    options: PermissionOption[],
  ) {
    const req = { agentId: rt.info.agentId, agentName: rt.info.name, adapter: rt.info.adapter, title, kind, detail }
    const decision = this.policy.decide(req)
    if (decision === "ask") {
      const forced = this.policy.forcedAsk(req)
      if (forced) this.emit({ type: "orch.note", data: { level: "warn", text: `${rt.info.name} wants to run a command that ${forced}` } }, rt.info.agentId)
      this.notifyApproval(
        rt,
        requestId,
        title,
        forced
          ? `${detail ?? ""}
(${forced})`.trim()
          : detail,
      )
      const timeout = this.config.policy.timeout_s
      if (timeout > 0) {
        setTimeout(() => {
          const pending = this.state.approvals.get(requestId)
          // a plan waits for the user however long it takes: denied by a timer, the agent would idle in plan mode
          if (pending && !pending.plan) void this.resolvePermission(rt.info.agentId, requestId, pickOption(options, "deny")?.optionId ?? null, "timeout")
        }, timeout * 1000).unref?.()
      }
      return
    }
    const opt = pickOption(options, decision)
    queueMicrotask(() => void this.resolvePermission(rt.info.agentId, requestId, opt?.optionId ?? null, "policy"))
  }

  private asks = new Map<string, { agentId: string; resolve: (ok: boolean) => void }>()

  /**
   * Ask the user a yes/no question on behalf of an agent (shows in the inbox like any approval,
   * but is never decided by the policy). Resolves false on deny or after `timeoutMs`.
   */
  askUser(agentId: string, title: string, detail?: string, timeoutMs = 15 * 60_000, signal?: AbortSignal): Promise<boolean> {
    const requestId = newId("ask")
    const d = deferred<boolean>()
    this.asks.set(requestId, { agentId, resolve: d.resolve })
    const rt = this.agents.get(agentId)
    if (rt) rt.blocked++
    const onAbort = () => {
      if (this.asks.has(requestId)) void this.resolvePermission(agentId, requestId, "no", "cancelled")
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    this.emit(
      {
        type: "permission.requested",
        data: {
          requestId,
          title,
          kind: "delegate",
          detail,
          options: [
            { optionId: "yes", name: "Yes", kind: "allow_once" },
            { optionId: "no", name: "No", kind: "reject_once" },
          ],
        },
      },
      agentId,
    )
    const t = setTimeout(() => {
      if (this.asks.has(requestId)) void this.resolvePermission(agentId, requestId, "no", "timeout")
    }, timeoutMs)
    t.unref?.()
    return d.promise.finally(() => {
      clearTimeout(t)
      signal?.removeEventListener("abort", onAbort)
      if (rt) {
        rt.blocked--
        rt.lastEventAt = Date.now()
      }
    })
  }

  // ── presence (shared runs) ──
  private viewers = new Map<string, { name: string; via: string; readOnly?: boolean }>()

  /** `readOnly`: watching through a share link (can't act on the run). */
  joinViewer(id: string, name: string, via: string, readOnly?: boolean) {
    this.viewers.set(id, readOnly ? { name, via, readOnly: true } : { name, via })
    this.emitPresence()
  }

  leaveViewer(id: string) {
    if (this.viewers.delete(id)) this.emitPresence()
  }

  private emitPresence() {
    if (!this.closed) this.emit({ type: "run.presence", data: { viewers: [...this.viewers.values()] } })
  }

  async resolvePermission(
    agentId: string,
    requestId: string,
    optionId: string | null,
    by: "user" | "policy" | "timeout" | "cancelled" = "user",
    who?: string,
    reason?: string,
  ) {
    if (resolveOwnPlan(this, agentId, requestId, optionId, by, who, reason)) return
    const why = by === "user" ? reason?.replace(/\s+/g, " ").trim().slice(0, 500) || undefined : undefined
    const ask = this.asks.get(requestId)
    if (ask) {
      this.asks.delete(requestId)
      const kind = optionId === "yes" ? "allow_once" : "reject_once"
      this.emit(
        { type: "permission.resolved", data: { requestId, optionId, kind, by, who, ...(why && kind === "reject_once" ? { reason: why } : {}) } },
        agentId,
      )
      ask.resolve(optionId === "yes")
      return
    }
    const rt = this.agents.get(agentId)
    const pending = this.state.approvals.get(requestId)
    if (!rt || !pending) return
    if (!rt.session) {
      // asked while the adapter was still starting (codex does): answer as soon as the session exists
      if (rt.closing) return
      rt.earlyAnswers ??= []
      if (!rt.earlyAnswers.some((a) => a.requestId === requestId)) rt.earlyAnswers.push({ requestId, optionId, by, who })
      return
    }
    const opt = pending.options.find((o) => o.optionId === optionId)
    if (opt && (opt.kind === "allow_always" || opt.kind === "reject_always")) {
      this.policy.remember(
        { agentId, agentName: rt.info.name, adapter: rt.info.adapter, title: pending.title, kind: pending.kind, detail: pending.detail },
        opt.kind,
      )
    }
    if (by === "user") onPermissionAnswered(this, rt, pending, opt?.kind)
    this.resolvedRequests.add(requestId)
    if (this.resolvedRequests.size > 5000) this.resolvedRequests.delete(this.resolvedRequests.values().next().value as string)
    const denied = !opt || opt.kind.startsWith("reject")
    this.emit(
      { type: "permission.resolved", data: { requestId, optionId, kind: opt?.kind ?? null, by, who, ...(why && denied ? { reason: why } : {}) } },
      agentId,
    )
    try {
      await rt.session.respondPermission(requestId, optionId)
    } catch (e) {
      this.emit({ type: "log", data: { level: "warn", message: `respondPermission failed: ${e instanceof Error ? e.message : e}` } }, agentId)
    }
    // the reason goes to the agent, so it doesn't just try another way
    if (why && denied)
      try {
        this.send({ from: "baton", to: agentId, body: `The user denied "${pending.title}": ${why}`, kind: "system", delivery: "steer" })
      } catch {}
  }

  /**
   * The user answered an agent's question (question text → label(s) / own text), or declined it
   * (`answers: null`). Answers to questions that weren't asked are dropped.
   */
  async answerQuestion(agentId: string, requestId: string, answers: Record<string, string> | null, who?: string) {
    const pending = this.state.questions.get(requestId)
    if (!pending || pending.agentId !== agentId) throw new Error(`no pending question ${requestId}`)
    const rt = this.agents.get(agentId)
    if (!rt?.session || rt.closing) throw new Error(`${rt?.info.name ?? "agent"} is not running`)
    const clean: Record<string, string> = {}
    for (const q of pending.questions) {
      const v = answers?.[q.question]
      if (typeof v === "string" && v.trim()) clean[q.question] = v.trim()
    }
    if (answers && !Object.keys(clean).length) throw new Error("answers required (or decline the question)")
    this.emit(
      { type: "question.answered", data: { requestId, answers: answers ? clean : {}, by: answers ? "user" : "cancelled", ...(who ? { who } : {}) } },
      agentId,
    )
    rt.lastEventAt = Date.now()
    try {
      if (!rt.session.answerQuestion) throw new Error(`${rt.info.adapter} can't take answers`)
      await rt.session.answerQuestion(requestId, answers ? clean : null)
    } catch (e) {
      this.emit({ type: "log", data: { level: "warn", message: `answerQuestion failed: ${e instanceof Error ? e.message : e}` } }, agentId)
    }
  }

  // ───────────────────────────── budget ─────────────────────────────

  /** Set (or raise) the run budget for this run only: lifts a budget stop, re-arms the warnings. */
  setRunBudget(usd: number, by = "user"): { runUsd: number; spentUsd: number } {
    if (!Number.isFinite(usd) || usd <= 0) throw new Error("budget must be a positive number of dollars")
    const previous = this.config.budget.run_usd
    this.runBudgetOverride = usd
    this.config.budget.run_usd = usd
    this.state.forecaster.budgetUsd = usd
    this.emit({ type: "budget.set", data: { runUsd: usd, ...(previous ? { previousUsd: previous } : {}), by } })
    this.recheckBudgetStops()
    return { runUsd: usd, spentUsd: this.state.budgetSpentUsd }
  }

  /**
   * After a routed worker's second failed acceptance check: the next tier up (with a model in
   * [routing]) is suggested to its lead, or — with routing.auto_escalate — started at once on the
   * same task, and this worker's result goes out as failed. True when the result went out.
   */
  private async escalate(rt: AgentRuntime, cmd: string, output: string, snap: TurnSnapshot): Promise<boolean> {
    const r = rt.routed
    if (!r?.tier) return false
    const to = nextTier(r.tier, this.config.routing[rt.info.adapter])
    if (!to) return false
    const auto = extraBool(this.projectRoot, this.config, "routing.auto_escalate", false)
    const lead = rt.info.parentId ?? this.orchestrator()?.info.agentId
    const id = rt.info.agentId
    if (!auto) {
      this.emit({ type: "routing.escalated", data: { fromTier: r.tier, toTier: to, auto: false } }, id)
      if (lead && this.agents.has(lead))
        try {
          this.send({
            from: "baton",
            to: lead,
            kind: "system",
            body: `[baton] ${rt.info.name} was routed to the ${r.tier} tier and failed its acceptance check twice (\`${cmd}\`). It gets one more try; if that fails too, retry the same task one tier up: spawn_agent(tier: "${to}", …). ([routing] auto_escalate = true lets Baton do this itself.)`,
          })
        } catch {}
      return false
    }
    let retry: AgentInfo
    try {
      retry = await this.spawn({
        ...r.retry,
        tier: to,
        routed: { ...r, tier: to, why: `escalated from ${r.tier}: ${rt.info.name} failed its acceptance check twice` },
      })
    } catch (e) {
      this.emit({ type: "orch.note", data: { level: "warn", text: `could not escalate ${rt.info.name} to ${to}: ${e instanceof Error ? e.message : e}` } }, id)
      return false
    }
    this.emit({ type: "routing.escalated", data: { fromTier: r.tier, toTier: to, auto: true, retryAgentId: retry.agentId } }, id)
    rt.acceptanceTries = 0
    rt.acceptanceNote = `acceptance ✗ \`${cmd}\` failed twice on the ${r.tier} tier — Baton escalated: ${retry.name} retries the task on the ${to} tier and reports to you (stop ${rt.info.name} once you no longer need it):\n${output.split("\n").slice(-15).join("\n")}`
    this.reportResult(rt, "failed", snap)
    return true
  }

  private checkBudget(rt: AgentRuntime) {
    const b = this.config.budget
    const view = this.state.agents.get(rt.info.agentId)
    if (b.per_agent_usd && view) {
      const used = view.usage.costUsd
      if (used >= b.per_agent_usd) {
        if (!rt.budgetStopped) {
          rt.budgetStopped = true
          this.emit({ type: "budget.exceeded", data: { scope: rt.info.name, usedUsd: used, limitUsd: b.per_agent_usd } }, rt.info.agentId)
          if (rt.busy) void this.interrupt(rt.info.agentId).catch(() => {})
        }
      } else if (!rt.budgetWarned && used >= b.per_agent_usd * b.warn_at) {
        rt.budgetWarned = true
        this.emit({ type: "budget.warn", data: { scope: rt.info.name, usedUsd: used, limitUsd: b.per_agent_usd } }, rt.info.agentId)
      }
    }
    if (b.run_usd) {
      const used = this.state.budgetSpentUsd
      if (used >= b.run_usd) {
        if (!this.runStopped) {
          this.runStopped = true
          this.emit({ type: "budget.exceeded", data: { scope: "run", usedUsd: used, limitUsd: b.run_usd } })
          for (const a of this.agents.values()) if (a.busy) void this.interrupt(a.info.agentId).catch(() => {})
        }
      } else if (!this.runWarned && used >= b.run_usd * b.warn_at) {
        this.runWarned = true
        this.emit({ type: "budget.warn", data: { scope: "run", usedUsd: used, limitUsd: b.run_usd } })
      }
    }
  }

  /** A raised (or removed) budget lifts the stop; held messages flow again. */
  private recheckBudgetStops() {
    const b = this.config.budget
    if (this.runStopped && (!b.run_usd || this.state.budgetSpentUsd < b.run_usd)) {
      this.runStopped = false
      this.runWarned = false
    }
    for (const rt of this.agents.values()) {
      const used = this.state.agents.get(rt.info.agentId)?.usage.costUsd ?? 0
      if (rt.budgetStopped && (!b.per_agent_usd || used < b.per_agent_usd)) {
        rt.budgetStopped = false
        rt.budgetWarned = false
      }
      if (!this.runStopped && !rt.budgetStopped) queueMicrotask(() => this.flushInbox(rt))
    }
  }

  /** Swap in a freshly loaded config (settings screen / file edits). New agents use it; running ones keep theirs. */
  applyConfig(next: BatonConfig) {
    const autonomyChanged = next.policy.autonomy !== this.config.policy.autonomy
    this.config = next
    // a budget set for this run (/budget) outlives config reloads, unless the config now allows more
    if (this.runBudgetOverride && (!next.budget.run_usd || next.budget.run_usd < this.runBudgetOverride)) next.budget.run_usd = this.runBudgetOverride
    this.policy.configure(next.policy.preset, next.policy.rules)
    this.hooks.reload()
    this.collab.workspaces.configure(next.workspace)
    this.recheckBudgetStops()
    if (autonomyChanged) void this.setAutonomy(next.policy.autonomy)
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = undefined
    if (next.bus.heartbeat_s > 0) {
      this.heartbeatTimer = setInterval(() => this.heartbeat(), next.bus.heartbeat_s * 1000)
      this.heartbeatTimer.unref?.()
    }
  }

  setMode(mode: string) {
    this.emit({ type: "orch.mode", data: { mode } })
  }

  /**
   * Switch the run-wide autonomy level. Every live agent is moved to the matching approval
   * mode in place when its adapter supports it (`live`); the rest keep their native sandbox
   * until restarted (`pending`) — Baton's policy still auto-decides what they ask. Pending
   * approvals are re-decided under the new level.
   */
  /**
   * Set what the run is about (run.title). A name the user gave wins over the lead's and the
   * automatic one; an automatic title never replaces another. Returns the title in effect.
   */
  setTitle(text: string, by: "auto" | "lead" | "resume" | "user"): string {
    const title = cleanTitle(text)
    const cur = this.state.titleBy
    if (!title || title === this.state.title) return this.state.title
    if (by === "auto" && this.state.title) return this.state.title
    if (cur === "user" && by !== "user") return this.state.title
    this.emit({ type: "run.title", data: { title, by } })
    return title
  }

  async setAutonomy(mode: Autonomy): Promise<{ mode: Autonomy; live: string[]; pending: string[] }> {
    const live: string[] = []
    const pending: string[] = []
    const changed = mode !== this.autonomy
    this.autonomy = mode
    this.policy.setAutonomy(mode)
    if (changed) this.emit({ type: "run.autonomy", data: { mode } })
    for (const rt of this.agents.values()) {
      if (rt.closing || !rt.session) continue
      const next = planCap(this, rt.info.agentId, capApproval(effectiveApproval(rt.baseApproval, mode), rt.info.access ?? "write"))
      if (next === rt.info.approval) continue
      if (!rt.session.setApproval) {
        pending.push(rt.info.name)
        continue
      }
      try {
        await rt.session.setApproval(next)
        rt.info.approval = next
        this.emit({ type: "agent.updated", data: { approval: next } }, rt.info.agentId)
        live.push(rt.info.name)
      } catch (e) {
        pending.push(rt.info.name)
        this.emit(
          { type: "log", data: { level: "warn", message: `[${rt.info.name}] autonomy switch failed: ${e instanceof Error ? e.message : e}` } },
          rt.info.agentId,
        )
      }
    }
    // questions already waiting may not need a human any more
    for (const p of [...this.state.approvals.values()]) {
      if (this.asks.has(p.requestId)) continue
      const rt = this.agents.get(p.agentId)
      if (!rt) continue
      const decision = this.policy.decide({
        agentId: p.agentId,
        agentName: rt.info.name,
        adapter: rt.info.adapter,
        title: p.title,
        kind: p.kind,
        detail: p.detail,
      })
      if (decision === "ask") continue
      const opt = pickOption(p.options, decision)
      await this.resolvePermission(p.agentId, p.requestId, opt?.optionId ?? null, "policy")
    }
    return { mode, live, pending }
  }

  async close(): Promise<void> {
    if (this.closed) return
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    if (this.watchdogTimer) clearInterval(this.watchdogTimer)
    clearTimeout(this.warmTimer)
    this.shuttingDown = true
    this.resources.close()
    // what was still running is what resuming this run brings back (agents killed earlier stay gone)
    const agents = this.agentsToResume()
    await Promise.all([...this.agents.keys()].map((id) => this.kill(id)))
    this.checks.cancelAll()
    // kill() doesn't wait for sessions to close or worktrees to go: shutting down does
    await Promise.all([...this.agents.values()].flatMap((a) => [a.sessionClosed, a.cleanedUp]))
    // rules and resources.leftovers still apply; what nobody decided keeps running
    if (this.leftoverSweeps.size) await Promise.race([Promise.all([...this.leftoverSweeps]), new Promise((r) => setTimeout(r, 20_000))])
    this.leftovers.close()
    await this.screens.closeAll()
    this.emit({ type: "run.ended", data: { reason: "shutdown", agents } })
    this.closed = true
    this.store.close()
  }
}

function workspacePolicy(c: BatonConfig): string {
  const w = c.workspace
  const lines = ["\n## Project settings"]
  lines.push(
    w.isolation === "worktree"
      ? "- Workers get their own worktree; nothing lands until you merge(agent)."
      : "- isolation = shared: workers edit the project directly (no merge step) — keep their files disjoint.",
  )
  if (w.review === "required") lines.push("- Reviews are REQUIRED: merge refuses until a reviewer approves the current changes (request_review).")
  else if (w.review === "suggested") lines.push("- Get a cross-vendor review (request_review) before merging non-trivial changes.")
  if (w.verify) lines.push(`- Merges run \`${w.verify}\` in the worktree first; failures block the merge.`)
  if (c.orchestrator.spec_first) lines.push("- Spec-first is on: propose_spec (spec + failing acceptance tests) before any plan or worker.")
  if (c.orchestrator.plan_approval) lines.push("- The user approves plans: call plan_tasks before spawning workers and wait for the verdict.")
  return lines.join("\n")
}

/** Approval an agent runs with under a run-wide autonomy level. */
/** Read-only agents always ask (so Baton's policy can refuse their edits), whatever the autonomy. */
export function capApproval(mode: ApprovalMode, access: "read-only" | "write"): ApprovalMode {
  return access === "read-only" ? "ask" : mode
}

export function effectiveApproval(base: ApprovalMode, autonomy: Autonomy): ApprovalMode {
  switch (autonomy) {
    case "ask":
      return "ask"
    case "auto":
      return base === "yolo" ? "yolo" : "auto"
    case "yolo":
      return "yolo"
    default:
      return base
  }
}

/** What a tool update printed (terminal output, text, summary, raw output): read for background job ids / exits. */
function toolText(d: ToolUpdate): string {
  const parts: string[] = []
  for (const c of d.content ?? []) {
    if (c.type === "terminal" && c.output) parts.push(c.output)
    else if (c.type === "text") parts.push(c.text)
  }
  if (d.summary) parts.push(d.summary)
  if (typeof d.rawOutput === "string") parts.push(d.rawOutput)
  else if (d.rawOutput && typeof d.rawOutput === "object") {
    try {
      parts.push(JSON.stringify(d.rawOutput).slice(0, 4000))
    } catch {}
  }
  return parts.join("\n")
}

function stat(files: { added: number; removed: number }[]): { added: number; removed: number } {
  return { added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) }
}

/** The spawn refusal while free RAM is below `minFreeGib` (undefined = fine, or the guard is off). */
export function lowMemory(freeBytes: number, minFreeGib: number): string | undefined {
  if (!(minFreeGib > 0) || freeBytes >= minFreeGib * GIB) return undefined
  const free = (freeBytes / GIB).toFixed(1)
  return `low memory: ${free} GB free (resources.min_free_gib = ${minFreeGib}); wait for workers to finish or kill idle ones (idle workers sleep after resources.idle_sleep_s), then spawn again. Lower or disable it with resources.min_free_gib = 0`
}

/** How many idle workers may stay warm: one per `perGib` GiB of RAM, at least `min` (perGib 0 = no cap). */
export function warmCap(totalBytes: number, perGib: number, min: number): number {
  if (!(perGib > 0)) return Number.POSITIVE_INFINITY
  return Math.max(min, Math.floor(totalBytes / (perGib * GIB)))
}
