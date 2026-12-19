/**
 * Low-level git plumbing for workspaces. Everything that reads the *working tree* goes
 * through a temporary index (GIT_INDEX_FILE), so the user's own staging area is never
 * touched; commits are created with commit-tree and a fixed identity, so this works even
 * when the user has no git identity configured.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { IS_WINDOWS, killProcessTree } from "@batonsh/protocol"

const IDENTITY = {
  GIT_AUTHOR_NAME: "baton",
  GIT_AUTHOR_EMAIL: "baton@localhost",
  GIT_COMMITTER_NAME: "baton",
  GIT_COMMITTER_EMAIL: "baton@localhost",
}

export interface GitResult {
  code: number
  stdout: string
  stderr: string
}

/** Longest a single read-only git call may take: one hung call (a lock, a stuck hook) must not block the merge queue forever. */
export const GIT_TIMEOUT_MS = 60_000
/**
 * Default for calls that write into a repository (working tree, index, refs). Killing one of those
 * midway can half-apply a patch or leave index.lock behind, so they get a much longer leash.
 */
export const GIT_WRITE_TIMEOUT_MS = 600_000

const WRITE_COMMANDS = new Set([
  "add",
  "apply",
  "branch",
  "checkout",
  "checkout-index",
  "clean",
  "commit",
  "gc",
  "merge",
  "mv",
  "prune",
  "push",
  "read-tree",
  "reset",
  "restore",
  "rm",
  "stash",
  "switch",
  "symbolic-ref",
  "tag",
  "update-index",
  "update-ref",
  "worktree",
])

/** Whether `git <args>` may modify a repository (its working tree, index or refs). */
export function isGitWrite(args: string[]): boolean {
  let cmd: string | undefined
  for (let i = 0; i < args.length && cmd === undefined; i++) {
    const a = args[i] as string
    if (a === "-c" || a === "-C")
      i++ // global option with a value
    else if (!a.startsWith("-")) cmd = a
  }
  if (!cmd || !WRITE_COMMANDS.has(cmd)) return false
  if (cmd === "apply" && args.includes("--check")) return false
  return true
}

export async function git(
  cwd: string,
  args: string[],
  opts: { env?: Record<string, string>; input?: string; allowFail?: boolean; timeoutMs?: number } = {},
): Promise<GitResult> {
  // byte-exact copies: no CRLF conversion (core.autocrlf=true is common on Windows) when Baton
  // snapshots the project, fills a worktree or merges back
  const proc = Bun.spawn(["git", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args], {
    windowsHide: true,
    cwd,
    env: { ...process.env, ...IDENTITY, GIT_TERMINAL_PROMPT: "0", ...opts.env },
    stdin: opts.input !== undefined ? new TextEncoder().encode(opts.input) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // own process group: a timeout kills git and whatever it started (hooks, helpers)
    detached: !IS_WINDOWS,
  })
  const write = isGitWrite(args)
  const timeoutMs = opts.timeoutMs ?? (write ? GIT_WRITE_TIMEOUT_MS : GIT_TIMEOUT_MS)
  const started = Date.now()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void killProcessTree(proc.pid, "SIGKILL", proc)
  }, timeoutMs)
  const output = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  const code = await proc.exited
  clearTimeout(timer)
  // killed: a surviving grandchild may still hold the pipes — don't wait on it
  const [stdout, stderr] = timedOut ? await Promise.race([output, Bun.sleep(1000).then((): [string, string] => ["", ""])]) : await output
  if (timedOut) {
    const lock = write ? await strandedIndexLock(cwd, opts.env, started) : undefined
    const note = lock ? `; it left ${lock} behind: make sure no other git process is running, then delete that file` : ""
    throw new Error(`git ${args.join(" ")} timed out after ${Math.round(timeoutMs / 1000)}s${note}`)
  }
  if (code !== 0 && !opts.allowFail) throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr.trim() || stdout.trim()}`)
  return { code, stdout, stderr }
}

/** index.lock created since `since` (by the git call we just killed), if one is still there. */
async function strandedIndexLock(cwd: string, env: Record<string, string> | undefined, since: number): Promise<string | undefined> {
  try {
    let lock: string | undefined
    if (env?.GIT_INDEX_FILE) lock = `${env.GIT_INDEX_FILE}.lock`
    else {
      const r = Bun.spawnSync(["git", "rev-parse", "--path-format=absolute", "--git-path", "index.lock"], {
        windowsHide: true,
        cwd,
        stdout: "pipe",
        stderr: "ignore",
        stdin: "ignore",
        timeout: 5000,
      })
      lock = r.exitCode === 0 ? r.stdout.toString().trim() || undefined : undefined
    }
    if (!lock || !existsSync(lock)) return undefined
    // mtime resolution is coarse on some filesystems: allow a little slack
    return statSync(lock).mtimeMs >= since - 2000 ? lock : undefined
  } catch {
    return undefined
  }
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  const r = await git(cwd, ["rev-parse", "--is-inside-work-tree"], { allowFail: true })
  return r.code === 0 && r.stdout.trim() === "true"
}

export async function headCommit(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true })
  return r.code === 0 ? r.stdout.trim() : undefined
}

/** Tree object of the current working tree (tracked + untracked, honoring .gitignore). */
/**
 * Dependency and tool-cache folders are never an agent's work, even when a repo forgot to ignore
 * them. A reviewer running the tests (vitest writing node_modules/.vite, pytest __pycache__)
 * must not count as "changed after the review".
 */
export const CACHE_DIRS = ["node_modules", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".turbo", ".parcel-cache", ".gradle", ".venv"]
/**
 * Baton's own runtime files in the project's .baton/ (relative to it; a trailing / is a folder): the
 * daemon writes them while agents work (team notes, learned rules, run logs, reports, screenshots…),
 * so they are never an agent's work. Kept out of every snapshot (worktree bases: not copied into
 * worktrees), so out of diffs, scope and conflict checks and merges. User-authored, committed parts
 * of .baton (config.toml, roles, skills, playbooks) are not listed: an agent may really edit them.
 */
export const BATON_RUNTIME = [
  "notes.md",
  "learned.json",
  "ui.json",
  "state.db*",
  "run/",
  "worktrees/",
  "full/",
  "reports/",
  "screens/",
  "shots/",
  "attachments/",
  "exports/",
  "transcripts/",
]
const RUNTIME_GLOBS = BATON_RUNTIME.map((p) => (p.endsWith("/") ? `.baton/${p}**` : `.baton/${p}`))
const RUNTIME_PATHSPECS = RUNTIME_GLOBS.map((g) => `:(glob)${g}`)
/** Pathspecs leaving Baton's runtime files out of a `git add` (relative to the project root). */
export const RUNTIME_EXCLUDES = RUNTIME_GLOBS.map((g) => `:(exclude,glob)${g}`)
// "full/" → any path under it; "state.db*" → that name with any suffix; else exactly that file
const runtimeAlt = BATON_RUNTIME.map((p) => (p.endsWith("/") ? esc(p) : `${esc(p).replace("\\*", "[^/]*")}$`))
const RUNTIME_RE = new RegExp(`^\\.baton/(?:${runtimeAlt.join("|")})`)
function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Is `path` (relative to the project) one of Baton's runtime files (see BATON_RUNTIME)? */
export function isBatonRuntime(path: string): boolean {
  return RUNTIME_RE.test(path.replace(/\\/g, "/"))
}

const CACHE_EXCLUDES = [...CACHE_DIRS.map((d) => `:(exclude,glob)**/${d}/**`), ":(exclude,glob)**/.DS_Store"]
const CACHE_PATHSPECS = [...CACHE_EXCLUDES, ...RUNTIME_EXCLUDES]

/**
 * RUNTIME_EXCLUDES that `git add` accepts in `cwd`. git refuses an exclude pathspec ("paths are
 * ignored by one of your .gitignore files", exit 1) when the part of it before any wildcard exists
 * and is ignored (itself or a folder above it) — and a project's .gitignore usually lists
 * .baton/run/ and .baton/state.db*. Those are left out: an ignored path is not added anyway, unless
 * it is tracked (snapshotTree puts such entries back).
 */
export async function runtimeExcludes(cwd: string, env?: Record<string, string>): Promise<string[]> {
  const fixed = (p: string) => `.baton/${p.replace(/[*/]+$/, "")}`
  if (!existsSync(join(cwd, ".baton"))) return RUNTIME_EXCLUDES
  const present = BATON_RUNTIME.filter((p) => existsSync(join(cwd, fixed(p))))
  // --no-index: a tracked path counts too (git add refuses its exclude all the same)
  const paths = [".baton/", ...present.map((p) => (p.endsWith("/") ? `${fixed(p)}/` : fixed(p)))]
  const r = await git(cwd, ["check-ignore", "--no-index", "-z", "--stdin"], { input: `${paths.join("\0")}\0`, allowFail: true, ...(env ? { env } : {}) })
  if (r.code !== 0) return RUNTIME_EXCLUDES // 1: none ignored
  const ignored = new Set(r.stdout.split("\0").filter(Boolean))
  if (ignored.has(".baton/")) return [] // the whole folder: every exclude under it is refused, present or not
  return BATON_RUNTIME.filter((p) => !ignored.has(p.endsWith("/") ? `${fixed(p)}/` : fixed(p))).map(
    (p) => `:(exclude,glob).baton/${p.endsWith("/") ? `${p}**` : p}`,
  )
}

/**
 * `seed` (default on) takes the fast path: start from the repository index's stat data, so only
 * changed files are re-hashed. It trusts that stat data, which a same-size edit with the original
 * mtime restored can fool (ctime is not checked on Windows): pass seed:false where missing content
 * is unacceptable (the snapshot a merge lands), keep the default for live watching.
 */
/**
 * Runtime files (BATON_RUNTIME) are never added: their entries stay as the start (HEAD) has them.
 * `keep`: the commit a worktree's changes are measured against (its base): there they take that
 * commit's version instead, so they can never show up as a change, or be merged as one — not even
 * as a deletion when the base has a copy the worktree's HEAD doesn't.
 */
export async function snapshotTree(cwd: string, exclude: string[] = [], opts: { seed?: boolean; keep?: string } = {}): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "baton-idx-"))
  const env = { GIT_INDEX_FILE: join(dir, "index") }
  try {
    const head = await headCommit(cwd)
    if (head && !(opts.seed !== false && (await seedIndex(cwd, head, env.GIT_INDEX_FILE)))) await git(cwd, ["read-tree", head], { env })
    // symlinked dependency dirs are files to git (".gitignore: node_modules/" won't match) — exclude them
    // explicitly, but only where they aren't ignored already (git rejects pathspecs for ignored paths)
    const needed = await notIgnored(cwd, exclude)
    const nested = (await untrackedRepos(cwd, env)).map((p) => `:(exclude,literal)${p}`)
    // reads (hashes) every changed file: a big tree may legitimately take longer than one git call usually does
    const runtime = await runtimeExcludes(cwd, env)
    await git(cwd, ["add", "-A", "--", ".", ...needed.map((e) => `:(exclude)${e}`), ...nested, ...CACHE_EXCLUDES, ...runtime], { env, timeoutMs: 600_000 })
    // an exclude git would not take: a tracked runtime file under it was added, so put HEAD's entry back
    if (head && runtime.length < RUNTIME_EXCLUDES.length) await git(cwd, ["reset", "-q", head, "--", ...RUNTIME_PATHSPECS], { env })
    if (opts.keep && opts.keep !== head && (await runtimeEntries(cwd, opts.keep)) !== (head ? await runtimeEntries(cwd, head) : "")) {
      // the base's runtime files, not HEAD's (removed where the base has none)
      await git(cwd, ["reset", "-q", opts.keep, "--", ...RUNTIME_PATHSPECS], { env })
    }
    return (await git(cwd, ["write-tree"], { env })).stdout.trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Fill the temporary index at `to` with `head`'s tree *plus the stat data* of the repository's own
 * index, so the `add -A` that follows only re-reads files that actually changed (instead of hashing
 * the whole tree on every snapshot). The result is the same index `read-tree head` would give;
 * false (nothing usable written) whenever that can't be guaranteed — the caller falls back to read-tree:
 * - the index's clean/dirty verdicts were made under different conversion settings (core.autocrlf
 *   in the user's config; snapshots run with it off), or with a split index;
 * - entries that `add` would skip (assume-unchanged, skip-worktree / sparse checkout).
 * The copy keeps the original's mtime, so git's racy-entry detection decides exactly as it would on
 * the original (racily clean entries are smudged, i.e. re-read, when the copy is rewritten).
 */
/** A commit's runtime-file entries (mode, id, path), by repository and commit: commits never change. */
const runtimeCache = new Map<string, string>()

async function runtimeEntries(cwd: string, commit: string): Promise<string> {
  const k = `${cwd}\0${commit}`
  let v = runtimeCache.get(k)
  if (v === undefined) {
    const r = await git(cwd, ["ls-tree", "-r", "-z", commit, "--", ".baton"], { allowFail: true })
    v = r.stdout
      .split("\0")
      .filter((e) => {
        const tab = e.indexOf("\t")
        return tab > 0 && isBatonRuntime(e.slice(tab + 1))
      })
      .join("\0")
    if (runtimeCache.size > 500) runtimeCache.clear()
    runtimeCache.set(k, v)
  }
  return v
}

/** Repositories (by cwd) where the seeded reset failed or timed out: they always take the plain path. */
const seedBroken = new Set<string>()
const SEED_RESET_TIMEOUT_MS = 15_000

/**
 * What seedIndex probes per repository (by cwd), kept between snapshots: each probe is a git call,
 * and a busy worktree is snapshotted every few seconds. Invalidation:
 * - the index path: never changes for a repository;
 * - the config verdict (autocrlf, splitIndex): when the repository's, the worktree's or the user's
 *   config file changes (mtime / size), and at least every PROBE_TTL_MS (system config, includes);
 * - the assume-unchanged / skip-worktree check: when the index file changes (mtime / ctime / size).
 */
interface SeedProbe {
  index: string
  configFiles: string[]
  configStamp: string
  configOk: boolean
  configAt: number
  indexStamp?: string
  tagsOk?: boolean
}
const seedProbes = new Map<string, SeedProbe>()
export const PROBE_TTL_MS = 60_000

function stamp(files: string[]): string {
  return files
    .map((f) => {
      try {
        const st = statSync(f)
        return `${st.mtimeMs}:${st.ctimeMs}:${st.size}`
      } catch {
        return "-"
      }
    })
    .join("|")
}

/** Probe cache entries (tests). */
export function forgetSeedProbes(): void {
  seedProbes.clear()
}

async function configAllowsSeed(cwd: string): Promise<boolean> {
  const origins = await git(cwd, ["config", "--show-origin", "-z", "--get-all", "core.autocrlf"], { allowFail: true })
  // "origin\0value\0" per setting, last one wins; ours (`-c core.autocrlf=false`) is the "command line:" one
  const parts = origins.stdout.split("\0")
  let autocrlf: string | undefined
  for (let i = 0; i + 1 < parts.length; i += 2) if (!parts[i]?.startsWith("command line:")) autocrlf = parts[i + 1]?.trim().toLowerCase()
  if (autocrlf !== undefined && !["false", "no", "off", "0"].includes(autocrlf)) return false
  return (await git(cwd, ["config", "--type=bool", "core.splitIndex"], { allowFail: true })).stdout.trim() !== "true"
}

async function seedProbe(cwd: string): Promise<SeedProbe | undefined> {
  let p = seedProbes.get(cwd)
  if (!p) {
    const [index, common, gitDir] = (await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index", "--git-common-dir", "--git-dir"])).stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
    if (!index || !common || !gitDir) return undefined
    const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
    const configFiles = [
      join(common, "config"),
      join(gitDir, "config.worktree"),
      process.env.GIT_CONFIG_GLOBAL || join(homedir(), ".gitconfig"),
      join(xdg, "git", "config"),
    ]
    p = { index, configFiles, configStamp: "", configOk: false, configAt: Number.NEGATIVE_INFINITY }
    seedProbes.set(cwd, p)
  }
  const now = Date.now()
  const cs = stamp(p.configFiles)
  if (cs !== p.configStamp || now - p.configAt > PROBE_TTL_MS) {
    p.configOk = await configAllowsSeed(cwd)
    p.configStamp = cs
    p.configAt = now
  }
  return p
}

export async function seedIndex(cwd: string, head: string, to: string): Promise<boolean> {
  if (seedBroken.has(cwd)) return false
  try {
    const p = await seedProbe(cwd)
    if (!p?.configOk) return false
    const index = p.index
    if (!existsSync(index)) return false
    // stamped before the copy: an index rewritten meanwhile must not pass for the one checked
    const is = stamp([index])
    const st = statSync(index)
    copyFileSync(index, to)
    utimesSync(to, st.atime, st.mtime)
    const env = { GIT_INDEX_FILE: to }
    if (p.indexStamp !== is || p.tagsOk === undefined) {
      // `ls-files -v` tags: lowercase = assume-unchanged, S = skip-worktree
      const tags = (await git(cwd, ["ls-files", "-v", "-z"], { env })).stdout.split("\0")
      p.tagsOk = !tags.some((t) => /^(?:[a-z]|S) /.test(t))
      p.indexStamp = is
    }
    if (!p.tagsOk) return fail(to)
    // every path back to head's version (index-only entries go), keeping the stat data of entries that
    // already match. The pathspec form only rewrites the index: HEAD and ORIG_HEAD stay untouched.
    // (`read-tree -m` would refuse any entry that isn't up to date with the working tree.)
    const reset = await git(cwd, ["reset", "-q", head, "--", ":/"], { env, allowFail: true, timeoutMs: SEED_RESET_TIMEOUT_MS }).catch(() => undefined)
    if (reset?.code !== 0) {
      // failed or timed out (thrown): it will again — stop paying for the attempt in this repository
      seedBroken.add(cwd)
      return fail(to)
    }
    return true
  } catch {
    return fail(to)
  }
}

/**
 * Which of `paths` git does not ignore (one call for all of them). A path git can't check (an
 * error) counts as not ignored, as a failed `check-ignore -q` did.
 */
export async function notIgnored(cwd: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return []
  const r = await git(cwd, ["check-ignore", "-z", "--stdin"], { input: `${paths.join("\0")}\0`, allowFail: true })
  // exit 0: some ignored (listed), 1: none ignored, anything else: an error — one bad path fails the
  // whole call, so look at each on its own (a path that errors there counts as not ignored)
  if (r.code !== 0 && r.code !== 1) {
    const out: string[] = []
    for (const p of paths) if ((await git(cwd, ["check-ignore", "-q", "--", p], { allowFail: true })).code !== 0) out.push(p)
    return out
  }
  const ignored = new Set(r.stdout.split("\0").filter(Boolean))
  return paths.filter((p) => !ignored.has(p))
}

function fail(index: string): false {
  rmSync(index, { force: true })
  return false
}

/**
 * Untracked git repositories inside `cwd` (an agent ran `git init` / `git clone` there), relative
 * to `cwd`. `add -A` would record them as gitlinks — or fail outright for one without a commit.
 * `git ls-files -o` lists a nested repository as a single "dir/" entry instead of its files.
 */
async function untrackedRepos(cwd: string, env: Record<string, string>): Promise<string[]> {
  const r = await git(cwd, ["ls-files", "-o", "--exclude-standard", "-z", "--", ".", ...CACHE_PATHSPECS], { env, allowFail: true, timeoutMs: 600_000 })
  if (r.code !== 0) return []
  return r.stdout
    .split("\0")
    .filter((p) => p.endsWith("/"))
    .map((p) => p.replace(/\/+$/, ""))
}

export async function commitTree(cwd: string, tree: string, parents: string[], message: string, env?: Record<string, string>): Promise<string> {
  const args = ["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", message]
  return (await git(cwd, args, { env })).stdout.trim()
}

/** Commit object capturing the working tree right now (parent: HEAD, if any). */
export async function snapshotCommit(cwd: string, message: string, parent?: string, exclude: string[] = []): Promise<string> {
  const tree = await snapshotTree(cwd, exclude)
  const p = parent ?? (await headCommit(cwd))
  return commitTree(cwd, tree, p ? [p] : [], message)
}

export interface FileStat {
  path: string
  added: number
  removed: number
}

/**
 * numstat between two tree-ish objects. Binary files count as 1/1. Limited to (and paths relative
 * to) `cwd` when it is a subdirectory of the repository. NUL-separated, so any path name works.
 */
/**
 * Env for content diffs between two objects: an index with no entries. With the real index, git
 * reads the *working-tree file* instead of a blob whose index entry looks stat-clean (a diff speed-up),
 * so a same-size edit with its mtime restored would diff as unchanged against the old blob.
 */
const NO_INDEX = { GIT_INDEX_FILE: join(tmpdir(), `baton-no-index-${process.pid}-never-written`) }

export async function diffStat(cwd: string, from: string, to: string): Promise<FileStat[]> {
  return (await diffStatBlobs(cwd, from, to)).files
}

/** diffStat, plus each changed path's object id in `to` (all zeros: deleted) — the same single git call. */
export async function diffStatBlobs(cwd: string, from: string, to: string): Promise<{ files: FileStat[]; blobs: Map<string, string> }> {
  const r = await git(cwd, ["diff-tree", "-r", "-z", "--raw", "--numstat", "--no-renames", "--relative", from, to], { env: NO_INDEX })
  const files: FileStat[] = []
  const blobs = new Map<string, string>()
  const recs = r.stdout.split("\0")
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i] as string
    // raw: ":<old mode> <new mode> <old id> <new id> <status>" then the path as its own record
    if (rec.startsWith(":")) {
      const path = recs[++i]
      if (path !== undefined) blobs.set(path, rec.split(" ")[3] ?? "")
      continue
    }
    const m = /^(\S+)\t(\S+)\t([\s\S]+)$/.exec(rec)
    if (!m) continue
    files.push({ path: m[3] as string, added: m[1] === "-" ? 1 : Number(m[1]), removed: m[2] === "-" ? 1 : Number(m[2]) })
  }
  return { files, blobs }
}

/** Paths that exist in `to` but not in `from` (relative to `cwd`, like diffStat). */
export async function addedPaths(cwd: string, from: string, to: string): Promise<Set<string>> {
  const r = await git(cwd, ["diff-tree", "-r", "-z", "--name-status", "--no-renames", "--diff-filter=A", "--relative", from, to], { env: NO_INDEX })
  const parts = r.stdout.split("\0").filter(Boolean)
  const out = new Set<string>()
  for (let i = 0; i + 1 < parts.length; i += 2) out.add(parts[i + 1] as string)
  return out
}

/**
 * Patch between two tree-ish objects. Paths in the patch are relative to the repository top
 * level (what `git apply` expects); with `relative`, limited to and relative to `cwd` (for display).
 * Pathspecs in `paths` are relative to `cwd`.
 */
export async function diffPatch(cwd: string, from: string, to: string, paths: string[] = [], relative = false): Promise<string> {
  return (await git(cwd, ["diff", "--binary", "--no-color", ...(relative ? ["--relative"] : []), from, to, "--", ...paths], { env: NO_INDEX })).stdout
}

/** Location of `cwd` inside its repository: `prefix` ("" or "sub/dir/") and `cdup` ("" or "../../"). */
export async function repoPrefix(cwd: string): Promise<{ prefix: string; cdup: string }> {
  const r = await git(cwd, ["rev-parse", "--show-prefix", "--show-cdup"])
  const [prefix = "", cdup = ""] = r.stdout.split("\n")
  return { prefix: prefix.trim(), cdup: cdup.trim() }
}

export function repoPrefixSync(cwd: string): { prefix: string; cdup: string } | undefined {
  const r = Bun.spawnSync(["git", "rev-parse", "--show-prefix", "--show-cdup"], { windowsHide: true, cwd, stdout: "pipe", stderr: "ignore", stdin: "ignore" })
  if (r.exitCode !== 0) return undefined
  const [prefix = "", cdup = ""] = r.stdout.toString().split("\n")
  return { prefix: prefix.trim(), cdup: cdup.trim() }
}

/** Commit a ref points at, or undefined (synchronous: for callers that can't await). */
export function resolveRefSync(cwd: string, ref: string): string | undefined {
  const r = Bun.spawnSync(["git", "rev-parse", "--verify", "-q", `${ref}^{commit}`], {
    windowsHide: true,
    cwd,
    stdout: "pipe",
    stderr: "ignore",
    stdin: "ignore",
  })
  return r.exitCode === 0 ? r.stdout.toString().trim() || undefined : undefined
}

export async function branchExists(cwd: string, branch: string): Promise<boolean> {
  return (await git(cwd, ["show-ref", "--verify", "-q", `refs/heads/${branch}`], { allowFail: true })).code === 0
}

export async function isAncestor(cwd: string, ancestor: string, of: string): Promise<boolean> {
  return (await git(cwd, ["merge-base", "--is-ancestor", ancestor, of], { allowFail: true })).code === 0
}

export async function mergeBase(cwd: string, a: string, b: string): Promise<string | undefined> {
  const r = await git(cwd, ["merge-base", a, b], { allowFail: true })
  return r.code === 0 ? r.stdout.trim() || undefined : undefined
}

export async function treeOf(cwd: string, commit: string): Promise<string | undefined> {
  const r = await git(cwd, ["rev-parse", "--verify", "-q", `${commit}^{tree}`], { allowFail: true })
  return r.code === 0 ? r.stdout.trim() : undefined
}

export interface MergeTreeResult {
  clean: boolean
  tree?: string
  conflicts: string[]
}

/**
 * Three-way merge of commits without touching any working tree (git ≥ 2.38). Conflict paths are
 * relative to `cwd` (git prints them that way from a subdirectory).
 */
export async function mergeTree(cwd: string, base: string, ours: string, theirs: string): Promise<MergeTreeResult> {
  const r = await git(cwd, ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", `--merge-base=${base}`, ours, theirs], { allowFail: true })
  const lines = r.stdout.split("\0").filter(Boolean)
  if (r.code === 0) return { clean: true, tree: lines[0], conflicts: [] }
  if (r.code === 1) return { clean: false, tree: lines[0], conflicts: [...new Set(lines.slice(1))] }
  throw new Error(`git merge-tree failed: ${r.stderr.trim()}`)
}

/** Apply a patch to a working tree only (never the index). */
export async function applyPatch(cwd: string, patch: string, check = false): Promise<GitResult> {
  if (!patch.trim()) return { code: 0, stdout: "", stderr: "" }
  return git(cwd, ["apply", "--binary", "--whitespace=nowarn", ...(check ? ["--check"] : []), "-"], { input: patch, allowFail: true })
}

/** One entry of `git diff-tree --raw`: the new side's mode/blob and the path (relative to the repo top). */
export interface RawChange {
  mode: string
  sha: string
  status: string
  path: string
}

/** Changed paths between two tree-ish objects, with the new side's mode and blob (paths relative to the repo top). */
export async function rawChanges(cwd: string, from: string, to: string): Promise<RawChange[]> {
  const r = await git(cwd, ["diff-tree", "-r", "-z", "--no-renames", "--raw", from, to])
  const parts = r.stdout.split("\0")
  const out: RawChange[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) (\w)/.exec(parts[i] as string)
    if (m) out.push({ mode: m[1] as string, sha: m[2] as string, status: m[3] as string, path: parts[i + 1] as string })
    else i-- // stray empty record: resync
  }
  return out
}

/**
 * Tree = `onto` with the given changes laid over it (each path takes the change's new side; deletions
 * remove it). Built in a temporary index, so nothing in any working tree or real index moves.
 */
export async function overlayTree(cwd: string, onto: string | undefined, changes: RawChange[]): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "baton-idx-"))
  const env = { GIT_INDEX_FILE: join(dir, "index") }
  try {
    if (onto) await git(cwd, ["read-tree", onto], { env })
    const zero = "0".repeat((await emptyTree(cwd)).length) // null id: 40 (SHA-1) or 64 (SHA-256) hex digits
    const info = changes.map((c) => (c.status === "D" ? `0 ${zero}\t${c.path}` : `${c.mode} ${c.sha}\t${c.path}`)).join("\0")
    if (info) await git(cwd, ["update-index", "-z", "--index-info"], { env, input: `${info}\0` })
    return (await git(cwd, ["write-tree"], { env })).stdout.trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Write `tree`'s version of the given paths into the working tree at `top` (deleting paths the tree
 * doesn't have). The real index is not touched, so new files show up as untracked.
 */
export async function checkoutPaths(top: string, tree: string, changes: RawChange[]): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "baton-idx-"))
  const env = { GIT_INDEX_FILE: join(dir, "index") }
  try {
    for (const c of changes) if (c.status === "D") rmSync(join(top, c.path), { force: true, recursive: true })
    const keep = changes.filter((c) => c.status !== "D").map((c) => c.path)
    if (!keep.length) return
    await git(top, ["read-tree", tree], { env })
    await git(top, ["checkout-index", "-f", "-z", "--stdin"], { env, input: `${keep.join("\0")}\0` })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The committer identity of the user (for commits on their branch), or {} to fall back to Baton's. */
export async function userIdentity(cwd: string): Promise<Record<string, string>> {
  const get = async (k: string) => (await git(cwd, ["config", k], { allowFail: true })).stdout.trim()
  const [name, email] = await Promise.all([get("user.name"), get("user.email")])
  return name && email ? { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email } : {}
}

/** The empty tree's id (differs between SHA-1 and SHA-256 repositories). */
export async function emptyTree(cwd: string): Promise<string> {
  return (await git(cwd, ["mktree"], { input: "" })).stdout.trim()
}

/** Paths (relative to the repo top) whose staged version differs from HEAD. */
export async function stagedPaths(cwd: string): Promise<string[]> {
  const r = await git(cwd, ["diff-index", "--cached", "-z", "--name-only", "HEAD"], { allowFail: true })
  return r.code === 0 ? r.stdout.split("\0").filter(Boolean) : []
}

/** One `-U0` hunk: the base lines it replaces (`start`, `count`; count 0 = an insertion after `start`) and its +/- lines. */
export interface Hunk {
  start: number
  count: number
  lines: string[]
}

/** Zero-context hunks of `path` between two tree-ish objects (path relative to `cwd`). */
export async function diffHunks(cwd: string, from: string, to: string, path: string): Promise<Hunk[]> {
  const r = await git(cwd, ["diff", "-U0", "--no-color", "--no-renames", "--no-ext-diff", from, to, "--", path], { env: NO_INDEX, allowFail: true })
  if (r.code !== 0) return []
  return parseHunks(r.stdout)
}

export function parseHunks(patch: string): Hunk[] {
  const out: Hunk[] = []
  let cur: Hunk | undefined
  for (const line of patch.split("\n")) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line)
    if (m) {
      cur = { start: Number(m[1]), count: m[2] === undefined ? 1 : Number(m[2]), lines: [] }
      out.push(cur)
    } else if (line.startsWith("diff "))
      cur = undefined // next file: its ---/+++ header lines are not body
    else if (cur && (line[0] === "+" || line[0] === "-")) cur.lines.push(line)
  }
  return out
}

/** Base lines a hunk touches, inclusive: an insertion touches the line it goes after (both sides inserting there collide). */
export function hunkSpan(h: Hunk): [number, number] {
  return h.count === 0 ? [h.start, h.start] : [h.start, h.start + h.count - 1]
}
