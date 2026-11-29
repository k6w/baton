/**
 * The project's files for `@path` completion in the web view (GET /api/files?q=): read-only,
 * names only, from `git ls-files` (tracked + untracked, minus ignored), so nothing outside the
 * repository or ignored by it (secrets in .env, build output) is ever listed. Cached per
 * project for a few seconds: completion asks on every keystroke.
 */
import { git } from "./git.ts"
import { fuzzyMatch } from "./web/compose.ts"

export const FILES_LIMIT = 30
const MAX_LISTED = 20_000
const FRESH_MS = 10_000

const cache = new Map<string, { at: number; files: Promise<string[]> }>()

/** Relative, forward-slash paths inside the project; anything that could point outside is dropped. */
export function safeRelative(paths: string[]): string[] {
  return paths.map((p) => p.replace(/\\/g, "/")).filter((p) => p && !p.startsWith("/") && !/^[a-z]:/i.test(p) && !p.split("/").includes(".."))
}

async function listFiles(root: string): Promise<string[]> {
  const r = await git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { allowFail: true, timeoutMs: 15_000 })
  if (r.code !== 0) return []
  return safeRelative(r.stdout.split("\0").slice(0, MAX_LISTED))
}

function filesOf(root: string, now = Date.now()): Promise<string[]> {
  const hit = cache.get(root)
  if (hit && now - hit.at < FRESH_MS) return hit.files
  const files = listFiles(root).catch(() => [])
  cache.set(root, { at: now, files })
  return files
}

/** The best matches for `q` (fuzzy; empty query = the first files), with the matched positions. */
export function rankFiles(files: string[], q: string, limit = FILES_LIMIT): { path: string; hits: number[] }[] {
  const query = q.replace(/^@/, "").replace(/\\/g, "/").slice(0, 200)
  const out: { path: string; hits: number[]; score: number }[] = []
  for (const path of files) {
    const m = fuzzyMatch(query, path)
    if (m) out.push({ path, hits: m.positions, score: m.score })
  }
  out.sort((a, b) => b.score - a.score || a.path.length - b.path.length)
  return out.slice(0, Math.max(0, Math.min(limit, FILES_LIMIT))).map(({ path, hits }) => ({ path, hits }))
}

export async function projectFiles(root: string, q: string): Promise<{ files: { path: string; hits: number[] }[] }> {
  return { files: rankFiles(await filesOf(root), q) }
}
