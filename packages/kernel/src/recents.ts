/**
 * The projects Baton was used in, latest first (`recent-projects.json` in the state dir): what the desktop
 * shortcut reopens and the web view offers to switch to. The daemon adds its project each time it starts.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import { stateDir } from "./config.ts"
import { isSamePath } from "./project.ts"

export interface RecentProject {
  root: string
  /** When Baton last started or was opened there (ms). */
  openedAt: number
}

const MAX_RECENTS = 20
const recentsFile = () => join(stateDir(), "recent-projects.json")

function read(): RecentProject[] {
  try {
    const list = JSON.parse(readFileSync(recentsFile(), "utf8")) as RecentProject[]
    return Array.isArray(list) ? list.filter((p) => typeof p?.root === "string" && typeof p.openedAt === "number") : []
  } catch {
    return []
  }
}

/** Agents' worktrees aren't projects of yours, and a test run must not fill your list. */
function skipped(root: string): boolean {
  if (process.env.NODE_ENV === "test" && !process.env.BATON_STATE_DIR) return true
  const below = relative(join(stateDir(), "worktrees"), root)
  return !!below && !below.startsWith("..") && !isAbsolute(below)
}

/** Note that `root` is in use now. */
export function touchRecentProject(root: string, now = Date.now()): void {
  const at = resolve(root)
  if (skipped(at)) return
  try {
    mkdirSync(stateDir(), { recursive: true })
    const list = [{ root: at, openedAt: now }, ...read().filter((p) => !isSamePath(p.root, at))].slice(0, MAX_RECENTS)
    const tmp = `${recentsFile()}.${process.pid}`
    try {
      writeFileSync(tmp, JSON.stringify(list, null, 2))
      renameSync(tmp, recentsFile())
    } finally {
      rmSync(tmp, { force: true })
    }
  } catch {}
}

/** Recent projects whose folder is still there, latest first. */
export function recentProjects(): RecentProject[] {
  return read()
    .filter((p) => existsSync(p.root))
    .sort((a, b) => b.openedAt - a.openedAt)
}
