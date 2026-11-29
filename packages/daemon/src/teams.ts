/**
 * Team templates: `/team save <name>` writes the workers running now (role, adapter, model,
 * label, skills — identical ones folded into `count`) and the recipe this run used into the
 * project config's [teams]; `/team <name> [task]` starts that team again; the list shows each
 * team's track record from the scorecards.
 *
 *   [teams]
 *   web = [{ role = "frontend", adapter = "claude", model = "opus", recipe = "implement-review" }, { role = "tester", adapter = "codex", count = 2 }]
 *
 * The recipe sits on the first member (a team is a list of members). Keys newer than the config
 * schema (model, skills, recipe) are read from the TOML itself, so they work either way.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { projectPaths, type ScoreRow, setTomlValue } from "@batonsh/kernel"
import { forgetRawConfig, rawConfig } from "./extra-config.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"
import { getScorecards } from "./scores.ts"

export interface TeamMemberSpec {
  role?: string
  adapter?: string
  model?: string
  label?: string
  skills?: string[]
  count?: number
  recipe?: string
}

export interface TeamSpec {
  name: string
  members: TeamMemberSpec[]
  recipe?: string
}

const NAME = /^[A-Za-z0-9_-]{1,40}$/

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined
}

function member(raw: unknown): TeamMemberSpec | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const r = raw as Record<string, unknown>
  const m: TeamMemberSpec = {}
  for (const k of ["role", "adapter", "model", "label", "recipe"] as const) {
    const v = str(r[k])
    if (v) m[k] = v
  }
  if (Array.isArray(r.skills)) {
    const s = r.skills.filter((x): x is string => typeof x === "string" && !!x.trim())
    if (s.length) m.skills = s
  }
  if (typeof r.count === "number" && Number.isFinite(r.count)) m.count = Math.min(10, Math.max(1, Math.round(r.count)))
  return m
}

/** Every saved team: the raw TOML wins (it keeps model / skills / recipe), the parsed config fills in. */
export function readTeams(rt: Runtime): TeamSpec[] {
  const raw = rawConfig(rt.projectRoot, rt.config).teams
  const merged: Record<string, unknown> = { ...(rt.config.teams ?? {}) }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) Object.assign(merged, raw)
  const out: TeamSpec[] = []
  for (const [name, list] of Object.entries(merged)) {
    if (!Array.isArray(list)) continue
    const members = list.map(member).filter((m): m is TeamMemberSpec => !!m)
    if (!members.length) continue
    const recipe = members.find((m) => m.recipe)?.recipe
    out.push({ name, members, ...(recipe ? { recipe } : {}) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** The live workers as team members (identical ones folded into a count). */
export function currentMembers(rt: Runtime): TeamMemberSpec[] {
  const workers = [...rt.agents.values()].filter((a) => !a.closing && !a.info.isOrchestrator && !isTransient(a))
  const out: TeamMemberSpec[] = []
  const keyOf = (m: TeamMemberSpec) => JSON.stringify([m.role, m.adapter, m.model, m.label, m.skills])
  const seen = new Map<string, TeamMemberSpec>()
  for (const a of workers) {
    const m: TeamMemberSpec = { adapter: a.info.adapter }
    if (a.info.role) m.role = a.info.role
    if (a.info.model) m.model = a.info.model
    if (a.info.label && a.info.label !== a.info.role) m.label = a.info.label
    if (a.info.skills?.length) m.skills = [...a.info.skills]
    const k = keyOf(m)
    const prev = seen.get(k)
    if (prev) prev.count = (prev.count ?? 1) + 1
    else {
      seen.set(k, m)
      out.push(m)
    }
  }
  return out
}

/** Agents Baton started for itself (poll answerers, loop reviewers): not part of a team. */
function isTransient(a: AgentRuntime): boolean {
  return a.info.label === "poll" || /^review /.test(a.info.label ?? "")
}

/** `[{ role = "x", count = 2 }]` — an inline array of inline tables (stays on one line in [teams]). */
export function inlineMembers(members: TeamMemberSpec[]): string {
  const scalar = (v: unknown): string => (Array.isArray(v) ? `[${v.map(scalar).join(", ")}]` : typeof v === "number" ? String(v) : JSON.stringify(String(v)))
  const order: (keyof TeamMemberSpec)[] = ["role", "adapter", "model", "label", "skills", "count", "recipe"]
  return `[${members
    .map((m) => {
      const parts = order.filter((k) => m[k] !== undefined && !(k === "count" && m.count === 1)).map((k) => `${k} = ${scalar(m[k])}`)
      return `{ ${parts.join(", ")} }`
    })
    .join(", ")}]`
}

const PLACEHOLDER = "__baton_team_placeholder__"

/** JSON with object keys sorted: compares parsed TOML regardless of key order. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  )
}

/** Write team `name` into the project's .baton/config.toml (comments and layout kept). Returns the file. */
export function writeTeam(projectRoot: string, name: string, members: TeamMemberSpec[]): string {
  if (!NAME.test(name)) throw new Error("team names are letters, digits, - and _ (up to 40)")
  const path = projectPaths(projectRoot).config
  mkdirSync(dirname(path), { recursive: true })
  const text = existsSync(path) ? readFileSync(path, "utf8") : ""
  const clean = members.map((m) => Object.fromEntries(Object.entries(m).filter(([k, v]) => v !== undefined && !(k === "count" && v === 1))))
  // the line editor writes a placeholder; the inline array goes in its place (verified by parsing)
  let next = setTomlValue(text, `teams.${name}`, PLACEHOLDER).replace(JSON.stringify(PLACEHOLDER), inlineMembers(members))
  try {
    const teams = (Bun.TOML.parse(next) as Record<string, unknown>).teams as Record<string, unknown> | undefined
    if (canonical(teams?.[name]) !== canonical(clean)) throw new Error("mismatch")
  } catch {
    next = setTomlValue(text, `teams.${name}`, clean)
  }
  writeFileSync(path, next)
  return path
}

export function removeTeam(projectRoot: string, name: string): boolean {
  const path = projectPaths(projectRoot).config
  if (!existsSync(path)) return false
  const text = readFileSync(path, "utf8")
  const next = setTomlValue(text, `teams.${name}`, undefined)
  if (next === text) return false
  writeFileSync(path, next)
  return true
}

/** Save the live team (and the recipe this run used) as `name`. */
export function saveTeam(rt: Runtime, name: string, recipe?: string): { path: string; members: TeamMemberSpec[] } {
  const members = currentMembers(rt)
  if (!members.length) throw new Error("no workers running to save — start some first (/spawn, /recipe …)")
  if (recipe) members[0] = { ...members[0], recipe }
  const path = writeTeam(rt.projectRoot, name, members)
  forgetRawConfig(rt.config)
  // the parsed config learns it at once (the schema's fields; the rest is read from the file)
  rt.config.teams = {
    ...rt.config.teams,
    [name]: members.map((m) => ({
      count: m.count ?? 1,
      ...(m.role ? { role: m.role } : {}),
      ...(m.adapter ? { adapter: m.adapter } : {}),
      ...(m.label ? { label: m.label } : {}),
    })),
  }
  return { path, members }
}

export interface TeamScore {
  /** Weighted smoothed success rate 0..1 over the members with a track record. */
  score?: number
  /** Agents in the scorecards behind it. */
  agents: number
  costPerSuccess?: number
}

/** A team's track record: its members' scorecards (adapter · model, all task kinds), weighted by count. */
export function teamScore(rows: readonly ScoreRow[], members: TeamMemberSpec[]): TeamScore {
  let weight = 0
  let sum = 0
  let agents = 0
  let cost = 0
  let successes = 0
  for (const m of members) {
    const all = rows.filter((r) => r.kind === "all" && (!m.adapter || r.adapter === m.adapter))
    const row = all.find((r) => r.model === m.model) ?? (m.model ? undefined : all[0]) ?? all.find((r) => !r.model)
    if (!row) continue
    const n = m.count ?? 1
    weight += n
    sum += row.score * n
    agents += row.agents
    cost += row.costUsd
    successes += row.merged + row.approved
  }
  return { ...(weight ? { score: sum / weight } : {}), agents, ...(successes ? { costPerSuccess: cost / successes } : {}) }
}

export function describeMembers(members: TeamMemberSpec[]): string {
  return members
    .map((m) => {
      const who = [m.role, m.adapter && m.adapter !== m.role ? m.adapter : undefined, m.model].filter(Boolean).join(" · ") || "worker"
      return `${(m.count ?? 1) > 1 ? `${m.count}× ` : ""}${who}${m.skills?.length ? ` [${m.skills.join(", ")}]` : ""}`
    })
    .join(", ")
}

/** "web     2× frontend · claude, tester · codex · recipe implement-review · score 72% · $0.41/success (9 agents)" */
export function teamLines(rt: Runtime): string[] {
  const rows = getScorecards(rt)
  return readTeams(rt).map((t) => {
    const s = teamScore(rows, t.members)
    const score =
      s.score !== undefined
        ? ` · score ${Math.round(s.score * 100)}%${s.costPerSuccess !== undefined ? ` · $${s.costPerSuccess.toFixed(2)}/success` : ""} (${s.agents} agents)`
        : " · no track record yet"
    return `${t.name.padEnd(12)} ${describeMembers(t.members)}${t.recipe ? ` · recipe ${t.recipe}` : ""}${score}`
  })
}

const recipes = new WeakMap<Runtime, string>()

/** The recipe this run used last (/recipe): saved with the team. */
export function noteRecipe(rt: Runtime, name: string): void {
  recipes.set(rt, name)
}

export function recipeUsed(rt: Runtime): string | undefined {
  return recipes.get(rt)
}
