/**
 * Mock adapter — a scripted, deterministic-ish fake agent. Used by `baton demo`, the TUI
 * tests and the daemon tests. It never touches the filesystem; everything is simulated.
 *
 * Options (SessionConfig.options):
 *   speed:   multiplier for delays (default 1; tests use 0)
 *   persona: "claude" | "codex" | "generic" — affects tool naming/titles
 *   seed:    number for the PRNG
 *   fail:    if true, the turn ends with an error
 *   reply:   the closing message, verbatim (tests: e.g. a very long result)
 *   steps:   fixed step sequence, e.g. ["read", "exec", "edit", "ask"] (default: random)
 *            "ask" puts a multiple-choice question to the user (question.requested) and waits;
 *            a prompt saying "ask me" does the same before the work starts
 *   showcase: (`baton demo`) named todo items, a context-window reading and a code block in the
 *            closing reply, so the demo shows what a real agent's card looks like
 *   context: report a context-window reading (as showcase does) without the rest of the showcase
 *   quota:   a `quota.updated` payload ({ vendor, windows, … }) reported once at start
 *   contextControl: false turns off /compact and /clear (to test "not supported")
 *   delegate: (orchestrator) really coordinate through Baton's bus tools: spawn workers for the
 *            task, wait for their results and summarise — a full offline run for SDK scripts
 *            and tests (`[agents.mock] options = { delegate = true }` or orchestrator.agent = "mock")
 */
import {
  type AdapterCapabilities,
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type ApprovalMode,
  DEFAULT_PERMISSION_OPTIONS,
  type DetectResult,
  deferred,
  diffLines,
  diffStat,
  type EffortLevel,
  type ModelDetail,
  newId,
  type PromptInput,
  type SessionConfig,
  type SideQuestionInput,
  type SideQuestionResult,
} from "@batonsh/protocol"

type Persona = "claude" | "codex" | "generic"

function prng(seed: number) {
  let s = seed >>> 0 || 0x9e3779b9
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 0xffffffff
  }
}

const FILES = [
  "src/app.ts",
  "src/components/LoginButton.tsx",
  "src/theme/tokens.ts",
  "README.md",
  "tests/button.spec.ts",
  "package.json",
  "src/server/routes.ts",
]

const SNIPPETS: [string, string][] = [
  ["  background: #3b82f6;", "  background: var(--btn-bg);"],
  ["teh fastest way", "the fastest way"],
  ["const retries = 3", "const retries = 5"],
  ["if (!hex) return", 'if (!hex) throw new Error("missing color")'],
  ["export const timeout = 1000", "export const timeout = 30_000"],
]

const TODOS: Record<string, string[]> = {
  read: ["Trace the login redirect", "Read the session middleware", "Find every caller of redirectTo"],
  edit: ["Keep the return path on redirect", "Guard against open redirects", "Update the button handler"],
  exec: ["Run the auth tests", "Check the diff", "Lint the changed files"],
  ask: ["Confirm the approach"],
}

// short lines: they're read in narrow agent cards
const CLOSINGS = [
  'Finished. The redirect keeps the return path:\n\n```ts\nfunction afterLogin(next?: string) {\n  // same-site paths only\n  if (!next?.startsWith("/")) return HOME\n  if (next.startsWith("//")) return HOME\n  return next\n}\n```',
  'Added the test; it fails on main:\n\n```ts\ntest("login keeps ?next", async () => {\n  const res = await login("/settings")\n  expect(res.location).toBe("/settings")\n})\n```',
  'Done. The button uses the token now:\n\n```tsx\nconst LoginButton = (p: Props) => (\n  <button className="btn" {...p}>\n    Sign in\n  </button>\n)\n```',
]

const COMMANDS: [string, string][] = [
  ["git diff --stat", " 1 file changed, 1 insertion(+), 1 deletion(-)"],
  ["bun test", " 42 pass\n 0 fail"],
  ['rg -n "teh" .', "README.md:14:teh fastest way"],
  ["make lint", "✓ 0 problems"],
  ["curl -s localhost:3000/health", "200 OK · 18ms"],
]

export const mockAdapter: AgentAdapter = {
  id: "mock",
  displayName: "Mock Agent",
  family: "mock",
  binaries: [],
  async detect(): Promise<DetectResult> {
    return { installed: true, version: "1.0.0", auth: "ok", protocols: ["in-process"] }
  },
  capabilities(): AdapterCapabilities {
    return {
      steer: true,
      interrupt: true,
      resume: true,
      fork: false,
      diff: true,
      usage: true,
      cost: true,
      permissions: true,
      mcp: true,
      models: ["mock-fast", "mock-smart"],
      efforts: ["low", "medium", "high"],
    }
  },
  /** The fast model has fewer effort levels than the smart one (tests for per-model checks). */
  async modelDetails(): Promise<ModelDetail[]> {
    return [
      { id: "mock-fast", efforts: ["low", "medium"] },
      { id: "mock-smart", efforts: ["low", "medium", "high"] },
    ]
  },
  async start(cfg: SessionConfig, ctx): Promise<AgentSession> {
    return new MockSession(cfg, ctx.emit, ctx.signal)
  },
}

class MockSession implements AgentSession {
  private persona: Persona
  private speed: number
  private rand: () => number
  private running = false
  private aborted = false
  private queue: PromptInput[] = []
  private steered: PromptInput[] = []
  private pendingPerms = new Map<string, ReturnType<typeof deferred<string | null>>>()
  private pendingQuestions = new Map<string, ReturnType<typeof deferred<Record<string, string> | null | false>>>()
  private sessionId: string
  private usage = { input: 0, cachedInput: 0, output: 0, reasoning: 0, costUsd: 0 }
  /** Simulated tokens in the context window (option context / showcase). */
  private ctxNow = 9_000
  private turn = 0
  private currentTurnId?: string
  private closed = false
  private timers = new Map<ReturnType<typeof setTimeout>, () => void>()
  private emit: (e: AgentEvent) => void

  constructor(
    private cfg: SessionConfig,
    emit: (e: AgentEvent) => void,
    signal: AbortSignal,
  ) {
    // Nothing is emitted once the session has exited.
    this.emit = (e) => {
      if (!this.closed) emit(e)
    }
    // a resumed session keeps its id (what a real adapter's --resume does)
    this.sessionId = cfg.resumeId ?? newId("mock")
    const o = cfg.options ?? {}
    this.persona = (o.persona as Persona) ?? "generic"
    this.speed = typeof o.speed === "number" ? o.speed : 1
    this.rand = prng(typeof o.seed === "number" ? o.seed : hash(cfg.name))
    signal.addEventListener("abort", () => void this.close())
    queueMicrotask(() => {
      this.emit({ type: "agent.session", data: { sessionId: this.sessionId } })
      this.emit({ type: "agent.updated", data: { version: "1.0.0", model: cfg.model ?? "mock-fast", ...(cfg.effort ? { effort: cfg.effort } : {}) } })
      this.emit({ type: "agent.status", data: { status: "ready" } })
      const quota = o.quota as { vendor?: unknown; windows?: unknown } | undefined
      if (quota && typeof quota.vendor === "string" && Array.isArray(quota.windows))
        this.emit({ type: "quota.updated", data: quota as Extract<AgentEvent, { type: "quota.updated" }>["data"] })
    })
    if (o.contextControl === false) {
      this.compact = undefined
      this.clear = undefined
    }
  }

  /** `/compact`: the simulated context shrinks to a quarter (a summary), the history to one line. */
  compact?: (instructions?: string) => Promise<void> = async (instructions) => {
    if (this.closed) throw new Error("mock session is closed")
    const n = this.history.length
    this.history.splice(0, n, `(summary of ${n} message${n === 1 ? "" : "s"}${instructions ? `; focus: ${instructions}` : ""})`)
    this.ctxNow = Math.ceil(this.ctxNow / 4)
    this.emitUsage()
  }

  /** `/clear`: the history and the simulated context start over; the session id stays. */
  clear?: () => Promise<void> = async () => {
    if (this.closed) throw new Error("mock session is closed")
    this.history.splice(0)
    this.ctxNow = 0
    this.emitUsage()
  }

  resumeId(): string {
    return this.sessionId
  }

  /** What the session was told, in order (its "history"; the latest 50). */
  readonly history: string[] = []
  private remember(text: string) {
    this.history.push(text)
    if (this.history.length > 50) this.history.shift()
  }

  /**
   * `/btw` (option `fork: false` turns it off): a fake fork answers from a copy of the history
   * as it stands, without touching the session (its turn, queue and history stay as they are).
   */
  async sideQuestion(q: SideQuestionInput): Promise<SideQuestionResult> {
    if (this.closed || this.cfg.options?.fork === false) throw new Error("mock: no session to fork")
    const seen = [...this.history]
    const last = seen.at(-1)
    const text = `(fork of ${this.cfg.name}) You asked: ${q.text.split("\n").at(-1)}\n\nSo far I was told ${seen.length} thing${seen.length === 1 ? "" : "s"}${last ? `; the latest: "${last.slice(0, 120)}"` : ""}.`
    for (const word of text.split(/(?<= )/)) {
      if (q.signal.aborted) throw new Error("closed")
      q.onDelta(word)
      if (this.speed > 0) await new Promise((r) => setTimeout(r, 15 * this.speed))
    }
    return { text, costUsd: 0.001 }
  }

  async prompt(input: PromptInput): Promise<void> {
    if (this.closed) throw new Error("mock session is closed")
    this.remember(input.text)
    if (this.running) {
      this.queue.push(input)
      return
    }
    void this.runTurn(input)
  }

  async steer(input: PromptInput): Promise<void> {
    if (this.closed) throw new Error("mock session is closed")
    if (!this.running) return this.prompt(input)
    this.remember(input.text)
    this.steered.push(input)
  }

  async interrupt(): Promise<void> {
    if (!this.running) return
    this.aborted = true
    // wake the turn's pending delay so it ends now (as a real agent does), not when a slow timer fires
    for (const [t, resolve] of this.timers) {
      clearTimeout(t)
      resolve()
    }
    this.timers.clear()
    for (const [id, d] of this.pendingPerms) {
      d.resolve(null)
      this.pendingPerms.delete(id)
    }
    for (const d of this.pendingQuestions.values()) d.resolve(false)
  }

  async answerQuestion(requestId: string, answers: Record<string, string> | null): Promise<void> {
    this.pendingQuestions.get(requestId)?.resolve(answers)
  }

  async setModel(model: string): Promise<void> {
    if (this.closed) throw new Error("mock session is closed")
    this.cfg = { ...this.cfg, model }
    this.emit({ type: "agent.updated", data: { model } })
  }

  /** The mock changes effort at once (tests read it back from agent.updated). */
  async setEffort(effort: EffortLevel | null): Promise<"now" | "next-turn"> {
    if (this.closed) throw new Error("mock session is closed")
    this.cfg = { ...this.cfg, effort: effort ?? undefined }
    this.emit({ type: "agent.updated", data: { effort: effort ?? "" } })
    return "now"
  }

  async setApproval(mode: ApprovalMode): Promise<void> {
    if (this.closed) throw new Error("mock session is closed")
    this.cfg = { ...this.cfg, approval: mode }
  }

  async respondPermission(requestId: string, optionId: string | null): Promise<void> {
    const d = this.pendingPerms.get(requestId)
    if (!d) return
    this.pendingPerms.delete(requestId)
    d.resolve(optionId)
  }

  async close(): Promise<void> {
    if (this.closed) return
    const turnId = this.running ? this.currentTurnId : undefined
    await this.interrupt()
    this.queue = []
    this.steered = []
    for (const [t, resolve] of this.timers) {
      clearTimeout(t)
      resolve()
    }
    this.timers.clear()
    if (turnId) this.emit({ type: "turn.interrupted", data: { turnId } })
    this.emit({ type: "agent.exited", data: { code: 0, reason: "closed" } })
    this.closed = true
  }

  private sleep(ms: number): Promise<void> {
    const t = ms * this.speed
    if (t <= 0 || this.closed || this.aborted) return Promise.resolve()
    return new Promise((r) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer)
        r()
      }, t)
      this.timers.set(timer, r)
    })
  }

  private pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.rand() * arr.length)] as T
  }

  private addUsage(input: number, output: number) {
    this.usage.input += input
    this.usage.cachedInput += Math.floor(input * 0.6)
    this.usage.output += output
    this.usage.costUsd += (input * 3 + output * 15) / 1_000_000
    this.ctxNow = Math.min(190_000, this.ctxNow + input * 3)
    this.emitUsage()
  }

  private emitUsage() {
    const o = this.cfg.options
    const context = o?.showcase || o?.context ? { contextTokens: this.ctxNow, contextLimit: 200_000 } : {}
    this.emit({ type: "usage.updated", data: { ...this.usage, ...context, mode: "cumulative", source: "reported" } })
  }

  private async say(text: string, role: "assistant" | "thought" = "assistant") {
    const messageId = newId("msg")
    const words = text.split(/(?<= )/)
    for (const w of words) {
      if (this.aborted) return
      this.emit({ type: "message.delta", data: { messageId, role, text: w } })
      await this.sleep(15 + this.rand() * 25)
    }
    this.emit({ type: "message.completed", data: { messageId, role, text } })
  }

  private toolName(kind: "read" | "edit" | "execute" | "search"): string {
    if (this.persona === "codex") return { read: "read", edit: "apply_patch", execute: "shell", search: "rg" }[kind]
    return { read: "Read", edit: "Edit", execute: "Bash", search: "Grep" }[kind]
  }

  private title(kind: "read" | "edit" | "execute" | "search", arg: string): string {
    if (this.persona === "codex") {
      return { read: `Read ${arg}`, edit: `Edited ${arg}`, execute: `Ran ${arg}`, search: `Searched ${arg}` }[kind]
    }
    return { read: `Read(${arg})`, edit: `Update(${arg})`, execute: `Bash(${arg})`, search: `Grep(${arg})` }[kind]
  }

  /** Ask baton for permission; resolves true when allowed. */
  private async ask(toolCallId: string, title: string, kind: "execute" | "edit"): Promise<boolean> {
    if (this.cfg.approval === "yolo" || this.cfg.approval === "auto") return true
    if (this.cfg.approval === "auto-edit" && kind === "edit") return true
    const requestId = newId("perm")
    const d = deferred<string | null>()
    this.pendingPerms.set(requestId, d)
    this.emit({ type: "agent.status", data: { status: "awaiting_approval" } })
    this.emit({
      type: "permission.requested",
      data: { requestId, toolCallId, title, kind, options: DEFAULT_PERMISSION_OPTIONS },
    })
    const optionId = await d.promise
    this.emit({ type: "agent.status", data: { status: "busy" } })
    return optionId === "allow_once" || optionId === "allow_always"
  }

  /** Put a question to the user (like Claude Code's AskUserQuestion) and wait for the answer. */
  private async askStep() {
    const toolCallId = newId("tc")
    const questions = [
      {
        question: "Which approach should I take for the theme tokens?",
        header: "Approach",
        options: [
          { label: "CSS variables", description: "One set of custom properties, themes swap the values" },
          { label: "Design tokens file", description: "A tokens.json compiled to CSS and TS at build time" },
          { label: "Keep it inline", description: "Leave the colors where they are; smallest change" },
        ],
        multiSelect: false,
      },
      {
        question: "Which screens should switch first?",
        header: "Screens",
        options: [
          { label: "Login", description: "The sign-in page and its button" },
          { label: "Settings", description: "Account and preferences" },
          { label: "Dashboard", description: "The main overview" },
        ],
        multiSelect: true,
      },
    ]
    this.emit({
      type: "tool.call",
      data: { toolCallId, kind: "other", name: "AskUserQuestion", title: "Ask the user", status: "pending", rawInput: { questions } },
    })
    const requestId = newId("question")
    const d = deferred<Record<string, string> | null | false>()
    this.pendingQuestions.set(requestId, d)
    this.emit({ type: "agent.status", data: { status: "awaiting_approval" } })
    this.emit({ type: "question.requested", data: { requestId, toolCallId, questions } })
    const answers = await d.promise
    this.pendingQuestions.delete(requestId)
    if (answers === false) this.emit({ type: "question.answered", data: { requestId, answers: {}, by: "cancelled" } })
    if (!this.closed) this.emit({ type: "agent.status", data: { status: "busy" } })
    if (!answers) {
      this.emit({ type: "tool.update", data: { toolCallId, status: "failed", summary: answers === null ? "Declined" : "Cancelled" } })
      if (answers === null) await this.say("Understood — I'll go with my best judgment.")
      return
    }
    const summary = Object.values(answers).join(" · ")
    this.emit({ type: "tool.update", data: { toolCallId, status: "completed", summary, rawOutput: { answers } } })
    await this.say(`Thanks — going with: ${summary}.`)
  }

  private async runTurn(input: PromptInput) {
    this.running = true
    this.aborted = false
    const turnId = `t${++this.turn}`
    this.currentTurnId = turnId
    this.emit({ type: "agent.status", data: { status: "busy" } })
    this.emit({ type: "turn.started", data: { turnId, prompt: input.text } })
    this.addUsage(1200 + Math.floor(this.rand() * 4000), 0)
    try {
      if (/\bpong\b/i.test(input.text)) {
        await this.say("PONG")
      } else if (this.cfg.options?.delegate && !input.text.startsWith("[baton]") && this.cfg.mcpServers?.length) {
        await this.delegate(input)
      } else if (this.cfg.name === "orchestrator" || this.cfg.options?.coordinatorOnly) {
        // a mock lead only coordinates (the demo director does the dispatching)
        const bus = /^\[baton\] (?:Result|Message) from ([^:\n]+):\n([^\n]*)/.exec(input.text)
        await this.say(bus ? `${bus[1]} reports: ${bus[2]}` : "On it — splitting this up across the team.")
      } else {
        await this.workLoop(input)
      }
      if (this.cfg.options?.fail) throw new Error("mock failure")
      if (this.aborted) {
        this.emit({ type: "turn.interrupted", data: { turnId } })
      } else {
        this.emit({ type: "turn.completed", data: { turnId, stopReason: "end_turn" } })
      }
    } catch (e) {
      this.emit({ type: "error", data: { message: e instanceof Error ? e.message : String(e) } })
      this.emit({ type: "turn.completed", data: { turnId, stopReason: "error" } })
    } finally {
      this.running = false
      this.emit({ type: "agent.status", data: { status: "ready" } })
      const next = this.closed ? undefined : this.queue.shift()
      if (next) void this.runTurn(next)
    }
  }

  /** Call one of Baton's bus tools over its MCP endpoint (stateless streamable HTTP, JSON responses). */
  private async busTool(name: string, args: Record<string, unknown>): Promise<string> {
    const remote = this.cfg.mcpServers?.filter((s) => s.type !== "stdio") ?? []
    const server = remote.find((s) => s.name === "baton") ?? remote[0]
    if (!server) throw new Error("no baton MCP server")
    const toolCallId = newId("tc")
    this.emit({
      type: "tool.call",
      data: { toolCallId, name: `mcp__baton__${name}`, title: `baton.${name}`, kind: "other", status: "in_progress", rawInput: args },
    })
    const res = await fetch(server.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...server.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })
    const j = (await res.json()) as { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message: string } }
    const text = j.error?.message ?? j.result?.content?.map((c) => c.text ?? "").join("\n") ?? ""
    const failed = !!j.error || !!j.result?.isError
    this.emit({ type: "tool.update", data: { toolCallId, status: failed ? "failed" : "completed", summary: text.split("\n")[0]?.slice(0, 80) } })
    if (failed) throw new Error(`${name}: ${text}`)
    return text
  }

  /** Mock lead that really delegates: two workers through the bus, then a summary of their results. */
  private async delegate(input: PromptInput) {
    await this.say(`Plan: two workers on "${input.text.slice(0, 60)}", then I'll merge what they report.`)
    await this.busTool("spawn_agent", {
      adapter: "mock",
      count: 2,
      reason: "two independent halves of the task",
      label: "mock work",
      task: input.text,
      isolation: "shared",
    })
    const results = await this.busTool("wait_for_results", { timeout_s: 120 })
    const n = (results.match(/^from /gm) ?? []).length
    await this.say(
      `Done — ${n} worker${n === 1 ? "" : "s"} reported back.\n${results
        .split("\n")
        .filter((l) => l.startsWith("from "))
        .join("\n")}`,
    )
  }

  private async workLoop(input: PromptInput) {
    const scripted = Array.isArray(this.cfg.options?.steps) ? (this.cfg.options.steps as string[]) : undefined
    const steps = scripted?.length ?? 3 + Math.floor(this.rand() * 4)
    const showcase = !!this.cfg.options?.showcase
    // the step kinds are drawn up front so the todo list can name them
    const draw = () => {
      const r = this.rand()
      return r < 0.3 ? "read" : r < 0.65 ? "edit" : "exec"
    }
    const kinds: (string | undefined)[] = showcase ? Array.from({ length: steps }, (_, i) => scripted?.[i] ?? draw()) : []
    const used = new Set<string>()
    const todo = Array.from({ length: steps }, (_, i) => {
      if (!showcase) return `step ${i + 1}`
      // a different item each time while the kind's list lasts
      const all = TODOS[kinds[i] ?? "exec"] ?? []
      const item = this.pick(all.filter((x) => !used.has(x)).length ? all.filter((x) => !used.has(x)) : all)
      used.add(item)
      return item
    })
    await this.say(`Looking into: ${input.text.slice(0, 60)}`, "thought")
    if (/\bask me\b/i.test(input.text)) await this.askStep()
    this.emit({
      type: "plan.updated",
      data: {
        entries: todo.map((content, i) => ({ content, status: showcase && i === 0 ? ("in_progress" as const) : ("pending" as const) })),
      },
    })
    for (let i = 0; i < steps && !this.aborted; i++) {
      const steer = this.steered.shift()
      if (steer) {
        const bus = /^\[baton\] (?:Result|Message) from ([^:\n]+):\n([^\n]*)/.exec(steer.text)
        const who = bus?.[1] ?? steer.from
        const body = (bus?.[2] ?? steer.text).slice(0, 60)
        await this.say(`Noted${who ? `, ${who}` : ""}: ${body}`)
      }
      const kind = kinds[i] ?? scripted?.[i] ?? draw()
      if (kind === "ask") await this.askStep()
      else if (kind === "read") await this.readStep()
      else if (kind === "edit") await this.editStep()
      else await this.execStep()
      this.addUsage(800 + Math.floor(this.rand() * 3000), 120 + Math.floor(this.rand() * 600))
      this.emit({
        type: "plan.updated",
        data: {
          entries: todo.map((content, k) => ({
            content,
            status: k <= i ? ("completed" as const) : k === i + 1 ? ("in_progress" as const) : ("pending" as const),
          })),
        },
      })
      await this.sleep(300 + this.rand() * 900)
    }
    if (!this.aborted && typeof this.cfg.options?.reply === "string") await this.say(this.cfg.options.reply)
    else if (!this.aborted && showcase) await this.say(this.pick(CLOSINGS))
    else if (!this.aborted) await this.say(this.pick(["Done.", "All checks pass.", "Change landed; tests green.", "Finished — diff is ready for review."]))
  }

  private async readStep() {
    const file = this.pick(FILES)
    const toolCallId = newId("tc")
    this.emit({
      type: "tool.call",
      data: { toolCallId, kind: "read", name: this.toolName("read"), title: this.title("read", file), status: "in_progress", locations: [{ path: file }] },
    })
    await this.sleep(200 + this.rand() * 500)
    const n = 20 + Math.floor(this.rand() * 400)
    this.emit({ type: "tool.update", data: { toolCallId, status: "completed", summary: `Read ${n} lines` } })
  }

  private async editStep() {
    const file = this.pick(FILES)
    const [before, after] = this.pick(SNIPPETS)
    const toolCallId = newId("tc")
    const title = this.title("edit", file)
    this.emit({
      type: "tool.call",
      data: { toolCallId, kind: "edit", name: this.toolName("edit"), title, status: "pending", locations: [{ path: file }] },
    })
    const ok = await this.ask(toolCallId, title, "edit")
    if (!ok) {
      this.emit({ type: "tool.update", data: { toolCallId, status: "failed", summary: "Denied" } })
      return
    }
    await this.sleep(200 + this.rand() * 400)
    const base = 10 + Math.floor(this.rand() * 170)
    const oldText = ["// context", before, "// more context"].join("\n")
    const newText = ["// context", after, "// more context"].join("\n")
    const lines = diffLines(oldText, newText, 0).map((l) => ({
      ...l,
      oldLine: l.oldLine !== undefined ? l.oldLine + base : undefined,
      newLine: l.newLine !== undefined ? l.newLine + base : undefined,
    }))
    const { added, removed } = diffStat(lines)
    this.emit({
      type: "tool.update",
      data: {
        toolCallId,
        status: "completed",
        summary: `Updated ${Math.max(added, removed)} line${Math.max(added, removed) === 1 ? "" : "s"}`,
        content: [{ type: "diff", path: file, lines, added, removed }],
      },
    })
  }

  private async execStep() {
    const [cmd, out] = this.pick(COMMANDS)
    const toolCallId = newId("tc")
    const title = this.title("execute", cmd)
    this.emit({
      type: "tool.call",
      data: { toolCallId, kind: "execute", name: this.toolName("execute"), title, status: "pending", rawInput: { command: cmd } },
    })
    const ok = await this.ask(toolCallId, title, "execute")
    if (!ok) {
      this.emit({ type: "tool.update", data: { toolCallId, status: "failed", summary: "Denied" } })
      return
    }
    this.emit({ type: "tool.update", data: { toolCallId, status: "in_progress" } })
    await this.sleep(300 + this.rand() * 900)
    this.emit({
      type: "tool.update",
      data: {
        toolCallId,
        status: "completed",
        summary: out.split("\n")[0]?.trim(),
        content: [{ type: "terminal", command: cmd, output: out, exitCode: 0 }],
      },
    })
  }
}

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

export default mockAdapter
