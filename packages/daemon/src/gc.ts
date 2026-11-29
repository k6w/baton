/**
 * Worktree hygiene: Baton's worktrees (branches `baton/<run>/<agent>`) and their base pins
 * (`refs/baton/bases/*`) left behind by runs that have ended. A worktree is removed only when its
 * content equals its recorded base — nothing uncommitted, nothing unmerged; anything else (or
 * anything that can't be checked) is kept and reported.
 */
import { existsSync, realpathSync, rmdirSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"
import { diffStat, git, repoPrefix, snapshotTree } from "./git.ts"

export interface GcItem {
  /** Worktree directory (absent for a lone base pin). */
  path?: string
  branch?: string
  /** refs/baton/bases/<branch>, when there is one. */
  pin?: string
  action: "remove" | "keep"
  reason: string
}

export interface GcOptions {
  /** Run ids still running: their worktrees are never touched. */
  activeRuns?: string[]
  /** Paths (`workspace.link` / `copy`) that are links or copies, not the agent's work. */
  exclude?: string[]
  /**
   * Only worktrees under this directory (the project's worktree root): another project in the same
   * repository has its own daemon and runs.
   */
  worktreeDir?: string
  /**
   * Worktrees live agents are using right now (paths and branches), whatever run created them: a
   * resumed run adopts the old run's worktrees under their old branches. Asked again right before
   * each removal, so an agent that started using one meanwhile keeps it.
   */
  inUse?: () => InUse | Promise<InUse>
  /** Only report. */
  dryRun?: boolean
  log?: (line: string) => void
}

export interface InUse {
  paths: string[]
  branches: string[]
}

const BATON_BRANCH = /^refs\/heads\/(baton\/([^/]+)\/.+)$/
const PIN_PREFIX = "refs/baton/bases/"

interface WorktreeEntry {
  path: string
  branch?: string
  locked: boolean
  prunable: boolean
}

/** Absolute path with symlinks resolved (macOS reports /var/… as /private/var/…), case-folded on Windows. */
const normalize = (p: string) => {
  let r = resolve(p)
  // a path that no longer exists: resolve its nearest existing ancestor and re-append the rest
  const rest: string[] = []
  for (let dir = r; ; ) {
    try {
      r = join(realpathSync.native(dir), ...rest.reverse())
      break
    } catch {
      const parent = dirname(dir)
      if (parent === dir) break
      rest.push(basename(dir))
      dir = parent
    }
  }
  return process.platform === "win32" ? r.toLowerCase() : r
}
const isUnder = (p: string, dir: string) => {
  const rel = relative(dir, p)
  return !!rel && !rel.startsWith("..") && !/^[a-z]:/i.test(rel)
}

async function listWorktrees(root: string): Promise<WorktreeEntry[]> {
  const r = await git(root, ["worktree", "list", "--porcelain"], { allowFail: true })
  const out: WorktreeEntry[] = []
  let cur: WorktreeEntry | undefined
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      cur = { path: line.slice(9).trim(), locked: false, prunable: false }
      out.push(cur)
    } else if (cur && line.startsWith("branch ")) cur.branch = line.slice(7).trim()
    else if (cur && line.startsWith("locked")) cur.locked = true
    else if (cur && line.startsWith("prunable")) cur.prunable = true
  }
  return out
}

/** Does the worktree hold anything its base doesn't (uncommitted, committed but unmerged)? */
async function hasChanges(dir: string, base: string, exclude: string[]): Promise<boolean> {
  const present = exclude.filter((e) => existsSync(join(dir, e)))
  const tree = await snapshotTree(dir, present, { seed: false })
  return (await diffStat(dir, base, tree)).length > 0
}

/** Work out (and unless `dryRun`, carry out) the cleanup. */
export async function gcWorktrees(projectRoot: string, opts: GcOptions = {}): Promise<GcItem[]> {
  const log = opts.log ?? (() => {})
  const active = new Set((opts.activeRuns ?? []).map((r) => r.slice(-6)))
  if ((await git(projectRoot, ["rev-parse", "--show-toplevel"], { allowFail: true })).code !== 0) return []
  const under = opts.worktreeDir ? normalize(opts.worktreeDir) : undefined
  const { prefix } = await repoPrefix(projectRoot)
  const pins = new Map<string, string>()
  const refs = await git(projectRoot, ["for-each-ref", "--format=%(refname) %(objectname)", PIN_PREFIX], { allowFail: true })
  for (const line of refs.stdout.split("\n").filter(Boolean)) {
    const [ref = "", sha = ""] = line.split(" ")
    pins.set(ref.slice(PIN_PREFIX.length), sha)
  }
  const busy = async () => {
    const u = (await opts.inUse?.()) ?? { paths: [], branches: [] }
    const branches = new Set(u.branches.map((b) => b.replace(/^refs\/heads\//, "")))
    const paths = u.paths.map(normalize)
    return (path: string | undefined, branch: string | undefined) =>
      (!!branch && branches.has(branch)) || (!!path && paths.some((p) => p === normalize(path) || isUnder(p, normalize(path))))
  }
  let isBusy = await busy()
  const items: GcItem[] = []
  const seenBranches = new Set<string>()
  for (const wt of await listWorktrees(projectRoot)) {
    const m = wt.branch ? BATON_BRANCH.exec(wt.branch) : null
    if (!m) continue
    const branch = m[1] as string
    const run = m[2] as string
    // another project's worktree (same repository, its own daemon): not ours to judge, pin included
    seenBranches.add(branch)
    if (under && !isUnder(normalize(wt.path), under)) continue
    const pin = pins.has(branch) ? `${PIN_PREFIX}${branch}` : undefined
    const item = (action: GcItem["action"], reason: string) => items.push({ path: wt.path, branch, ...(pin ? { pin } : {}), action, reason })
    if (active.has(run)) {
      item("keep", "its run is still going")
      continue
    }
    if (isBusy(wt.path, branch)) {
      item("keep", "a live agent is using it")
      continue
    }
    if (wt.locked) {
      item("keep", "locked")
      continue
    }
    if (wt.prunable || !existsSync(wt.path)) {
      item("keep", "directory is missing (`git worktree prune` forgets it; the branch is kept)")
      continue
    }
    const base = pins.get(branch)
    if (!base) {
      item("keep", "no recorded base, so unmerged work can't be ruled out")
      continue
    }
    try {
      const dir = prefix ? join(wt.path, prefix.replace(/\/+$/, "")) : wt.path
      if (await hasChanges(existsSync(dir) ? dir : wt.path, base, opts.exclude ?? [])) item("keep", "has uncommitted or unmerged changes")
      else item("remove", "run ended, nothing unmerged")
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      item("keep", `couldn't check for unmerged work: ${msg.trim().split("\n").filter(Boolean).at(-1) ?? msg}`)
    }
  }
  // pins whose branch is gone: nothing refers to them any more (safe whichever project made them)
  for (const branch of pins.keys()) {
    if (seenBranches.has(branch)) continue
    const run = branch.split("/")[1] ?? ""
    const exists = (await git(projectRoot, ["show-ref", "--verify", "-q", `refs/heads/${branch}`], { allowFail: true })).code === 0
    if (active.has(run) || isBusy(undefined, branch)) items.push({ branch, pin: `${PIN_PREFIX}${branch}`, action: "keep", reason: "its run is still going" })
    else if (exists) items.push({ branch, pin: `${PIN_PREFIX}${branch}`, action: "keep", reason: "branch without a worktree (left as is)" })
    else items.push({ branch, pin: `${PIN_PREFIX}${branch}`, action: "remove", reason: "branch is gone" })
  }
  for (const it of items) log(`${opts.dryRun ? "would " : ""}${it.action} ${it.path ?? it.pin}${it.branch ? ` (${it.branch})` : ""}: ${it.reason}`)
  if (opts.dryRun) return items
  const keep = (it: GcItem, reason: string) => {
    it.action = "keep"
    it.reason = reason
    log(`kept ${it.path ?? it.pin}: ${reason}`)
  }
  for (const it of items) {
    if (it.action !== "remove") continue
    // the plan is a moment old: look again right before removing anything
    isBusy = await busy()
    if (isBusy(it.path, it.branch)) {
      keep(it, "a live agent is using it")
      continue
    }
    if (it.path) {
      const base = it.branch ? pins.get(it.branch) : undefined
      try {
        const dir = prefix ? join(it.path, prefix.replace(/\/+$/, "")) : it.path
        if (!base || (await hasChanges(existsSync(dir) ? dir : it.path, base, opts.exclude ?? []))) {
          keep(it, "has uncommitted or unmerged changes")
          continue
        }
      } catch {
        keep(it, "couldn't check for unmerged work")
        continue
      }
      const r = await git(projectRoot, ["worktree", "remove", "--force", it.path], { allowFail: true })
      if (r.code !== 0) {
        it.action = "keep"
        it.reason = `git worktree remove failed: ${r.stderr.trim().split("\n").at(-1) ?? ""}`
        log(`kept ${it.path}: ${it.reason}`)
        continue
      }
      try {
        rmdirSync(dirname(resolve(it.path))) // only succeeds when no other worktrees remain
      } catch {}
      if (it.branch) await git(projectRoot, ["branch", "-D", it.branch], { allowFail: true })
    }
    if (it.pin) await git(projectRoot, ["update-ref", "-d", it.pin], { allowFail: true })
  }
  return items
}
