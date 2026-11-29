/**
 * Installing skills from git: `baton skills add <git url | owner/repo>[#ref]`.
 *
 * The source is fetched shallow (one commit) into a cache under the state dir, every SKILL.md in
 * it (or under --path) is found, and a plan says what would be installed: names, descriptions,
 * files and any scripts. Baton never runs anything from a skill — scripts are listed so the user
 * knows what agents could be told to run. After the user confirms, the folders are copied
 * (regular files only, no symlinks, no .git) and pinned in the scope's skills.lock.
 */
import { createHash } from "node:crypto"
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { frontmatter } from "./catalog.ts"
import { stateDir } from "./config.ts"
import {
  hashSkillDir,
  installedSkillTrustEntry,
  listSkillDir,
  readSkillLock,
  type SkillLockEntry,
  type SkillScope,
  skillDirDigests,
  skillLockPath,
  skillsDirFor,
  writeSkillLock,
} from "./skill-lock.ts"
import { trustEntries, trustedIds } from "./trust.ts"

export interface SkillSource {
  /** What git fetches from (an https/ssh/file url or a local path). */
  url: string
  ref?: string
}

/** A fetched commit in the cache. */
export interface FetchedSource extends SkillSource {
  sha: string
  /** The checkout (cache folder). */
  dir: string
}

export interface FoundSkill {
  /** The name it installs under (folder name in the skills dir). */
  name: string
  description: string
  /** Folder inside the repository (`/`-separated, "" = root). */
  path: string
  /** Absolute folder in the checkout. */
  dir: string
  files: string[]
  /** Files that look executable (scripts, binaries): listed, never run by Baton. */
  scripts: string[]
  hash: string
}

const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/

/**
 * `owner/repo[#ref]` → GitHub; a git url (https, ssh, git@, file://) or an existing local folder
 * as given. A trailing `#ref` picks a branch, tag or commit.
 */
export function parseSkillSource(spec: string, cwd = process.cwd()): SkillSource {
  let s = spec.trim()
  let ref: string | undefined
  const hash = s.lastIndexOf("#")
  if (hash > 0) {
    ref = s.slice(hash + 1).trim() || undefined
    s = s.slice(0, hash)
  }
  if (!s) throw new Error("usage: baton skills add <git url | owner/repo>[#ref]")
  // nothing that git could read as an option or an exotic transport
  if (s.startsWith("-") || /^ext::/i.test(s) || /^fd::/i.test(s)) throw new Error(`not a git source: ${s}`)
  if (ref && (ref.startsWith("-") || /[\s~^:?*[\\]|\.\.|@\{/.test(ref))) throw new Error(`not a git ref: ${ref}`)
  const local = isAbsolute(s) || s.startsWith(".") ? resolve(cwd, s) : undefined
  if (local && existsSync(local)) return { url: local, ...(ref ? { ref } : {}) }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s) && !existsSync(resolve(cwd, s)))
    return { url: `https://github.com/${s.replace(/\.git$/, "")}.git`, ...(ref ? { ref } : {}) }
  if (/^(https?|ssh|git|file):\/\//i.test(s) || /^[\w.-]+@[\w.-]+:/.test(s)) return { url: s, ...(ref ? { ref } : {}) }
  if (existsSync(resolve(cwd, s))) return { url: resolve(cwd, s), ...(ref ? { ref } : {}) }
  throw new Error(`not a git url, owner/repo or local folder: ${s}`)
}

/** A readable form of a source for lists and prompts. */
export function sourceLabel(src: { url: string; ref?: string }): string {
  const gh = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(\.git)?$/.exec(src.url)
  return `${gh ? gh[1] : src.url}${src.ref ? `#${src.ref}` : ""}`
}

const GIT_TIMEOUT_MS = 120_000

async function git(args: string[], cwd: string): Promise<string> {
  const proc = Bun.spawn(
    [
      "git",
      // nothing in a fetched repository may run: no hooks, no ext:: transport, no LFS filters, no symlinks
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.ext.allow=never",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.symlinks=false",
      "-c",
      "filter.lfs.smudge=",
      "-c",
      "filter.lfs.process=",
      "-c",
      "filter.lfs.required=false",
      ...args,
    ],
    {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1", GIT_ASKPASS: "" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  )
  const timer = setTimeout(() => proc.kill(), GIT_TIMEOUT_MS)
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]).finally(() =>
    clearTimeout(timer),
  )
  if (code !== 0) {
    const msg = err.trim().split(/\r?\n/).slice(-3).join(" · ")
    throw new Error(`git ${args[0]} failed: ${msg || `exit ${code}`}`)
  }
  return out.trim()
}

/** Shallow-fetch one commit of a source into the cache (fresh each time) and check it out. */
export async function fetchSkillSource(src: SkillSource): Promise<FetchedSource> {
  const key = createHash("sha256")
    .update(`${src.url}#${src.ref ?? ""}`)
    .digest("hex")
    .slice(0, 16)
  const dir = join(stateDir(), "skill-cache", key)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  // a local folder is fetched like a remote, through a file:// url
  const url = isAbsolute(src.url) ? pathToFileURL(src.url).href : src.url
  try {
    await git(["init", "-q"], dir)
    await git(["fetch", "-q", "--depth", "1", "--no-tags", "--", url, src.ref ?? "HEAD"], dir)
    await git(["checkout", "-q", "--detach", "FETCH_HEAD"], dir)
    const sha = await git(["rev-parse", "HEAD"], dir)
    return { ...src, sha, dir }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    throw new Error(`could not fetch ${sourceLabel(src)}: ${e instanceof Error ? e.message : String(e)}`)
  }
}

const SCRIPT_EXT = /\.(sh|bash|zsh|fish|ps1|psm1|bat|cmd|exe|dll|so|dylib|py|rb|pl|php|js|mjs|cjs|ts|mts|jar|bin|com|vbs|lua)$/i

function looksExecutable(abs: string, rel: string): boolean {
  if (SCRIPT_EXT.test(rel)) return true
  try {
    const fd = readFileSync(abs).subarray(0, 4)
    // shebang, ELF, PE, Mach-O
    return (
      (fd[0] === 0x23 && fd[1] === 0x21) ||
      (fd[0] === 0x7f && fd[1] === 0x45) ||
      (fd[0] === 0x4d && fd[1] === 0x5a) ||
      (fd[0] === 0xcf && fd[1] === 0xfa) ||
      (fd[0] === 0xfe && fd[1] === 0xed)
    )
  } catch {
    return false
  }
}

/** Describe one skill folder (SKILL.md plus its files). */
export function describeSkillFolder(dir: string, path: string, fallbackName: string): FoundSkill {
  const { data, body } = frontmatter(readFileSync(join(dir, "SKILL.md"), "utf8"))
  const header = typeof data.name === "string" ? data.name.trim().toLowerCase() : ""
  const name = NAME.test(header) ? header : fallbackName.toLowerCase()
  const desc =
    (typeof data.description === "string" && data.description.trim()) ||
    body
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) ||
    ""
  const files = listSkillDir(dir)
  return {
    name,
    description: desc.slice(0, 300),
    path,
    dir,
    files,
    scripts: files.filter((f) => looksExecutable(join(dir, f), f)),
    hash: hashSkillDir(dir),
  }
}

/** Every SKILL.md folder under `root/sub` (a folder inside a skill is part of that skill). */
export function findSkillFolders(root: string, sub = ""): FoundSkill[] {
  const clean = sub.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
  if (clean.split("/").includes("..")) throw new Error(`--path must stay inside the repository: ${sub}`)
  const start = clean ? join(root, clean) : root
  if (!existsSync(start) || !statSync(start).isDirectory()) throw new Error(`no folder ${clean} in the repository`)
  const out: FoundSkill[] = []
  const walk = (abs: string, rel: string, depth: number) => {
    if (existsSync(join(abs, "SKILL.md")) && statSync(join(abs, "SKILL.md")).isFile()) {
      const fallback = rel.split("/").pop() || "skill"
      out.push(describeSkillFolder(abs, rel, fallback))
      return
    }
    if (depth > 6) return
    let names: string[] = []
    try {
      names = readdirSync(abs).sort()
    } catch {
      return
    }
    for (const n of names) {
      if (n === ".git" || n === "node_modules") continue
      const p = join(abs, n)
      try {
        const st = lstatSync(p)
        if (st.isDirectory() && !st.isSymbolicLink()) walk(p, rel ? `${rel}/${n}` : n, depth + 1)
      } catch {}
    }
  }
  walk(start, clean, 0)
  return out
}

export interface PlannedSkill extends FoundSkill {
  /** Where it goes. */
  target: string
  /** A skill with this name is already installed here (it will be replaced). */
  exists: boolean
}

export interface SkillInstallPlan {
  source: FetchedSource
  scope: SkillScope
  projectRoot: string
  skills: PlannedSkill[]
}

/** Fetch and look: what `baton skills add` would install (nothing is written yet). */
export async function planSkillInstall(
  spec: string | SkillSource,
  opts: { projectRoot: string; scope: SkillScope; path?: string; name?: string; cwd?: string },
): Promise<SkillInstallPlan> {
  const src = typeof spec === "string" ? parseSkillSource(spec, opts.cwd ?? opts.projectRoot) : spec
  const fetched = await fetchSkillSource(src)
  const found = findSkillFolders(fetched.dir, opts.path)
  if (!found.length) throw new Error(`no SKILL.md in ${sourceLabel(src)}${opts.path ? ` under ${opts.path}` : ""}`)
  if (opts.name) {
    if (found.length > 1) throw new Error(`--name needs exactly one skill; ${sourceLabel(src)} has ${found.length} (pick one with --path)`)
    const n = opts.name.toLowerCase()
    if (!NAME.test(n)) throw new Error(`not a skill name: ${opts.name} (letters, digits, - _ .)`)
    ;(found[0] as FoundSkill).name = n
  }
  const seen = new Set<string>()
  for (const f of found) {
    if (seen.has(f.name)) throw new Error(`two skills named ${f.name} in ${sourceLabel(src)}: install one with --path`)
    seen.add(f.name)
  }
  const dir = skillsDirFor(opts.scope, opts.projectRoot)
  return {
    source: fetched,
    scope: opts.scope,
    projectRoot: opts.projectRoot,
    skills: found.map((f) => ({ ...f, target: join(dir, f.name), exists: existsSync(join(dir, f.name)) })),
  }
}

/** The lines a user reads before confirming an install. */
export function describeInstallPlan(plan: SkillInstallPlan): string[] {
  const lines = [
    `${sourceLabel(plan.source)} @ ${plan.source.sha.slice(0, 12)} → ${plan.scope === "project" ? ".baton/skills" : skillsDirFor("global", plan.projectRoot)}`,
  ]
  for (const s of plan.skills) {
    lines.push(`  ${s.name}${s.exists ? " (replaces the installed one)" : ""} — ${s.description || "no description"}`)
    lines.push(
      `    files: ${["SKILL.md", ...s.files.filter((f) => f !== "SKILL.md")].slice(0, 12).join(", ")}${s.files.length > 12 ? `, … (${s.files.length})` : ""}`,
    )
    if (s.scripts.length) lines.push(`    scripts: ${s.scripts.join(", ")} — Baton never runs them; agents may be told to`)
  }
  return lines
}

function copySkill(from: string, to: string): void {
  const files = listSkillDir(from)
  rmSync(to, { recursive: true, force: true })
  mkdirSync(to, { recursive: true })
  for (const f of files) {
    const dest = join(to, f)
    mkdirSync(join(dest, ".."), { recursive: true })
    cpSync(join(from, f), dest, { dereference: false })
  }
}

/** Trust a project install right away: the user just confirmed it. */
function trustInstalled(projectRoot: string, name: string, entry: SkillLockEntry): void {
  trustEntries(projectRoot, [installedSkillTrustEntry(projectRoot, name, entry, entry.hash)])
}

/** Write the planned skills and pin them in the lock. Returns the names installed. */
export function applySkillInstall(plan: SkillInstallPlan): string[] {
  const lockPath = skillLockPath(plan.scope, plan.projectRoot)
  const lock = readSkillLock(lockPath)
  const now = new Date().toISOString()
  for (const s of plan.skills) {
    copySkill(s.dir, s.target)
    const entry: SkillLockEntry = {
      url: plan.source.url,
      ...(plan.source.ref ? { ref: plan.source.ref } : {}),
      sha: plan.source.sha,
      path: s.path,
      hash: hashSkillDir(s.target),
      installed: now,
    }
    lock.skills[s.name] = entry
    if (plan.scope === "project") trustInstalled(plan.projectRoot, s.name, entry)
  }
  writeSkillLock(lockPath, lock)
  return plan.skills.map((s) => s.name)
}

/** Install embedded skill content (an imported team file) the same way: copied, locked, trusted. */
export function installEmbeddedSkill(opts: { projectRoot: string; scope: SkillScope; name: string; files: Record<string, string>; from: string }): void {
  const n = opts.name.toLowerCase()
  if (!NAME.test(n)) throw new Error(`not a skill name: ${opts.name}`)
  if (!opts.files["SKILL.md"]) throw new Error(`skill ${n} has no SKILL.md`)
  const target = join(skillsDirFor(opts.scope, opts.projectRoot), n)
  rmSync(target, { recursive: true, force: true })
  for (const [rel, text] of Object.entries(opts.files)) {
    const clean = rel.replace(/\\/g, "/")
    if (!clean || isAbsolute(clean) || /^[A-Za-z]:/.test(clean) || clean.split("/").includes("..")) throw new Error(`bad file path in skill ${n}: ${rel}`)
    const dest = join(target, clean)
    mkdirSync(join(dest, ".."), { recursive: true })
    writeFileSync(dest, text)
  }
  const lockPath = skillLockPath(opts.scope, opts.projectRoot)
  const lock = readSkillLock(lockPath)
  const entry: SkillLockEntry = { url: opts.from, sha: "", path: "", hash: hashSkillDir(target), installed: new Date().toISOString() }
  lock.skills[n] = entry
  writeSkillLock(lockPath, lock)
  if (opts.scope === "project") trustInstalled(opts.projectRoot, n, entry)
}

export interface InstalledSkill {
  name: string
  scope: SkillScope
  dir: string
  entry: SkillLockEntry
  /** The folder's content differs from what was installed. */
  modified: boolean
  /** The folder is gone (the lock still lists it). */
  missing: boolean
  /** Project installs: allowed to load (trusted at its current content). Personal ones always are. */
  trusted: boolean
}

/** Every locked skill, project first. */
export function listInstalledSkills(projectRoot: string): InstalledSkill[] {
  const out: InstalledSkill[] = []
  const trusted = trustedIds(projectRoot)
  for (const scope of ["project", "global"] as const) {
    const lock = readSkillLock(skillLockPath(scope, projectRoot))
    for (const [name, entry] of Object.entries(lock.skills).sort(([a], [b]) => a.localeCompare(b))) {
      const dir = join(skillsDirFor(scope, projectRoot), name)
      const missing = !existsSync(join(dir, "SKILL.md"))
      let hash = ""
      try {
        hash = missing ? "" : hashSkillDir(dir)
      } catch {
        hash = "too-large"
      }
      out.push({
        name,
        scope,
        dir,
        entry,
        missing,
        modified: !missing && hash !== entry.hash,
        trusted: scope === "global" || (!missing && trusted.has(installedSkillTrustEntry(projectRoot, name, entry, hash).id)),
      })
    }
  }
  return out
}

/** Find an installed skill by name (project first, unless a scope is given). */
export function findInstalledSkill(projectRoot: string, name: string, scope?: SkillScope): InstalledSkill | undefined {
  const n = name.toLowerCase()
  return listInstalledSkills(projectRoot).find((s) => s.name === n && (!scope || s.scope === scope))
}

export interface SkillDiff {
  added: string[]
  removed: string[]
  changed: string[]
}

export interface SkillUpdatePlan {
  installed: InstalledSkill
  source: FetchedSource
  found: FoundSkill
  diff: SkillDiff
  /** Same commit and same content: nothing to do. */
  upToDate: boolean
}

/** Compare a folder on disk with a new one, file by file. */
export function diffSkillDirs(oldDir: string, newDir: string): SkillDiff {
  const a = existsSync(oldDir) ? skillDirDigests(oldDir) : {}
  const b = skillDirDigests(newDir)
  return {
    added: Object.keys(b).filter((f) => !(f in a)),
    removed: Object.keys(a).filter((f) => !(f in b)),
    changed: Object.keys(b).filter((f) => f in a && a[f] !== b[f]),
  }
}

/** Fetch the ref again (or a new one) and see what changed for one installed skill. */
export async function planSkillUpdate(_projectRoot: string, skill: InstalledSkill, ref?: string): Promise<SkillUpdatePlan> {
  if (skill.entry.url.startsWith("team:")) throw new Error(`${skill.name} came from a team file (${skill.entry.url.slice(5)}): import it again to update`)
  const src: SkillSource = { url: skill.entry.url, ...((ref ?? skill.entry.ref) ? { ref: ref ?? skill.entry.ref } : {}) }
  const fetched = await fetchSkillSource(src)
  const at = skill.entry.path ? join(fetched.dir, skill.entry.path) : fetched.dir
  if (!existsSync(join(at, "SKILL.md"))) throw new Error(`${sourceLabel(src)} no longer has ${skill.entry.path || "a SKILL.md at its root"}`)
  const found = describeSkillFolder(at, skill.entry.path, skill.name)
  found.name = skill.name
  const diff = diffSkillDirs(skill.dir, at)
  const upToDate = fetched.sha === skill.entry.sha && !diff.added.length && !diff.removed.length && !diff.changed.length
  return { installed: skill, source: fetched, found, diff, upToDate }
}

export function describeUpdatePlan(p: SkillUpdatePlan): string[] {
  const { installed: s, diff } = p
  if (p.upToDate) return [`${s.name}: up to date (${p.source.sha.slice(0, 12)})`]
  const lines = [`${s.name}: ${sourceLabel(p.source)} ${s.entry.sha.slice(0, 12) || "?"} → ${p.source.sha.slice(0, 12)}`]
  const list = (label: string, xs: string[]) => {
    if (xs.length) lines.push(`  ${label}: ${xs.slice(0, 10).join(", ")}${xs.length > 10 ? `, … (${xs.length})` : ""}`)
  }
  list("added", diff.added)
  list("removed", diff.removed)
  list("changed", diff.changed)
  if (!diff.added.length && !diff.removed.length && !diff.changed.length) lines.push("  no file changes (new commit only)")
  if (p.found.scripts.length) lines.push(`  scripts: ${p.found.scripts.join(", ")} — Baton never runs them`)
  if (s.modified) lines.push("  your local edits to this skill will be replaced")
  return lines
}

export function applySkillUpdate(projectRoot: string, p: SkillUpdatePlan): void {
  const { installed: s } = p
  copySkill(p.found.dir, s.dir)
  const lockPath = skillLockPath(s.scope, projectRoot)
  const lock = readSkillLock(lockPath)
  const entry: SkillLockEntry = {
    url: p.source.url,
    ...(p.source.ref ? { ref: p.source.ref } : {}),
    sha: p.source.sha,
    path: s.entry.path,
    hash: hashSkillDir(s.dir),
    installed: new Date().toISOString(),
  }
  lock.skills[s.name] = entry
  writeSkillLock(lockPath, lock)
  if (s.scope === "project") trustInstalled(projectRoot, s.name, entry)
}

/** Delete an installed skill's folder and its lock entry. */
export function removeInstalledSkill(projectRoot: string, name: string, scope?: SkillScope): InstalledSkill | undefined {
  const s = findInstalledSkill(projectRoot, name, scope)
  if (!s) return undefined
  rmSync(s.dir, { recursive: true, force: true })
  const lockPath = skillLockPath(s.scope, projectRoot)
  const lock = readSkillLock(lockPath)
  delete lock.skills[s.name]
  writeSkillLock(lockPath, lock)
  return s
}

/** The text files of an installed skill folder (for a team export); binary files are skipped. */
export function readSkillFolderText(dir: string): { files: Record<string, string>; skipped: string[] } {
  const files: Record<string, string> = {}
  const skipped: string[] = []
  for (const f of listSkillDir(dir)) {
    const buf = readFileSync(join(dir, f))
    if (buf.includes(0)) skipped.push(f)
    else files[f] = buf.toString("utf8")
  }
  return { files, skipped }
}
