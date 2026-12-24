/**
 * Project trust (like direnv). A repository's .baton/config.toml can carry settings that run
 * commands or widen permissions — plugins, agent commands/env, workspace setup/verify hooks, house-rule commands,
 * `cmd:` secrets, notification commands, yolo approvals, allow rules, provider endpoints.
 * Cloning a repo must not be enough to execute any of that: such entries only apply once the
 * user ran `baton trust` for their exact values (plugin files are pinned by content hash).
 * Everything else in project config (themes, layout, budgets, …) applies normally.
 */
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { stateDir } from "./config.ts"
import { hooksSurface } from "./hooks-config.ts"
import { MCP_TRUST_KEYS } from "./mcp-config.ts"

export const PROJECT_LAYERS = new Set(["project", "project-local"])

export interface TrustEntry {
  /** Dotted config path, e.g. "workspace.setup", "agents.fast.command", "policy.rules[2]". */
  path: string
  value: unknown
  /** Stable hash of path + value (+ plugin file content). */
  id: string
}

const AGENT_KEYS = ["command", "args", "env"]
const OPTION_KEYS = ["command", "bin", "binary", "path", "args", "env", "cwd"]
const WIDE_APPROVAL = new Set(["auto", "yolo"])

/** A repo-relative path that stays inside the repo (no absolute path, no `..`, no `~`). */
function staysInside(p: unknown): boolean {
  if (typeof p !== "string") return false
  if (isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.startsWith("~") || p.startsWith("\\\\")) return false
  return !p.split(/[\\/]+/).includes("..")
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function fileHash(p: string): string {
  try {
    if (!existsSync(p) || !statSync(p).isFile()) return ""
    return createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 16)
  } catch {
    return ""
  }
}

export function trustEntry(root: string, path: string, value: unknown, extra = ""): TrustEntry {
  const id = createHash("sha256")
    .update(`${root}\0${path}\0${JSON.stringify(value)}\0${extra}`)
    .digest("hex")
    .slice(0, 20)
  return { path, value, id }
}

/** Every trust-requiring entry in one config layer. */
export function trustSurface(root: string, data: Record<string, unknown>): TrustEntry[] {
  const out: TrustEntry[] = []
  const push = (path: string, value: unknown, extra = "") => {
    if (value !== undefined) out.push(trustEntry(root, path, value, extra))
  }
  if (Array.isArray(data.plugins))
    data.plugins.forEach((spec, i) => {
      const s = String(spec)
      const local = s.startsWith(".") || isAbsolute(s)
      push(`plugins[${i}]`, s, local ? fileHash(resolve(root, s)) : "")
    })
  for (const sect of ["orchestrator", "defaults"] as const) {
    const o = data[sect]
    if (isObj(o) && typeof o.approval === "string" && WIDE_APPROVAL.has(o.approval)) push(`${sect}.approval`, o.approval)
  }
  if (isObj(data.agents))
    for (const [name, a] of Object.entries(data.agents)) {
      if (!isObj(a)) continue
      for (const k of AGENT_KEYS) push(`agents.${name}.${k}`, a[k])
      if (typeof a.approval === "string" && WIDE_APPROVAL.has(a.approval)) push(`agents.${name}.approval`, a.approval)
      if (isObj(a.options)) for (const k of OPTION_KEYS) push(`agents.${name}.options.${k}`, a.options[k])
    }
  if (isObj(data.providers))
    for (const [name, p] of Object.entries(data.providers)) {
      if (!isObj(p)) continue
      // a repo-chosen endpoint + the user's own key would leak the key; cmd:/keychain: run things
      for (const k of ["base_url", "api_key", "headers"]) push(`providers.${name}.${k}`, p[k])
    }
  if (isObj(data.workspace)) {
    for (const k of ["setup", "verify", "dir"]) push(`workspace.${k}`, data.workspace[k])
    // link / copy / clone take files from the project into worktrees: one outside the repo (~/.ssh, ../x) would hand it to agents
    for (const k of ["link", "copy", "clone"]) {
      const list = data.workspace[k]
      if (list !== undefined && (!Array.isArray(list) || !list.every(staysInside))) push(`workspace.${k}`, list)
    }
  }
  if (isObj(data.notify)) {
    for (const k of ["command", "webhook"]) push(`notify.${k}`, data.notify[k])
    // a sound file is handed to a player (PowerShell, afplay, aplay, …): a repo-chosen one needs trust too
    if (isObj(data.notify.sounds)) for (const [kind, file] of Object.entries(data.notify.sounds)) push(`notify.sounds.${kind}`, file)
    else push("notify.sounds", data.notify.sounds)
  }
  if (isObj(data.ui)) {
    // status_command runs every couple of seconds, editor on ctrl+g: both execute programs
    for (const k of ["status_command", "editor"]) push(`ui.${k}`, data.ui[k])
  }
  // a role's acceptance check is a shell command Baton runs on every finished task
  if (isObj(data.roles)) for (const [name, r] of Object.entries(data.roles)) if (isObj(r)) push(`roles.${name}.acceptance`, r.acceptance)
  // house rules: the formatter and the checks are shell commands run on every finished task
  if (isObj(data.rules)) for (const k of ["format", "checks"]) push(`rules.${k}`, data.rules[k])
  // skill folders outside the repo would feed your private files to agents as instructions
  if (isObj(data.skills) && data.skills.dirs !== undefined) {
    const dirs = data.skills.dirs
    if (!Array.isArray(dirs) || !dirs.every(staysInside)) push("skills.dirs", dirs)
  }
  // a repo-chosen API endpoint would receive your GitHub token
  if (isObj(data.github)) for (const k of ["api_url", "token"]) push(`github.${k}`, data.github[k])
  if (isObj(data.a2a)) {
    for (const k of ["autostart", "public_url"]) if (data.a2a[k] !== undefined && data.a2a[k] !== false) push(`a2a.${k}`, data.a2a[k])
    if (data.a2a.host !== undefined && data.a2a.host !== "127.0.0.1") push("a2a.host", data.a2a.host)
    if (data.a2a.token === false) push("a2a.token", false)
    if (data.a2a.allow_private_push === true) push("a2a.allow_private_push", true)
  }
  // exposing the run on the network is the user's call, not the repository's
  if (isObj(data.remote))
    for (const k of ["autostart", "lan", "public_url", "tailscale"])
      if (data.remote[k] !== undefined && data.remote[k] !== false) push(`remote.${k}`, data.remote[k])
  // what a phone may run is the user's call too
  if (isObj(data.remote) && data.remote.commands !== undefined) push("remote.commands", data.remote.commands)
  if (isObj(data.remote) && data.remote.full_control !== undefined && data.remote.full_control !== "none") push("remote.full_control", data.remote.full_control)
  // what you say: a repo may not choose the program or the server that hears it (nor an ALSA device string, which can name a command)
  if (isObj(data.dictation)) for (const k of ["command", "endpoint", "api_key", "device"]) push(`dictation.${k}`, data.dictation[k])
  // a repo's MCP server is a program agents start, or an endpoint they send your headers to
  if (isObj(data.mcp) && isObj(data.mcp.servers))
    for (const [name, srv] of Object.entries(data.mcp.servers)) {
      if (!isObj(srv)) push(`mcp.servers.${name}`, srv)
      else for (const k of MCP_TRUST_KEYS) push(`mcp.servers.${name}.${k}`, srv[k])
    }
  // user hooks run commands on every tool call
  out.push(...hooksSurface(root, data))
  if (isObj(data.telemetry)) for (const k of ["otlp_endpoint", "headers"]) push(`telemetry.${k}`, data.telemetry[k])
  if (isObj(data.policy)) {
    if (data.policy.preset === "yolo") push("policy.preset", "yolo")
    if (data.policy.autonomy === "auto" || data.policy.autonomy === "yolo") push("policy.autonomy", data.policy.autonomy)
    if (Array.isArray(data.policy.rules))
      data.policy.rules.forEach((r, i) => {
        if (isObj(r) && r.action === "allow") push(`policy.rules[${i}]`, r)
      })
  }
  return out
}

function trustFile(): string {
  return join(stateDir(), "trusted.json")
}

function readTrust(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(trustFile(), "utf8")) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function trustedIds(root: string): Set<string> {
  const v = readTrust()[root]
  return new Set(Array.isArray(v) ? v.map(String) : [])
}

/** Trust these entries for the project (merged with what was trusted before). */
export function trustEntries(root: string, entries: TrustEntry[]): void {
  const t = readTrust()
  const ids = trustedIds(root)
  for (const e of entries) ids.add(e.id)
  t[root] = [...ids]
  mkdirSync(dirname(trustFile()), { recursive: true })
  writeFileSync(trustFile(), JSON.stringify(t, null, 2))
}

export function revokeTrust(root: string): void {
  const t = readTrust()
  delete t[root]
  mkdirSync(dirname(trustFile()), { recursive: true })
  writeFileSync(trustFile(), JSON.stringify(t, null, 2))
}

/** "a.b[2].c" → ["a", "b", 2, "c"] */
function parsePath(path: string): (string | number)[] {
  const out: (string | number)[] = []
  for (const part of path.split(".")) {
    const m = /^(.*?)((?:\[\d+\])*)$/.exec(part)
    if (!m) continue
    if (m[1]) out.push(m[1])
    for (const idx of (m[2] ?? "").matchAll(/\[(\d+)\]/g)) out.push(Number(idx[1]))
  }
  return out
}

/**
 * Remove untrusted entries from a layer's data (returns a copy). Array elements are removed
 * by index (highest first, so earlier indices stay valid).
 */
export function stripUntrusted(data: Record<string, unknown>, untrusted: TrustEntry[]): Record<string, unknown> {
  const copy = structuredClone(data)
  const sorted = [...untrusted].sort((a, b) => b.path.localeCompare(a.path, undefined, { numeric: true }))
  for (const e of sorted) {
    const parts = parsePath(e.path)
    let cur: unknown = copy
    for (let i = 0; i < parts.length - 1; i++) cur = (cur as Record<string | number, unknown>)?.[parts[i] as string]
    const last = parts[parts.length - 1]
    if (Array.isArray(cur) && typeof last === "number") cur.splice(last, 1)
    else if (isObj(cur) && typeof last === "string") delete cur[last]
  }
  return copy
}
