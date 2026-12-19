/**
 * MCP servers Claude Code users already have: the project's `.mcp.json` and `~/.claude.json`
 * (top-level `mcpServers` and `projects["<root>"].mcpServers`). Read-only: Baton never writes
 * either file. A repository's `.mcp.json` starts programs, so its servers wait for `baton trust`
 * like the project's own config does; `~/.claude.json` is the user's and applies as it is.
 */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { redactSecrets } from "./redact.ts"
import { type TrustEntry, trustEntry } from "./trust.ts"

/** A server entry as Claude Code's JSON files write it. */
export interface ClaudeMcpEntry {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

export const MCP_JSON = ".mcp.json"

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    if (!existsSync(path)) return undefined
    const v = JSON.parse(readFileSync(path, "utf8")) as unknown
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

function servers(v: unknown): Record<string, ClaudeMcpEntry> {
  const out: Record<string, ClaudeMcpEntry> = {}
  if (!v || typeof v !== "object" || Array.isArray(v)) return out
  for (const [name, e] of Object.entries(v as Record<string, unknown>)) {
    if (!e || typeof e !== "object" || Array.isArray(e)) continue
    const o = e as Record<string, unknown>
    const strRec = (x: unknown) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, s]) => typeof s === "string") as [string, string][])
        : undefined
    out[name] = {
      ...(typeof o.type === "string" ? { type: o.type } : {}),
      ...(typeof o.command === "string" ? { command: o.command } : {}),
      ...(Array.isArray(o.args) ? { args: o.args.map(String) } : {}),
      ...(strRec(o.env) ? { env: strRec(o.env) } : {}),
      ...(typeof o.url === "string" ? { url: o.url } : {}),
      ...(strRec(o.headers) ? { headers: strRec(o.headers) } : {}),
    }
  }
  return out
}

/** The project's `.mcp.json` servers (trusted or not). */
export function readProjectMcpJson(root: string): Record<string, ClaudeMcpEntry> {
  return servers(readJson(join(root, MCP_JSON))?.mcpServers)
}

/**
 * `~/.claude.json`: the user's own servers (`user`) and the ones they added for this project
 * (`local`: `claude mcp add`'s default scope, kept under `projects["<root>"]`).
 */
export function readClaudeUserMcp(
  root: string | undefined,
  home = process.env.BATON_CLAUDE_HOME ?? homedir(),
): { user: Record<string, ClaudeMcpEntry>; local: Record<string, ClaudeMcpEntry> } {
  const j = readJson(join(home, ".claude.json"))
  if (!j) return { user: {}, local: {} }
  const projects = j.projects
  let local: Record<string, ClaudeMcpEntry> = {}
  if (root && projects && typeof projects === "object" && !Array.isArray(projects)) {
    const p = (projects as Record<string, unknown>)[resolve(root)] as Record<string, unknown> | undefined
    if (p && typeof p === "object") local = servers(p.mcpServers)
  }
  return { user: servers(j.mcpServers), local }
}

export function mcpJsonEntry(root: string, name: string, value: ClaudeMcpEntry): TrustEntry {
  return trustEntry(root, `${MCP_JSON} mcpServers.${name}`, value)
}

/** Every `.mcp.json` server, for `baton trust` (loadConfig lists the untrusted ones). */
export function mcpJsonSurface(root: string): TrustEntry[] {
  return Object.entries(readProjectMcpJson(root)).map(([name, v]) => mcpJsonEntry(root, name, v))
}

const SECRET_KEY = /(token|secret|passw(or)?d|pwd|api[-_]?key|apikey|auth|credential|bearer|private[-_]?key|access[-_]?key|session)/i

/**
 * Command-line args for display: the value after a secret-looking flag (`--token x`) and in the
 * `--api-key=x` / `TOKEN=x` forms becomes `•••`. On top of redactSecrets (known key formats).
 */
export function maskArgs(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    const eq = a.indexOf("=")
    if (eq > 0 && SECRET_KEY.test(a.slice(0, eq))) {
      out.push(`${a.slice(0, eq)}=•••`)
      continue
    }
    out.push(a)
    if (/^--?[A-Za-z]/.test(a) && eq < 0 && SECRET_KEY.test(a) && i + 1 < args.length && !(args[i + 1] as string).startsWith("-")) {
      out.push("•••")
      i++
    }
  }
  return out
}

/** A trust entry's value for the terminal: env and header values (tokens, mostly) shown as `•••`. */
export function trustDisplayValue(e: TrustEntry): string {
  // literal values (tokens) are hidden; references stay visible: `cmd:` is what will run, `${VAR}` / env: / keychain: where a value comes from
  const shown = (x: unknown) => typeof x === "string" && (/^(cmd|env|keychain):/.test(x) || x.includes("${"))
  const hide = (rec: unknown) =>
    rec && typeof rec === "object" && !Array.isArray(rec) ? Object.fromEntries(Object.entries(rec).map(([k, x]) => [k, shown(x) ? x : "•••"])) : rec
  let v: unknown = e.value
  if (/^mcp\.servers\.[^.]+\.(env|headers)$/.test(e.path)) v = hide(v)
  else if (/^mcp\.servers\.[^.]+\.args$/.test(e.path) && Array.isArray(v)) v = maskArgs(v.map(String))
  else if (e.path.startsWith(`${MCP_JSON} `) && v && typeof v === "object") {
    const o = { ...(v as Record<string, unknown>) }
    if (o.env) o.env = hide(o.env)
    if (Array.isArray(o.args)) o.args = maskArgs(o.args.map(String))
    if (o.headers) o.headers = hide(o.headers)
    v = o
  }
  const text = typeof v === "string" ? v : JSON.stringify(v)
  // args can carry `--token xyz` too: best-effort redaction of anything that looks like a key
  return e.path.startsWith("mcp.servers.") || e.path.startsWith(`${MCP_JSON} `) ? redactSecrets(text).text : text
}
