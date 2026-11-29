/**
 * Sharing a team: `baton team export <name>` writes one portable JSON file — the [teams] entry,
 * the roles it uses (yours, not built-in ones), the skills those need (pinned git sources, or the
 * content itself for hand-written ones) and the [agents.*] profiles its members run on — with
 * secrets left out: env values, api keys, tokens, `cmd:` / `keychain:` references are redacted.
 * `baton team import <file>` shows what it would add and, once confirmed, writes it: skills go
 * through the same install path as `baton skills add` (locked, trusted), roles to .baton/roles/,
 * the team and the profiles to .baton/config.toml (whose commands still need `baton trust`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { loadRoles, loadSkills, type Role } from "./catalog.ts"
import { type BatonConfig, loadConfig } from "./config.ts"
import { projectPaths } from "./project.ts"
import { REDACTED, redactSecrets } from "./redact.ts"
import { applySkillInstall, installEmbeddedSkill, listInstalledSkills, planSkillInstall, readSkillFolderText, sourceLabel } from "./skill-install.ts"
import { skillsDirFor } from "./skill-lock.ts"
import { setTomlValue } from "./toml-edit.ts"

export const TEAM_FILE_VERSION = 1

export interface TeamFileMember {
  role?: string
  adapter?: string
  model?: string
  label?: string
  skills?: string[]
  count?: number
  recipe?: string
}

export interface TeamFileRole {
  description?: string
  prompt?: string
  tier?: string
  access?: string
  adapter?: string
  model?: string
  acceptance?: string
  skills?: string[]
}

export type TeamFileSkill = { name: string; git: { url: string; ref?: string; sha: string; path: string } } | { name: string; files: Record<string, string> }

export interface TeamFile {
  baton_team: number
  name: string
  exported?: string
  members: TeamFileMember[]
  roles: Record<string, TeamFileRole>
  skills: TeamFileSkill[]
  /** Config the team relies on: [agents.<name>] profiles its members use (secrets redacted). */
  config: { agents?: Record<string, Record<string, unknown>> }
  /** What couldn't come along (binary skill files, built-in names), for the reader. */
  notes?: string[]
}

const NAME = /^[A-Za-z0-9_-]{1,40}$/
const SECRET_KEY = /(secret|token|passw|pwd|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|auth[_-]?(key|token|header)|cookie)/i

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/**
 * A copy with secrets taken out: every `env` value, values under secret-looking keys, `cmd:` and
 * `keychain:` references, and token shapes inside any other string.
 */
export function redactConfigValue(v: unknown, key = ""): unknown {
  if (Array.isArray(v)) return v.map((x) => redactConfigValue(x))
  if (isObj(v)) {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      if (k === "env" || k === "headers") out[k] = isObj(x) ? Object.fromEntries(Object.keys(x).map((n) => [n, REDACTED])) : REDACTED
      else out[k] = redactConfigValue(x, k)
    }
    return out
  }
  if (typeof v === "string") {
    if (SECRET_KEY.test(key) || /^(cmd|keychain|env):/i.test(v)) return REDACTED
    return redactSecrets(v).text
  }
  return SECRET_KEY.test(key) && v !== false && v !== undefined && v !== null ? REDACTED : v
}

/** The config layers merged as written (keys the schema doesn't know, like a member's model, kept). */
function rawMerged(projectRoot: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const merge = (into: Record<string, unknown>, from: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(from)) {
      if (isObj(v) && isObj(into[k])) merge(into[k] as Record<string, unknown>, v)
      else into[k] = structuredClone(v)
    }
  }
  for (const l of loadConfig({ projectRoot, env: {} }).layers) if (l.name !== "env" && l.name !== "cli") merge(out, l.data)
  return out
}

function members(raw: unknown): TeamFileMember[] {
  if (!Array.isArray(raw)) return []
  const out: TeamFileMember[] = []
  for (const r of raw) {
    if (!isObj(r)) continue
    const m: TeamFileMember = {}
    for (const k of ["role", "adapter", "model", "label", "recipe"] as const) if (typeof r[k] === "string" && r[k]) m[k] = r[k] as string
    if (Array.isArray(r.skills)) m.skills = r.skills.filter((x): x is string => typeof x === "string")
    if (typeof r.count === "number") m.count = Math.min(10, Math.max(1, Math.round(r.count)))
    out.push(m)
  }
  return out
}

function roleEntry(r: Role): TeamFileRole {
  const out: TeamFileRole = {}
  for (const k of ["description", "prompt", "tier", "access", "adapter", "model", "acceptance"] as const) {
    const v = r[k]
    if (typeof v === "string" && v) out[k] = v
  }
  if (r.skills?.length) out.skills = [...r.skills]
  return out
}

/** Build the portable file for team `name` (nothing is written). */
export function exportTeam(projectRoot: string, name: string, config?: BatonConfig): TeamFile {
  const loaded = config ?? loadConfig({ projectRoot }).config
  const raw = rawMerged(projectRoot)
  const teams = isObj(raw.teams) ? raw.teams : {}
  const list = members(teams[name] ?? loaded.teams[name])
  if (!list.length) {
    const known = Object.keys({ ...loaded.teams, ...teams })
    throw new Error(`no team "${name}"${known.length ? ` (saved teams: ${known.join(", ")})` : " — save one with /team save <name> in the app"}`)
  }
  const notes: string[] = []
  const allRoles = loadRoles(projectRoot, loaded)
  const roles: Record<string, TeamFileRole> = {}
  const skillNames = new Set<string>()
  for (const m of list) for (const s of m.skills ?? []) skillNames.add(s.toLowerCase())
  for (const m of list) {
    const r = m.role ? allRoles.get(m.role.toLowerCase()) : undefined
    if (!r) continue
    for (const s of r.skills ?? []) skillNames.add(s.toLowerCase())
    if (r.source !== "builtin") roles[r.name] = roleEntry(r)
  }
  const catalog = loadSkills(projectRoot, { ...loaded, skills: { ...loaded.skills, builtin: true } })
  const installed = listInstalledSkills(projectRoot)
  const skills: TeamFileSkill[] = []
  for (const n of [...skillNames].sort()) {
    const s = catalog.get(n)
    if (!s) {
      notes.push(`skill ${n} is not installed here: not included`)
      continue
    }
    if (s.source === "builtin") continue
    const lock = installed.find((x) => x.name === n && (x.scope === "project" ? s.source === "project" : s.source === "user"))
    if (lock && !lock.modified && lock.entry.sha && !lock.entry.url.startsWith("team:") && !/^(\/|[A-Za-z]:)/.test(lock.entry.url)) {
      skills.push({ name: n, git: { url: lock.entry.url, ...(lock.entry.ref ? { ref: lock.entry.ref } : {}), sha: lock.entry.sha, path: lock.entry.path } })
      continue
    }
    const { files, skipped } = readSkillFolderText(s.dir)
    if (skipped.length) notes.push(`skill ${n}: binary files left out (${skipped.join(", ")})`)
    skills.push({ name: n, files })
  }
  const agents: Record<string, Record<string, unknown>> = {}
  const rawAgents = isObj(raw.agents) ? raw.agents : {}
  for (const m of list) {
    const a = m.adapter
    if (a && isObj(rawAgents[a])) agents[a] = redactConfigValue(rawAgents[a]) as Record<string, unknown>
  }
  return {
    baton_team: TEAM_FILE_VERSION,
    name,
    exported: new Date().toISOString(),
    members: list,
    roles,
    skills,
    config: Object.keys(agents).length ? { agents } : {},
    ...(notes.length ? { notes } : {}),
  }
}

export function serializeTeamFile(t: TeamFile): string {
  return `${JSON.stringify(t, null, 2)}\n`
}

/** Read and check a team file (shape only; nothing is trusted from it). */
export function parseTeamFile(text: string): TeamFile {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error("not a Baton team file (expected JSON from baton team export)")
  }
  if (!isObj(raw) || typeof raw.baton_team !== "number") throw new Error("not a Baton team file (no baton_team version)")
  if (raw.baton_team > TEAM_FILE_VERSION)
    throw new Error(`team file version ${raw.baton_team} is newer than this Baton understands (${TEAM_FILE_VERSION}): update Baton`)
  const name = typeof raw.name === "string" ? raw.name : ""
  if (!NAME.test(name)) throw new Error(`bad team name in file: ${JSON.stringify(raw.name)}`)
  const list = members(raw.members)
  if (!list.length) throw new Error("the team file has no members")
  const roles: Record<string, TeamFileRole> = {}
  if (isObj(raw.roles))
    for (const [n, r] of Object.entries(raw.roles)) {
      if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(n) || !isObj(r)) throw new Error(`bad role in team file: ${n}`)
      const e: TeamFileRole = {}
      for (const k of ["description", "prompt", "tier", "access", "adapter", "model", "acceptance"] as const)
        if (typeof r[k] === "string") e[k] = r[k] as string
      if (Array.isArray(r.skills)) e.skills = r.skills.filter((x): x is string => typeof x === "string")
      roles[n] = e
    }
  const skills: TeamFileSkill[] = []
  for (const s of Array.isArray(raw.skills) ? raw.skills : []) {
    if (!isObj(s) || typeof s.name !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(s.name)) throw new Error("bad skill in team file")
    if (isObj(s.git) && typeof s.git.url === "string" && typeof s.git.sha === "string")
      skills.push({
        name: s.name,
        git: {
          url: s.git.url,
          sha: s.git.sha,
          path: typeof s.git.path === "string" ? s.git.path : "",
          ...(typeof s.git.ref === "string" ? { ref: s.git.ref } : {}),
        },
      })
    else if (isObj(s.files) && Object.values(s.files).every((x) => typeof x === "string"))
      skills.push({ name: s.name, files: s.files as Record<string, string> })
    else throw new Error(`skill ${s.name} in team file has neither git nor files`)
  }
  const agents: Record<string, Record<string, unknown>> = {}
  if (isObj(raw.config) && isObj(raw.config.agents)) for (const [n, a] of Object.entries(raw.config.agents)) if (NAME.test(n) && isObj(a)) agents[n] = a
  return {
    baton_team: raw.baton_team,
    name,
    ...(typeof raw.exported === "string" ? { exported: raw.exported } : {}),
    members: list,
    roles,
    skills,
    config: Object.keys(agents).length ? { agents } : {},
    ...(Array.isArray(raw.notes) ? { notes: raw.notes.filter((x): x is string => typeof x === "string") } : {}),
  }
}

/** Flatten a profile into dotted keys, without the redacted values (you fill those in yourself). */
function profileKeys(prefix: string, v: Record<string, unknown>): [string, unknown][] {
  const out: [string, unknown][] = []
  for (const [k, x] of Object.entries(v)) {
    const p = `${prefix}.${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)}`
    if (x === REDACTED) continue
    if (isObj(x)) out.push(...profileKeys(p, x))
    else out.push([p, x])
  }
  return out
}

function hasRedacted(v: unknown): boolean {
  return v === REDACTED || (Array.isArray(v) ? v.some(hasRedacted) : isObj(v) ? Object.values(v).some(hasRedacted) : false)
}

/** What an import would write, for the confirmation. */
export function describeTeamImport(t: TeamFile, projectRoot: string): string[] {
  const lines = [`team ${t.name}: ${t.members.map((m) => `${m.count && m.count > 1 ? `${m.count}× ` : ""}${m.role ?? m.adapter ?? "worker"}`).join(", ")}`]
  const cfg = loadConfig({ projectRoot }).config
  if (cfg.teams[t.name]) lines.push(`  replaces the saved team ${t.name}`)
  for (const [n, r] of Object.entries(t.roles))
    lines.push(
      `  role ${n} → .baton/roles/${n}.md${existsSync(join(projectRoot, ".baton", "roles", `${n}.md`)) ? " (replaces yours)" : ""}${r.acceptance ? ` · acceptance: ${r.acceptance} (runs only after baton trust)` : ""}`,
    )
  const dir = skillsDirFor("project", projectRoot)
  for (const s of t.skills) {
    const replaces = existsSync(join(dir, s.name)) ? " (replaces the installed one)" : ""
    if ("git" in s) lines.push(`  skill ${s.name} ← ${sourceLabel(s.git)} @ ${s.git.sha.slice(0, 12)}${s.git.path ? ` (${s.git.path})` : ""}${replaces}`)
    else lines.push(`  skill ${s.name} (in the file: ${Object.keys(s.files).join(", ")})${replaces}`)
  }
  for (const [n, a] of Object.entries(t.config.agents ?? {})) {
    if (cfg.agents[n]) lines.push(`  agents.${n}: you already have it, kept as is`)
    else
      lines.push(
        `  agents.${n} → .baton/config.toml${hasRedacted(a) ? " · secrets were redacted: set them yourself" : ""}${a.command ? " · its command runs only after baton trust" : ""}`,
      )
  }
  for (const n of t.notes ?? []) lines.push(`  note: ${n}`)
  return lines
}

/** Write everything the team file carries into the project. Returns what was written. */
export async function applyTeamImport(t: TeamFile, projectRoot: string, from: string): Promise<string[]> {
  const done: string[] = []
  // skills first: a git source that can't be fetched stops the import before anything else changes
  for (const s of t.skills) {
    if ("git" in s) {
      const plan = await planSkillInstall({ url: s.git.url, ref: s.git.sha }, { projectRoot, scope: "project", path: s.git.path, name: s.name })
      // pinned to the exported commit; updates follow the ref it was installed from
      const { ref: _pinned, ...rest } = plan.source
      plan.source = s.git.ref ? { ...rest, ref: s.git.ref } : rest
      applySkillInstall(plan)
    } else installEmbeddedSkill({ projectRoot, scope: "project", name: s.name, files: s.files, from: `team:${basename(from)}` })
    done.push(`skill ${s.name}`)
  }
  const rolesDir = join(projectRoot, ".baton", "roles")
  for (const [n, r] of Object.entries(t.roles)) {
    mkdirSync(rolesDir, { recursive: true })
    const header: Record<string, unknown> = {}
    for (const k of ["description", "tier", "access", "adapter", "model", "acceptance"] as const) if (r[k]) header[k] = r[k]
    if (r.skills?.length) header.skills = r.skills
    const yaml = Object.entries(header)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join("\n")
    writeFileSync(join(rolesDir, `${n}.md`), `---\n${yaml}\n---\n${r.prompt ?? ""}\n`)
    done.push(`role ${n}`)
  }
  const path = projectPaths(projectRoot).config
  mkdirSync(join(path, ".."), { recursive: true })
  let text = existsSync(path) ? readFileSync(path, "utf8") : ""
  const have = loadConfig({ projectRoot }).config.agents
  for (const [n, a] of Object.entries(t.config.agents ?? {})) {
    if (have[n]) continue
    for (const [k, v] of profileKeys(`agents.${n}`, a)) text = setTomlValue(text, k, v)
    done.push(`agents.${n}`)
  }
  text = setTomlValue(text, `teams.${t.name}`, t.members)
  writeFileSync(path, text)
  done.push(`team ${t.name}`)
  return done
}
