/**
 * Disk hygiene. Baton never keeps a worktree folder it doesn't need, and never loses work doing so:
 *
 * - A worktree's work lives on its branch `baton/<run>/<agent>`. Before a folder is deleted,
 *   anything not on the branch yet (uncommitted edits, new files) is committed to it as one
 *   `baton wip: <agent>` commit (saveWork). Resuming the run checks the branch out again and turns
 *   that commit back into uncommitted changes (reviveWorktree), so the agent sees what it left.
 * - Branches whose work is merged (or that never had any) are deleted with their base pins
 *   (`refs/baton/bases/*`); branches with unmerged work stay until they are merged or deleted.
 * - Folders under the worktree root that git no longer knows (half-created, a repository that was
 *   deleted) go after `storage.stray_days`.
 * - Run artifacts (.baton/full, reports, screens, …) and old runs' event logs are trimmed by age
 *   and size (`[storage]`).
 *
 * Everything here is async (git and the filesystem via promises): the daemon runs it at start, at
 * shutdown and every `storage.sweep_every_min`, `baton clean` runs it by hand.
 */
import { existsSync, realpathSync } from "node:fs"
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import type { BatonConfig, EventStore } from "@batonsh/kernel"
import { projectPaths, stateDir } from "@batonsh/kernel"
import { newId } from "@batonsh/protocol"
import { findDepDirs, provisionDeps, removeTree } from "./deps.ts"
import { diffStat, git, headCommit, repoPrefix, runtimeExcludes, snapshotTree, treeOf } from "./git.ts"
import { pruneRewindRefs } from "./rewind.ts"
import type { Runtime } from "./runtime.ts"
import { holdStop } from "./stop-guard.ts"
import { listDaemons } from "./update-restart.ts"
import { worktreeRoot } from "./workspace.ts"

export interface GcItem {
  /** Worktree directory (absent for a lone branch or base pin). */
  path?: string
  branch?: string
  /** refs/baton/bases/<branch>, when there is one. */
  pin?: string
  /**
   * remove: the folder (and, unless it holds unmerged work, its branch and pin) goes;
   * save: unmerged work is committed to the branch, then the folder goes (branch and pin stay);
   * keep: left alone.
   */
  action: "remove" | "save" | "keep"
  reason: string
  /** Set after a save: the `baton wip:` commit (or, for a stray folder, the ref its files were saved under). */
  saved?: string
  /** A folder git doesn't list: `orphan` = this repository's worktree whose registration was pruned (saved first). */
  stray?: "orphan" | "gone" | "empty"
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
  /**
   * Worktrees of `activeRuns` that no live agent uses and nobody touched for this long are treated
   * like an ended run's (a continued run keeps its id; agents that didn't come back left theirs).
   * Default: never (an active run's worktrees are always kept).
   */
  activeGraceMs?: number
  /** Days an unregistered folder under `worktreeDir` is left alone (it may be one being created). */
  strayDays?: number
  /** Delete `baton/*` branches whose work is merged or that never had any (default true). */
  branches?: boolean
  /** Only report. */
  dryRun?: boolean
  log?: (line: string) => void
  /** Daemons that are running (tests); default: the registry under the state dir. */
  daemons?: () => { root: string; pid: number }[]
}

export interface InUse {
  paths: string[]
  branches: string[]
}

const BATON_BRANCH = /^refs\/heads\/(baton\/([^/]+)\/.+)$/
const PIN_PREFIX = "refs/baton/bases/"
/** Subject of the commit that saves a worktree's uncommitted work before its folder is deleted. */
export const WIP_SUBJECT = "baton wip: "
const DAY = 24 * 60 * 60 * 1000

interface WorktreeEntry {
  path: string
  branch?: string
  locked: boolean
  prunable: boolean
}

/** Absolute path with symlinks resolved (macOS reports /var/… as /private/var/…), case-folded on Windows. */
export const normalize = (p: string) => {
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
const lastLine = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.trim().split("\n").filter(Boolean).at(-1) ?? msg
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

/**
 * The linked/copied paths actually present in a worktree folder, nested dependency folders included
 * (provisionDeps puts one in every workspace package). A symlinked or junctioned `node_modules`
 * is a file to git, so a `node_modules/` ignore rule misses it: each one is excluded by its path.
 */
export async function presentExcludes(dir: string, exclude: string[]): Promise<string[]> {
  const out = new Set(exclude.filter((e) => existsSync(join(dir, e))))
  // nested ones: only dependency-folder names (a nested file named like a copied secret may be tracked work)
  const names = exclude.filter((e) => !/[\\/]/.test(e) && !e.startsWith(".env"))
  for (const rel of await findDepDirs(dir, dir, names)) {
    const st = await lstat(join(dir, rel)).catch(() => undefined)
    if (st && (st.isDirectory() || st.isSymbolicLink())) out.add(rel)
  }
  return [...out]
}

/** Does the worktree hold anything its base doesn't (uncommitted, committed but unmerged)? */
async function hasChanges(dir: string, base: string, exclude: string[]): Promise<boolean> {
  const present = await presentExcludes(dir, exclude)
  const tree = await snapshotTree(dir, present, { seed: false, keep: base })
  return (await diffStat(dir, base, tree)).length > 0
}

// ───────────────────────────── save / retire / revive ─────────────────────────────

/**
 * Commit everything in the worktree that its branch doesn't have yet (edits, new files; not the
 * linked/copied `exclude` paths, not git-ignored files) as one `baton wip:` commit on the branch.
 * `dir` is the agent's folder inside the worktree (the project's subdirectory in a monorepo).
 * Nothing to save → `saved` is undefined. Throws when it can't (no branch checked out, git fails):
 * then the folder must not be deleted.
 */
export async function saveWork(dir: string, o: { exclude?: string[]; name?: string } = {}): Promise<{ saved?: string; branch: string }> {
  const ref = (await git(dir, ["symbolic-ref", "-q", "HEAD"], { allowFail: true })).stdout.trim()
  if (!ref.startsWith("refs/heads/")) throw new Error("no branch checked out: its work has nowhere to go")
  const branch = ref.slice("refs/heads/".length)
  const head = await headCommit(dir)
  // saved already, and the folder is what's left of a deletion that didn't finish (a locked file):
  // that commit is the full copy, so only what was written since is added, never what is missing
  const present = await presentExcludes(dir, o.exclude ?? [])
  if (head && (await isWip(dir, head))) return { branch, saved: await saveLate(dir, ref, head, present, o.name ?? basename(dir)) }
  const tree = await snapshotTree(dir, present, { seed: false })
  if (head && (await treeOf(dir, head)) === tree) return { branch }
  const name = o.name ?? basename(dir)
  const message = `${WIP_SUBJECT}${name}\n\nUncommitted work saved by Baton before deleting the worktree folder; resuming the run restores it.`
  const commit = (await git(dir, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message])).stdout.trim()
  // compare-and-swap: never clobber a commit made meanwhile
  await git(dir, ["update-ref", "-m", "baton wip", ref, commit, ...(head ? [head] : [])])
  return { saved: commit, branch }
}

/**
 * After a half-finished deletion: commit the files that are new or changed against the saved `head`.
 * Missing ones are what the deletion took, so they stay as `head` has them. The new commit takes
 * `head`'s place rather than stacking on it: resume pops one wip commit, and a tip still wip would
 * have later deletions taken for half-finished ones.
 * shortcut: a folder that outlived every retry is resumed without that pop, so its tip stays wip and
 * deletions made there aren't recorded; popping it in adopt() would close that.
 */
async function saveLate(dir: string, ref: string, head: string, exclude: string[], name: string): Promise<string | undefined> {
  const changes = async () => {
    const tree = await snapshotTree(dir, exclude, { seed: false })
    const out = (await git(dir, ["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", head, tree])).stdout.split("\0")
    const list: { mode: string; sha: string; status: string; path: string }[] = []
    for (let i = 0; i + 1 < out.length; i += 2) {
      const [, mode = "", , sha = "", status = ""] = (out[i] as string).split(" ")
      list.push({ mode, sha, status, path: out[i + 1] as string })
    }
    return list
  }
  let found = await changes()
  // a deleted .gitignore would turn every ignored file into a "new" one
  const ignores = found.filter((c) => c.status === "D" && basename(c.path) === ".gitignore")
  if (ignores.length) {
    await git(dir, ["checkout", "-q", head, "--", ...ignores.map((c) => `:(top,literal)${c.path}`)])
    found = await changes()
  }
  const late = found.filter((c) => c.status !== "D")
  if (!late.length) return undefined
  const parent = (await git(dir, ["rev-parse", "-q", "--verify", `${head}^`], { allowFail: true })).stdout.trim()
  const index = join(tmpdir(), newId("baton-late"))
  const env = { GIT_INDEX_FILE: index }
  try {
    await git(dir, ["read-tree", head], { env })
    await git(dir, ["update-index", "--add", "--replace", "-z", "--index-info"], { env, input: late.map((c) => `${c.mode} ${c.sha}\t${c.path}\0`).join("") })
    const tree = (await git(dir, ["write-tree"], { env })).stdout.trim()
    const commit = (await git(dir, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", `${WIP_SUBJECT}${name}`])).stdout.trim()
    await git(dir, ["update-ref", "-m", "baton wip", ref, commit, head])
    return commit
  } finally {
    await rm(index, { force: true })
  }
}

/** An empty `baton wip:` commit on the branch (see saveWork: it is not saved a second time). */
async function markSaved(projectRoot: string, branch: string, name: string): Promise<void> {
  const ref = `refs/heads/${branch}`
  const head = (await git(projectRoot, ["rev-parse", "-q", "--verify", ref], { allowFail: true })).stdout.trim()
  if (!head) return
  const commit = await git(projectRoot, ["commit-tree", `${head}^{tree}`, "-p", head, "-m", `${WIP_SUBJECT}${name}`], { allowFail: true })
  if (commit.code === 0) await git(projectRoot, ["update-ref", "-m", "baton wip", ref, commit.stdout.trim(), head], { allowFail: true })
}

/** Runs (their last 6 characters, as in `baton/<run>/<agent>`) that still have a branch. */
async function branchRuns(projectRoot: string): Promise<string[]> {
  const heads = await git(projectRoot, ["for-each-ref", "--format=%(refname)", "refs/heads/baton/"], { allowFail: true })
  return [
    ...new Set(
      heads.stdout
        .split("\n")
        .map((r) => BATON_BRANCH.exec(r)?.[2])
        .filter((x): x is string => !!x),
    ),
  ]
}

/** Is `commit` (or the tip of branch `ref`) a `baton wip:` commit, i.e. saved work? */
export async function isWip(cwd: string, commit: string): Promise<boolean> {
  const r = await git(cwd, ["log", "-1", "--format=%s", commit, "--"], { allowFail: true })
  return r.code === 0 && r.stdout.trim().startsWith(WIP_SUBJECT)
}

/**
 * Delete a worktree folder, its `.git` file last: a deletion that stops half-way (a file a program
 * holds) leaves the worktree registered, so the next sweep knows what the rest is and finishes it.
 */
async function removeWorktreeDir(wtRoot: string): Promise<{ ok: boolean; failed: string[] }> {
  const failed: string[] = []
  for (const name of await readdir(wtRoot).catch(() => [] as string[])) {
    if (name === ".git") continue
    failed.push(...(await removeTree(join(wtRoot, name))).failed)
  }
  if (failed.length) return { ok: false, failed }
  return removeTree(wtRoot)
}

export interface RetireResult {
  removed: boolean
  saved?: string
  branch?: string
  /** Why it was not (fully) removed. */
  reason?: string
}

/**
 * Save the worktree's work to its branch (saveWork), then delete the folder (links never followed)
 * and let git forget it. The branch and its base pin stay. A folder whose work can't be saved is
 * kept; one a process still holds is reported (the next sweep tries again).
 */
export async function retireWorktree(projectRoot: string, wtRoot: string, o: { dir?: string; exclude?: string[]; name?: string } = {}): Promise<RetireResult> {
  if (!existsSync(wtRoot)) {
    await git(projectRoot, ["worktree", "prune"], { allowFail: true })
    return { removed: true }
  }
  // only the folder itself was held last time (a program's working directory): nothing in it to save
  if ((await readdir(wtRoot).catch(() => undefined))?.length === 0) {
    const r = await removeTree(wtRoot)
    await git(projectRoot, ["worktree", "prune"], { allowFail: true })
    return r.ok ? { removed: true } : { removed: false, reason: "its empty folder is in use by a running program" }
  }
  let saved: { saved?: string; branch: string }
  try {
    saved = await saveWork(o.dir && existsSync(o.dir) ? o.dir : wtRoot, o)
  } catch (e) {
    return { removed: false, reason: `couldn't save its work, so the folder was kept: ${lastLine(e)}` }
  }
  const r = await removeWorktreeDir(wtRoot)
  // half deleted with nothing to save: mark the branch as holding everything (an empty wip commit),
  // or the next try would record the missing files as the agent's work
  if (!r.ok && !saved.saved && !(await isWip(projectRoot, `refs/heads/${saved.branch}`))) await markSaved(projectRoot, saved.branch, o.name ?? basename(wtRoot))
  await git(projectRoot, ["worktree", "prune"], { allowFail: true })
  try {
    await rmdir(dirname(wtRoot)) // only succeeds when no other worktrees remain
  } catch {}
  if (!r.ok)
    return {
      removed: false,
      ...saved,
      reason: `work saved on ${saved.branch}, but ${r.failed.length} file(s) couldn't be deleted (in use by a running program?): ${r.failed.slice(0, 3).join(", ")}`,
    }
  return { removed: true, ...saved }
}

/**
 * Check a retired worktree out again at `path` (resume): the branch as it is, its `baton wip:`
 * commit turned back into uncommitted changes, dependency folders and copied files brought in as
 * for a new worktree. `path` is the agent's folder (the project's subdirectory in a monorepo).
 * False when there is nothing to restore (no such branch).
 */
export async function reviveWorktree(
  projectRoot: string,
  path: string,
  branch: string,
  cfg: Pick<BatonConfig["workspace"], "link" | "clone" | "copy">,
): Promise<boolean> {
  if (existsSync(path)) return true
  if ((await git(projectRoot, ["show-ref", "--verify", "-q", `refs/heads/${branch}`], { allowFail: true })).code !== 0) return false
  const { prefix } = await repoPrefix(projectRoot)
  const sub = prefix.replace(/\/+$/, "")
  // the recorded path is the agent's folder: the project's subdirectory of the worktree
  const wtRoot = sub ? resolve(path, ...sub.split("/").map(() => "..")) : path
  await mkdir(dirname(wtRoot), { recursive: true })
  await git(projectRoot, ["worktree", "prune"], { allowFail: true })
  const add = await git(projectRoot, ["worktree", "add", "-q", wtRoot, branch], { allowFail: true, timeoutMs: 600_000 })
  if (add.code !== 0) throw new Error(`couldn't check ${branch} out again: ${add.stderr.trim()}`)
  const subject = (await git(wtRoot, ["log", "-1", "--format=%s"], { allowFail: true })).stdout.trim()
  const hasParent = (await git(wtRoot, ["rev-parse", "-q", "--verify", "HEAD^"], { allowFail: true })).code === 0
  // the saved work becomes uncommitted again (HEAD and index move back; the files stay)
  if (subject.startsWith(WIP_SUBJECT) && hasParent) await git(wtRoot, ["reset", "-q", "HEAD^"])
  await mkdir(path, { recursive: true })
  await provisionDeps(projectRoot, path, cfg)
  for (const f of cfg.copy) {
    const src = join(projectRoot, f)
    if (existsSync(src) && !existsSync(join(path, f))) await copyFile(src, join(path, f)).catch(() => {})
  }
  return true
}

/** Is a branch's work in the project (merged), or did it never have any? */
export async function branchVerdict(projectRoot: string, branch: string, pinSha?: string): Promise<{ merged: boolean; reason: string }> {
  const tip = (await git(projectRoot, ["rev-parse", "-q", "--verify", `refs/heads/${branch}`], { allowFail: true })).stdout.trim()
  const head = await headCommit(projectRoot)
  if (!tip || !head) return { merged: false, reason: "can't compare it with the project" }
  const mb = (await git(projectRoot, ["merge-base", tip, head], { allowFail: true })).stdout.trim()
  if (!mb) return { merged: false, reason: "unrelated history" }
  const names = async (a: string, b: string) =>
    (await git(projectRoot, ["diff", "--name-only", "-z", "--no-renames", a, b], { allowFail: true })).stdout.split("\0").filter(Boolean)
  const changed = await names(mb, tip)
  if (!changed.length) return { merged: true, reason: "no work on it" }
  // its files as the project has them (the base pin: the project as of its last merge or sync)
  const differ = new Set(await names(pinSha ?? head, tip))
  const left = changed.filter((p) => differ.has(p))
  if (!left.length) return { merged: true, reason: "its work is merged" }
  return { merged: false, reason: `unmerged work in ${left.length} file${left.length === 1 ? "" : "s"} (resume the run to continue it)` }
}

// ───────────────────────────── worktrees and branches of one project ─────────────────────────────

/** Work out (and unless `dryRun`, carry out) the clean-up of one project's worktrees and branches. */
export async function gcWorktrees(projectRoot: string, opts: GcOptions = {}): Promise<GcItem[]> {
  const log = opts.log ?? (() => {})
  const active = new Set((opts.activeRuns ?? []).map((r) => r.slice(-6)))
  if ((await git(projectRoot, ["rev-parse", "--show-toplevel"], { allowFail: true })).code !== 0) return []
  // another process's daemon runs this project and we can't ask it which worktrees are in use
  if (!opts.inUse) {
    const me = normalize(projectRoot)
    const other = (opts.daemons ?? listDaemons)().find((d) => d.pid !== process.pid && normalize(d.root) === me)
    if (other) {
      log(`skipped: a daemon (pid ${other.pid}) is running this project`)
      return []
    }
  }
  const under = opts.worktreeDir ? normalize(opts.worktreeDir) : undefined
  const { prefix } = await repoPrefix(projectRoot)
  const sub = prefix.replace(/\/+$/, "")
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
  const withWorktree = new Set<string>()
  const registered = new Set<string>()
  const agentDir = (p: string) => {
    const d = sub ? join(p, sub) : p
    return existsSync(d) ? d : p
  }
  for (const wt of await listWorktrees(projectRoot)) {
    registered.add(normalize(wt.path))
    const m = wt.branch ? BATON_BRANCH.exec(wt.branch) : null
    if (!m) continue
    const branch = m[1] as string
    const run = m[2] as string
    withWorktree.add(branch)
    // another project's worktree (same repository, its own daemon): not ours to judge, pin included
    if (under && !isUnder(normalize(wt.path), under)) continue
    const pin = pins.has(branch) ? `${PIN_PREFIX}${branch}` : undefined
    const item = (action: GcItem["action"], reason: string) => items.push({ path: wt.path, branch, ...(pin ? { pin } : {}), action, reason })
    if (active.has(run)) {
      const mtime = (await lstat(wt.path).catch(() => undefined))?.mtimeMs ?? Date.now()
      if (opts.activeGraceMs === undefined || isBusy(wt.path, branch) || Date.now() - mtime < opts.activeGraceMs) {
        item("keep", "its run is still going")
        continue
      }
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
      item("save", "no recorded base: its work is saved on the branch, then the folder goes")
      continue
    }
    // saved before (a deletion that didn't finish): the branch holds the work, only the folder is left to go
    if (await isWip(projectRoot, `refs/heads/${branch}`)) {
      item("save", "its work is already saved on the branch; the rest of the folder goes")
      continue
    }
    try {
      if (await hasChanges(agentDir(wt.path), base, opts.exclude ?? [])) item("save", "unmerged work: saved on its branch, then the folder goes")
      else item("remove", "run ended, nothing unmerged")
    } catch (e) {
      item("keep", `couldn't check for unmerged work: ${lastLine(e)}`)
    }
  }
  // folders under the worktree root git doesn't list (half-created, registration pruned, a deleted repository)
  if (under && existsSync(under)) {
    const strayMs = (opts.strayDays ?? 7) * DAY
    const ours = await commonDir(projectRoot)
    for (const name of await readdir(under).catch(() => [] as string[])) {
      const p = join(under, name)
      if (registered.has(normalize(p))) continue
      const st = await lstat(p).catch(() => undefined)
      if (!st?.isDirectory() || isBusy(p, undefined)) continue
      const kind = await strayKind(p, ours)
      // not recognisably a worktree (`workspace.dir` may hold other things), or another repository's: never ours to delete
      if (kind === "other" || kind === "unknown") continue
      if (kind === "empty") {
        items.push({ path: p, action: "remove", reason: "empty folder", stray: "empty" })
        continue
      }
      // age = the newest file anywhere inside: an agent editing deep in it keeps it young
      const age = Date.now() - (await newestMtime(p))
      const what = kind === "orphan" ? "a worktree of this repository that git forgot" : "a worktree whose repository no longer exists"
      if (age < strayMs) items.push({ path: p, action: "keep", reason: `${what} (removed once untouched for ${opts.strayDays ?? 7} days)` })
      else
        items.push({
          path: p,
          action: "remove",
          stray: kind,
          reason: `${what}, untouched for ${Math.floor(age / DAY)} days${kind === "orphan" ? ": its files are saved under refs/baton/stray/ first" : ""}`,
        })
    }
  }
  // branches with no worktree: merged or empty ones go (with their pins)
  const branchItems: GcItem[] = []
  if (opts.branches !== false) {
    const heads = await git(projectRoot, ["for-each-ref", "--format=%(refname)", "refs/heads/baton/"], { allowFail: true })
    for (const ref of heads.stdout.split("\n").filter(Boolean)) {
      const m = BATON_BRANCH.exec(ref)
      if (!m) continue
      const branch = m[1] as string
      if (withWorktree.has(branch)) continue
      const pin = pins.has(branch) ? `${PIN_PREFIX}${branch}` : undefined
      const it = (action: GcItem["action"], reason: string) => branchItems.push({ branch, ...(pin ? { pin } : {}), action, reason })
      if (active.has(m[2] as string) || isBusy(undefined, branch)) {
        it("keep", "its run is still going")
        continue
      }
      const v = await branchVerdict(projectRoot, branch, pins.get(branch))
      it(v.merged ? "remove" : "keep", v.merged ? `branch: ${v.reason}` : `branch kept: ${v.reason}`)
    }
  }
  items.push(...branchItems)
  // pins whose branch is gone: nothing refers to them any more (safe whichever project made them)
  for (const branch of pins.keys()) {
    if (withWorktree.has(branch) || branchItems.some((b) => b.branch === branch)) continue
    const run = branch.split("/")[1] ?? ""
    const exists = (await git(projectRoot, ["show-ref", "--verify", "-q", `refs/heads/${branch}`], { allowFail: true })).code === 0
    if (active.has(run) || isBusy(undefined, branch)) items.push({ branch, pin: `${PIN_PREFIX}${branch}`, action: "keep", reason: "its run is still going" })
    else if (exists) items.push({ branch, pin: `${PIN_PREFIX}${branch}`, action: "keep", reason: "branch without a worktree (left as is)" })
    else items.push({ branch, pin: `${PIN_PREFIX}${branch}`, action: "remove", reason: "branch is gone" })
  }
  for (const it of items) log(`${opts.dryRun ? "would " : ""}${it.action} ${it.path ?? it.branch ?? it.pin}: ${it.reason}`)
  if (opts.dryRun) return items
  const keep = (it: GcItem, reason: string) => {
    it.action = "keep"
    it.reason = reason
    log(`kept ${it.path ?? it.branch ?? it.pin}: ${reason}`)
  }
  for (const it of items) {
    if (it.action === "keep") continue
    // the plan is a moment old: look again right before removing anything
    isBusy = await busy()
    if (isBusy(it.path, it.branch)) {
      keep(it, "a live agent is using it")
      continue
    }
    // a registered worktree
    if (it.path && it.branch && withWorktree.has(it.branch)) {
      const base = pins.get(it.branch)
      if (it.action === "remove") {
        try {
          if (!base || (await hasChanges(agentDir(it.path), base, opts.exclude ?? []))) {
            it.action = "save"
            it.reason = "unmerged work: saved on its branch, then the folder goes"
          }
        } catch {
          keep(it, "couldn't check for unmerged work")
          continue
        }
      }
      const r = await retireWorktree(projectRoot, it.path, { dir: agentDir(it.path), exclude: opts.exclude ?? [], name: basename(it.path) })
      if (r.saved) it.saved = r.saved
      if (!r.removed) {
        keep(it, r.reason ?? "couldn't remove it")
        continue
      }
      // a branch this call saved to goes only when what was saved is nothing but the base (merged work
      // the worktree still held uncommitted); one that was saved to earlier is judged like any branch
      const wip = await isWip(projectRoot, `refs/heads/${it.branch}`)
      const merged = r.saved
        ? it.action === "remove" && !!base && (await diffStat(projectRoot, base, r.saved).catch(() => undefined))?.length === 0
        : wip
          ? (await branchVerdict(projectRoot, it.branch, base)).merged
          : it.action === "remove"
      if (merged) {
        it.action = "remove"
        await git(projectRoot, ["branch", "-D", it.branch], { allowFail: true })
        if (it.pin) await git(projectRoot, ["update-ref", "-d", it.pin], { allowFail: true })
      } else it.action = "save"
      continue
    }
    // a stray folder: one of this repository's is saved first (its files as a commit under refs/baton/stray/)
    if (it.path) {
      if (it.stray === "orphan") {
        if ((await newestMtime(it.path)) > Date.now() - (opts.strayDays ?? 7) * DAY) {
          keep(it, "touched again meanwhile")
          continue
        }
        try {
          it.saved = await saveStray(projectRoot, it.path, opts.exclude ?? [])
        } catch (e) {
          keep(it, `couldn't save its files, so it was kept: ${lastLine(e)}`)
          continue
        }
      }
      const r = await removeTree(it.path)
      if (!r.ok) keep(it, `couldn't delete ${r.failed.length} file(s) (in use?): ${r.failed.slice(0, 3).join(", ")}`)
      continue
    }
    // a merged / empty branch (looked at again: it may have moved since)
    if (
      it.branch &&
      !withWorktree.has(it.branch) &&
      (await git(projectRoot, ["show-ref", "--verify", "-q", `refs/heads/${it.branch}`], { allowFail: true })).code === 0
    ) {
      const v = await branchVerdict(projectRoot, it.branch, pins.get(it.branch))
      if (!v.merged) {
        keep(it, `branch kept: ${v.reason}`)
        continue
      }
      await git(projectRoot, ["branch", "-D", it.branch], { allowFail: true })
    }
    if (it.pin) await git(projectRoot, ["update-ref", "-d", it.pin], { allowFail: true })
  }
  await git(projectRoot, ["worktree", "prune"], { allowFail: true })
  return items
}

/** The repository's common git dir (shared by all its worktrees), absolute. */
async function commonDir(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ["rev-parse", "--git-common-dir"], { allowFail: true })
  return r.code === 0 && r.stdout.trim() ? normalize(resolve(cwd, r.stdout.trim())) : undefined
}

/**
 * What a folder git doesn't list as one of this repository's worktrees is: empty; `other` (a live
 * worktree of another repository, or one whose registration that repository dropped: not ours);
 * `orphan` (this repository's, registration pruned); `gone` (its repository no longer exists);
 * `unknown` (no .git file: not a worktree at all).
 */
export async function strayKind(dir: string, ourCommon: string | undefined): Promise<"empty" | "other" | "orphan" | "gone" | "unknown"> {
  const kids = await readdir(dir).catch(() => ["?"])
  if (!kids.length) return "empty"
  const text = await readFile(join(dir, ".git"), "utf8").catch(() => undefined)
  const m = text && /^gitdir:\s*(.+)$/m.exec(text)
  if (!m) return "unknown"
  const gitdir = resolve(dir, (m[1] as string).trim())
  // registered somewhere (its admin dir exists): a live worktree, never a stray
  if (existsSync(gitdir)) return "other"
  // <repo>/.git/worktrees/<name> → <repo>/.git
  const common = dirname(dirname(gitdir))
  if (!existsSync(join(common, "HEAD"))) return "gone"
  return ourCommon && normalize(common) === ourCommon ? "orphan" : "other"
}

/** The newest modification time of anything inside `dir` (dependency folders skipped; a bounded walk). */
export async function newestMtime(dir: string, limit = 20_000): Promise<number> {
  let newest = 0
  let seen = 0
  const skip = new Set(["node_modules", ".venv", "vendor", ".git", "target"])
  const walk = async (p: string): Promise<void> => {
    if (++seen > limit) return
    const st = await lstat(p).catch(() => undefined)
    if (!st) return
    newest = Math.max(newest, st.mtimeMs)
    if (!st.isDirectory() || st.isSymbolicLink()) return
    const entries = await readdir(p).catch(() => [] as string[])
    for (let i = 0; i < entries.length; i += 64)
      await Promise.all(
        entries
          .slice(i, i + 64)
          .filter((e) => !skip.has(e))
          .map((e) => walk(join(p, e))),
      )
  }
  await walk(dir)
  // limit hit: assume it is in use (never call a big, busy tree old)
  return seen > limit ? Date.now() : newest
}

/**
 * Save every file of a worktree folder git no longer knows (its registration was pruned, so it has
 * no HEAD or branch) as one commit on top of the project's HEAD, under refs/baton/stray/<name>-<ms>.
 */
export async function saveStray(projectRoot: string, dir: string, exclude: string[]): Promise<string> {
  const common = await commonDir(projectRoot)
  if (!common) throw new Error("no repository")
  const tmp = await mkdtemp(join(tmpdir(), "baton-stray-"))
  try {
    const env = { GIT_DIR: common, GIT_WORK_TREE: dir, GIT_INDEX_FILE: join(tmp, "index") }
    const skip = (await presentExcludes(dir, exclude)).map((e) => `:(exclude)${e}`)
    await git(dir, ["add", "-A", "--", ".", ...skip, ":(exclude).git", ...(await runtimeExcludes(dir, env))], { env, timeoutMs: 600_000 })
    const tree = (await git(dir, ["write-tree"], { env })).stdout.trim()
    const head = await headCommit(projectRoot)
    const name = basename(dir).replace(/[^\w.-]+/g, "-")
    const commit = (
      await git(projectRoot, [
        "commit-tree",
        tree,
        ...(head ? ["-p", head] : []),
        "-m",
        `baton stray: ${name}\n\nFiles of ${dir}, saved before the folder was deleted.`,
      ])
    ).stdout.trim()
    const ref = `refs/baton/stray/${name}-${Date.now()}`
    await git(projectRoot, ["update-ref", ref, commit])
    return ref
  } finally {
    await removeTree(tmp)
  }
}

// ───────────────────────────── the state dir's worktrees/ folder ─────────────────────────────

export interface FolderItem {
  path: string
  action: "remove" | "keep"
  reason: string
}

/** The repository a worktree folder belongs to (from its .git file), if it still exists. */
async function worktreeRepo(dir: string): Promise<{ gitdir?: string; alive: boolean }> {
  const text = await readFile(join(dir, ".git"), "utf8").catch(() => undefined)
  const m = text && /^gitdir:\s*(.+)$/m.exec(text)
  if (!m) return { alive: false }
  const gitdir = resolve(dir, (m[1] as string).trim())
  // <repo>/.git/worktrees/<name> → <repo>/.git
  const common = dirname(dirname(gitdir))
  return { gitdir, alive: existsSync(common) && existsSync(join(common, "HEAD")) }
}

/**
 * Project folders under `<state>/worktrees/` whose repository is gone (deleted or moved project),
 * untouched for `strayDays`; empty project folders. Folders of projects that still exist are each
 * project's own business (gcWorktrees).
 */
export async function gcProjectFolders(opts: { root?: string; strayDays?: number; dryRun?: boolean; log?: (l: string) => void } = {}): Promise<FolderItem[]> {
  const root = opts.root ?? join(stateDir(), "worktrees")
  const strayMs = (opts.strayDays ?? 7) * DAY
  const items: FolderItem[] = []
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const p = join(root, name)
    const st = await lstat(p).catch(() => undefined)
    if (!st?.isDirectory()) continue
    const kids = await readdir(p).catch(() => [] as string[])
    if (!kids.length) {
      items.push({ path: p, action: "remove", reason: "empty" })
      continue
    }
    let alive = false
    for (const k of kids) {
      if ((await worktreeRepo(join(p, k))).alive) {
        alive = true
        break
      }
    }
    if (alive) continue
    // the newest file anywhere inside (a drive that's only unmounted for a while is not "deleted")
    const age = Date.now() - (await newestMtime(p))
    if (age >= strayMs) items.push({ path: p, action: "remove", reason: `its repository no longer exists; untouched for ${Math.floor(age / DAY)} days` })
    else items.push({ path: p, action: "keep", reason: "its repository no longer exists (removed after a few days)" })
  }
  for (const it of items) opts.log?.(`${opts.dryRun ? "would " : ""}${it.action} ${it.path}: ${it.reason}`)
  if (opts.dryRun) return items
  for (const it of items) {
    if (it.action !== "remove") continue
    const r = await removeTree(it.path)
    if (!r.ok) {
      it.action = "keep"
      it.reason = `couldn't delete ${r.failed.length} file(s) (in use?): ${r.failed.slice(0, 3).join(", ")}`
    }
  }
  return items
}

// ───────────────────────────── run artifacts and history ─────────────────────────────

/** Folders under .baton/ that grow with every run (one entry per run or per file). */
export const ARTIFACT_KINDS = ["full", "reports", "screens", "shots", "attachments", "exports", "transcripts"] as const

export interface ArtifactItem {
  kind: string
  path: string
  bytes: number
  mtimeMs: number
  action: "remove" | "keep"
  reason: string
}

/** Bytes a file or folder takes (logical size; links count as themselves, never followed). */
export async function sizeOf(path: string, limit = Number.POSITIVE_INFINITY): Promise<number> {
  let total = 0
  let seen = 0
  const walk = async (p: string): Promise<void> => {
    if (++seen > limit) return
    const st = await lstat(p).catch(() => undefined)
    if (!st) return
    if (!st.isDirectory() || st.isSymbolicLink()) {
      total += st.isSymbolicLink() ? 0 : st.size
      return
    }
    const entries = await readdir(p).catch(() => [] as string[])
    for (let i = 0; i < entries.length; i += 64) await Promise.all(entries.slice(i, i + 64).map((e) => walk(join(p, e))))
  }
  await walk(path)
  return total
}

/**
 * Run artifacts older than `days`, then the oldest beyond `maxMb` in total. Entries of the runs in
 * `keepRuns` (the current one) always stay.
 */
export async function trimArtifacts(
  projectRoot: string,
  o: { days: number; maxMb: number; keepRuns?: string[]; dryRun?: boolean; log?: (l: string) => void },
): Promise<ArtifactItem[]> {
  const dir = projectPaths(projectRoot).dir
  const keep = (o.keepRuns ?? []).map((r) => r.replace(/[^\w.-]/g, "_"))
  const items: ArtifactItem[] = []
  for (const kind of ARTIFACT_KINDS) {
    const kdir = join(dir, kind)
    for (const name of await readdir(kdir).catch(() => [] as string[])) {
      const p = join(kdir, name)
      const st = await lstat(p).catch(() => undefined)
      if (!st) continue
      items.push({ kind, path: p, bytes: await sizeOf(p), mtimeMs: st.mtimeMs, action: "keep", reason: "" })
    }
  }
  const now = Date.now()
  const pinned = (it: ArtifactItem) => keep.some((r) => basename(it.path).includes(r))
  for (const it of items) {
    if (pinned(it)) it.reason = "current run"
    else if (o.days > 0 && now - it.mtimeMs > o.days * DAY) {
      it.action = "remove"
      it.reason = `older than ${o.days} days`
    }
  }
  if (o.maxMb > 0) {
    let total = items.filter((i) => i.action === "keep").reduce((n, i) => n + i.bytes, 0)
    for (const it of [...items].sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= o.maxMb * 1024 * 1024) break
      if (it.action === "remove" || pinned(it)) continue
      it.action = "remove"
      it.reason = `over the ${o.maxMb} MB cap (oldest first)`
      total -= it.bytes
    }
  }
  for (const it of items) if (it.action === "remove") o.log?.(`${o.dryRun ? "would " : ""}remove ${it.path}: ${it.reason}`)
  if (o.dryRun) return items
  for (const it of items) {
    if (it.action !== "remove") continue
    const r = await removeTree(it.path)
    if (!r.ok) {
      it.action = "keep"
      it.reason = "couldn't delete it (in use?)"
    }
  }
  return items
}

/** Runs whose history is older than `days` (events in state.db). */
export function pruneRunHistory(store: EventStore, o: { days: number; keepRuns?: string[]; dryRun?: boolean; vacuum?: boolean }): string[] {
  if (o.days <= 0) return []
  return store.pruneRuns(Date.now() - o.days * DAY, o.keepRuns ?? [], { dryRun: o.dryRun, vacuum: o.vacuum })
}

// ───────────────────────────── disk use ─────────────────────────────

export interface DiskUse {
  /** Per kind: worktrees, state.db, full, reports, …, log. Bytes (logical: copy-on-write clones count in full). */
  kinds: Record<string, number>
  total: number
  /** Worktree folders of this project. */
  worktrees: { path: string; bytes: number }[]
}

/** What Baton keeps on disk for one project. */
export async function projectDiskUse(projectRoot: string, worktreeDir: string): Promise<DiskUse> {
  const p = projectPaths(projectRoot)
  const kinds: Record<string, number> = {}
  const worktrees: { path: string; bytes: number }[] = []
  for (const name of await readdir(worktreeDir).catch(() => [] as string[])) {
    const path = join(worktreeDir, name)
    worktrees.push({ path, bytes: await sizeOf(path) })
  }
  kinds.worktrees = worktrees.reduce((n, w) => n + w.bytes, 0)
  let db = 0
  for (const f of ["state.db", "state.db-wal", "state.db-shm"]) db += await sizeOf(join(p.dir, f))
  kinds["state.db"] = db
  for (const k of ARTIFACT_KINDS) kinds[k] = await sizeOf(join(p.dir, k))
  kinds.logs = await sizeOf(p.run)
  return { kinds, total: Object.values(kinds).reduce((a, b) => a + b, 0), worktrees }
}

/** Baton's state dir: per entry (worktrees per project, model cache, history, …). */
export async function stateDiskUse(): Promise<{ path: string; bytes: number }[]> {
  const root = stateDir()
  const out: { path: string; bytes: number }[] = []
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (name === "worktrees") {
      for (const proj of await readdir(join(root, name)).catch(() => [] as string[])) {
        const path = join(root, name, proj)
        out.push({ path, bytes: await sizeOf(path) })
      }
    } else out.push({ path: join(root, name), bytes: await sizeOf(join(root, name)) })
  }
  return out.sort((a, b) => b.bytes - a.bytes)
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ["KB", "MB", "GB", "TB"]
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

// ───────────────────────────── the whole sweep ─────────────────────────────

export interface SweepOptions {
  projectRoot: string
  workspace: BatonConfig["workspace"]
  storage: BatonConfig["storage"]
  worktreeDir: string
  activeRuns?: string[]
  activeGraceMs?: number
  inUse?: () => InUse | Promise<InUse>
  /** The project's event log (history trimming); absent → left alone. */
  store?: EventStore
  /** Runs whose history and artifacts always stay (the current one). */
  keepRuns?: string[]
  dryRun?: boolean
  /** Also the state dir's folders of projects that no longer exist. */
  global?: boolean
  vacuum?: boolean
  /** Remove the /rewind snapshots of every run but the kept ones (`baton clean`, `/clean`). */
  rewindAll?: boolean
  log?: (l: string) => void
}

export interface SweepReport {
  worktrees: GcItem[]
  folders: FolderItem[]
  artifacts: ArtifactItem[]
  runs: string[]
  /** Runs whose /rewind snapshots (refs/baton/rewind/<run>) were removed. */
  rewind?: string[]
}

/** Everything above for one project (and, with `global`, the state dir). Never throws. */
export async function sweep(o: SweepOptions): Promise<SweepReport> {
  const log = o.log ?? (() => {})
  const report: SweepReport = { worktrees: [], folders: [], artifacts: [], runs: [] }
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn()
    } catch (e) {
      log(`${name} skipped: ${lastLine(e)}`)
    }
  }
  if (o.workspace.cleanup !== "never")
    await step("worktrees", async () => {
      report.worktrees = await gcWorktrees(o.projectRoot, {
        activeRuns: o.activeRuns,
        activeGraceMs: o.activeGraceMs,
        inUse: o.inUse,
        worktreeDir: o.worktreeDir,
        exclude: [...o.workspace.link, ...o.workspace.copy],
        strayDays: o.storage.stray_days,
        dryRun: o.dryRun,
        log,
      })
    })
  if (o.global)
    await step("project folders", async () => {
      report.folders = await gcProjectFolders({ strayDays: o.storage.stray_days, dryRun: o.dryRun, log })
    })
  await step("artifacts", async () => {
    report.artifacts = await trimArtifacts(o.projectRoot, {
      days: o.storage.artifact_days,
      maxMb: o.storage.artifact_max_mb,
      // runs whose branches still hold unmerged work keep their results: resuming them reads those
      keepRuns: [...(o.keepRuns ?? []), ...(await branchRuns(o.projectRoot))],
      dryRun: o.dryRun,
      log,
    })
  })
  if (o.store) {
    const store = o.store
    await step("run history", async () => {
      // a run with a branch left (unmerged work) keeps its history: resuming it is how that work comes back
      const withBranch = new Set(await branchRuns(o.projectRoot))
      const keep = [
        ...(o.keepRuns ?? []),
        ...store
          .listRuns(100_000)
          .map((r) => r.runId)
          .filter((id) => withBranch.has(id.slice(-6))),
      ]
      report.runs = pruneRunHistory(store, { days: o.storage.run_days, keepRuns: keep, dryRun: o.dryRun, vacuum: o.vacuum })
    })
  }
  await step("rewind snapshots", async () => {
    // a pruned run's turn snapshots go with it (and those of runs the event log no longer has)
    const knownRuns = o.store?.listRuns(100_000).map((r) => r.runId)
    report.rewind = await pruneRewindRefs(o.projectRoot, {
      keepRuns: [...(o.keepRuns ?? []), ...(o.activeRuns ?? [])],
      dropRuns: report.runs,
      all: o.rewindAll,
      ...(knownRuns ? { knownRuns } : {}),
      dryRun: o.dryRun,
    })
  })
  return report
}

/** One line for the log / the user: what a sweep did. Empty when it did nothing. */
export function sweepSummary(r: SweepReport, dryRun = false): string {
  const removed = r.worktrees.filter((i) => i.path && i.action !== "keep").length
  const saved = r.worktrees.filter((i) => i.action === "save").length
  const branches = r.worktrees.filter((i) => !i.path && i.branch && i.action === "remove").length
  const folders = r.folders.filter((i) => i.action === "remove").length
  const art = r.artifacts.filter((i) => i.action === "remove")
  const parts = [
    removed && `${removed} worktree folder${removed === 1 ? "" : "s"}${saved ? ` (${saved} with unmerged work saved on their branch)` : ""}`,
    branches && `${branches} merged/empty branch${branches === 1 ? "" : "es"}`,
    folders && `${folders} leftover project folder${folders === 1 ? "" : "s"}`,
    art.length && `${art.length} old artifact${art.length === 1 ? "" : "s"} (${formatBytes(art.reduce((n, a) => n + a.bytes, 0))})`,
    r.runs.length && `the history of ${r.runs.length} old run${r.runs.length === 1 ? "" : "s"}`,
    r.rewind?.length && `the /rewind snapshots of ${r.rewind.length} run${r.rewind.length === 1 ? "" : "s"}`,
  ].filter(Boolean)
  return parts.length ? `${dryRun ? "would remove" : "removed"} ${parts.join(", ")}` : ""
}

// ───────────────────────────── the daemon's sweeper ─────────────────────────────

/** An active run's worktree nobody uses and nobody touched for this long is fair game. */
const ACTIVE_GRACE_MS = 30 * 60 * 1000
/** Shutdown waits at most this long for worktrees to be saved and deleted (the next start finishes the job). */
const SHUTDOWN_BUDGET_MS = 30_000

/**
 * Sweep the project after `delayMs` (startup settles first), then every `storage.sweep_every_min`.
 * Shutdown: `halt()` before the runtime closes (no sweep runs from then on, one in flight is
 * awaited), `retire()` after it (the agents are gone): saves and deletes the worktrees they left.
 */
export function attachSweeper(
  rt: Runtime,
  projectRoot: string,
  o: { delayMs: number },
): { halt(): Promise<void>; retire(): Promise<void>; run(): Promise<SweepReport | undefined> } {
  let stopped = false
  let running: Promise<SweepReport | undefined> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const log = (message: string, level: "debug" | "info" = "debug") => {
    if (!stopped) rt.emit({ type: "log", data: { level, message: `gc: ${message}` } })
  }
  const once = async (): Promise<SweepReport | undefined> => {
    if (stopped) return undefined
    const r = await sweep(runtimeSweep(rt, projectRoot, { log }))
    const line = sweepSummary(r)
    if (line) log(line, "info")
    return r
  }
  const schedule = (ms: number) => {
    if (stopped) return
    timer = setTimeout(() => {
      running = once()
        .catch(() => undefined)
        .finally(() => {
          running = undefined
          const every = rt.config.storage.sweep_every_min
          if (every > 0) schedule(every * 60_000)
        })
    }, ms)
    timer.unref?.()
  }
  schedule(o.delayMs)
  return {
    run: () => (running ??= once().finally(() => (running = undefined))),
    async halt() {
      stopped = true
      if (timer) clearTimeout(timer)
      if (!running) return
      // a sweep in flight may be committing someone's work: the hard stop waits for it
      const release = holdStop(rt, "finishing a clean-up sweep")
      await running.catch(() => undefined).finally(release)
    },
    async retire() {
      const ws = rt.collab.workspaces
      if (rt.config.workspace.cleanup === "never") return
      const left = [...ws.byAgent.values()].filter((w) => w.mode === "worktree" && existsSync(w.root ?? w.path))
      if (!left.length) return
      // saving worktrees is slow but legitimate: the hard stop waits for it (within this budget)
      const release = holdStop(rt, "saving worktrees")
      try {
        const work = Promise.all(left.map((w) => ws.remove(w.agentId).catch(() => undefined)))
        await Promise.race([work, new Promise((r) => setTimeout(r, SHUTDOWN_BUDGET_MS).unref?.())])
      } finally {
        release()
      }
    },
  }
}

/** Sweep options for the daemon's own project: its live agents' worktrees and its current run are kept. */
function runtimeSweep(rt: Runtime, projectRoot: string, o: { dryRun?: boolean; log?: (l: string) => void }): SweepOptions {
  const cfg = rt.config
  return {
    projectRoot,
    workspace: cfg.workspace,
    storage: cfg.storage,
    worktreeDir: worktreeRoot(projectRoot, cfg.workspace),
    activeRuns: [rt.runId],
    activeGraceMs: ACTIVE_GRACE_MS,
    inUse: () => rt.collab.workspaces.inUse(),
    store: rt.store,
    keepRuns: [rt.runId],
    global: true,
    dryRun: o.dryRun,
    log: o.log,
  }
}

/** `/clean` in the daemon: sweep now (or only say what would go) and report it with the disk use. */
export async function cleanNow(rt: Runtime, o: { dryRun?: boolean } = {}): Promise<{ summary: string; lines: string[] }> {
  const lines: string[] = []
  const worktreeDir = worktreeRoot(rt.projectRoot, rt.config.workspace)
  const before = await projectDiskUse(rt.projectRoot, worktreeDir)
  const r = await sweep({ ...runtimeSweep(rt, rt.projectRoot, { dryRun: o.dryRun, log: (l) => lines.push(l) }), rewindAll: true })
  const after = o.dryRun ? before : await projectDiskUse(rt.projectRoot, worktreeDir)
  const what = sweepSummary(r, o.dryRun) || "nothing to clean"
  const freed = before.total - after.total
  const summary = `${what} · Baton uses ${formatBytes(after.total)} for this project${freed > 0 ? ` (freed ${formatBytes(freed)})` : ""}`
  return { summary, lines }
}
