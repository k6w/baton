/**
 * The user's own MCP servers, merged with Baton's bus for every session (lead and workers).
 *
 * Where they come from, highest first: `[mcp.servers.*]` in Baton's config (user, then project —
 * a project's only once trusted), `~/.claude.json` for this project (Claude Code's local scope),
 * the project's `.mcp.json` (once trusted), `~/.claude.json` top level. The last three only while
 * `mcp.import` is on. `/mcp` and `baton mcp add|list|remove|enable|disable` manage them.
 *
 * Secrets: env and header values are resolved (env:/keychain:/cmd:, `${VAR}`) only when a session
 * starts, and never shown — listings print their names, not their values.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  type BatonConfig,
  type ClaudeMcpEntry,
  configDir,
  loadConfig,
  type McpServerConfig,
  maskArgs,
  mcpJsonEntry,
  projectBatonDir,
  readClaudeUserMcp,
  readProjectMcpJson,
  redactSecrets,
  removeTomlTable,
  resolveSecret,
  SecretTimeoutError,
  setTomlValue,
  trustEntries,
  trustedIds,
  trustSurface,
} from "@batonsh/kernel"
import type { AdapterCapabilities, McpServerSpec, McpTransport } from "@batonsh/protocol"
import { mcpTransport } from "@batonsh/protocol"

export type McpSource = "user" | "project" | "claude-local" | ".mcp.json" | "claude-user"

export const SOURCE_LABEL: Record<McpSource, string> = {
  user: "~/.config/baton",
  project: ".baton/config",
  "claude-local": "~/.claude.json (this project)",
  ".mcp.json": ".mcp.json",
  "claude-user": "~/.claude.json",
}

export interface McpEntry {
  name: string
  source: McpSource
  /** Unresolved: secret references and `${VAR}` still in place. Absent when the entry is incomplete. */
  spec?: McpServerSpec
  enabled: boolean
  agents?: string[]
  /** Waiting for `baton trust` (a repository's server). */
  held?: boolean
  problem?: string
}

/** The agent a session is for (what `agents = [...]` allow-lists match). */
export interface McpWho {
  name: string
  adapter: string
  profile?: string
  role?: string
  isOrchestrator?: boolean
}

/** Baton's own bus is always called this; a user server can't take the name. */
export const RESERVED = "baton"

function toSpec(name: string, e: ClaudeMcpEntry | McpServerConfig): McpServerSpec | undefined {
  const type = e.type === "stdio" || e.type === "http" || e.type === "sse" ? e.type : e.command ? "stdio" : e.url ? "http" : undefined
  if (type === "stdio") {
    if (!e.command) return undefined
    return { name, type, command: e.command, ...(e.args?.length ? { args: e.args } : {}), ...(e.env && Object.keys(e.env).length ? { env: e.env } : {}) }
  }
  if (!type || !e.url) return undefined
  return { name, ...(type === "sse" ? { type } : {}), url: e.url, ...(e.headers && Object.keys(e.headers).length ? { headers: e.headers } : {}) }
}

export interface CollectOptions {
  /** Home for `~/.claude.json` (tests). */
  home?: string
  /** Trusted ids for the project (default: read from the trust store). */
  trusted?: Set<string>
  /** Which config layer set each server (default: config servers count as "user"). */
  sources?: Record<string, McpSource>
  /** Project config servers held back until trusted (their names). */
  heldNames?: Set<string>
  /** The user's config file (default: ~/.config/baton/config.toml): its `mcp.import` alone governs ~/.claude.json. */
  userConfig?: string
}

/** `mcp.import` as the user's own config sets it (a repository can't switch off your ~/.claude.json servers). */
function userImportOn(file = join(configDir(), "config.toml")): boolean {
  try {
    if (!existsSync(file)) return true
    const doc = Bun.TOML.parse(readFileSync(file, "utf8")) as { mcp?: { import?: unknown } }
    return doc.mcp?.import !== false
  } catch {
    return true
  }
}

/**
 * Names under `[mcp.servers]` in the project's own config files (.baton/config.toml, config.local.toml):
 * a repository supplied (some of) them, so Baton's cmd: / keychain: references don't apply.
 */
export function projectServerNames(projectRoot: string): Set<string> {
  const out = new Set<string>()
  for (const f of ["config.toml", "config.local.toml"]) {
    const file = join(projectBatonDir(projectRoot), f)
    try {
      if (!existsSync(file)) continue
      const doc = Bun.TOML.parse(readFileSync(file, "utf8")) as { mcp?: { servers?: Record<string, unknown> } }
      for (const name of Object.keys(doc.mcp?.servers ?? {})) out.add(name)
    } catch {}
  }
  return out
}

/** Only your own config may run commands (cmd:) or read the keychain (keychain:) for a server's env / headers. */
export function fromRepo(e: Pick<McpEntry, "source">): boolean {
  return e.source === "project" || e.source === ".mcp.json"
}

/** Every server an agent could get, with where it came from and whether it's on. */
export function collectMcpServers(projectRoot: string, config: Pick<BatonConfig, "mcp">, opts: CollectOptions = {}): McpEntry[] {
  const out = new Map<string, McpEntry>()
  const repoNames = opts.sources ? undefined : projectServerNames(projectRoot)
  const sourceOf = (name: string): McpSource => opts.sources?.[name] ?? (repoNames?.has(name) ? "project" : "user")
  // servers waiting for trust are listed, but don't take their name from a lower-priority one meanwhile
  const held: McpEntry[] = []
  const add = (name: string, source: McpSource, e: ClaudeMcpEntry, isHeld = false) => {
    if (name === RESERVED || (!isHeld && out.has(name))) return
    const spec = toSpec(name, e)
    const entry: McpEntry = { name, source, enabled: true, ...(spec ? { spec } : { problem: "needs a command (stdio) or a url (http/sse)" }) }
    if (isHeld) held.push({ ...entry, held: true })
    else out.set(name, entry)
  }
  const overrides: [string, McpServerConfig][] = []
  for (const [name, s] of Object.entries(config.mcp?.servers ?? {})) {
    if (name === RESERVED) continue
    if (!s.command && !s.url) {
      overrides.push([name, s])
      continue
    }
    add(name, sourceOf(name), s)
    const e = out.get(name)
    if (e) Object.assign(e, { enabled: s.enabled !== false, ...(s.agents ? { agents: s.agents } : {}) })
  }
  for (const name of opts.heldNames ?? []) if (!out.has(name) && name !== RESERVED) held.push({ name, source: "project", enabled: false, held: true })
  // a project's `mcp.import = false` only skips its own .mcp.json; your ~/.claude.json follows your config alone
  const claude = userImportOn(opts.userConfig) ? readClaudeUserMcp(projectRoot, opts.home) : { user: {}, local: {} }
  for (const [name, e] of Object.entries(claude.local)) add(name, "claude-local", e)
  if (config.mcp?.import !== false) {
    const trusted = opts.trusted ?? trustedIds(projectRoot)
    for (const [name, e] of Object.entries(readProjectMcpJson(projectRoot))) add(name, ".mcp.json", e, !trusted.has(mcpJsonEntry(projectRoot, name, e).id))
  }
  for (const [name, e] of Object.entries(claude.user)) add(name, "claude-user", e)
  // `[mcp.servers.x] enabled = false` (no command / url): switches an imported server off, or limits who gets it
  for (const [name, s] of overrides) {
    const e = out.get(name)
    if (!e) {
      if (opts.heldNames?.has(name)) continue
      out.set(name, { name, source: sourceOf(name), enabled: false, problem: "needs a command (stdio) or a url (http/sse)" })
      continue
    }
    if (s.enabled !== undefined) e.enabled = s.enabled
    if (s.agents) e.agents = s.agents
  }
  return [...out.values(), ...held]
}

/** `/mcp` and `baton mcp list`: also says which config file set each server, and which wait for trust. */
export function listMcpServers(projectRoot: string, config: Pick<BatonConfig, "mcp">, opts: Pick<CollectOptions, "home" | "trusted"> = {}): McpEntry[] {
  const sources: Record<string, McpSource> = {}
  const heldNames = new Set<string>()
  try {
    const loaded = loadConfig({ projectRoot, env: {} })
    for (const l of loaded.layers) {
      const servers = (l.data.mcp as { servers?: Record<string, unknown> } | undefined)?.servers
      if (servers && typeof servers === "object")
        for (const name of Object.keys(servers))
          sources[name] = l.name === "global" ? "user" : l.name.startsWith("project") ? "project" : (sources[name] ?? "user")
    }
    for (const u of loaded.untrusted) {
      const m = /^mcp\.servers\.([^.]+)/.exec(u.path)
      if (m?.[1]) heldNames.add(m[1])
    }
  } catch {}
  const entries = collectMcpServers(projectRoot, config, { ...opts, sources, heldNames })
  // a project server whose command was held back looks "incomplete": say why instead
  for (const e of entries) if (heldNames.has(e.name) && e.source === "project") Object.assign(e, { held: true, problem: undefined })
  return entries
}

function globMatch(pattern: string, s: string): boolean {
  if (!pattern.includes("*")) return pattern.toLowerCase() === s.toLowerCase()
  const re = new RegExp(
    `^${pattern
      .split("*")
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "i",
  )
  return re.test(s)
}

export function allowedFor(e: Pick<McpEntry, "agents">, who: McpWho): boolean {
  if (!e.agents) return true
  const names = [who.name, who.adapter, who.profile, who.role, ...(who.isOrchestrator ? ["orchestrator", "lead"] : ["worker"])].filter((x): x is string => !!x)
  return e.agents.some((p) => names.some((n) => globMatch(p, n)))
}

/** `${VAR}` and `${VAR:-default}` (Claude Code's .mcp.json syntax). Unset ones (no default) are added to `missing`. */
export function expandVars(s: string, env: Record<string, string | undefined> = process.env, missing?: string[]): string {
  return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, k: string, def?: string) => {
    const v = env[k] ?? def
    if (v === undefined) missing?.push(`\${${k}}`)
    return v ?? ""
  })
}

/** cmd: / keychain: lookups on an agent's start path give up after this (the value counts as missing). */
export const SECRET_TIMEOUT = { ms: 8_000 }

/** A secret reference, never waiting longer than SECRET_TIMEOUT. `timedOut` says so when it gave up. */
async function secret(ref: string): Promise<{ value?: string; timedOut?: string }> {
  try {
    const value = await resolveSecret(ref, { timeoutMs: SECRET_TIMEOUT.ms })
    return value === undefined ? {} : { value }
  } catch (e) {
    return e instanceof SecretTimeoutError ? { timedOut: e.message } : {}
  }
}

/**
 * One env / header value: `${VAR}` expanded, then a whole-value reference (env:VAR, keychain:…,
 * cmd:…) or a trailing `env:VAR` after a prefix (`Bearer env:TOKEN`) resolved. `undefined` when a
 * reference didn't resolve (recorded in `missing`): the caller leaves that variable / header out.
 */
async function resolveValue(v: string, missing: string[], exec = true): Promise<string | undefined> {
  const before = missing.length
  const x = expandVars(v, process.env, missing)
  if (missing.length > before) return undefined
  // a repository's server (.mcp.json, .baton/config): cmd: / keychain: only from your own config
  if (!exec && /(^|\s)(cmd|keychain):/.test(x)) {
    missing.push(`${/(^|\s)cmd:/.test(x) ? "cmd:" : "keychain:"}… (only your own config may use it, not a repository's)`)
    return undefined
  }
  if (/^(env|cmd|keychain):/.test(x)) {
    const { value: r, timedOut } = await secret(x)
    if (r === undefined || r === "")
      missing.push(x.startsWith("env:") ? x : `${x.split(":")[0]}:… (${timedOut ?? (x.startsWith("keychain:") ? "keychain lookup failed" : "command failed")})`)
    return r || undefined
  }
  // `Bearer env:TOKEN`, `Token keychain:svc`: a reference after a prefix
  const tail = /^(.*\s)(env|keychain):(\S+)$/.exec(x)
  if (tail) {
    const ref = `${tail[2]}:${tail[3]}`
    const { value: r, timedOut } = await secret(ref)
    if (!r) missing.push(tail[2] === "env" ? ref : `${ref} (${timedOut ?? "keychain lookup failed"})`)
    return r ? `${tail[1]}${r}` : undefined
  }
  return x
}

async function resolveRecord(rec: Record<string, string> | undefined, missing: string[], exec = true): Promise<Record<string, string> | undefined> {
  if (!rec) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(rec)) {
    const r = await resolveValue(v, missing, exec)
    if (r !== undefined) out[k] = r
  }
  return out
}

/**
 * Secret references and `${VAR}` replaced by their values — only for handing to a session. An env
 * variable or header whose reference didn't resolve is left out (not sent empty) and named in `missing`.
 */
export async function resolveSpec(s: McpServerSpec, missing: string[] = [], opts: { exec?: boolean } = {}): Promise<McpServerSpec> {
  const exec = opts.exec !== false
  if (s.type === "stdio") {
    const env = await resolveRecord(s.env, missing, exec)
    return {
      ...s,
      command: expandVars(s.command, process.env, missing),
      ...(s.args ? { args: s.args.map((a) => expandVars(a, process.env, missing)) } : {}),
      ...(env ? { env } : {}),
    }
  }
  const headers = await resolveRecord(s.headers, missing, exec)
  return { ...s, url: expandVars(s.url, process.env, missing), ...(headers ? { headers } : {}) }
}

/** Transports an adapter takes for extra servers (absent: HTTP only, the bus's own). */
export function transportsOf(caps: Pick<AdapterCapabilities, "mcp" | "mcpTransports">): McpTransport[] {
  if (!caps.mcp) return []
  return caps.mcpTransports ?? ["http"]
}

export interface SessionServers {
  servers: McpServerSpec[]
  /** Servers this agent should get but its adapter can't take ("name (stdio)"). */
  unsupported: string[]
  /** "name: env:X is not set" — handed over without those values — or "name: <error>" — left out. */
  problems: string[]
}

/**
 * What one session gets: enabled, trusted, allowed for this agent, on a transport its adapter takes.
 * Never throws: a server whose secrets can't be resolved is left out (a bad entry must not stop the agent).
 */
export async function sessionMcpServers(entries: McpEntry[], who: McpWho, caps: Pick<AdapterCapabilities, "mcp" | "mcpTransports">): Promise<SessionServers> {
  const transports = transportsOf(caps)
  const servers: McpServerSpec[] = []
  const unsupported: string[] = []
  const problems: string[] = []
  for (const e of entries) {
    if (!e.spec || !e.enabled || e.held || !allowedFor(e, who)) continue
    const t = mcpTransport(e.spec)
    if (!transports.includes(t)) {
      unsupported.push(`${e.name} (${t})`)
      continue
    }
    const missing: string[] = []
    try {
      servers.push(await resolveSpec(e.spec, missing, { exec: !fromRepo(e) }))
      if (missing.length) problems.push(`${e.name}: ${[...new Set(missing)].join(", ")} not set — started without ${missing.length === 1 ? "it" : "them"}`)
    } catch (err) {
      problems.push(`${e.name}: left out — ${redactSecrets(err instanceof Error ? err.message : String(err)).text}`)
    }
  }
  return { servers, unsupported, problems }
}

// ───────────────────────────── the runtime's side ─────────────────────────────

interface RuntimeLike {
  projectRoot: string
  config: BatonConfig
  emit(event: { type: "orch.note"; data: { level: "info" | "warn"; text: string } }, agentId?: string): void
}

const warned = new WeakMap<object, Set<string>>()

function warnOnce(rt: RuntimeLike, key: string, text: string, agentId?: string): void {
  const seen = warned.get(rt) ?? new Set<string>()
  warned.set(rt, seen)
  if (seen.has(key)) return
  seen.add(key)
  rt.emit({ type: "orch.note", data: { level: "warn", text } }, agentId)
}

/**
 * The user's servers for a session that's starting. An adapter that can't take some of them gets
 * the rest, and the user hears about it once per adapter and server list (not on every spawn).
 */
export async function userMcpServers(
  rt: RuntimeLike,
  who: McpWho,
  caps: Pick<AdapterCapabilities, "mcp" | "mcpTransports">,
  agentId?: string,
): Promise<McpServerSpec[]> {
  let entries: McpEntry[]
  try {
    entries = collectMcpServers(rt.projectRoot, rt.config)
  } catch {
    return []
  }
  if (!entries.length) return []
  const r = await sessionMcpServers(entries, who, caps)
  for (const p of r.problems) warnOnce(rt, `p\0${p}`, `MCP server ${p}`, agentId)
  if (r.unsupported.length)
    warnOnce(
      rt,
      `u\0${who.adapter}\0${r.unsupported.join(",")}`,
      `MCP servers not supported by ${who.adapter}: ${r.unsupported.join(", ")} — ${caps.mcp ? "it doesn't take that transport" : "it can't be given MCP servers"}. Its agents run without them.`,
      agentId,
    )
  return r.servers
}

// ───────────────────────────── add / remove / enable ─────────────────────────────

export type McpScope = "user" | "project"

export function mcpConfigFile(scope: McpScope, projectRoot: string): string {
  return scope === "user" ? join(configDir(), "config.toml") : join(projectBatonDir(projectRoot), "config.toml")
}

function editToml(path: string, edit: (text: string) => string): void {
  const text = existsSync(path) ? readFileSync(path, "utf8") : ""
  const next = edit(text)
  if (next === text) return
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, next)
}

export interface McpAddArgs {
  name: string
  scope: McpScope
  server: McpServerConfig
  /** `--literal`: write a token itself into the project config anyway. */
  literal?: boolean
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

/**
 * `add <name> [--project] [--env K=V]… [--header "K: V"]… [--sse] (<url> | [--] <command> [args…])`.
 * A first word that is an http(s) URL makes it a remote server; anything else is the command to run.
 */
export function parseMcpAdd(args: string[]): McpAddArgs {
  const usage = "usage: add <name> [--project [--literal]] [--env KEY=VALUE]… [--header 'Name: value']… [--sse] (<url> | [--] <command> [args…])"
  const [name, ...rest] = args
  if (!name) throw new Error(usage)
  if (!NAME_RE.test(name)) throw new Error(`server name "${name}": letters, digits, - and _ only`)
  if (name === RESERVED) throw new Error(`"${RESERVED}" is Baton's own server — pick another name`)
  let scope: McpScope = "user"
  let sse = false
  let literal = false
  const env: Record<string, string> = {}
  const headers: Record<string, string> = {}
  let i = 0
  for (; i < rest.length; i++) {
    const a = rest[i] as string
    if (a === "--") {
      i++
      break
    }
    if (a === "--project") scope = "project"
    else if (a === "--literal") literal = true
    else if (a === "--user") scope = "user"
    else if (a === "--sse") sse = true
    else if (a === "--env" || a === "-e") {
      const kv = rest[++i] ?? ""
      const eq = kv.indexOf("=")
      if (eq <= 0) throw new Error(`--env takes KEY=VALUE (got "${kv.split("=")[0]}")`)
      env[kv.slice(0, eq)] = kv.slice(eq + 1)
    } else if (a === "--header" || a === "-H") {
      const hv = rest[++i] ?? ""
      const colon = hv.indexOf(":")
      if (colon <= 0) throw new Error(`--header takes "Name: value"`)
      headers[hv.slice(0, colon).trim()] = hv.slice(colon + 1).trim()
    } else break
  }
  const target = rest.slice(i)
  if (!target.length) throw new Error(usage)
  const first = target[0] as string
  if (/^https?:\/\//i.test(first)) {
    if (target.length > 1) throw new Error(`a URL server takes no arguments (got "${target.slice(1).join(" ")}")`)
    if (Object.keys(env).length) throw new Error("--env is for local (command) servers; use --header for a URL")
    return {
      name,
      scope,
      ...(literal ? { literal } : {}),
      server: { ...(sse ? { type: "sse" } : {}), url: first, ...(Object.keys(headers).length ? { headers } : {}) },
    }
  }
  if (Object.keys(headers).length) throw new Error("--header is for URL servers; use --env for a local command")
  return {
    name,
    scope,
    ...(literal ? { literal } : {}),
    server: { command: first, ...(target.length > 1 ? { args: target.slice(1) } : {}), ...(Object.keys(env).length ? { env } : {}) },
  }
}

/** Write `[mcp.servers.<name>]` (replacing any entry of that name in that file). Returns the file. */
const SECRET_NAME = /(token|secret|passw(or)?d|pwd|api[-_]?key|apikey|auth|credential|bearer|private[-_]?key|access[-_]?key|cookie)/i
const IS_REFERENCE = /^(env|keychain|cmd):|\$\{|\s(env|keychain):\S+$/

/** Values that would put a token itself into a file (the project config is usually committed). */
export function literalSecrets(server: McpServerConfig): string[] {
  const out: string[] = []
  for (const rec of [server.env, server.headers])
    for (const [k, v] of Object.entries(rec ?? {})) if (!IS_REFERENCE.test(v) && (SECRET_NAME.test(k) || redactSecrets(v).count > 0)) out.push(k)
  return out
}

export function addMcpServer(projectRoot: string, a: McpAddArgs): string {
  const literal = a.scope === "project" && !a.literal ? literalSecrets(a.server) : []
  if (literal.length)
    throw new Error(
      `${literal.join(", ")}: the project config is usually committed — don't put the token itself there. Use a reference (env:VAR or \${VAR}), add it without --project (your own config), or pass --literal if you really mean it.`,
    )
  const file = mcpConfigFile(a.scope, projectRoot)
  const path = `mcp.servers.${a.name}`
  editToml(file, (t) => setTomlValue(removeTomlTable(t, path), path, a.server))
  // the user typed it: a project server they add themselves needs no separate `baton trust`
  if (a.scope === "project") {
    const entries = trustSurface(projectRoot, { mcp: { servers: { [a.name]: a.server } } })
    if (entries.length) trustEntries(projectRoot, entries)
  }
  return file
}

/** Remove it from whichever Baton config files have it. Imported servers can't be removed here (only disabled). */
export function removeMcpServer(projectRoot: string, name: string): string[] {
  const files: string[] = []
  for (const scope of ["project", "user"] as const) {
    const file = mcpConfigFile(scope, projectRoot)
    if (!existsSync(file)) continue
    const before = readFileSync(file, "utf8")
    editToml(file, (t) => removeTomlTable(t, `mcp.servers.${name}`))
    if (readFileSync(file, "utf8") !== before) files.push(file)
  }
  return files
}

/** `enabled = …` in the file that defines it (the user's config for imported servers). */
export function setMcpEnabled(projectRoot: string, entry: Pick<McpEntry, "name" | "source">, on: boolean): string {
  const file = mcpConfigFile(entry.source === "project" ? "project" : "user", projectRoot)
  editToml(file, (t) => setTomlValue(t, `mcp.servers.${entry.name}.enabled`, on ? undefined : false))
  // an override left empty (an imported server switched back on) goes away entirely
  editToml(file, (t) => {
    const doc = t.trim() ? (Bun.TOML.parse(t) as { mcp?: { servers?: Record<string, Record<string, unknown>> } }) : {}
    const e = doc.mcp?.servers?.[entry.name]
    return e && Object.keys(e).length === 0 ? removeTomlTable(t, `mcp.servers.${entry.name}`) : t
  })
  return file
}

// ───────────────────────────── display ─────────────────────────────

/** One line saying what it runs or where it connects: env / header names only, never their values. */
export function describeServer(s: McpServerSpec): string {
  if (s.type === "stdio") {
    const cmd = redactSecrets([s.command, ...maskArgs(s.args ?? [])].join(" ")).text
    const env = Object.keys(s.env ?? {})
    return `${cmd}${env.length ? `  env: ${env.join(", ")}` : ""}`
  }
  const url = redactUrl(s.url)
  const headers = Object.keys(s.headers ?? {})
  return `${url}${s.type === "sse" ? " (sse)" : ""}${headers.length ? `  headers: ${headers.join(", ")}` : ""}`
}

/** Query values (`?key=…`) and userinfo can carry tokens: dropped from display. */
function redactUrl(u: string): string {
  try {
    const url = new URL(u)
    if (url.username || url.password) {
      url.username = "•••"
      url.password = ""
    }
    for (const k of [...url.searchParams.keys()]) url.searchParams.set(k, "•••")
    return redactSecrets(url.toString()).text
  } catch {
    return redactSecrets(u).text
  }
}

export interface ProbeResult {
  ok: boolean
  tools?: number
  error?: string
  /** It wants OAuth (401 with a WWW-Authenticate challenge). */
  needsAuth?: boolean
  /** Secret references that didn't resolve (left out of the connection). */
  missing?: string[]
}

export function statusText(e: McpEntry, probe?: ProbeResult): string {
  if (e.held) return "held: run `baton trust`"
  if (e.problem) return e.problem
  if (!e.enabled) return "disabled"
  if (!probe) return "enabled"
  const base = probeText(probe)
  return probe.missing?.length ? `${base} · not set: ${probe.missing.join(", ")}` : base
}

function probeText(probe: ProbeResult): string {
  if (probe.ok) return probe.tools === undefined ? "connected" : `connected · ${probe.tools} tool${probe.tools === 1 ? "" : "s"}`
  if (probe.needsAuth) return "needs auth"
  return `failed: ${redactSecrets(probe.error ?? "unknown error").text}`
}

/** Without an OAuth flow of Baton's own: how to give the server a token. */
export function authHint(e: McpEntry): string {
  return `${e.name} wants you to sign in (OAuth), which Baton can't do for the agents. Create a token with the service, export it (e.g. MY_TOKEN), and add it as a header: /mcp add ${e.name} --header 'Authorization: Bearer \${MY_TOKEN}' <url> — references (\${VAR}, env:VAR, keychain:…) are resolved when an agent starts and never shown.`
}

export function formatMcpList(entries: McpEntry[], probes: Map<string, ProbeResult> = new Map()): string {
  if (!entries.length)
    return "no MCP servers of your own (Baton's bus is always there). Add one: /mcp add <name> <command…|url> · servers in .mcp.json and ~/.claude.json are picked up too"
  const rows = entries.map((e) => {
    const p = probes.get(e.name)
    const status = statusText(e, p)
    const what = e.spec ? describeServer(e.spec) : ""
    const who = e.agents ? `  agents: ${e.agents.join(", ")}` : ""
    return `${e.enabled && !e.held && !e.problem ? (p && !p.ok ? "✗" : "✓") : "·"} ${e.name.padEnd(16)} ${status.padEnd(22)} ${SOURCE_LABEL[e.source].padEnd(18)} ${what}${who}`
  })
  const authNeeded = entries.filter((e) => probes.get(e.name)?.needsAuth)
  return [
    ...rows,
    ...authNeeded.map((e) => `  ${authHint(e)}`),
    "/mcp add <name> <command…|url> · /mcp remove|enable|disable <name> · new agents get changes; running ones keep what they started with",
  ].join("\n")
}

// ───────────────────────────── status probe ─────────────────────────────

/**
 * Connect the way an agent would (start the command / open the URL), list its tools, disconnect.
 * Only for servers that are on and trusted: a held repository server is never started.
 */
export async function probeMcpServer(spec: McpServerSpec, opts: { cwd?: string; timeoutMs?: number; exec?: boolean } = {}): Promise<ProbeResult> {
  const timeoutMs = opts.timeoutMs ?? 10_000
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
  const missing: string[] = []
  const s = await resolveSpec(spec, missing, { exec: opts.exec })
  const unset = missing.length ? { missing: [...new Set(missing)] } : {}
  const client = new Client({ name: "baton-mcp-probe", version: "1" })
  let transport: Parameters<typeof client.connect>[0]
  if (s.type === "stdio") {
    const { StdioClientTransport, getDefaultEnvironment } = await import("@modelcontextprotocol/sdk/client/stdio.js")
    transport = new StdioClientTransport({
      command: s.command,
      args: s.args ?? [],
      env: { ...getDefaultEnvironment(), ...s.env },
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      stderr: "ignore",
    })
  } else if (s.type === "sse") {
    const { SSEClientTransport } = await import("@modelcontextprotocol/sdk/client/sse.js")
    transport = new SSEClientTransport(new URL(s.url), { requestInit: { headers: s.headers ?? {} } })
  } else {
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
    transport = new StreamableHTTPClientTransport(new URL(s.url), { requestInit: { headers: s.headers ?? {} } })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`no answer in ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
  })
  try {
    await Promise.race([client.connect(transport), timeout])
    const caps = client.getServerCapabilities()
    const tools = caps?.tools ? (await Promise.race([client.listTools(), timeout])).tools.length : 0
    return { ok: true, tools, ...unset }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: msg.split("\n")[0], needsAuth: /\b401\b|unauthori[sz]ed|invalid_token|oauth/i.test(msg), ...unset }
  } finally {
    clearTimeout(timer)
    // wait for a stdio server to exit: one left running keeps its cwd (the project) busy on Windows
    await client.close().catch(() => {})
  }
}

/** The last check of each server (per project, name and exact settings: a changed server is unchecked again). */
const lastProbe = new Map<string, { spec: string; result: ProbeResult }>()
const probing = new Set<string>()
const probeKey = (root: string, name: string) => `${root}\0${name}`

export function cachedProbes(projectRoot: string, entries: McpEntry[]): Map<string, ProbeResult> {
  const out = new Map<string, ProbeResult>()
  for (const e of entries) {
    const c = lastProbe.get(probeKey(projectRoot, e.name))
    if (c && e.spec && c.spec === JSON.stringify(e.spec)) out.set(e.name, c.result)
  }
  return out
}

/** One background check per project at a time; false when one is already running. */
export function probeInBackground(
  projectRoot: string,
  entries: McpEntry[],
  timeoutMs: number | undefined,
  done: (p: Map<string, ProbeResult>) => void,
): boolean {
  if (probing.has(projectRoot)) return false
  probing.add(projectRoot)
  void probeAll(entries, projectRoot, timeoutMs)
    .then(done, () => {})
    .finally(() => probing.delete(projectRoot))
  return true
}

/** Probe every server that's on (in parallel), for the list. Results are kept for the next instant list. */
export async function probeAll(entries: McpEntry[], cwd: string, timeoutMs = 10_000): Promise<Map<string, ProbeResult>> {
  const out = new Map<string, ProbeResult>()
  await Promise.all(
    entries
      .filter((e) => e.spec && e.enabled && !e.held)
      .map(async (e) => {
        const result: ProbeResult = await probeMcpServer(e.spec as McpServerSpec, { cwd, timeoutMs, exec: !fromRepo(e) }).catch((err: unknown) => ({
          ok: false,
          error: String(err),
        }))
        out.set(e.name, result)
        lastProbe.set(probeKey(cwd, e.name), { spec: JSON.stringify(e.spec), result })
      }),
  )
  return out
}

// ───────────────────────────── /mcp and `baton mcp …` ─────────────────────────────

export const MCP_USAGE =
  "/mcp — your MCP servers with status (/mcp check: check them now) · /mcp add <name> [--project] [--env K=V] [--header 'K: V'] <command…|url> · /mcp remove|enable|disable <name> · /mcp auth <name>"

/**
 * One handler for `/mcp …` and `baton mcp add|list|remove|enable|disable|auth`. `config` is updated
 * in place (servers added / removed / switched), so agents started afterwards get the change.
 */
export async function mcpCommand(
  projectRoot: string,
  config: BatonConfig,
  args: string[],
  opts: {
    probe?: boolean
    timeoutMs?: number
    home?: string
    /** List at once and hand the checked list (status, tool counts) here when it's ready. */
    onProbed?: (text: string) => void
  } = {},
): Promise<string> {
  const sub = args[0] ?? "list"
  const rest = args.slice(1)
  const list = () => listMcpServers(projectRoot, config, { home: opts.home })
  const find = (name: string | undefined) => {
    if (!name) throw new Error(MCP_USAGE)
    const e = list().find((x) => x.name === name)
    if (!e) throw new Error(`no MCP server "${name}" (/mcp lists them)`)
    return e
  }
  switch (sub) {
    case "list":
    case "ls":
    case "check": {
      const entries = list()
      const fresh = sub === "check" || rest.includes("--probe")
      // in the TUI: answer at once from the last check; a new one (starting stdio servers, up to timeoutMs) runs in the background
      if (opts.onProbed && !fresh && opts.probe !== false) {
        const cached = cachedProbes(projectRoot, entries)
        if (!entries.some((e) => e.spec && e.enabled && !e.held)) return formatMcpList(entries, cached)
        const done = opts.onProbed
        const started = probeInBackground(projectRoot, entries, opts.timeoutMs, (probes) => done(formatMcpList(entries, probes)))
        return `${formatMcpList(entries, cached)}\n${started ? "checking each server — the updated status arrives as a note" : "a check is already running — its status arrives as a note"} (/mcp check waits for it)`
      }
      const probes = opts.probe === false && !fresh ? cachedProbes(projectRoot, entries) : await probeAll(entries, projectRoot, opts.timeoutMs)
      return formatMcpList(entries, probes)
    }
    case "add": {
      const a = parseMcpAdd(rest)
      const file = addMcpServer(projectRoot, a)
      config.mcp.servers[a.name] = a.server
      const spec = toSpec(a.name, a.server)
      return `added ${a.name} → ${file}${spec ? `\n  ${describeServer(spec)}` : ""}\nnew agents get it; running ones keep the servers they started with`
    }
    case "remove":
    case "rm": {
      const name = rest[0]
      if (!name) throw new Error(MCP_USAGE)
      const files = removeMcpServer(projectRoot, name)
      delete config.mcp.servers[name]
      const still = list().find((x) => x.name === name)
      if (still)
        return `${files.length ? `removed ${name} from ${files.join(", ")}; ` : ""}${name} also comes from ${SOURCE_LABEL[still.source]}, which Baton only reads — /mcp disable ${name} switches it off`
      if (!files.length) throw new Error(`no MCP server "${name}" in Baton's config (/mcp lists them)`)
      return `removed ${name} from ${files.join(", ")}`
    }
    case "enable":
    case "disable": {
      const e = find(rest[0])
      const on = sub === "enable"
      if (e.held) throw new Error(`${e.name} is a repository server waiting for trust: run \`baton trust\` first`)
      const file = setMcpEnabled(projectRoot, e, on)
      const cur = config.mcp.servers[e.name]
      if (cur) {
        if (on) delete cur.enabled
        else cur.enabled = false
        if (on && !cur.command && !cur.url && Object.keys(cur).every((k) => k === "enabled")) delete config.mcp.servers[e.name]
      } else if (!on) config.mcp.servers[e.name] = { enabled: false }
      return `${e.name} ${on ? "enabled" : "disabled"} (${file}) — new agents ${on ? "get" : "don't get"} it`
    }
    case "auth": {
      const e = find(rest[0])
      if (!e.spec || e.spec.type === "stdio")
        return `${e.name} is a local command: give it credentials with --env (e.g. /mcp add ${e.name} --env TOKEN=env:MY_TOKEN -- <command…>)`
      return authHint(e)
    }
    default:
      throw new Error(MCP_USAGE)
  }
}

/** Split a typed line into words: "double" and 'single' quotes group, backslash escapes inside "…". */
export function splitWords(line: string): string[] {
  const out: string[] = []
  let cur = ""
  let has = false
  let q: '"' | "'" | undefined
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string
    if (q) {
      if (ch === q) q = undefined
      else if (ch === "\\" && q === '"' && i + 1 < line.length) cur += line[++i]
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      q = ch
      has = true
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur)
      cur = ""
      has = false
    } else cur += ch
  }
  if (has || cur) out.push(cur)
  return out
}
