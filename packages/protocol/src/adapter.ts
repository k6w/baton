/**
 * Adapter contract. An adapter knows how to detect, launch and drive one kind of agent
 * (Claude Code, Codex, an ACP agent, …) and translates its native protocol into BEP events.
 */
import type { AgentEvent, Delivery, PermissionOptionKind } from "./events.ts"
import type { PromptImage } from "./images.ts"

export type AdapterFamily = "claude" | "codex" | "opencode" | "acp" | "stream-json" | "pty" | "mock" | (string & {})

export interface DetectResult {
  installed: boolean
  version?: string
  path?: string
  /** "ok" = credentials found, "missing" = definitely not logged in, "unknown" = can't tell. */
  auth: "ok" | "missing" | "unknown"
  authHint?: string // e.g. "run `codex login`"
  /** The agent's own interactive sign-in command (`baton login <agent>` runs it). */
  login?: string[]
  /** How the agent is signed in, when it says (e.g. "Claude subscription", "API key"). */
  authMethod?: string
  protocols: string[] // e.g. ["app-server", "exec-json", "acp"]
  notes?: string[]
}

/** Reasoning effort levels a model can run at (where the agent reports them). */
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max"
export const EFFORT_LEVELS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh", "max"]

/**
 * Check a requested effort against what an agent supports. `level` is the normalised level to use;
 * `problem` says why there is none (the agent has no effort setting, or not that level).
 */
export function resolveEffort(value: string | undefined, supported: readonly string[] | undefined): { level?: EffortLevel; problem?: string } {
  const want = value?.trim().toLowerCase()
  if (!want) return {}
  if (!supported?.length) return { problem: "has no effort setting" }
  const hit = supported.find((l) => l === want)
  if (!hit) return { problem: `doesn't support effort "${want}" (it has ${supported.join(", ")})` }
  return { level: hit as EffortLevel }
}

/** One model an agent offers, with what the agent says about it. */
export interface ModelDetail {
  id: string
  displayName?: string
  description?: string
  /** Effort levels this model supports; absent when unknown or the model has none. */
  efforts?: EffortLevel[]
}

export interface AdapterCapabilities {
  /** Can inject a message into a running turn without cancelling it. */
  steer: boolean
  interrupt: boolean
  resume: boolean
  fork: boolean
  /** Emits diffs for file edits. */
  diff: boolean
  usage: boolean
  cost: boolean
  /** Surfaces permission requests to baton (instead of deciding internally). */
  permissions: boolean
  /** Accepts extra MCP servers (needed for the bus). */
  mcp: boolean
  /** Transports those servers may use (absent: HTTP only). Servers on others are reported, not passed. */
  mcpTransports?: McpTransport[]
  models: string[]
  /**
   * Reasoning effort levels the agent can run at (absent: it has no such setting). Per-model levels,
   * where the agent reports them, are in `modelDetails`.
   */
  efforts?: EffortLevel[]
  /** Takes prompt images as images (`PromptInput.images`); others get their paths in the text. */
  images?: boolean
}

export type McpTransport = "stdio" | "http" | "sse"

/** A remote MCP server: streamable HTTP (`type` absent or "http") or the older HTTP+SSE transport. */
export interface McpHttpServerSpec {
  name: string
  type?: "http" | "sse"
  url: string
  headers?: Record<string, string>
}

/** A local MCP server the agent starts itself and talks to over stdin/stdout. */
export interface McpStdioServerSpec {
  name: string
  type: "stdio"
  command: string
  args?: string[]
  env?: Record<string, string>
}

export type McpServerSpec = McpHttpServerSpec | McpStdioServerSpec

export function mcpTransport(s: McpServerSpec): McpTransport {
  return s.type ?? "http"
}

export interface ProviderSpec {
  id: string
  kind: "anthropic" | "openai" | "openai-compatible" | "bedrock" | "vertex" | "azure" | "ollama" | "lmstudio" | (string & {})
  baseUrl?: string
  apiKey?: string // already resolved secret
  headers?: Record<string, string>
}

export type ApprovalMode = "ask" | "auto-edit" | "auto" | "yolo"

export interface SessionConfig {
  agentId: string
  name: string
  cwd: string
  model?: string
  /** Reasoning effort to start with (only for adapters whose capabilities list `efforts`). */
  effort?: EffortLevel
  provider?: ProviderSpec
  /** Extra system prompt appended to the agent's own (role, baton instructions). */
  systemPrompt?: string
  mcpServers: McpServerSpec[]
  /** How eagerly the agent itself may act; baton's policy engine still sees requests. */
  approval: ApprovalMode
  env?: Record<string, string>
  /** Path to the binary, if overridden by config. */
  command?: string
  args?: string[]
  /** Native session id to resume. */
  resumeId?: string
  /** Adapter-specific options from config (`[agents.<name>.options]`). */
  options?: Record<string, unknown>
  /** Start in plan mode (read-only until the user approves its plan); only for sessions with `setPlanMode`. */
  plan?: boolean
}

export interface AdapterContext {
  emit(event: AgentEvent): void
  log(level: "debug" | "info" | "warn" | "error", message: string): void
  signal: AbortSignal
}

export interface PromptInput {
  text: string
  /** Who sent it — rendered as a user message in the agent's thread. */
  from?: string
  /** Attached images (only given to adapters whose capabilities say `images: true`). */
  images?: PromptImage[]
}

/**
 * `/btw`: a question asked of an agent's context that the agent itself never sees. The adapter
 * answers it from a throwaway fork of the session as it stands now (its last completed point),
 * with no tools that change anything, while the session keeps running untouched: nothing is
 * sent to it, nothing is added to its history, and the fork is discarded afterwards.
 */
export interface SideQuestionInput {
  /** The question, with any earlier side-thread Q&A already folded in by Baton. */
  text: string
  /** Extra instructions for the side answer (read-only, short, from what you know). */
  systemPrompt?: string
  signal: AbortSignal
  /** Streamed answer text (appended in order). */
  onDelta(text: string): void
}

export interface SideQuestionResult {
  text: string
  costUsd?: number
}

/** What a new session needs to start as a fork of a live one (`/fork`): resume id plus adapter options. */
export interface ForkSpec {
  resumeId: string
  /** Merged into the new session's options (e.g. Claude: `forkSession`, `resumeSessionAt`). */
  options: Record<string, unknown>
}

export interface AgentSession {
  /**
   * `/fork`: how to start a new session that is a fork of this one as it stands at its last safe
   * point (Claude: after the newest completed step, never mid tool call). Without it, Baton starts a
   * fork from `resumeId()` with the adapter family's usual fork option. Undefined: nothing to fork yet.
   */
  forkSpec?(): ForkSpec | undefined
  /** `/btw`: answer from a discarded fork of this session (see SideQuestionInput). */
  sideQuestion?(q: SideQuestionInput): Promise<SideQuestionResult>
  /** Start a new turn (or queue it if one is running and the agent can't steer). */
  prompt(input: PromptInput): Promise<void>
  /** Inject into the running turn. Only called when capabilities.steer is true. */
  steer?(input: PromptInput): Promise<void>
  interrupt(): Promise<void>
  respondPermission(requestId: string, optionId: string | null): Promise<void>
  /** Answer a `question.requested` (question text → answer); `null` = declined / cancelled. */
  answerQuestion?(requestId: string, answers: Record<string, string> | null): Promise<void>
  setModel?(model: string): Promise<void>
  /**
   * Change the reasoning effort mid-session. Resolves "now" when the very next request uses it, or
   * "next-turn" when it applies from the agent's next turn. Adapters without it only take the
   * effort at start (`SessionConfig.effort`): a change applies from the agent's next session.
   * `null` goes back to the agent's default (used when a new model doesn't support the old level).
   */
  setEffort?(effort: EffortLevel | null): Promise<"now" | "next-turn">
  /**
   * Change how freely the agent acts, mid-session (autonomy switches). Takes effect for the
   * agent's next action/turn. Adapters without it keep their start-up mode; Baton's policy
   * still decides every permission request they surface.
   */
  setApproval?(mode: ApprovalMode): Promise<void>
  /**
   * Native plan mode (read and think only; asks to leave it with its plan). Off goes back to the
   * session's approval mode. Adapters without it are held read-only by Baton's policy instead.
   */
  setPlanMode?(on: boolean): Promise<void>
  /**
   * `/compact`: summarise the conversation so far to free context (optional extra instructions for
   * the summary). Only called while the agent is idle. Adapters without it: "not supported".
   */
  compact?(instructions?: string): Promise<void>
  /**
   * `/clear`: drop the conversation and continue with a fresh context in the same session (same
   * agent, worktree, system prompt and Baton task). Only called while the agent is idle.
   */
  clear?(): Promise<void>
  /** Native id usable with SessionConfig.resumeId. */
  resumeId(): string | undefined
  /** OS pids of the processes this session started (their descendants count too): the memory view. */
  pids?(): number[]
  close(): Promise<void>
}

export interface AgentAdapter {
  id: string
  displayName: string
  family: AdapterFamily
  /** Default executable name(s) looked up on PATH. */
  binaries: string[]
  detect(opts?: { command?: string }): Promise<DetectResult>
  capabilities(detected?: DetectResult): AdapterCapabilities
  /** Models the agent can use, asked from the agent itself (e.g. `opencode models`). Falls back to capabilities().models. */
  listModels?(detected?: DetectResult): Promise<string[]>
  /** The same models with names and effort levels, where the agent reports them. */
  modelDetails?(detected?: DetectResult): Promise<ModelDetail[]>
  start(cfg: SessionConfig, ctx: AdapterContext): Promise<AgentSession>
}

export function defineAdapter<T extends AgentAdapter>(a: T): T {
  return a
}

export interface DeliverOptions {
  delivery: Delivery
}

export const DEFAULT_PERMISSION_OPTIONS: { optionId: string; name: string; kind: PermissionOptionKind }[] = [
  { optionId: "allow_once", name: "Allow", kind: "allow_once" },
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject_once", name: "Deny", kind: "reject_once" },
  { optionId: "reject_always", name: "Always deny", kind: "reject_always" },
]

export interface BatonPlugin {
  name?: string
  adapters?: AgentAdapter[]
}

/** Helper for plugin modules: `export default definePlugin({ name, adapters: [...] })`. */
export function definePlugin<T extends BatonPlugin>(p: T): T {
  return p
}
