import { createHash } from "node:crypto"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"

/**
 * Walk up from `start` to the nearest project: a folder with .baton/config.toml or a git repo (.git dir or file).
 * The nearest one wins, so a stray .baton/ in a parent folder (e.g. the home folder) never swallows a repo below it.
 * Falls back to `start`.
 */
export function findProjectRoot(start: string = process.cwd()): string {
  let dir = resolve(start)
  while (true) {
    if (existsSync(join(dir, ".baton", "config.toml")) || existsSync(join(dir, ".git"))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return resolve(start)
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

/** Who is at the keyboard: $BATON_USER, else git's user.name, else the OS user. */
export function defaultUser(): string {
  if (process.env.BATON_USER) return process.env.BATON_USER
  try {
    const r = Bun.spawnSync(["git", "config", "--get", "user.name"], { windowsHide: true, stdout: "pipe", stderr: "ignore" })
    const name = r.stdout.toString().trim()
    if (r.exitCode === 0 && name) return name
  } catch {}
  return process.env.USER || process.env.USERNAME || "someone"
}
