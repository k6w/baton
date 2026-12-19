/**
 * The SDK hands `mcpServers` to the CLI as JSON on its command line, where `ps` shows it. The
 * user's own servers carry tokens (stdio env, HTTP headers), so they go in a private file
 * instead (0600, in a 0700 directory), passed by path as a second `--mcp-config` — the CLI
 * merges both. Removed when the session closes, and on exit.
 */
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const dirs = new Map<string, string>()

export function privateMcpFile(owner: string, mcpServers: Record<string, unknown>): string {
  let dir = dirs.get(owner)
  if (!dir || !existsSync(dir)) {
    dir = mkdtempSync(join(tmpdir(), "baton-claude-mcp-"))
    chmodSync(dir, 0o700)
    dirs.set(owner, dir)
  }
  const file = join(dir, "mcp.json")
  writeFileSync(file, JSON.stringify({ mcpServers }), { mode: 0o600 })
  return file
}

export function removePrivateMcpFile(owner: string): void {
  const dir = dirs.get(owner)
  if (!dir) return
  dirs.delete(owner)
  rmSync(dir, { recursive: true, force: true })
}

process.once("exit", () => {
  for (const dir of dirs.values()) rmSync(dir, { recursive: true, force: true })
})
