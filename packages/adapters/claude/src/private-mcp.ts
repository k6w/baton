/**
 * The SDK hands `mcpServers` to the CLI as JSON on its command line, where `ps` shows it. The
 * user's own servers carry tokens (stdio env, HTTP headers), so they go in a private file
 * instead (0600, in a 0700 directory), passed by path as a second `--mcp-config` — the CLI
 * merges both. Removed when the session closes or fails to start, and on exit; folders left by a
 * process that died without that are swept (sweepStaleMcpDirs) when a daemon starts.
 */
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PREFIX = "baton-claude-mcp-"
/** A folder whose name doesn't say which process made it counts as stale after this. */
const UNOWNED_STALE_MS = 24 * 3600_000

const dirs = new Map<string, string>()

export function privateMcpFile(owner: string, mcpServers: Record<string, unknown>): string {
  let dir = dirs.get(owner)
  if (!dir || !existsSync(dir)) {
    dir = mkdtempSync(join(tmpdir(), `${PREFIX}${process.pid}-`))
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: it exists, it just isn't ours to signal
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** Remove private MCP folders whose process is gone (or, without a pid in the name, that are a day old). Returns how many. */
export function sweepStaleMcpDirs(root = tmpdir(), now = Date.now()): number {
  let n = 0
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return 0
  }
  const mine = new Set(dirs.values())
  for (const name of names) {
    if (!name.startsWith(PREFIX)) continue
    const dir = join(root, name)
    if (mine.has(dir)) continue
    const pid = Number(/^(\d+)-/.exec(name.slice(PREFIX.length))?.[1])
    try {
      const stale = pid ? !alive(pid) : now - statSync(dir).mtimeMs > UNOWNED_STALE_MS
      if (!stale) continue
      rmSync(dir, { recursive: true, force: true })
      n++
    } catch {}
  }
  return n
}

process.once("exit", () => {
  for (const dir of dirs.values()) rmSync(dir, { recursive: true, force: true })
})
