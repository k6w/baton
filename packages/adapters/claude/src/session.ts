/**
 * Claude Code keeps each session's transcript under `<config>/projects/<cwd slug>/<id>.jsonl` and
 * `--resume` only looks in the folder of the current cwd. A session whose worktree moved (a new
 * run, a renamed folder) is therefore "not found" from its new cwd; carrying the transcript over
 * makes it resumable there.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

/** Claude Code shortens longer folder names with a hash we don't reproduce. */
const MAX_SLUG = 200

/** The CLI's error when the resumed session has no transcript in this cwd's project folder. */
export const SESSION_NOT_FOUND = /no conversation found with session id/i

export function claudeConfigDir(env: Record<string, string | undefined> = process.env): string {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")
}

/** The project folder name Claude Code uses for `cwd` (undefined when it would be hashed). */
export function projectSlug(cwd: string): string | undefined {
  let real = resolve(cwd)
  try {
    real = realpathSync(real)
  } catch {}
  if (process.platform === "darwin") real = real.normalize("NFC")
  const slug = real.replace(/[^a-zA-Z0-9]/g, "-")
  return slug.length <= MAX_SLUG ? slug : undefined
}

/**
 * Make session `id` resumable from `cwd`: when its transcript exists only under another project
 * folder, copy it (atomically) into `cwd`'s. Returns the copied path, or undefined when nothing
 * was copied (already there, not found anywhere, or the cwd slug is unknown). Never throws.
 */
export function carrySession(id: string, cwd: string, configDir = claudeConfigDir()): string | undefined {
  // a session id is a uuid; never let it name a path outside the projects folder
  if (!/^[A-Za-z0-9-]+$/.test(id)) return undefined
  const slug = projectSlug(cwd)
  if (!slug) return undefined
  const projects = join(configDir, "projects")
  const file = `${id}.jsonl`
  const target = join(projects, slug, file)
  if (existsSync(target)) return undefined
  let source: string | undefined
  try {
    for (const dir of readdirSync(projects, { withFileTypes: true })) {
      if (!dir.isDirectory() || dir.name === slug) continue
      const p = join(projects, dir.name, file)
      if (existsSync(p)) {
        source = p
        break
      }
    }
  } catch {
    return undefined
  }
  if (!source) return undefined
  const partial = `${target}.${process.pid}.${Date.now()}.partial`
  try {
    mkdirSync(join(projects, slug), { recursive: true })
    copyFileSync(source, partial)
    renameSync(partial, target)
    return target
  } catch {
    rmSync(partial, { force: true })
    return undefined
  }
}
