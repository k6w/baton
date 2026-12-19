import { createHash } from "node:crypto"
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, posix, resolve, win32 } from "node:path"

/** True when two paths name the same place (case-insensitive and slash-agnostic on Windows). */
export function isSamePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = platform === "win32" ? win32 : posix
  const norm = (x: string) => (platform === "win32" ? p.resolve(x).toLowerCase() : p.resolve(x))
  return norm(a) === norm(b)
}

function hasProjectMarker(dir: string): boolean {
  return (
    existsSync(join(dir, ".baton", "config.toml")) || existsSync(join(dir, ".baton", "state.db")) || existsSync(join(dir, ".git")) // a directory, or a file in worktrees and submodules
  )
}

/**
 * The project folder for `start`: the NEAREST ancestor (or `start` itself) holding a `.git` (dir or file) or a
 * `.baton/config.toml` / `.baton/state.db`. The home directory and the filesystem root are never picked by
 * walking up (a stray ~/.baton or a dotfiles repo must not capture every project below it). With no marker
 * anywhere, `start` itself is the project.
 */
export function findProjectRoot(start: string = process.cwd(), opts: { home?: string } = {}): string {
  const origin = resolve(start)
  const home = opts.home ?? homedir()
  let dir = origin
  while (true) {
    const parent = dirname(dir)
    if (parent === dir) break // filesystem root: never a project by walking up
    const skip = dir !== origin && !!home && isSamePath(dir, home)
    if (!skip && hasProjectMarker(dir)) return dir
    dir = parent
  }
  return origin
}

export interface GitInfo {
  isRepo: boolean
  branch?: string
  dirty?: boolean
  remote?: string
  head?: string
}

export function gitInfo(root: string): GitInfo {
  const run = (args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { windowsHide: true, cwd: root, stdout: "pipe", stderr: "ignore" })
    return r.exitCode === 0 ? r.stdout.toString().trim() : undefined
  }
  if (run(["rev-parse", "--is-inside-work-tree"]) !== "true") return { isRepo: false }
  return {
    isRepo: true,
    branch: run(["rev-parse", "--abbrev-ref", "HEAD"]) ?? run(["symbolic-ref", "--short", "HEAD"]),
    dirty: (run(["status", "--porcelain"]) ?? "").length > 0,
    remote: run(["remote", "get-url", "origin"]),
    head: run(["rev-parse", "--short", "HEAD"]),
  }
}

/** The repository's git dir for `start` (walking up), without running git. */
function findGitDir(start: string): string | undefined {
  let dir = resolve(start)
  for (;;) {
    const dotgit = join(dir, ".git")
    try {
      const st = statSync(dotgit)
      if (st.isDirectory()) return dotgit
      // a worktree or submodule: ".git" is a file pointing at the real git dir
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotgit, "utf8"))
      if (m?.[1]) return resolve(dir, m[1].trim())
    } catch {}
    const up = dirname(dir)
    if (up === dir) return undefined
    dir = up
  }
}

/**
 * The checked-out branch ("HEAD" when detached, as `git rev-parse --abbrev-ref HEAD` says), read
 * from .git/HEAD: no git process, so it costs nothing at startup (spawns are slow on Windows).
 */
export function gitBranch(root: string): string | undefined {
  const gitDir = findGitDir(root)
  if (!gitDir) return undefined
  try {
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim()
    const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head)
    return m?.[1] ?? (head ? "HEAD" : undefined)
  } catch {
    return undefined
  }
}

/**
 * user.name from a git config file's [user] section. `unsure`: the file includes others (include,
 * includeIf), which may set it differently — only git itself can say then.
 */
function configUserName(path: string): { name?: string; unsure?: boolean } {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return {}
  }
  let inUser = false
  let name: string | undefined
  let unsure = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#") || line.startsWith(";")) continue
    const sec = /^\[\s*([^\]\s"]+)(?:\s+"[^"]*")?\s*\]/.exec(line)
    if (sec) {
      const section = sec[1]?.toLowerCase()
      if (section === "include" || section === "includeif") unsure = true
      inUser = section === "user" && !line.includes('"')
      continue
    }
    if (!inUser) continue
    const kv = /^name\s*=\s*(.*)$/i.exec(line)
    if (!kv) continue
    const v = (kv[1] ?? "").trim()
    // "quoted" (comment characters allowed inside), else up to an inline # or ; comment
    const value = v.startsWith('"') ? (/^"((?:[^"\\]|\\.)*)"/.exec(v)?.[1] ?? v.slice(1)) : (v.split(/\s[#;]/)[0] ?? "").trim()
    if (value) name = value
  }
  return { name, unsure }
}

export function projectName(root: string): string {
  return basename(root)
}

export function projectPaths(root: string) {
  const dir = join(root, ".baton")
  return {
    dir,
    config: join(dir, "config.toml"),
    localConfig: join(dir, "config.local.toml"),
    state: join(dir, "state.db"),
    run: join(dir, "run"),
    // Windows has no socket files: a named pipe, unique per project
    socket:
      process.platform === "win32"
        ? `\\\\.\\pipe\\baton-${createHash("sha1").update(resolve(root).toLowerCase()).digest("hex").slice(0, 12)}`
        : join(dir, "run", "baton.sock"),
    pidFile: join(dir, "run", "batond.pid"),
    log: join(dir, "run", "batond.log"),
    playbooks: join(dir, "playbooks"),
    themes: join(dir, "themes"),
    worktrees: join(dir, "worktrees"),
  }
}

/** What .baton/.gitignore keeps out of git: runtime files, worktrees, screenshots, pasted images, local config. */
export const BATON_GITIGNORE = ["run/", "state.db*", "worktrees/", "shots/", "attachments/", "config.local.toml"]
/** Entries newer than the first .baton/.gitignore Baton wrote: added to existing projects on startup. */
const ADDED_LATER = ["attachments/"]

/**
 * Make sure .baton/.gitignore lists every entry of BATON_GITIGNORE: writes it when missing (with
 * `create`), appends the entries an older Baton did not write. Returns the entries added.
 */
export function ensureBatonGitignore(root: string, opts: { create?: boolean } = {}): string[] {
  const dir = projectPaths(root).dir
  const file = join(dir, ".gitignore")
  try {
    if (!existsSync(file)) {
      if (!opts.create || !existsSync(dir)) return []
      writeFileSync(file, `${BATON_GITIGNORE.join("\n")}\n`)
      return [...BATON_GITIGNORE]
    }
    const text = readFileSync(file, "utf8")
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()))
    // only what an older Baton did not write: an entry the user deleted on purpose stays deleted
    const missing = ADDED_LATER.filter((e) => !have.has(e) && !have.has(`/${e}`))
    if (missing.length) appendFileSync(file, `${text.length && !text.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`)
    return missing
  } catch {
    return []
  }
}

let cachedUser: string | undefined

/**
 * Who is at this keyboard: BATON_USER, else git's user.name, else the OS user. Read once per
 * process, from the git config files when they say (no git process); git itself only when they
 * don't (includes, conditionals).
 */
export function defaultUser(): string {
  if (process.env.BATON_USER) return process.env.BATON_USER
  if (cachedUser) return cachedUser
  cachedUser = userFromGit()
  return cachedUser
}

function userFromGit(): string {
  const fromFiles = userFromConfigFiles()
  if (fromFiles) return fromFiles
  try {
    const r = Bun.spawnSync(["git", "config", "--get", "user.name"], { windowsHide: true, stdout: "pipe", stderr: "ignore" })
    const name = r.stdout.toString().trim()
    if (r.exitCode === 0 && name) return name
  } catch {}
  return process.env.USER || process.env.USERNAME || "someone"
}

/**
 * user.name as the config files say it, in git's order (the repository's, then the global one),
 * or undefined when only git itself can tell: an include / includeIf anywhere, per-worktree
 * config, settings passed in the environment, or none of the files setting it.
 */
function userFromConfigFiles(): string | undefined {
  if (process.env.GIT_CONFIG_PARAMETERS || process.env.GIT_CONFIG_COUNT) return undefined
  // Git for Windows reads the global config from $HOME when it is set; os.homedir() is USERPROFILE there
  const home = (process.platform === "win32" && process.env.HOME) || homedir()
  const files: string[] = []
  const gitDir = findGitDir(process.cwd())
  if (gitDir) {
    // a linked worktree (every Baton worker's): the shared config is in the common dir
    let common = gitDir
    try {
      common = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim())
    } catch {}
    if (existsSync(join(gitDir, "config.worktree"))) return undefined
    files.push(join(common, "config"))
  }
  if (process.env.GIT_CONFIG_GLOBAL) files.push(process.env.GIT_CONFIG_GLOBAL)
  else files.push(join(home, ".gitconfig"), join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "git", "config"))
  let found: string | undefined
  for (const f of files) {
    const r = configUserName(f)
    if (r.unsure) return undefined
    found ??= r.name
  }
  return found
}
