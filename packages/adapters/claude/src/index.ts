/**
 * Claude Code adapter: drives the real `claude` binary through @anthropic-ai/claude-agent-sdk in
 * streaming-input mode (one long-lived query() per session) and translates its messages to BEP.
 */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import {
  type CanUseTool,
  type HookCallback,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  query,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"
import type { AgentAdapter, AgentEvent, AgentSession, DetectResult, ModelDetail, PermissionOptionKind, PromptInput, SessionConfig } from "@batonsh/protocol"
import {
  AsyncQueue,
  DEFAULT_PERMISSION_OPTIONS,
  deferred,
  defineAdapter,
  EFFORT_LEVELS,
  killProcessTree,
  newId,
  parseVersion,
  runCapture,
} from "@batonsh/protocol"
import { ForkPoint, forkAnswer } from "./btw.ts"
import { claudeUserContent } from "./images.ts"
import { cachedModels, FALLBACK_MODELS, probeModels, readModels } from "./models.ts"
import { baseOptions, buildEnv, mcpConfigOverrideWarning, permissionModeFor, resolveBinary } from "./options.ts"
import { PLAN_CHANGES_MESSAGE, PLAN_OPTIONS, PLAN_TOOL, planText, ruleFromSuggestions } from "./plan.ts"
import { removePrivateMcpFile } from "./private-mcp.ts"
import { ASK_TOOL, askUser, cancelQuestions, type QuestionHost } from "./questions.ts"
import { carrySession, claudeConfigDir, SESSION_NOT_FOUND } from "./session.ts"
import { treeSpawner } from "./spawn.ts"
import { ClaudeTranslator } from "./translator.ts"

export { cachedModels, FALLBACK_MODELS, probeModels, readModels, resetModelCache, toDetails } from "./models.ts"
export { baseOptions, buildEnv, permissionModeFor } from "./options.ts"
export { PLAN_OPTIONS as CLAUDE_PLAN_OPTIONS, ruleFromSuggestions } from "./plan.ts"
export { sweepStaleMcpDirs } from "./private-mcp.ts"
export { askUser, cleanAnswers, parseQuestions } from "./questions.ts"
export { ClaudeTranslator } from "./translator.ts"

const PROTOCOLS = ["agent-sdk", "stream-json"]
const DENY_MESSAGE = "Denied by user via baton"
/** How long to wait for the CLI's initialize handshake before reporting ready anyway. */
const INIT_TIMEOUT_MS = 30_000
/** After interrupt(), close the turn ourselves if no result frame arrives in time. */
const INTERRUPT_GRACE_MS = 10_000
const CLOSE_TIMEOUT_MS = 5_000
/** close(): how long the CLI gets to exit after its input ends, before it is aborted. */
const CLOSE_GRACE_MS = 1_500
/** close(): after the abort, how long before its whole process tree is SIGKILLed. */
const CLOSE_KILL_MS = 1_000
/** stderr kept for start-failure messages. */
const STDERR_TAIL = 4_000

async function detect(opts?: { command?: string }): Promise<DetectResult> {
  const path = resolveBinary(opts?.command)
  if (!path) return { installed: false, auth: "unknown", authHint: "install Claude Code: https://claude.com/claude-code", protocols: PROTOCOLS }
  const env = buildEnv({})
  const v = await runCapture([path, "--version"], { timeoutMs: 10_000, env }).catch(() => undefined)
  const version = v ? parseVersion(v.stdout) : undefined
  const notes: string[] = []

  // Heuristic credential presence (never reads secrets).
  let hasCreds = false
  for (const k of [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ])
    if (process.env[k]) hasCreds = true
  const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")
  if (!hasCreds && existsSync(join(configDir, ".credentials.json"))) hasCreds = true
  if (!hasCreds && process.platform === "darwin") {
    // Exit code only: 0 = an item exists. Without -w/-g no secret is printed (and output is discarded).
    const r = await runCapture(["security", "find-generic-password", "-s", "Claude Code-credentials"], { timeoutMs: 5_000 }).catch(() => undefined)
    if (r?.code === 0) hasCreds = true
  }

  // The CLI's own view is authoritative when available.
  let loggedIn: boolean | undefined
  let authMethod: string | undefined
  const s = await runCapture([path, "auth", "status"], { timeoutMs: 10_000, env }).catch(() => undefined)
  if (s?.code !== undefined) {
    try {
      const j = JSON.parse(s.stdout) as { loggedIn?: unknown; authMethod?: unknown; apiProvider?: unknown; subscriptionType?: unknown }
      if (typeof j.loggedIn === "boolean") loggedIn = j.loggedIn
      // describe it, never read it: Baton only runs Claude Code, which uses your own login
      const m = typeof j.authMethod === "string" ? j.authMethod : ""
      const sub = typeof j.subscriptionType === "string" ? ` (${j.subscriptionType})` : ""
      if (j.apiProvider === "bedrock" || j.apiProvider === "vertex" || j.apiProvider === "foundry") authMethod = `${j.apiProvider}`
      else if (/claude\.?ai|oauth|subscription/i.test(m)) authMethod = `Claude subscription${sub}`
      else if (/api.?key|console/i.test(m)) authMethod = "Anthropic API key"
      else if (m && m !== "none") authMethod = m
    } catch {}
  }
  let auth: DetectResult["auth"]
  if (loggedIn === true) auth = "ok"
  else if (loggedIn === false) {
    // the CLI is authoritative: a run would fail with "Not logged in"
    auth = "missing"
    if (hasCreds) notes.push("a stored login exists but `claude auth status` reports not logged in (keychain locked or token expired?)")
  } else auth = hasCreds ? "ok" : "unknown"
  return {
    installed: true,
    ...(version ? { version } : {}),
    path,
    auth,
    ...(auth !== "ok"
      ? { authHint: "run `baton login claude` (Claude Code's own sign-in), or export CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_API_KEY" }
      : {}),
    login: [path, "auth", "login"],
    ...(authMethod ? { authMethod } : {}),
    protocols: PROTOCOLS,
    ...(notes.length ? { notes } : {}),
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((res, rej) => {
    const t = setTimeout(() => res(undefined), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        res(v)
      },
      (e) => {
        clearTimeout(t)
        rej(e)
      },
    )
  })
}

function promptText(input: PromptInput): string {
  if (!input.from || input.from === "user") return input.text
  return `[message from ${input.from}]\n${input.text}`
}

async function start(cfg: SessionConfig, ctx: AdapterContextLike): Promise<AgentSession> {
  if (!cfg.resumeId) return startOnce(cfg, ctx)
  // Claude Code looks up a session in the current cwd's project folder only: bring the
  // transcript along if the worktree moved since the session was recorded.
  const copied = carrySession(cfg.resumeId, cfg.cwd, claudeConfigDir(buildEnv(cfg)))
  if (copied) ctx.log("info", `claude: carried session ${cfg.resumeId} into ${copied}`)
  try {
    return await startOnce(cfg, ctx)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (!SESSION_NOT_FOUND.test(msg) || ctx.signal.aborted) throw e
    ctx.log("warn", `claude: session ${cfg.resumeId} not found from ${cfg.cwd}; starting a new session instead`)
    ctx.emit({ type: "log", data: { level: "warn", message: `could not resume Claude session ${cfg.resumeId}; started a new one` } })
    const { resumeId: _drop, ...fresh } = cfg
    return startOnce(fresh, ctx)
  }
}

async function startOnce(cfg: SessionConfig, ctx: AdapterContextLike): Promise<AgentSession> {
  let stderrTail = ""
  const binary = resolveBinary(cfg.command)
  if (!binary) throw new Error("Claude Code (`claude`) not found on PATH; install it or set the agent's command")
  const emit = (events: AgentEvent[]) => {
    for (const e of events) ctx.emit(e)
  }

  // File contents captured right before Write/Edit/MultiEdit run (fallback diff source).
  // Each snapshot is read once, when the tool's result arrives, then freed.
  const snapshots = new Map<string, string | null>()
  const takeSnapshot = (id: string) => {
    const v = snapshots.get(id)
    snapshots.delete(id)
    return v
  }
  const tr = new ClaudeTranslator({ cwd: cfg.cwd, snapshot: takeSnapshot })
  const input = new AsyncQueue<SDKUserMessage>()
  const abort = new AbortController()
  const onCtxAbort = () => void session.close()
  ctx.signal.addEventListener("abort", onCtxAbort, { once: true })

  /** The approval mode the session runs at when not in plan mode (autonomy changes land here while planning). */
  let approval = cfg.approval
  let planning = !!cfg.plan
  const allowAlways = new Set<string>()
  const denyAlways = new Set<string>()
  const pendingPerms = new Map<string, ReturnType<typeof deferred<string | null>>>()
  const questions: QuestionHost = { emit: (events) => emit(events), pending: new Map() }
  const settle = () => {
    if (tr.status === "awaiting_approval" && pendingPerms.size === 0 && questions.pending.size === 0) emit(tr.setStatus(tr.busy ? "busy" : "ready"))
  }
  let closing = false
  /** Set once start() has returned the session; before that a dead CLI makes start() throw. */
  let started = false
  /** The CLI process is gone (loop finished); `exitReason` says why. */
  let dead = false
  let exitReason = ""
  let interruptTimer: ReturnType<typeof setTimeout> | undefined

  const canUseTool: CanUseTool = async (toolName, toolInput, opts): Promise<PermissionResult> => {
    // questions are the user's to answer, whatever the autonomy level or "always" rules say
    if (toolName === ASK_TOOL) {
      emit(tr.setStatus("awaiting_approval"))
      const r = await askUser(questions, toolInput, opts.toolUseID, opts.signal)
      settle()
      if (r.behavior === "allow") emit(tr.toolStarted(opts.toolUseID))
      return r
    }
    if (denyAlways.has(toolName)) return { behavior: "deny", message: DENY_MESSAGE }
    if (allowAlways.has(toolName)) {
      emit(tr.toolStarted(opts.toolUseID))
      return { behavior: "allow", updatedInput: toolInput }
    }
    const requestId = newId("perm")
    const d = deferred<string | null>()
    pendingPerms.set(requestId, d)
    const onAbort = () => d.resolve(null)
    opts.signal.addEventListener("abort", onAbort, { once: true })
    // leaving plan mode: the plan is the request (approve = carry it out, deny = ask for changes)
    const isPlan = toolName === PLAN_TOOL
    const options = isPlan ? PLAN_OPTIONS : DEFAULT_PERMISSION_OPTIONS
    const rule = isPlan ? undefined : ruleFromSuggestions(opts.suggestions)
    emit(
      tr.permissionRequested(
        requestId,
        toolName,
        toolInput,
        opts.toolUseID,
        options,
        isPlan ? planText(toolInput) || undefined : (opts.title ?? opts.description ?? opts.decisionReason),
        { ...(rule ? { rule } : {}), ...(isPlan ? { plan: true } : {}) },
      ),
    )
    const optionId = await d.promise
    opts.signal.removeEventListener("abort", onAbort)
    pendingPerms.delete(requestId)
    const kind: PermissionOptionKind | null = options.find((o) => o.optionId === optionId)?.kind ?? null
    emit([
      {
        type: "permission.resolved",
        data: { requestId, optionId: kind ? optionId : null, kind, by: kind ? "user" : "cancelled" },
      },
    ])
    settle()
    if (isPlan && kind === "allow_once") {
      // approved: back to the mode it runs at (the CLI would otherwise pick its own)
      planning = false
      emit(tr.toolStarted(opts.toolUseID))
      return {
        behavior: "allow",
        updatedInput: toolInput,
        updatedPermissions: [{ type: "setMode", mode: permissionModeFor(approval), destination: "session" }],
      }
    }
    if (isPlan && kind === "reject_once") return { behavior: "deny", message: PLAN_CHANGES_MESSAGE }
    switch (kind) {
      case "allow_once":
        emit(tr.toolStarted(opts.toolUseID))
        return { behavior: "allow", updatedInput: toolInput }
      case "allow_always": {
        emit(tr.toolStarted(opts.toolUseID))
        // Prefer Claude Code's own scoped rule suggestions (e.g. `Bash(npm test:*)`), kept for
        // this session only; fall back to a baton-side allow-set keyed by tool name.
        const suggestions: PermissionUpdate[] = opts.suppressAlwaysAllowRule
          ? []
          : (opts.suggestions ?? []).map((s) => ({ ...s, destination: "session" }) as PermissionUpdate)
        if (suggestions.length) return { behavior: "allow", updatedInput: toolInput, updatedPermissions: suggestions }
        allowAlways.add(toolName)
        return { behavior: "allow", updatedInput: toolInput }
      }
      case "reject_always":
        denyAlways.add(toolName)
        return { behavior: "deny", message: DENY_MESSAGE }
      case "reject_once":
        return { behavior: "deny", message: DENY_MESSAGE }
      default:
        // No answer (null / cancelled): deny and stop the turn rather than letting the model retry.
        if (!opts.signal.aborted && !closing) tr.markInterrupting()
        return { behavior: "deny", message: DENY_MESSAGE, interrupt: true }
    }
  }

  const snapshotHook: HookCallback = async (hookInput) => {
    if (hookInput.hook_event_name === "PreToolUse") {
      const ti = (hookInput.tool_input ?? {}) as { file_path?: unknown }
      if (typeof ti.file_path === "string") {
        const p = isAbsolute(ti.file_path) ? ti.file_path : resolve(cfg.cwd, ti.file_path)
        let content: string | null = null
        try {
          content = existsSync(p) ? readFileSync(p, "utf8") : null
        } catch {}
        snapshots.set(hookInput.tool_use_id, content)
      }
    }
    return { continue: true }
  }

  const base = baseOptions(cfg, binary)
  const overridden = mcpConfigOverrideWarning(cfg)
  if (overridden) {
    ctx.log("warn", overridden)
    ctx.emit({ type: "log", data: { level: "warn", message: overridden } })
  }
  /** Where a `/btw` fork branches off (the latest entry with no tool call in flight). */
  const forkPoint = new ForkPoint()
  /** The CLI's pid (the memory view walks its tree). */
  let cliPid: number | undefined
  /** The CLI process has exited: its pid is no longer ours to signal. */
  let cliExited = false
  const q: Query = query({
    prompt: input,
    options: {
      ...base,
      abortController: abort,
      canUseTool,
      hooks: { ...(base.hooks ?? {}), PreToolUse: [...(base.hooks?.PreToolUse ?? []), { matcher: "Write|Edit|MultiEdit", hooks: [snapshotHook] }] },
      // kills the CLI's whole process tree (shells, dev servers, stdio MCP servers) on stop
      spawnClaudeCodeProcess: treeSpawner({
        onSpawn: (pid) => {
          cliPid = pid
        },
        onExit: () => {
          cliExited = true
        },
        stderr: (data) => {
          // the SDK keeps no stderr tail for a custom spawner; keep one for start failures
          stderrTail = (stderrTail + data).slice(-STDERR_TAIL)
          for (const line of data.split("\n")) if (line.trim()) ctx.log("debug", `claude stderr: ${line}`)
        },
      }),
    },
  })

  ctx.emit({ type: "agent.status", data: { status: "starting" } })

  const loop = (async () => {
    let reason = "closed"
    let code: number | null = 0
    try {
      for await (const m of q) {
        forkPoint.see(m)
        const events = tr.handle(m)
        if (interruptTimer && !tr.isInterrupting) {
          clearTimeout(interruptTimer)
          interruptTimer = undefined
        }
        emit(events)
        // Tools that never got a result (interrupt / denial) keep no snapshot past the turn.
        if (!tr.busy) snapshots.clear()
      }
      if (!closing) reason = "claude exited"
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!closing) {
        reason = msg
        const exit = /exited with code (\d+)/.exec(msg)
        code = exit ? Number(exit[1]) : null
        ctx.log(started ? "error" : "debug", `claude: ${msg}`)
        if (started) {
          emit([{ type: "error", data: { message: msg, fatal: true } }])
          emit(tr.setStatus("error"))
        }
      } else ctx.log("debug", `claude ended during close: ${msg}`)
    } finally {
      dead = true
      exitReason = reason
      input.close()
      if (interruptTimer) clearTimeout(interruptTimer)
      interruptTimer = undefined
      for (const d of pendingPerms.values()) d.resolve(null)
      cancelQuestions(questions)
      snapshots.clear()
      // A failed start() throws instead of reporting the exit as events.
      if (started) {
        if (tr.busy) {
          // Closing (or an interrupt in flight) ends the turn as interrupted; an unexpected exit fails it.
          if (closing) emit([{ type: "turn.interrupted", data: { turnId: tr.currentTurnId } }])
          else emit(tr.failTurn())
        }
        emit(tr.setStatus("exited"))
        emit([{ type: "agent.exited", data: { code, reason } }])
      }
      ctx.signal.removeEventListener("abort", onCtxAbort)
    }
  })()

  const send = (text: string, images?: PromptInput["images"]) => {
    const uuid = crypto.randomUUID()
    forkPoint.prompted(text, images)
    emit(tr.userPrompt(uuid, text))
    input.push({
      type: "user",
      message: { role: "user", content: claudeUserContent(text, images) },
      parent_tool_use_id: null,
      uuid: uuid as SDKUserMessage["uuid"] & string,
    })
  }

  const ensureOpen = () => {
    if (dead) throw new Error(`claude is not running (${exitReason || "exited"})`)
    if (closing || input.isClosed) throw new Error("session closed")
  }

  const session: AgentSession = {
    // `/btw`: a discarded fork of this session answers; the session itself is never touched
    async sideQuestion(sq) {
      const sessionId = tr.sessionId ?? cfg.resumeId
      if (!sessionId || dead || closing) throw new Error("no Claude session to fork yet")
      return forkAnswer({ base, sessionId, point: forkPoint, q: sq })
    },
    // `/fork`: a new session branches off at the last point with no tool call in flight
    forkSpec() {
      const sessionId = tr.sessionId ?? cfg.resumeId
      if (!sessionId || dead || closing) return undefined
      return { resumeId: sessionId, options: { forkSession: true, ...(forkPoint.at ? { resumeSessionAt: forkPoint.at } : {}) } }
    },
    async prompt(p) {
      ensureOpen()
      send(promptText(p), p.images)
    },
    // Claude Code drains queued user input at the next opportunity inside a running turn
    // (between tool calls), so steering is the same as sending another message.
    async steer(p) {
      ensureOpen()
      send(promptText(p), p.images)
    },
    async interrupt() {
      if (!tr.busy || dead) return
      tr.markInterrupting()
      for (const d of pendingPerms.values()) d.resolve(null)
      cancelQuestions(questions)
      try {
        await q.interrupt()
      } catch (e) {
        ctx.log("warn", `interrupt failed: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (tr.isInterrupting && !interruptTimer)
        interruptTimer = setTimeout(() => {
          interruptTimer = undefined
          emit(tr.forceInterrupted())
        }, INTERRUPT_GRACE_MS)
    },
    async respondPermission(requestId, optionId) {
      pendingPerms.get(requestId)?.resolve(optionId)
    },
    async answerQuestion(requestId, answers) {
      questions.pending.get(requestId)?.resolve(answers)
    },
    // `/compact` and `/clear` are Claude Code's own slash commands: sent as a user message, the CLI
    // runs them (compact_boundary / conversation_reset follow) instead of passing them to the model
    async compact(instructions) {
      ensureOpen()
      if (tr.busy) throw new Error("a turn is running")
      send(`/compact${instructions?.trim() ? ` ${instructions.trim().replace(/\s+/g, " ")}` : ""}`)
    },
    async clear() {
      ensureOpen()
      if (tr.busy) throw new Error("a turn is running")
      send("/clear")
    },
    async setModel(model) {
      ensureOpen()
      await q.setModel(model)
      emit([{ type: "agent.updated", data: { model } }])
    },
    async setEffort(effort) {
      ensureOpen()
      // flag-settings layer of the running session: the very next request uses it ('max' is session-only)
      await q.applyFlagSettings({ effortLevel: effort })
      emit([{ type: "agent.updated", data: { effort: effort ?? "" } }])
      return "now"
    },
    async setApproval(mode) {
      ensureOpen()
      approval = mode
      // in plan mode it stays read-only: the new mode applies once the plan is approved
      if (!planning) await q.setPermissionMode(permissionModeFor(mode))
    },
    async setPlanMode(on) {
      ensureOpen()
      planning = on
      await q.setPermissionMode(on ? "plan" : permissionModeFor(approval))
    },
    resumeId() {
      return tr.sessionId ?? cfg.resumeId
    },
    pids() {
      return cliPid && !dead ? [cliPid] : []
    },
    async close() {
      if (closing) return loop
      closing = true
      removePrivateMcpFile(cfg.agentId)
      if (interruptTimer) clearTimeout(interruptTimer)
      for (const d of pendingPerms.values()) d.resolve(null)
      cancelQuestions(questions)
      // Graceful: end the input stream and let the CLI finish; abort only if it lingers.
      input.close()
      const done = await withTimeout(
        loop.then(() => true),
        CLOSE_GRACE_MS,
      )
      if (!done) {
        abort.abort()
        try {
          q.close()
        } catch {}
        // the SDK's own abort path waits out more grace (then SIGTERM, then SIGKILL 5 s later):
        // a CLI that still hasn't gone ends now, with everything it started
        if (
          (await withTimeout(
            loop.then(() => true),
            CLOSE_KILL_MS,
          )) === undefined &&
          cliPid &&
          !cliExited
        )
          await killProcessTree(cliPid, "SIGKILL").catch(() => {})
        if (
          (await withTimeout(
            loop.then(() => true),
            CLOSE_KILL_MS,
          )) === undefined
        )
          ctx.log("warn", "claude session still winding down after its process tree was killed; not waiting for it")
      }
    },
  }

  // Wait for the initialize handshake so "ready" means the CLI is actually up. A CLI that dies
  // (or rejects initialize) during startup fails start() instead of reporting ready.
  let initError: string | undefined
  try {
    const init = await withTimeout(
      Promise.race([q.initializationResult(), loop.then(() => Promise.reject(new Error(exitReason || "claude exited")))]),
      INIT_TIMEOUT_MS,
    )
    if (!init) ctx.log("warn", "claude initialize handshake timed out")
  } catch (e) {
    initError = e instanceof Error ? e.message : String(e)
  }
  if (initError !== undefined || dead) {
    let msg = initError ?? (exitReason || "claude exited")
    const tail = stderrTail.trim()
    if (tail && !msg.includes(tail)) msg += `\n${tail}`
    ctx.log("error", `claude failed to start: ${msg}`)
    closing = true
    removePrivateMcpFile(cfg.agentId)
    input.close()
    abort.abort()
    try {
      q.close()
    } catch {}
    await withTimeout(loop, CLOSE_TIMEOUT_MS)
    ctx.signal.removeEventListener("abort", onCtxAbort)
    throw new Error(`claude failed to start: ${msg}`)
  }
  started = true
  // the live model list (and effort levels), once per session; the fallback stays until it answers
  void readModels(q).catch(() => undefined)
  if (tr.status === "starting") emit(tr.setStatus("ready"))
  return session
}

type AdapterContextLike = Parameters<AgentAdapter["start"]>[1]

/** Live from the CLI when it can say (a session's answer, else a short probe), else the built-in aliases. */
async function modelDetails(detected?: DetectResult): Promise<ModelDetail[]> {
  const hit = cachedModels()
  if (hit) return hit
  const binary = detected?.installed === false ? undefined : (detected?.path ?? resolveBinary())
  const live = binary ? await probeModels(binary) : undefined
  return live ?? FALLBACK_MODELS.map((id) => ({ id }))
}

export const claudeAdapter: AgentAdapter = defineAdapter({
  id: "claude",
  displayName: "Claude Code",
  family: "claude",
  binaries: ["claude"],
  detect,
  capabilities: () => ({
    steer: true,
    interrupt: true,
    resume: true,
    fork: true,
    diff: true,
    usage: true,
    cost: true,
    permissions: true,
    mcp: true,
    mcpTransports: ["stdio", "http", "sse"],
    models: cachedModels()?.map((m) => m.id) ?? [...FALLBACK_MODELS],
    efforts: [...EFFORT_LEVELS],
    images: true,
  }),
  async listModels(detected?: DetectResult) {
    return (await modelDetails(detected)).map((m) => m.id)
  },
  modelDetails,
  start,
})

export default claudeAdapter
