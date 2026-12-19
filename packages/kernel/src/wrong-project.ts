/**
 * "Baton is running in the wrong project": a session rooted in the home folder, in a plain folder
 * whose only repo is below it, or in a folder holding several repos can't give workers worktrees
 * (or gives them the wrong ones). Detection is pure over a small file-system probe so it can be
 * tested without touching the disk; the screens show a banner and offer `/move <guess>`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { stateDir } from "./config.ts"
import { isSamePath } from "./project.ts"

export interface WrongProject {
  /** The folder Baton runs in. */
  root: string
  /** home: the home folder (or a drive root) · not-repo: not a git repo, but one sits below it · many-repos: several repos below it. */
  reason: "home" | "not-repo" | "many-repos"
  /** Where it most likely should run: the repo the user launched in, or the only repo below the root. */
  guess?: string
  /** Git repos directly below the root (at most MAX_LISTED). */
  repos: string[]
}

/** What detection needs from the file system (tests pass a fake). */
export interface ProjectProbe {
  isRepo(dir: string): boolean
  /** Sub-folder names of `dir` (empty when unreadable). */
  children(dir: string): string[]
}

/** Folders that never are the project the user meant. */
const SKIP = new Set(["node_modules", "AppData", "Library", "Applications"])
/** Children looked at (a home folder can be huge). */
const MAX_CHILDREN = 400
const MAX_LISTED = 8

export const fsProbe: ProjectProbe = {
  isRepo: (dir) => existsSync(join(dir, ".git")),
  children: (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
    } catch {
      return []
    }
  },
}

const norm = (p: string) => {
  const r = resolve(p)
  return process.platform === "win32" ? r.toLowerCase() : r
}
const samePath = (a: string, b: string) => isSamePath(a, b)

/** `dir` is strictly below `root`. */
function below(root: string, dir: string): boolean {
  const rel = relative(resolve(root), resolve(dir))
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel)
}

/**
 * Whether `root` looks like the wrong place for a Baton session, and where it should be instead.
 * A git repo root is always fine (nested repos and submodules included); a plain folder with no
 * repo anywhere near is fine too (nothing better to suggest).
 */
export function detectWrongProject(o: { root: string; cwd?: string; home?: string; probe?: ProjectProbe }): WrongProject | undefined {
  const probe = o.probe ?? fsProbe
  const root = resolve(o.root)
  const home = resolve(o.home ?? homedir())
  // the repo the user launched in, when that is below the root (nearest one walking up)
  let cwdRepo: string | undefined
  if (o.cwd && below(root, o.cwd)) {
    for (let d = resolve(o.cwd); below(root, d); d = dirname(d)) {
      if (probe.isRepo(d)) {
        cwdRepo = d
        break
      }
    }
  }
  const repos: string[] = []
  let count = 0
  for (const name of probe.children(root)) {
    if (name.startsWith(".") || SKIP.has(name)) continue
    if (++count > MAX_CHILDREN) break
    const dir = join(root, name)
    if (probe.isRepo(dir)) repos.push(dir)
  }
  repos.sort()
  const listed = repos.slice(0, MAX_LISTED)
  const isDriveRoot = dirname(root) === root
  if (samePath(root, home) || isDriveRoot) {
    const guess = cwdRepo ?? (repos.length === 1 ? repos[0] : undefined)
    return { root, reason: "home", ...(guess ? { guess } : {}), repos: listed }
  }
  if (probe.isRepo(root)) return undefined
  if (repos.length >= 2) return { root, reason: "many-repos", ...(cwdRepo ? { guess: cwdRepo } : {}), repos: listed }
  const guess = cwdRepo ?? repos[0]
  if (guess) return { root, reason: "not-repo", guess, repos: listed }
  return undefined
}

/** The banner's words (without the key hints): "Baton is running in ~/ — wrong project?" */
export function wrongProjectText(w: WrongProject): string {
  const why = {
    home: "your home folder",
    "not-repo": "a folder that is not a git repo",
    "many-repos": `a folder with ${w.repos.length}${w.repos.length >= MAX_LISTED ? "+" : ""} git repos`,
  }[w.reason]
  return `Baton is running in ${w.root} (${why}) — wrong project?`
}

// ── "ignore", remembered per root ──

const ignoreFile = () => join(stateDir(), "wrong-project-ignored.json")

function readIgnored(): string[] {
  try {
    const v = JSON.parse(readFileSync(ignoreFile(), "utf8"))
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []
  } catch {
    return []
  }
}

export function isWrongProjectIgnored(root: string): boolean {
  return readIgnored().includes(norm(root))
}

/** Don't ask about `root` again. */
export function ignoreWrongProject(root: string): void {
  const list = readIgnored()
  if (list.includes(norm(root))) return
  try {
    mkdirSync(stateDir(), { recursive: true })
    writeFileSync(ignoreFile(), JSON.stringify([...list, norm(root)].slice(-200)))
  } catch {}
}

/** detectWrongProject, minus the roots the user said to ignore. */
export function wrongProjectWarning(o: { root: string; cwd?: string; home?: string; probe?: ProjectProbe }): WrongProject | undefined {
  if (isWrongProjectIgnored(o.root)) return undefined
  return detectWrongProject(o)
}
