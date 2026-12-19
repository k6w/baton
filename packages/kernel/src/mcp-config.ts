/**
 * `[mcp]`: the user's own MCP servers, handed to every agent session next to Baton's bus.
 *
 *   [mcp.servers.github]                     [mcp.servers.docs]
 *   command = "npx"                          url = "https://example.com/mcp"
 *   args = ["-y", "@modelcontextprotocol/…"] headers = { Authorization = "env:DOCS_TOKEN" }
 *   env = { GITHUB_TOKEN = "env:GH_TOKEN" }  agents = ["claude-*", "orchestrator"]
 *
 * Values in `env` and `headers` may be secret references (env:VAR, keychain:…, cmd:…) or contain
 * `${VAR}` / `${VAR:-default}`. An entry with neither `command` nor `url` only overrides a server
 * of that name imported from `.mcp.json` / `~/.claude.json` (e.g. `enabled = false`).
 */
import { z } from "zod"

export const McpServerConfig = z.object({
  /** stdio (command) · http (streamable HTTP, url) · sse (older HTTP+SSE, url). Default: from command / url. */
  type: z.enum(["stdio", "http", "sse"]).optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().optional(),
  /** Only these agents get it: names, adapter ids, role names, "orchestrator"; `*` globs (`claude-*`). Absent: everyone. */
  agents: z.array(z.string()).optional(),
})
export type McpServerConfig = z.infer<typeof McpServerConfig>

export const McpConfig = z
  .object({
    /** Also hand agents the servers from the project's .mcp.json (once trusted) and ~/.claude.json. */
    import: z.boolean().default(true),
    servers: z.record(z.string(), McpServerConfig).prefault({}),
  })
  .prefault({ import: true, servers: {} })
export type McpConfig = z.infer<typeof McpConfig>

/** Keys of a server entry that run something or send something somewhere: a project's entry needs `baton trust`. */
export const MCP_TRUST_KEYS = ["type", "command", "args", "env", "url", "headers"] as const
