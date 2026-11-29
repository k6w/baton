/**
 * What the screen tools may touch: pages on this machine (localhost / 127.0.0.1 / ::1), files under
 * the worker's own worktree, and hosts the user listed in `[screen] allow_hosts`. Everything they
 * write lands under the worktree (default `.baton/screens/`).
 */
import { mkdirSync } from "node:fs"
import { dirname, isAbsolute, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"])

/** `p` is `root` or inside it (no `..` escape, same drive). */
export function inside(root: string, p: string): boolean {
  const rel = relative(resolve(root), resolve(p))
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function hostMatches(host: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase()
  if (!p) return false
  if (p.startsWith("*.")) return host.endsWith(p.slice(1)) || host === p.slice(2)
  return host === p
}

/** Why `url` may not be loaded (undefined = allowed). `internal`: about:/data:/blob: (page-made) count as fine. */
export function urlRefusal(url: string, root: string, allowHosts: readonly string[], opts: { internal?: boolean } = {}): string | undefined {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return `not a URL: ${url}`
  }
  if (opts.internal && ["about:", "data:", "blob:", "chrome-error:", "devtools:"].includes(u.protocol)) return undefined
  if (u.protocol === "about:" && u.href === "about:blank") return undefined
  if (u.protocol === "file:") {
    let p: string
    try {
      p = fileURLToPath(u)
    } catch {
      return `bad file URL: ${url}`
    }
    return inside(root, p) ? undefined : `file outside your worktree (${root}): ${p}`
  }
  if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "ws:" || u.protocol === "wss:") {
    const host = u.hostname.toLowerCase()
    if (LOCAL_HOSTS.has(host) || host.endsWith(".localhost")) return undefined
    if (allowHosts.some((h) => hostMatches(host, h))) return undefined
    return `${host} is not allowed: the screen tools load only localhost / 127.0.0.1 and files in your worktree (add hosts with [screen] allow_hosts in baton.toml)`
  }
  return `${u.protocol} URLs are not allowed`
}

/**
 * Where to write an output file: `path` (relative to the worktree, or absolute inside it), or
 * `.baton/screens/<prefix>-<time>.<ext>`. Throws when it would land outside the worktree.
 */
export function outputPath(root: string, path: string | undefined, prefix: string, ext: string): string {
  const p = path ? resolve(root, path) : resolve(root, ".baton", "screens", `${prefix}-${stamp()}.${ext}`)
  if (!inside(root, p)) throw new Error(`refused: ${p} is outside your worktree (${root}); screen outputs stay in it (default .baton/screens/)`)
  mkdirSync(dirname(p), { recursive: true })
  return p
}

let seq = 0
function stamp(): string {
  const d = new Date()
  const pad = (n: number, w = 2) => String(n).padStart(w, "0")
  seq = (seq + 1) % 1000
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(seq, 3)}`
}
