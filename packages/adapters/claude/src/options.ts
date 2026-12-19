/**
 * SessionConfig → Claude Agent SDK options (binary, env, permission mode, MCP, provider).
 */
import type { McpServerConfig, Options, PermissionMode } from "@anthropic-ai/claude-agent-sdk"
import type { ApprovalMode, SessionConfig } from "@batonsh/protocol"
import { augmentedPath, which } from "@batonsh/protocol"
import { privateMcpFile } from "./private-mcp.ts"

/**
 * Variables Claude Code sets for its own child processes. If baton itself runs inside a
 * Claude Code session (e.g. a developer launching it from a Bash tool), inheriting these makes
 * the nested CLI believe it is a child of that session (session id, IPC socket, entrypoint),
 * so they are stripped from the spawned environment.
 */
const NESTED_SESSION_VARS = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SSE_PORT",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
]

/** Real Claude Code binary (never the shell alias). */
export function resolveBinary(command?: string): string | undefined {
  return which(command ?? "claude")
}

export function permissionModeFor(approval: ApprovalMode): PermissionMode {
  switch (approval) {
    case "ask":
      return "default"
    case "auto-edit":
      return "acceptEdits"
    case "auto":
      // Claude Code's classifier-backed mode; it still routes undecidable calls to canUseTool.
      return "auto"
    case "yolo":
      return "bypassPermissions"
  }
}

export function buildEnv(
  cfg: Pick<SessionConfig, "env" | "provider">,
  base: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base }
  for (const k of NESTED_SESSION_VARS) delete env[k]
  env.PATH = augmentedPath()
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "baton"
  // a worker must not attach to whatever IDE the user has open (diffs/diagnostics would go there);
  // an explicit value in the user's environment or the agent's env still wins
  if (env.CLAUDE_CODE_AUTO_CONNECT_IDE === undefined) env.CLAUDE_CODE_AUTO_CONNECT_IDE = "0"
  const p = cfg.provider
  if (p) {
    if (p.kind === "bedrock") {
      env.CLAUDE_CODE_USE_BEDROCK = "1"
      if (p.baseUrl) env.ANTHROPIC_BEDROCK_BASE_URL = p.baseUrl
      if (p.apiKey) env.AWS_BEARER_TOKEN_BEDROCK = p.apiKey
    } else if (p.kind === "vertex") {
      env.CLAUDE_CODE_USE_VERTEX = "1"
      if (p.baseUrl) env.ANTHROPIC_VERTEX_BASE_URL = p.baseUrl
    } else if (p.kind === "azure") {
      // Microsoft Foundry hosting of Claude models.
      env.CLAUDE_CODE_USE_FOUNDRY = "1"
      if (p.baseUrl) env.ANTHROPIC_FOUNDRY_BASE_URL = p.baseUrl
      if (p.apiKey) env.ANTHROPIC_FOUNDRY_API_KEY = p.apiKey
    } else if (p.kind === "anthropic" || p.baseUrl) {
      // anthropic, openai-compatible gateways speaking the Anthropic Messages API, ollama, lmstudio…
      if (p.baseUrl) env.ANTHROPIC_BASE_URL = p.baseUrl
      if (p.apiKey) {
        if (p.kind === "anthropic" && !p.baseUrl) env.ANTHROPIC_API_KEY = p.apiKey
        else env.ANTHROPIC_AUTH_TOKEN = p.apiKey
      }
    }
    if (p.headers && Object.keys(p.headers).length)
      env.ANTHROPIC_CUSTOM_HEADERS = Object.entries(p.headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n")
  }
  Object.assign(env, cfg.env ?? {})
  return env
}

/** Baton's bus plus the user's own servers, in the SDK's shape (stdio, streamable HTTP and SSE). */
export function buildMcpServers(cfg: Pick<SessionConfig, "mcpServers">): Record<string, McpServerConfig> | undefined {
  if (!cfg.mcpServers?.length) return undefined
  const out: Record<string, McpServerConfig> = {}
  for (const s of cfg.mcpServers)
    out[s.name] =
      s.type === "stdio"
        ? { type: "stdio", command: s.command, ...(s.args?.length ? { args: s.args } : {}), ...(s.env && Object.keys(s.env).length ? { env: s.env } : {}) }
        : { type: s.type ?? "http", url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
  return out
}

/** Options shared by the live session and the fixture recorder (no callbacks). */
export function baseOptions(cfg: SessionConfig, binary: string): Options {
  const mode = permissionModeFor(cfg.approval)
  const extra = (cfg.options ?? {}) as Partial<Options>
  const servers = cfg.mcpServers ?? []
  const bus = buildMcpServers({ mcpServers: servers.filter((s) => s.name === "baton") })
  const user = buildMcpServers({ mcpServers: servers.filter((s) => s.name !== "baton") })
  const extraArgs: Record<string, string | null> = {
    ...(user ? { "mcp-config": privateMcpFile(cfg.agentId, user) } : {}),
    ...Object.fromEntries(argsToExtra(cfg.args ?? [])),
  }
  return {
    cwd: cfg.cwd,
    pathToClaudeCodeExecutable: binary,
    env: buildEnv(cfg),
    ...(cfg.model ? { model: cfg.model } : {}),
    ...(cfg.effort ? { effort: cfg.effort } : {}),
    // Baton's plan mode is Claude Code's own: read-only until the plan (ExitPlanMode) is approved
    permissionMode: cfg.plan ? "plan" : mode,
    // lets Baton's run-wide autonomy switch this session into yolo later (setPermissionMode);
    // the session only bypasses permissions once that mode is actually set
    allowDangerouslySkipPermissions: true,
    systemPrompt: { type: "preset", preset: "claude_code", ...(cfg.systemPrompt ? { append: cfg.systemPrompt } : {}) },
    // Baton's bus rides in the SDK option; the user's servers (their tokens) in a private file, not on argv
    ...(bus ? { mcpServers: bus } : {}),
    ...(cfg.resumeId ? { resume: cfg.resumeId } : {}),
    ...(Object.keys(extraArgs).length ? { extraArgs } : {}),
    includePartialMessages: true,
    // the CLI's own default and SDK 0.3's when omitted: workers obey CLAUDE.md,
    // permission allowlists and hooks. Pinned so an SDK whose default is isolation can't drop them.
    settingSources: ["user", "project", "local"],
    // `[agents.<name>.options]` passthrough: e.g. { forkSession: true, maxTurns: 50, effort: "high" }
    ...extra,
  }
}

/** ["--foo", "bar", "--flag"] → [["foo","bar"],["flag",null]] for Options.extraArgs. */
const overrideWarned = new Set<string>()

/**
 * The profile's own `--mcp-config` arg replaces the private file with the user's MCP servers
 * (one extra arg per flag): the warning for it, once per process and arg list; undefined otherwise.
 */
export function mcpConfigOverrideWarning(cfg: Pick<SessionConfig, "args" | "mcpServers">): string | undefined {
  if (!cfg.mcpServers?.some((s) => s.name !== "baton")) return undefined
  if (!argsToExtra(cfg.args ?? []).some(([k]) => k === "mcp-config")) return undefined
  const key = (cfg.args ?? []).join("\0")
  if (overrideWarned.has(key)) return undefined
  overrideWarned.add(key)
  return "claude: this profile's own --mcp-config arg replaces the file Baton writes with your MCP servers ([mcp.servers], .mcp.json, ~/.claude.json): its agents run without them. Remove the arg, or add those servers to its file."
}

function argsToExtra(args: string[]): [string, string | null][] {
  const out: [string, string | null][] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (!a.startsWith("--")) continue
    const eq = a.indexOf("=")
    if (eq > 0) out.push([a.slice(2, eq), a.slice(eq + 1)])
    else if (args[i + 1] !== undefined && !(args[i + 1] as string).startsWith("--")) out.push([a.slice(2), args[++i] as string])
    else out.push([a.slice(2), null])
  }
  return out
}
