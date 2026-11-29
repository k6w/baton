/**
 * `baton doctor` checks that need no terminal or daemon: pure, so they are tested on their own.
 */
import { existsSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"

export type Check = { level: "ok" | "warn" | "bad"; text: string }

const GIB = 1024 ** 3

/** The nearest git repo at or above `dir` (a .git dir or file), or undefined. */
export function gitRootOf(dir: string): string | undefined {
  let d = resolve(dir)
  while (true) {
    if (existsSync(join(d, ".git"))) return d
    const parent = dirname(d)
    if (parent === d) return undefined
    d = parent
  }
}

/**
 * A `.baton/config.toml` in the home folder while working in a git repo below it: the repo still
 * wins (the nearest project does), but anything outside a repo becomes "the home project", and
 * the file is usually a leftover of running Baton in ~ once. User settings belong in the config dir.
 */
export function strayHomeBaton(o: { cwd: string; home: string; configDir: string }): Check | undefined {
  const home = resolve(o.home)
  const stray = join(home, ".baton", "config.toml")
  if (!existsSync(stray)) return undefined
  const repo = gitRootOf(o.cwd)
  if (!repo || resolve(repo) === home) return undefined
  const rel = relative(home, repo)
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined
  return {
    level: "warn",
    text: `${stray} makes your home folder a Baton project (you're in ${repo}, a repo below it). If it's a leftover, delete ${join(home, ".baton")}; settings for every project go in ${join(o.configDir, "config.toml")}`,
  }
}

/** Free RAM against `resources.min_free_gib` (new agents wait below it). */
export function memoryCheck(freeBytes: number, totalBytes: number, minFreeGib: number): Check {
  const free = (freeBytes / GIB).toFixed(1)
  const total = (totalBytes / GIB).toFixed(1)
  if (!(minFreeGib > 0)) return { level: "ok", text: `${free} of ${total} GB free (no minimum: resources.min_free_gib = 0)` }
  if (freeBytes < minFreeGib * GIB)
    return {
      level: "warn",
      text: `${free} of ${total} GB free, below resources.min_free_gib = ${minFreeGib}: new agents won't start until memory frees up. Close other apps, or lower it (resources.min_free_gib = 0 turns the check off)`,
    }
  if (freeBytes < minFreeGib * 2 * GIB)
    return { level: "warn", text: `${free} of ${total} GB free, close to resources.min_free_gib = ${minFreeGib}: room for only a few more agents` }
  return { level: "ok", text: `${free} of ${total} GB free (resources.min_free_gib = ${minFreeGib})` }
}
