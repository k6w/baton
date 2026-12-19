/**
 * User hooks: `[[hooks]]` entries in config (global, project, project-local) plus, with
 * `hooks_import = true`, the `hooks` section of Claude Code's settings.json files (read-only).
 * Commands from a project are only used once trusted (see trust.ts: hooksSurface).
 *
 *   [[hooks]]
 *   event = "pre_tool"          # pre_tool | post_tool | agent_stop | session_start | user_prompt | merge
 *   match = "Bash"              # optional: glob on tool name, agent name or adapter ("A|B" = either)
 *   command = "./check.sh"
 *   timeout_s = 30
 *
 * (`hooks_import`, not `hooks.import`: a TOML key cannot be both an array of tables and a table.)
 */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { parse as parseToml } from "smol-toml"
import { configDir, loadConfig } from "./config.ts"
import { PROJECT_LAYERS, type TrustEntry, trustEntry, trustedIds } from "./trust.ts"

export const HOOK_EVENTS = ["pre_tool", "post_tool", "agent_stop", "session_start", "user_prompt", "merge"] as const
export type HookEvent = (typeof HOOK_EVENTS)[number]

export type HookSource = "global" | "project" | "project-local" | "claude-user" | "claude-project"

export interface HookSpec {
  event: HookEvent
  match?: string
  command: string
  timeout_s: number
  source: HookSource
  /** Stable short name for listings: "hooks[2] (project)" · "claude PreToolUse". */
  label: string
}

export const DEFAULT_HOOK_TIMEOUT_S = 30

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** Validate one `[[hooks]]` entry; a string says why it was dropped. */
export function parseHook(raw: unknown, source: HookSource, label: string): HookSpec | string {
  if (!isObj(raw)) return `${label}: not a table`
  const event = raw.event
  if (typeof event !== "string" || !(HOOK_EVENTS as readonly string[]).includes(event)) return `${label}: event must be one of ${HOOK_EVENTS.join(", ")}`
  if (typeof raw.command !== "string" || !raw.command.trim()) return `${label}: command is required`
  const t = raw.timeout_s
  const timeout_s = typeof t === "number" && Number.isFinite(t) && t > 0 ? Math.min(t, 600) : DEFAULT_HOOK_TIMEOUT_S
  const match = typeof raw.match === "string" && raw.match.trim() ? raw.match.trim() : undefined
  return { event: event as HookEvent, ...(match ? { match } : {}), command: raw.command, timeout_s, source, label }
}

/** Claude Code event name → ours (the ones that map). */
export const CLAUDE_EVENT_MAP: Record<string, HookEvent> = {
  PreToolUse: "pre_tool",
  PostToolUse: "post_tool",
  Stop: "agent_stop",
  SessionStart: "session_start",
  UserPromptSubmit: "user_prompt",
}

/** Map the `hooks` object of a Claude settings.json; only `command` hooks of the mapped events. */
export function mapClaudeHooks(section: unknown, source: HookSource): HookSpec[] {
  const out: HookSpec[] = []
  if (!isObj(section)) return out
  for (const [name, groups] of Object.entries(section)) {
    const event = CLAUDE_EVENT_MAP[name]
    if (!event || !Array.isArray(groups)) continue
    for (const g of groups) {
      if (!isObj(g) || !Array.isArray(g.hooks)) continue
      const matcher = typeof g.matcher === "string" && g.matcher.trim() && g.matcher.trim() !== "*" ? g.matcher.trim() : undefined
      for (const h of g.hooks) {
        if (!isObj(h) || (h.type !== undefined && h.type !== "command") || typeof h.command !== "string" || !h.command.trim()) continue
        const t = h.timeout
        out.push({
          event,
          ...(matcher ? { match: matcher } : {}),
          command: h.command,
          timeout_s: typeof t === "number" && t > 0 ? Math.min(t, 600) : DEFAULT_HOOK_TIMEOUT_S,
          source,
          label: `claude ${name}`,
        })
      }
    }
  }
  return out
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    if (!existsSync(path)) return undefined
    const v = JSON.parse(readFileSync(path, "utf8")) as unknown
    return isObj(v) ? v : undefined
  } catch {
    return undefined
  }
}

/** The `hooks` sections of Claude settings files: project ones (need trust) and the user's own. */
export function claudeSettingsHooks(projectRoot: string, home = homedir()): { file: string; scope: "project" | "user"; hooks: unknown }[] {
  const files: { file: string; scope: "project" | "user" }[] = [
    { file: join(projectRoot, ".claude", "settings.json"), scope: "project" },
    { file: join(projectRoot, ".claude", "settings.local.json"), scope: "project" },
    { file: join(home, ".claude", "settings.json"), scope: "user" },
  ]
  const out: { file: string; scope: "project" | "user"; hooks: unknown }[] = []
  for (const f of files) {
    const data = readJson(f.file)
    if (data && data.hooks !== undefined) out.push({ ...f, hooks: data.hooks })
  }
  return out
}

/** `hooks_import = true` in the user's own config (it applies to every project). */
function globalImport(): boolean {
  try {
    const f = join(configDir(), "config.toml")
    return existsSync(f) && (parseToml(readFileSync(f, "utf8")) as Record<string, unknown>).hooks_import === true
  } catch {
    return false
  }
}

/** Trust entries for the hooks in one config layer (called from trustSurface). */
export function hooksSurface(root: string, data: Record<string, unknown>): TrustEntry[] {
  const out: TrustEntry[] = []
  if (Array.isArray(data.hooks)) for (const [i, h] of data.hooks.entries()) out.push(trustEntry(root, `hooks[${i}]`, h))
  // the project's Claude settings run commands too: pinned by their content, only when the import is on
  if (data.hooks_import === true || globalImport())
    for (const f of claudeSettingsHooks(root, join(root, ".baton", "no-home")))
      if (f.scope === "project") out.push(trustEntry(root, `hooks_import:${f.file.slice(root.length + 1)}`, f.hooks))
  return out
}

export interface LoadedHooks {
  specs: HookSpec[]
  /** Project hooks held back until `baton trust`. */
  held: string[]
  errors: string[]
}

/** Every active hook for a project: user config, trusted project config, optional Claude import. */
export function loadHookSpecs(projectRoot: string, opts: { trustAll?: boolean; home?: string; env?: Record<string, string | undefined> } = {}): LoadedHooks {
  const specs: HookSpec[] = []
  const held: string[] = []
  const errors: string[] = []
  let layers: ReturnType<typeof loadConfig>["layers"] = []
  try {
    layers = loadConfig({ projectRoot, env: opts.env ?? {}, trustAll: true }).layers
  } catch (e) {
    errors.push(`hooks: ${e instanceof Error ? e.message : e}`)
  }
  const trusted = opts.trustAll ? undefined : trustedIds(projectRoot)
  let importOn = false
  for (const layer of layers) {
    if (layer.data.hooks_import === true) importOn = true
    else if (layer.data.hooks_import === false) importOn = false
    if (layer.data.hooks === undefined) continue
    if (!Array.isArray(layer.data.hooks)) {
      errors.push(`hooks (${layer.name}): must be an array of [[hooks]] tables`)
      continue
    }
    const project = PROJECT_LAYERS.has(layer.name)
    for (const [i, raw] of layer.data.hooks.entries()) {
      const label = `hooks[${i}] (${layer.name})`
      const h = parseHook(raw, layer.name as HookSource, label)
      if (typeof h === "string") errors.push(h)
      else if (project && trusted && !trusted.has(trustEntry(projectRoot, `hooks[${i}]`, raw).id)) held.push(label)
      else specs.push(h)
    }
  }
  if (importOn)
    for (const f of claudeSettingsHooks(projectRoot, opts.home)) {
      const project = f.scope === "project"
      const name = f.file.startsWith(projectRoot) ? f.file.slice(projectRoot.length + 1) : f.file
      if (project && trusted && !trusted.has(trustEntry(projectRoot, `hooks_import:${name}`, f.hooks).id)) {
        held.push(`${name} hooks`)
        continue
      }
      for (const s of mapClaudeHooks(f.hooks, project ? "claude-project" : "claude-user")) specs.push({ ...s, label: `${s.label} (${name})` })
    }
  return { specs, held, errors }
}

/** Glob with `*` / `?`, case-insensitive; "A|B" matches either. Empty / "*" matches anything. */
export function globMatch(pattern: string, value: string): boolean {
  return pattern.split("|").some((p) => {
    p = p.trim()
    if (!p || p === "*") return true
    const re = new RegExp(
      `^${p
        .replace(/[.+^${}()\\[\]]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\?/g, ".")}$`,
      "i",
    )
    return re.test(value)
  })
}
