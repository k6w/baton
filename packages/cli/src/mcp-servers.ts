/**
 * `baton mcp add|list|remove|enable|disable|auth`: the user's own MCP servers, handed to every
 * agent next to Baton's bus. Same handler as `/mcp` in the TUI. Bare `baton mcp` is something
 * else entirely (Baton itself as an MCP server on stdio) and is handled in main.ts.
 */
import { mcpCommand } from "@batonsh/daemon"
import { loadConfig } from "@batonsh/kernel"

export const MCP_SUBCOMMANDS = new Set(["add", "list", "ls", "check", "remove", "rm", "enable", "disable", "auth"])

/** `argv`: everything after `mcp`, as typed (flags like -y belong to the server's command). */
export async function cmdMcpServers(root: string, argv: string[], log: (s: string) => void = console.log): Promise<void> {
  // --root was for us, not for the server
  const args: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a === "--") {
      args.push(...argv.slice(i))
      break
    }
    if (a === "--root") i++
    else if (!a.startsWith("--root=")) args.push(a)
  }
  const { config } = loadConfig({ projectRoot: root })
  const noProbe = args.includes("--no-probe")
  log(
    await mcpCommand(
      root,
      config,
      args.filter((a) => a !== "--no-probe"),
      { probe: !noProbe },
    ),
  )
}
