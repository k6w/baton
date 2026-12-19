/**
 * User hooks runner (config `[[hooks]]`, see kernel hooks-config.ts). Commands get a JSON payload on
 * stdin and run in the agent's worktree, async with bounded concurrency; the process tree is killed
 * on timeout.
 *
 * pre_tool can only block a tool that asks Baton for permission (adapters route those through
 * `routePermission`); tools an adapter runs on its own authority (auto-approved in the CLI) are
 * only seen by post_tool. Exit code 2 or `{"decision":"block","reason":…}` on stdout blocks; any other
 * failure is shown once per hook and never blocks.
 */
import { globMatch, type HookEvent, type HookSpec, loadHookSpecs, redactSecrets } from "@batonsh/kernel"
import { runCapture, shellCommand } from "@batonsh/protocol"

export interface HookAgent {
  agentId: string
  name: string
  adapter: string
  cwd: string
}

export interface HookContext {
  event: HookEvent
  agent?: HookAgent
  toolName?: string
  toolInput?: unknown
  toolUseId?: string
  /** post_tool: "completed" | "failed" and a short result summary. */
  toolStatus?: string
  toolResult?: string
  prompt?: string
  /** merge: status, commit and files. */
  merge?: Record<string, unknown>
}

export interface HookResult {
  at: number
  ms: number
  outcome: "ok" | "blocked" | "failed" | "timeout" | "skipped"
  code: number | null
  /** One redacted line of what it said. */
  text: string
}

export interface HookHost {
  projectRoot: string
  runId: () => string
  /** A note on the agent's card / the lead's feed. */
  note: (agentId: string | undefined, level: "info" | "warn", text: string) => void
  trustAll?: boolean
  home?: string
  maxConcurrent?: number
}

export interface HookRow {
  spec: HookSpec
  last?: HookResult
}

const OUTPUT_CAP = 20_000
/** Fire-and-forget hook runs queued before more are dropped. */
const QUEUE_LIMIT = 50

function oneLine(s: string, max = 300): string {
  const t = redactSecrets(s.replace(/\s+/g, " ").trim()).text
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/** Does this hook apply: tool name glob, agent name or adapter (any of them). */
export function hookApplies(spec: HookSpec, ctx: HookContext): boolean {
  if (spec.event !== ctx.event) return false
  if (!spec.match) return true
  const subjects = [ctx.toolName, ctx.agent?.name, ctx.agent?.adapter].filter((s): s is string => !!s)
  return subjects.some((s) => globMatch(spec.match as string, s))
}

/** Tool name from a permission title like "Bash(git push)" or "Edit src/a.ts". */
export function toolNameOf(title: string): string {
  return /^[\w.:-]+/.exec(title.trim())?.[0] ?? title.trim()
}

export class HookRunner {
  private rows: HookRow[] = []
  private held: string[] = []
  private errors: string[] = []
  private loaded = false
  private running = 0
  private waiting: (() => void)[] = []
  private shownFailure = new Set<string>()
  /** Tool calls seen (for post_tool), by toolCallId. */
  private tools = new Map<string, { name: string; input: unknown }>()
  private busy = new Set<string>()
  private started = new Set<string>()

  constructor(private host: HookHost) {}

  toolCall(id: string) {
    const t = this.tools.get(id)
    return t ? { name: t.name, rawInput: t.input } : undefined
  }

  /** Re-read the config (after a reload). */
  reload() {
    this.loaded = false
  }

  private load() {
    if (this.loaded) return
    this.loaded = true
    const l = loadHookSpecs(this.host.projectRoot, { trustAll: this.host.trustAll, home: this.host.home })
    const old = new Map(this.rows.map((r) => [`${r.spec.label}\0${r.spec.command}`, r.last]))
    this.rows = l.specs.map((spec) => ({ spec, last: old.get(`${spec.label}\0${spec.command}`) }))
    this.held = l.held
    if (l.errors.length && this.errors.join() !== l.errors.join()) this.host.note(undefined, "warn", `hooks: ${l.errors.join("; ")}`)
    this.errors = l.errors
  }

  list(): { hooks: HookRow[]; held: string[]; errors: string[] } {
    this.load()
    return { hooks: this.rows, held: this.held, errors: this.errors }
  }

  has(event: HookEvent): boolean {
    this.load()
    return this.rows.some((r) => r.spec.event === event)
  }

  /** pre_tool has its own slots (it holds up a permission prompt); everything else shares a bounded queue. */
  private pools = { pre: { running: 0, waiting: [] as (() => void)[] }, other: { running: 0, waiting: [] as (() => void)[] } }
  private droppedNoted = false

  /** Run in a pool; undefined = dropped because the queue is long (fire-and-forget events only). */
  private async slot<T>(kind: "pre" | "other", fn: () => Promise<T>): Promise<T | undefined> {
    const max = this.host.maxConcurrent ?? 4
    const pool = this.pools[kind]
    if (kind === "other" && pool.running >= max && pool.waiting.length >= QUEUE_LIMIT) return undefined
    while (pool.running >= max) await new Promise<void>((r) => pool.waiting.push(r))
    pool.running++
    try {
      return await fn()
    } finally {
      pool.running--
      pool.waiting.shift()?.()
      if (kind === "other" && !pool.waiting.length && pool.running === 0) this.droppedNoted = false
    }
  }

  private payload(ctx: HookContext): string {
    const a = ctx.agent
    return JSON.stringify({
      event: ctx.event,
      run_id: this.host.runId(),
      agent: a ? { id: a.agentId, name: a.name, adapter: a.adapter } : undefined,
      cwd: a?.cwd ?? this.host.projectRoot,
      project_root: this.host.projectRoot,
      tool_name: ctx.toolName,
      tool_input: ctx.toolInput,
      tool_use_id: ctx.toolUseId,
      tool_status: ctx.toolStatus,
      tool_result: ctx.toolResult,
      prompt: ctx.prompt,
      merge: ctx.merge,
      // the names Claude Code hooks use, so imported hooks keep working
      hook_event_name: CLAUDE_NAME[ctx.event],
      session_id: a?.agentId,
    })
  }

  /** Run one hook; never throws. */
  private async exec(row: HookRow, ctx: HookContext): Promise<{ result: HookResult; stdout: string; stderr: string }> {
    const t0 = Date.now()
    let r: Awaited<ReturnType<typeof runCapture>>
    try {
      const ran = await this.slot(ctx.event === "pre_tool" ? "pre" : "other", () =>
        runCapture(shellCommand(row.spec.command), {
          cwd: ctx.agent?.cwd ?? this.host.projectRoot,
          timeoutMs: row.spec.timeout_s * 1000,
          input: this.payload(ctx),
          maxBytes: OUTPUT_CAP,
          reap: true,
          env: {
            BATON_HOOK_EVENT: ctx.event,
            BATON_AGENT: ctx.agent?.name,
            BATON_AGENT_ID: ctx.agent?.agentId,
            BATON_PROJECT_ROOT: this.host.projectRoot,
            CLAUDE_PROJECT_DIR: this.host.projectRoot,
          },
        }),
      )
      if (!ran) {
        // the queue is long: this run is dropped (one note per burst)
        if (!this.droppedNoted) {
          this.droppedNoted = true
          this.host.note(
            ctx.agent?.agentId,
            "warn",
            `hooks: more than ${QUEUE_LIMIT} runs queued (a hook is slow?) — dropping ${ctx.event} runs until it catches up`,
          )
        }
        const result: HookResult = { at: t0, ms: 0, outcome: "skipped", code: null, text: "dropped: hook queue is full" }
        row.last = result
        return { result, stdout: "", stderr: "" }
      }
      r = ran
    } catch (e) {
      const text = oneLine(e instanceof Error ? e.message : String(e))
      const result: HookResult = { at: t0, ms: Date.now() - t0, outcome: "failed", code: null, text }
      row.last = result
      return { result, stdout: "", stderr: text }
    }
    const outcome: HookResult["outcome"] = r.timedOut ? "timeout" : r.code === 0 ? "ok" : "failed"
    const result: HookResult = {
      at: t0,
      ms: Date.now() - t0,
      outcome,
      code: r.code,
      text: oneLine(r.timedOut ? `timed out after ${row.spec.timeout_s}s` : r.stdout.trim() || r.stderr),
    }
    row.last = result
    return { result, stdout: r.stdout, stderr: r.stderr }
  }

  /** A failure is shown once per hook; after that it only shows in /hooks. */
  private failed(row: HookRow, ctx: HookContext, why: string) {
    const key = `${row.spec.label}\0${row.spec.command}`
    if (this.shownFailure.has(key)) return
    this.shownFailure.add(key)
    this.host.note(ctx.agent?.agentId, "warn", `hook ${row.spec.label} (${ctx.event}) ${why} — not blocking; /hooks shows its last result`)
  }

  /** pre_tool: the reason when a hook blocks this tool. Hooks run one after the other; the first block wins. */
  async preTool(ctx: HookContext): Promise<{ blocked: string; by: string } | undefined> {
    this.load()
    for (const row of this.rows) {
      if (!hookApplies(row.spec, ctx)) continue
      const { result, stdout, stderr } = await this.exec(row, ctx)
      const verdict = blockVerdict(result.code, stdout, stderr)
      if (verdict !== undefined && result.outcome !== "timeout") {
        row.last = { ...result, outcome: "blocked", text: oneLine(verdict) }
        return { blocked: oneLine(verdict, 500), by: row.spec.label }
      }
      if (result.outcome !== "ok")
        this.failed(
          row,
          ctx,
          result.outcome === "timeout" ? `timed out after ${row.spec.timeout_s}s` : `failed (${result.code ?? "no exit code"}): ${result.text}`,
        )
    }
    return undefined
  }

  /** Every other event: fire and forget; stdout of post_tool / agent_stop is shown as a note. */
  fire(ctx: HookContext): void {
    this.load()
    for (const row of this.rows) {
      if (!hookApplies(row.spec, ctx)) continue
      void this.exec(row, ctx)
        .then(({ result, stdout }) => {
          if (result.outcome === "skipped") return
          if (result.outcome !== "ok")
            return this.failed(
              row,
              ctx,
              result.outcome === "timeout" ? `timed out after ${row.spec.timeout_s}s` : `failed (${result.code ?? "no exit code"}): ${result.text}`,
            )
          const shown = (ctx.event === "post_tool" || ctx.event === "agent_stop") && stdout.trim()
          if (shown) this.host.note(ctx.agent?.agentId, "info", `hook ${row.spec.label}: ${oneLine(stdout, 600)}`)
        })
        .catch(() => {})
    }
  }

  /** Feed one stored event: tool results, turn ends, first ready, merges. */
  onEvent(agent: HookAgent, type: string, data: Record<string, unknown>): void {
    if (!this.has("post_tool") && !this.has("pre_tool") && !this.has("agent_stop") && !this.has("session_start") && !this.has("merge")) return
    switch (type) {
      case "tool.call": {
        const id = String(data.toolCallId ?? "")
        this.tools.set(id, { name: String(data.name ?? ""), input: data.rawInput })
        if (this.tools.size > 2000) this.tools.delete(this.tools.keys().next().value as string)
        break
      }
      case "tool.update": {
        const st = data.status
        if (st !== "completed" && st !== "failed") break
        const id = String(data.toolCallId ?? "")
        const t = this.tools.get(id)
        this.tools.delete(id)
        if (!t) break
        this.fire({
          event: "post_tool",
          agent,
          toolName: t.name,
          toolInput: t.input,
          toolUseId: id,
          toolStatus: String(st),
          toolResult: typeof data.summary === "string" ? data.summary : undefined,
        })
        break
      }
      case "agent.status": {
        const st = data.status
        if (st === "busy") this.busy.add(agent.agentId)
        else if (st === "ready") {
          if (!this.started.has(agent.agentId)) {
            this.started.add(agent.agentId)
            this.fire({ event: "session_start", agent })
          }
          if (this.busy.delete(agent.agentId)) this.fire({ event: "agent_stop", agent })
        }
        break
      }
      case "workspace.merge":
        if (data.status === "merged" || data.status === "failed" || data.status === "conflict")
          this.fire({ event: "merge", agent, merge: { status: data.status, commit: data.commit, files: data.files, detail: data.detail } })
        break
    }
  }
}

const CLAUDE_NAME: Record<HookEvent, string> = {
  pre_tool: "PreToolUse",
  post_tool: "PostToolUse",
  agent_stop: "Stop",
  session_start: "SessionStart",
  user_prompt: "UserPromptSubmit",
  merge: "Merge",
}

/** The block reason, or undefined when the hook doesn't block. */
export function blockVerdict(code: number | null, stdout: string, stderr: string): string | undefined {
  const text = stdout.trim()
  if (text.startsWith("{")) {
    try {
      const j = JSON.parse(text) as {
        decision?: unknown
        reason?: unknown
        hookSpecificOutput?: { permissionDecision?: unknown; permissionDecisionReason?: unknown }
      }
      if (j.decision === "block") return typeof j.reason === "string" && j.reason ? j.reason : "blocked by a hook"
      const h = j.hookSpecificOutput
      if (h?.permissionDecision === "deny")
        return typeof h.permissionDecisionReason === "string" && h.permissionDecisionReason ? h.permissionDecisionReason : "blocked by a hook"
    } catch {}
  }
  if (code === 2) return stderr.trim() || text || "blocked by a hook"
  return undefined
}

/** `/hooks` text: active hooks with source and last result, and what pre_tool can't do. */
export function describeHooks(l: { hooks: HookRow[]; held: string[]; errors: string[] }, now = Date.now()): string {
  const lines: string[] = []
  if (!l.hooks.length)
    lines.push("No hooks active. Add [[hooks]] to config (event, match, command, timeout_s); hooks_import = true reads .claude/settings.json.")
  for (const { spec, last } of l.hooks) {
    const res = last
      ? `${last.outcome}${last.code !== null ? ` (${last.code})` : ""} ${Math.max(0, Math.round((now - last.at) / 1000))}s ago${last.text ? `: ${last.text}` : ""}`
      : "not run yet"
    lines.push(`${spec.event}${spec.match ? ` [${spec.match}]` : ""}  ${spec.command}  — ${spec.source}, ${spec.timeout_s}s · ${res}`)
  }
  for (const h of l.held) lines.push(`held (run \`baton trust\`): ${h}`)
  for (const e of l.errors) lines.push(`error: ${e}`)
  lines.push(
    "A pre_tool script that exits 2 blocks the tool — including a broken one (python missing file, bash syntax error), which blocks every matching tool until fixed; test hooks before relying on them.",
    "pre_tool blocks only tools that ask Baton for approval; a tool an agent's CLI auto-approves on its own (e.g. Claude's acceptEdits / bypass modes, codex never-ask) runs unchecked and only post_tool sees it.",
  )
  return lines.join("\n")
}
