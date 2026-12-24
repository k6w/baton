/**
 * Every slash command, for the web view: the list the page offers (`GET /api/commands`), running one and
 * returning what it printed (`POST /api/command`), and text versions of the commands that are panels in the
 * terminal app. The commands the daemon already runs go through `handleInput`, as typed at the terminal.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { budgetView, digest, digestText, formatBudget, formatCost, projectBatonDir, redactSecrets } from "@batonsh/kernel"
import { ensureA2A } from "./a2a-server.ts"
import { customCommands } from "./custom-commands.ts"
import { cleanNow, formatBytes } from "./gc.ts"
import { listRunSummaries, resumeRun } from "./history.ts"
import { DAEMON_COMMANDS, handleInput, type InputResult } from "./input.ts"
import { listProcesses } from "./processes.ts"
import { listRecipes } from "./recipes.ts"
import { remoteInputRefusal } from "./remote-allow.ts"
import type { Runtime } from "./runtime.ts"
import { getScorecards } from "./scores.ts"
import { streamerMode } from "./streamer.ts"

export type ArgKind = "agent" | "adapter" | "role" | "model" | "choice" | "text"
export interface CommandArg {
  name: string
  kind: ArgKind
  choices?: string[]
  optional?: true
}
export interface CommandInfo {
  name: string
  usage: string
  description: string
  group: string
  args?: CommandArg[]
  /** Ask this before running it. */
  confirm?: string
  allowed: boolean
  why?: string
}

/** What the server lends the commands that are about the web view itself. */
export interface WebDeps {
  share(name?: string, expires?: string): { url: string; expiresIn: string; warnings: string[] }
  devices(): { devices: { id: string; name: string; lastSeen: number }[]; legacy: boolean; shares: { id: string; name: string; watching: number }[] }
}

export interface CommandOutput {
  title: string
  output: string
}

/** A refusal (403), as opposed to a command that failed. */
export class Refused extends Error {}

interface Spec {
  name: string
  group: string
  usage?: string
  description?: string
  args?: CommandArg[]
  confirm?: string
  /** Not a command in the web app: why. */
  unavailable?: string
  /** Hands out access or stops Baton: full control only, whatever `[remote] commands` says. */
  ownerOnly?: true
}

const agent = (name = "agent", optional?: true): CommandArg => ({ name, kind: "agent", ...(optional ? { optional } : {}) })
const text = (name: string, optional?: true): CommandArg => ({ name, kind: "text", ...(optional ? { optional } : {}) })
const choice = (name: string, choices: string[], optional?: true): CommandArg => ({ name, kind: "choice", choices, ...(optional ? { optional } : {}) })

const VIEW = "the web app shows this in its own views"
const LOOK = "it changes how the terminal app looks; the web app has its own appearance settings"
const TERMINAL = "it needs a terminal: use Baton's terminal app"

const view = (name: string, usage: string, why = VIEW): Spec => ({ name, group: "View", usage, unavailable: why })

const SPECS: Spec[] = [
  {
    name: "spawn",
    group: "Agents",
    args: [{ name: "role", kind: "role", optional: true }, { name: "adapter", kind: "adapter", optional: true }, text("count and label", true)],
  },
  { name: "agents", group: "Agents" },
  { name: "roles", group: "Agents" },
  { name: "skills", group: "Agents", args: [text("add <url> | confirm | cancel | remove <name>", true)] },
  { name: "team", group: "Agents", args: [text("name [task] | save <name> | remove <name>", true)] },
  { name: "kill", group: "Agents", args: [agent("agent or all")], confirm: "Stop the agent(s)?" },
  { name: "interrupt", group: "Agents", args: [agent("agent or all", true)] },
  { name: "model", group: "Agents", args: [agent("agent or orchestrator"), { name: "model", kind: "model" }] },
  {
    name: "effort",
    group: "Agents",
    args: [agent("agent or orchestrator", true), choice("level", ["low", "medium", "high", "xhigh", "max", "default"], true)],
  },
  { name: "label", group: "Agents", args: [agent(), text("text")] },
  { name: "rename", group: "Agents", args: [agent(), text("new name")] },
  { name: "compact", group: "Agents", args: [agent("agent or orchestrator"), text("instructions", true)] },
  { name: "clear", group: "Agents", args: [agent("agent or orchestrator")], confirm: "Drop this agent's conversation?" },
  { name: "handback", group: "Agents", usage: "/handback [agent|all] — give a taken-over worker back to Baton", args: [agent("agent or all", true)] },
  { name: "takeover", group: "Agents", usage: "/takeover <agent>", description: "drive a worker in its own CLI", unavailable: TERMINAL },
  { name: "fork", group: "Agents", args: [text("event# [agents…]")] },
  { name: "revive", group: "Agents", args: [text("agent")] },
  { name: "login", group: "Agents", args: [{ name: "agent", kind: "adapter", optional: true }] },
  { name: "selftest", group: "Agents", args: [text("agents… [--real]", true)] },

  { name: "btw", group: "Work", args: [text("[@agent] question")] },
  { name: "ask-all", group: "Work", args: [text("question")] },
  { name: "recipe", group: "Work", args: [text("name task", true)] },
  { name: "recipes", group: "Work", usage: "/recipes — the workflows /recipe runs" },
  { name: "spec", group: "Work", args: [text("task | approve [notes] | changes <notes>")] },
  { name: "issue", group: "Work", args: [text("number or url")] },
  { name: "schedule", group: "Work", args: [text('"when" command | list | cancel <id>', true)] },
  { name: "after", group: "Work", args: [agent(), text("command")] },
  { name: "approve", group: "Work", args: [choice("all", ["all"], true)] },
  { name: "deny", group: "Work", args: [choice("all", ["all"], true), text("why", true)] },

  { name: "merge", group: "Review & merge", args: [agent("agent or all")], confirm: "Merge these changes into the project?" },
  { name: "undo", group: "Review & merge", args: [agent("agent", true)], confirm: "Undo the last merge?" },
  { name: "sync", group: "Review & merge", args: [agent()] },
  { name: "review", group: "Review & merge", args: [agent(), agent("reviewer", true)] },
  { name: "diff", group: "Review & merge", args: [agent()] },
  { name: "rewind", group: "Review & merge", args: [agent(), text("turn | undo [force]", true)], confirm: "Restore the agent's files to an earlier turn?" },
  { name: "pr", group: "Review & merge", args: [text("title | confirm [title]", true)], confirm: "Preview or open a pull request?" },
  { name: "train", group: "Review & merge", args: [text("pr numbers | stop", true)], confirm: "Land these pull requests one by one?" },

  { name: "plan", group: "Planning", args: [text("show | note <text> | export | approve | reject | <agent> on|off")] },
  { name: "planmd", group: "Planning", usage: "/planmd — the team's PLAN" },
  { name: "notes", group: "Planning", args: [text("add <text>", true)] },
  { name: "learned", group: "Planning", args: [text("undo <id>", true)] },
  { name: "memory", group: "Planning", args: [text("list | show [file] | add <text>", true)] },

  { name: "new", group: "Run", args: [choice("force", ["force"], true)], confirm: "End this chat and start an empty one?" },
  { name: "history", group: "Run", usage: "/history — past runs" },
  { name: "resume", group: "Run", usage: "/resume <run id> — continue a past run", args: [text("run id", true)] },
  { name: "mode", group: "Run", args: [text("mode", true)] },
  { name: "autonomy", group: "Run", args: [choice("level", ["normal", "ask", "auto", "yolo"], true)], confirm: "Change how freely every agent acts?" },
  { name: "yolo", group: "Run", confirm: "Toggle YOLO: no prompts and no sandbox for every agent?" },
  { name: "budget", group: "Run", usage: "/budget [usd] — spent and left; with an amount, set the run budget", args: [text("usd", true)] },
  { name: "costs", group: "Run", usage: "/costs — spend per agent" },
  { name: "scores", group: "Run", usage: "/scores — each agent's track record here" },
  { name: "away", group: "Run", usage: "/away [minutes] — what happened while you were away", args: [text("minutes", true)] },
  { name: "result", group: "Run", usage: "/result [agent] — a worker's full result", args: [agent("agent", true)] },
  { name: "talk", group: "Run", usage: "/talk [agent] — messages between agents", args: [agent("agent", true)] },
  { name: "radar", group: "Run", usage: "/radar — files changed by more than one worktree" },
  { name: "todos", group: "Run", usage: "/todos — every agent's todo list" },
  { name: "ps", group: "Run", usage: "/ps [agent] — what each agent has running", args: [agent("agent", true)] },
  { name: "mem", group: "Run", usage: "/mem — memory per agent" },
  {
    name: "clean",
    group: "Run",
    usage: "/clean [dry] — free disk: left-over worktrees, merged branches, old artifacts",
    args: [choice("dry", ["dry"], true)],
    confirm: "Delete left-over worktrees, merged branches and old artifacts?",
  },
  { name: "move", group: "Run", args: [text("folder [--merge|--stop]", true)], confirm: "Move this session to another folder?" },
  {
    name: "shutdown",
    group: "Run",
    usage: "/shutdown — stop Baton and every agent",
    confirm: "Stop Baton and every agent? This page will lose its connection.",
    ownerOnly: true,
  },

  { name: "doctor", group: "Setup", usage: "/doctor — check agents, sign-ins and config" },
  { name: "init", group: "Setup" },
  { name: "features", group: "Setup", args: [text("name on|off", true)] },
  { name: "permissions", group: "Setup", args: [text("add | remove | allow …", true)] },
  { name: "hooks", group: "Setup" },
  { name: "mcp", group: "Setup", args: [text("add | remove | enable | disable", true)] },
  { name: "commands", group: "Setup" },
  { name: "style", group: "Setup", args: [text("name [agent|all] | off | list", true)] },
  {
    name: "streamer",
    group: "Setup",
    usage: "/streamer [on|off] — mask secrets, emails, IPs and your paths",
    args: [choice("on or off", ["on", "off"], true)],
  },
  { name: "help", group: "Setup", usage: "/help — every command" },

  { name: "web", group: "Access", usage: "/web — paired devices and share links", ownerOnly: true },
  {
    name: "share",
    group: "Access",
    usage: "/share [name] [2h] — a read-only link to watch this run",
    args: [text("name and duration", true)],
    ownerOnly: true,
  },
  { name: "a2a", group: "Access", usage: "/a2a — serve this team as an A2A agent", ownerOnly: true },

  view("theme", "/theme <name>", LOOK),
  view("background", "/background <theme|terminal>", LOOK),
  view("frame", "/frame <style>", LOOK),
  view("layout", "/layout <preset>", LOOK),
  view("icons", "/icons <mode>", LOOK),
  view("border", "/border <style>", LOOK),
  view("look", "/look <native|unified>", LOOK),
  view("vim", "/vim [on|off]", TERMINAL),
  view("dictate", "/dictate", "use the message box's microphone button"),
  view("bus", "/bus"),
  view("thoughts", "/thoughts"),
  view("verbose", "/verbose"),
  view("zoom", "/zoom <agent>"),
  view("settings", "/settings", "edit config.toml, or use the web app's settings"),
  view("compare", "/compare"),
  view("timeline", "/timeline"),
  view("focus", "/focus [minutes]"),
  view("guide", "/guide"),
  view("welcome", "/welcome"),
  view("quit", "/quit", "close the tab; /shutdown stops Baton"),
  view("detach", "/detach", "the web app can be closed at any time"),
]

/** Other spellings of a listed command. */
export const COMMAND_ALIASES: Record<string, string> = {
  styles: "style",
  teams: "team",
  askall: "ask-all",
  poll: "ask-all",
  schedules: "schedule",
  processes: "ps",
}

const strip = (usage: string) => usage.replace(/^\/\S+[^—]*—\s*/, "")

function info(rt: Runtime, s: Spec, full: boolean): CommandInfo {
  const usage = s.usage ?? DAEMON_COMMANDS[s.name] ?? `/${s.name}`
  const why = s.unavailable ?? refusal(rt, s, `/${s.name}`, full)
  return {
    name: s.name,
    usage: usage.split(" — ")[0] as string,
    description: s.description ?? (usage.includes("—") ? strip(usage) : (s.unavailable ?? "")),
    group: s.group,
    ...(s.args ? { args: s.args } : {}),
    ...(s.confirm ? { confirm: s.confirm } : {}),
    allowed: !why,
    ...(why ? { why } : {}),
  }
}

function refusal(rt: Runtime, s: Spec | undefined, line: string, full: boolean): string | undefined {
  if (full) return undefined
  if (s?.ownerOnly) return `/${s.name} only works from a browser on the machine running Baton (the baton web link), or with [remote] full_control = "all".`
  return remoteInputRefusal(rt, line)
}

export function commandCatalog(rt: Runtime, full: boolean): CommandInfo[] {
  const custom = customCommands(rt).commands.map((c) => {
    const why = refusal(rt, undefined, `/${c.name}`, full)
    return {
      name: c.name,
      usage: `/${c.name}`,
      description: c.description || (c.body.split("\n").find((l) => l.trim()) ?? "").slice(0, 100),
      group: "Custom",
      args: [text("arguments", true)],
      allowed: !why,
      ...(why ? { why } : {}),
    }
  })
  return [...SPECS.map((s) => info(rt, s, full)), ...custom]
}

// ───────────────────────────── running ─────────────────────────────

/** Fenced so columns keep their alignment when the page renders it as Markdown. */
const block = (s: string) => (s ? `\`\`\`\`text\n${s}\n\`\`\`\`` : "")
const table = (head: string[], rows: (string | number)[][]) =>
  [
    `| ${head.join(" | ")} |`,
    `|${head.map(() => "---").join("|")}|`,
    ...rows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`),
  ].join("\n")

interface LocalCtx {
  rt: Runtime
  arg: string
  full: boolean
  who?: string
  deps: WebDeps
}

/** Commands that are panels or app actions in the terminal, answered here as Markdown. */
const LOCAL: Record<string, (c: LocalCtx) => string | Promise<string>> = {
  help: ({ rt, full }) => {
    const all = commandCatalog(rt, full).filter((c) => c.allowed)
    return [...new Set(all.map((c) => c.group))]
      .map(
        (g) =>
          `### ${g}\n${all
            .filter((c) => c.group === g)
            .map((c) => `- \`${c.usage}\` ${c.description}`)
            .join("\n")}`,
      )
      .join("\n\n")
  },
  history: ({ rt }) => {
    const runs = listRunSummaries(rt, 30)
    return table(
      ["run", "title", "started", "agents", "changes"],
      runs.map((r) => [r.runId, `${r.current ? "● " : ""}${r.name ?? r.title}`, new Date(r.startedAt).toLocaleString(), r.agents, `+${r.added} −${r.removed}`]),
    )
  },
  resume: async (c) => {
    if (!c.arg) return (await LOCAL.history!(c)) as string
    const agents = await resumeRun(c.rt, c.arg)
    return agents.length ? `resumed ${agents.join(", ")}` : "nothing to resume in that run"
  },
  costs: ({ rt }) => {
    const rows = [...rt.state.agents.values()].map((a) => [a.name, a.adapter, a.model ?? "", formatCost(a.usage.costUsd)])
    return `${table(["agent", "adapter", "model", "cost"], rows)}\n\nTotal: ${formatCost(rt.state.totals.costUsd)}`
  },
  budget: ({ rt, arg, who }) => {
    if (arg) {
      const usd = Number(arg.replace(/^\$/, ""))
      if (!Number.isFinite(usd) || usd <= 0) throw new Error("usage: /budget <usd> — e.g. /budget 20")
      rt.setRunBudget(usd, who ?? "user")
    }
    return formatBudget(budgetView(rt.state.budgetUsd ?? rt.config.budget.run_usd, rt.state.budgetSpentUsd))
  },
  clean: async ({ rt, arg }) => {
    const r = await cleanNow(rt, { dryRun: /^(dry|--dry-run|-n)$/.test(arg) })
    return [r.summary, block(r.lines.join("\n"))].filter(Boolean).join("\n\n")
  },
  scores: ({ rt }) =>
    table(
      ["agent", "kind", "score", "merged", "approved", "changes asked"],
      getScorecards(rt).map((s) => [s.key, s.kind, `${Math.round(s.score * 100)}%`, s.merged, s.approved, s.changesRequested]),
    ),
  away: ({ rt, arg }) => {
    const minutes = Number(arg) > 0 ? Number(arg) : 30
    return block(redactSecrets(digestText(digest(rt.store.query({ runId: rt.runId }), Date.now() - minutes * 60_000, Date.now()))).text)
  },
  result: ({ rt, arg }) => {
    const ref = arg || rt.state.bus.findLast((b) => b.resultId)?.resultId
    const r = ref ? rt.storedResult(ref) : undefined
    return r?.text ?? (arg ? `no stored result for ${arg}` : "no results yet")
  },
  talk: ({ rt, arg }) => {
    const name = (id: string) => rt.state.agents.get(id)?.name ?? id
    const want = arg.replace(/^@/, "").toLowerCase()
    const lines = rt.state.bus
      .filter((m) => m.kind !== "heartbeat" && m.kind !== "progress")
      .filter((m) => !want || [name(m.from), name(m.to)].some((n) => n.toLowerCase() === want))
      .slice(-30)
      .map((m) => `- **${name(m.from)} → ${name(m.to)}**: ${(m.body.split("\n")[0] ?? "").slice(0, 300)}`)
    return lines.join("\n") || "no messages between agents yet"
  },
  radar: ({ rt }) => {
    const files = new Map<string, string[]>()
    for (const [agentId, w] of rt.state.workspaces) {
      if (w.mode !== "worktree" || w.merge?.status === "merged") continue
      for (const f of w.files) files.set(f.path, [...(files.get(f.path) ?? []), rt.state.agents.get(agentId)?.name ?? agentId])
    }
    const rows = [...files].sort((a, b) => b[1].length - a[1].length).map(([path, who]) => [who.length > 1 ? `**${path}**` : path, who.join(", ")])
    return rows.length ? table(["file", "changed by"], rows) : "no unmerged changes"
  },
  todos: ({ rt }) => {
    const out = [...rt.state.agents.values()]
      .filter((a) => a.planEntries?.length)
      .map((a) => `### ${a.name}\n${a.planEntries?.map((t) => `- [${t.status === "completed" ? "x" : " "}] ${t.content}`).join("\n")}`)
    return out.join("\n\n") || "no todo lists yet"
  },
  ps: async ({ rt, arg }) => {
    const s = await listProcesses(rt, arg ? { agent: arg } : {})
    const rows = s.agents.flatMap((a) => a.procs.map((p) => [a.name, p.pid, (p.cmd ?? p.name).slice(0, 120), formatBytes(p.rss), p.ports?.join(", ") ?? ""]))
    return rows.length ? table(["agent", "pid", "command", "memory", "ports"], rows) : (s.error ?? "nothing running")
  },
  mem: async ({ rt }) => {
    const s = await rt.resources.snapshot(true)
    return table(
      ["agent", "status", "memory", "processes"],
      s.agents.map((a) => [a.name, a.status, a.noProcess ? "—" : formatBytes(a.rss), a.count]),
    )
  },
  planmd: ({ rt }) => rt.planDoc.read().text,
  recipes: ({ rt }) =>
    listRecipes(rt.projectRoot)
      .map((r) => `- **${r.name}** ${r.description}`)
      .join("\n"),
  streamer: ({ rt, arg }) => {
    if (arg && arg !== "on" && arg !== "off") throw new Error("/streamer [on|off]")
    const on = arg ? arg === "on" : !streamerMode(rt.projectRoot, rt.config.ui?.streamer)
    const file = join(projectBatonDir(rt.projectRoot), "ui.json")
    let prefs: Record<string, unknown> = {}
    try {
      if (existsSync(file)) prefs = JSON.parse(readFileSync(file, "utf8"))
    } catch {}
    mkdirSync(projectBatonDir(rt.projectRoot), { recursive: true })
    writeFileSync(file, JSON.stringify({ ...prefs, streamer: on }, null, 2))
    return `streamer mode ${on ? "on" : "off"}`
  },
  web: ({ deps }) => {
    const d = deps.devices()
    const devices = table(
      ["id", "device", "last seen"],
      d.devices.map((x) => [x.id, x.name, new Date(x.lastSeen).toLocaleString()]),
    )
    const shares = d.shares.map((x) => `- \`${x.id}\` ${x.name} · ${x.watching} watching`).join("\n")
    return [devices, shares && `### Read-only links\n${shares}`, `Shared link: ${d.legacy ? "active" : "revoked"}`].filter(Boolean).join("\n\n")
  },
  share: ({ arg, deps }) => {
    const words = arg.split(/\s+/).filter(Boolean)
    const at = words.findIndex((w) => /^\d+(\.\d+)?[smhd]$/i.test(w))
    const expires = at >= 0 ? words.splice(at, 1)[0] : undefined
    const r = deps.share(words.join(" ") || undefined, expires)
    return [`Read-only link (works for ${r.expiresIn}):`, block(r.url), ...r.warnings.map((w) => `> ${w}`)].join("\n\n")
  },
  a2a: ({ rt }) => {
    const s = ensureA2A(rt, {})
    return `A2A agent at ${s.url}${s.token ? `\n\ntoken: \`${s.token}\`` : ""}`
  },
  shutdown: ({ rt }) => {
    const stop = shutdowns.get(rt)
    if (!stop) throw new Error("this daemon can't be stopped from here (run baton stop)")
    // after the answer has gone out
    setTimeout(stop, 250)
    return "stopping Baton and every agent…"
  },
}

const shutdowns = new WeakMap<Runtime, () => void>()
/** How `/shutdown` stops the daemon (set by the daemon). */
export function setShutdownHandler(rt: Runtime, fn: () => void): void {
  shutdowns.set(rt, fn)
}

/** What a command the daemon runs printed, as Markdown. */
function markdown(name: string, line: string, r: InputResult): string {
  const out = r.output ?? (r.routedTo.length ? `sent to ${r.routedTo.join(", ")}` : "done")
  // these print Markdown already
  if ((name === "plan" && /^\/plan\s+show\b/i.test(line)) || name === "btw") return out
  return out.includes("\n") ? block(out) : out
}

/** Is `/name` answered here rather than by the daemon's input router? */
export const isWebCommand = (line: string): boolean => {
  const [, name = ""] = /^\/(\S*)/.exec(line.trim()) ?? []
  const cmd = name.toLowerCase()
  return Object.hasOwn(LOCAL, COMMAND_ALIASES[cmd] ?? cmd)
}

/**
 * Run a slash command typed in the web view. `full`: the owner's browser (every command); otherwise the
 * line is held to `[remote] commands`. Shell commands (`$`, `!!`) are not slash commands and never pass here.
 */
export async function runWebCommand(rt: Runtime, line: string, o: { full: boolean; who?: string; deps: WebDeps }): Promise<CommandOutput> {
  const t = line.trim()
  const m = /^\/([\w-]+)\s*([\s\S]*)$/.exec(t)
  if (!m) throw new Error("not a slash command")
  const cmd = (m[1] as string).toLowerCase()
  const name = COMMAND_ALIASES[cmd] ?? cmd
  const spec = SPECS.find((s) => s.name === name)
  const refused = refusal(rt, spec?.ownerOnly ? spec : undefined, t, o.full)
  if (refused) throw new Refused(refused)
  if (spec?.unavailable) throw new Error(`/${cmd}: ${spec.unavailable}`)
  const title = `/${cmd}`
  if (isWebCommand(t)) {
    const output = await LOCAL[name]!({ rt, arg: (m[2] ?? "").trim(), full: o.full, who: o.who, deps: o.deps })
    return { title, output: output || "nothing to show" }
  }
  const r = await handleInput(rt, t, { who: o.who, origin: "remote", owner: o.full })
  return { title, output: markdown(name, t, r) }
}
