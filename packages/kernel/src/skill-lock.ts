/**
 * Lock files for skills installed from git (`baton skills add`): one per scope, JSON.
 *
 *   .baton/skills.lock               project installs (.baton/skills/<name>)
 *   ~/.config/baton/skills.lock      personal installs (~/.config/baton/skills/<name>)
 *
 * Each entry pins where a skill came from (url, ref, resolved commit sha, folder in the repo) and
 * the content hash of the installed folder, so `baton skills list` can tell a local edit apart.
 * A project install is repository content: a cloned repo's locked skills load only after
 * `baton trust` (see installedSkillSurface), pinned by that content hash.
 */
import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { configDir } from "./config.ts"
import { type TrustEntry, trustEntry } from "./trust.ts"

export type SkillScope = "project" | "global"

export interface SkillLockEntry {
  /** Where it was fetched from (a git url, a local path, or `team:<file>` for an imported team file). */
  url: string
  /** The ref asked for (branch, tag or sha); absent = the remote's default branch. */
  ref?: string
  /** The commit it was installed from (empty for embedded content). */
  sha: string
  /** The skill's folder inside the repository (`/`-separated, "" = the repo root). */
  path: string
  /** Content hash of the installed folder (see hashSkillDir). */
  hash: string
  /** ISO time of the install / last update. */
  installed: string
}

export interface SkillLock {
  version: 1
  skills: Record<string, SkillLockEntry>
}

export function skillsDirFor(scope: SkillScope, projectRoot: string): string {
  return scope === "project" ? join(projectRoot, ".baton", "skills") : join(configDir(), "skills")
}

export function skillLockPath(scope: SkillScope, projectRoot: string): string {
  return scope === "project" ? join(projectRoot, ".baton", "skills.lock") : join(configDir(), "skills.lock")
}

export function readSkillLock(path: string): SkillLock {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { skills?: unknown }
    const skills: Record<string, SkillLockEntry> = {}
    if (raw.skills && typeof raw.skills === "object")
      for (const [name, e] of Object.entries(raw.skills as Record<string, Partial<SkillLockEntry>>)) {
        if (!e || typeof e !== "object" || typeof e.url !== "string") continue
        skills[name] = {
          url: e.url,
          ...(typeof e.ref === "string" && e.ref ? { ref: e.ref } : {}),
          sha: typeof e.sha === "string" ? e.sha : "",
          path: typeof e.path === "string" ? e.path : "",
          hash: typeof e.hash === "string" ? e.hash : "",
          installed: typeof e.installed === "string" ? e.installed : "",
        }
      }
    return { version: 1, skills }
  } catch {
    return { version: 1, skills: {} }
  }
}

export function writeSkillLock(path: string, lock: SkillLock): void {
  mkdirSync(dirname(path), { recursive: true })
  const sorted = Object.fromEntries(Object.entries(lock.skills).sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(path, `${JSON.stringify({ version: 1, skills: sorted }, null, 2)}\n`)
}

/** Limits for one skill folder: skills are instructions, not repositories. */
export const SKILL_MAX_FILES = 200
export const SKILL_MAX_BYTES = 10 * 1024 * 1024

/**
 * The regular files of a folder (relative, `/`-separated, sorted). Symlinks are never followed or
 * listed (one could point at ~/.ssh), nor .git. Throws past the size limits.
 */
export function listSkillDir(dir: string): string[] {
  const out: string[] = []
  let bytes = 0
  const walk = (abs: string, rel: string, depth: number) => {
    if (depth > 8) return
    let names: string[] = []
    try {
      names = readdirSync(abs).sort()
    } catch {
      return
    }
    for (const n of names) {
      if (n === ".git") continue
      const p = join(abs, n)
      const r = rel ? `${rel}/${n}` : n
      let st: ReturnType<typeof lstatSync>
      try {
        st = lstatSync(p)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) walk(p, r, depth + 1)
      else if (st.isFile()) {
        out.push(r)
        bytes += st.size
        if (out.length > SKILL_MAX_FILES) throw new Error(`${dir}: more than ${SKILL_MAX_FILES} files — not a skill folder`)
        if (bytes > SKILL_MAX_BYTES) throw new Error(`${dir}: more than ${SKILL_MAX_BYTES / 1024 / 1024} MB — not a skill folder`)
      }
    }
  }
  walk(dir, "", 0)
  return out.sort()
}

/** sha256 of one file's bytes (hex, 16 chars). */
export function fileDigest(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16)
}

/** Per-file digests of a folder: relative path → digest. */
export function skillDirDigests(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of listSkillDir(dir)) out[f] = fileDigest(join(dir, f))
  return out
}

/** One hash over a folder's file names and contents (order-independent of the file system). */
export function hashSkillDir(dir: string): string {
  if (!existsSync(dir)) return ""
  const h = createHash("sha256")
  for (const [f, d] of Object.entries(skillDirDigests(dir))) h.update(`${f}\0${d}\0`)
  return h.digest("hex").slice(0, 24)
}

/** The same hash over in-memory files (relative path → text), for embedded skills. */
export function hashSkillFiles(files: Record<string, string>): string {
  const h = createHash("sha256")
  for (const f of Object.keys(files).sort())
    h.update(
      `${f}\0${createHash("sha256")
        .update(files[f] as string)
        .digest("hex")
        .slice(0, 16)}\0`,
    )
  return h.digest("hex").slice(0, 24)
}

export function installedSkillTrustEntry(projectRoot: string, name: string, entry: SkillLockEntry, currentHash: string): TrustEntry {
  return trustEntry(projectRoot, `.baton/skills/${name} (installed)`, { url: entry.url, sha: entry.sha }, currentHash)
}

/**
 * The project's locked skills (.baton/skills.lock), with the trust entry each needs: a skill a
 * repository installed loads only after `baton trust`, pinned by its current content.
 */
export function installedSkillSurface(projectRoot: string): TrustEntry[] {
  const lock = readSkillLock(skillLockPath("project", projectRoot))
  const dir = skillsDirFor("project", projectRoot)
  const out: TrustEntry[] = []
  for (const [name, entry] of Object.entries(lock.skills)) {
    const sdir = join(dir, name)
    if (!existsSync(join(sdir, "SKILL.md"))) continue
    let hash = ""
    try {
      hash = hashSkillDir(sdir)
    } catch {
      hash = "too-large"
    }
    out.push(installedSkillTrustEntry(projectRoot, name, entry, hash))
  }
  return out
}
