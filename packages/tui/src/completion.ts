/** Input completion: @mentions, /commands and their arguments. */
import { type BatonConfig, BUILTIN_LAYOUT_PRESETS, FEATURES, layoutPresetNames, listStyles, loadRoles, type RunState } from "@batonsh/kernel"
import type { BatonClient } from "@batonsh/sdk"
import { FRAME_STYLES, listThemes, STYLES } from "@batonsh/themes"
import { detectedAgents } from "./agents.ts"
import { fileIndexFor, formatBytes } from "./file-index.ts"
import { fuzzyFilter } from "./fuzzy.ts"
import { customCommandOptions } from "./inapp.ts"
import { keyText } from "./keymap.ts"
import { effortLevelsFor, modelDetailFor, modelsFor } from "./models.ts"

export interface Completion {
  /** Full input value after accepting. */
  replace: string
  label: string
  detail: string
  /** Indexes into `label` of the characters the query matched (shown bold). */
  hits?: number[]
}

/** Fuzzy-rank options by `v` (best first) and shift the match positions by `offset` for the label. */
function ranked<T extends { v: string }>(options: T[], q: string, offset = 0): (T & { hits: number[] })[] {
  return fuzzyFilter(options, q, (o) => o.v).map(({ item, match }) => ({ ...item, hits: match.positions.map((p) => p + offset) }))
}

export const LOCAL_COMMANDS: Record<string, string> = {
  theme: "/theme <name> — switch theme (ctrl+t for the picker)",
  style:
    "/style <classic|modern|…> — the look (shapes, not colors) · /style <concise|explanatory|review-only|yours> [agent] — how an agent answers · /style off",
  memory: "/memory [add <text> | edit | show [file]] — the instruction files agents read (AGENTS.md, CLAUDE.md, GEMINI.md); edit opens AGENTS.md in $EDITOR",
  login: "/login [agent] — sign in to an agent with its own login (the app steps aside for it)",
  background: "/background <theme|terminal> — paint the theme background or keep your terminal's",
  frame: "/frame <line|tab|bar|minimal|accent> — how panes are framed",
  layout: "/layout <preset|grid|list|swarm|wide> · /layout save <name> · /layout delete <name>",
  icons: "/icons <auto|unicode|nerd|ascii>",
  border: "/border <rounded|single|heavy|double|ascii|none>",
  look: "/look <native|unified>",
  bus: "/bus — toggle the bus pane",
  thoughts: "/thoughts — toggle agent reasoning",
  streamer: "/streamer [on|off] — streamer mode: mask secrets, emails, IPs, phone numbers and your paths on screen; hide share links",
  zoom: "/zoom <agent>",
  help: "/help — keyboard shortcuts",
  settings: "/settings — every setting, live",
  compare: "/compare — candidates side by side, pick a winner",
  history: "/history — past runs: resume (with their conversations), export",
  resume: "/resume — pick a past run to continue (same as /history)",
  costs: "/costs — spend per agent, tier and vendor",
  clean: "/clean [dry] — free disk: left-over worktrees, merged branches, old artifacts",
  budget: "/budget [usd] — spent and left; with an amount, set (or raise) the run budget for this run",
  timeline: "/timeline — the team on a timeline: turns, tools, approvals, messages, merges (alt+l)",
  talk: "/talk [agent] — conversations between agents, unanswered requests first (alt+c)",
  result: "/result [agent] — a worker's full result (the card shows its head and tail; alt+o)",
  radar: "/radar — conflict radar: files by agent, red where worktrees collide (alt+r)",
  processes: "/processes [agent] — same as /ps",
  ps: "/ps [agent] — what each agent has running: pid, command, memory, cpu, age, port; k ends one",
  mem: "/mem — memory per agent: RAM, biggest processes, sleep / end / stop (alt+m)",
  planmd: "/planmd — the team's PLAN: the living doc every agent reads and updates (alt+n; e edits it in $EDITOR)",
  permissions:
    "/permissions — approval rules with where each comes from (session · user · project): browse, add, delete · /permissions add|remove|allow … from the box",
  learned: "/learned — rules the team learned from your corrections, with where each came from; u undoes one",
  takeover: "/takeover <agent> — drive a worker in its own CLI; ctrl+] hands it back (T on a card)",
  handback: "/handback [agent|all] — give a taken-over worker back to Baton (when its take-over window is gone)",
  fork: "/fork <event#> [agents…] — branch the team from an event of this run (f in a replay)",
  away: "/away [minutes] — what happened while you were away (default 30 min)",
  guide: "/guide — short lessons on how Baton works",
  recipes: "/recipes — browse workflows",
  welcome: "/welcome — the first-run screen",
  web: "/web — follow & approve from your phone (QR code)",
  share: "/share [name] [2h] — a read-only link to watch this run (copied; revoke it in /web)",
  scores: "/scores — each agent's track record in this project",
  a2a: "/a2a — serve this team as an A2A agent (shows its URL)",
  vim: "/vim [on|off] — vim normal/insert modes in the message box",
  focus: "/focus [minutes] — do not disturb: only approvals and errors get through (default 25)",
  move: "/move [folder] [--merge|--stop] — move this session to another folder (wrong project?); the lead, its queue and the plan come along",
  quit: "/quit — leave and stop all agents (same as ctrl+c twice)",
  detach: "/detach — leave, but keep the team working in the background (baton re-attaches)",
  shutdown: "/shutdown — stop the daemon and all agents",
}

export const REMOTE_COMMANDS: Record<string, string> = {
  spawn: "/spawn [role] [adapter] [count] [label…] [--plan] — a tester, a reviewer, 3 codex agents… (--plan: it plans first, you approve)",
  roles: "/roles — what workers can be: tester, reviewer, debugger, … and yours",
  skills: "/skills [add <git url | owner/repo> · confirm · cancel · remove <name>] — skills workers can load, and where they came from",
  notes: "/notes [add <text>] — what the team learned about this project",
  team: "/team <name> [task] — start a saved team ([teams] in the config)",
  features: "/features [name on|off] — switch roles, skills, acceptance checks, team notes",
  doctor: "/doctor — check terminal, agents, sign-ins and config",
  init: "/init — set this project up (AGENTS.md, .baton/config.toml); never overwrites",
  commands: "/commands — your custom slash commands (.baton/commands/*.md, ~/.config/baton/commands, .claude/commands)",
  new: "/new [force] — end this chat, start an empty one (the old one stays in /history)",
  hooks: "/hooks — list the active user hooks with source and last result",
  kill: "/kill <name|all>",
  btw: "/btw [@agent] <question> — ask the lead's (or an agent's) context on the side; it keeps working and never sees it (alt+b reopens)",
  mcp: "/mcp [add <name> <command…|url> · remove|enable|disable <name>] — your MCP servers for every agent, with status",
  interrupt: "/interrupt <name|all>",
  mode: "/mode <orchestrator|…>",
  autonomy: "/autonomy <normal|ask|auto|yolo> — how freely every agent acts (shift+tab)",
  yolo: "/yolo — toggle YOLO: no prompts, no sandbox, every agent",
  model: "/model <agent|orchestrator> <model> — the agent's models are suggested (the lead can be set before its first prompt)",
  compact: "/compact <agent|orchestrator> [instructions] — summarise its conversation to free context (agents that support it)",
  clear: "/clear <agent|orchestrator> — fresh context: same agent, worktree and task, conversation dropped",
  effort: "/effort <agent|orchestrator> <level> — reasoning effort (low … max) for agents that support it; the lead can be set before its first prompt",
  label: "/label <agent> <text>",
  rename: "/rename <agent> <new-name>",
  agents: "/agents — installed adapters + auth",
  selftest: "/selftest [agent…] [--real] — which agent integrations still work (free; table as a note)",
  merge: "/merge <agent|all> — land worktree changes",
  sync: "/sync <agent>",
  undo: "/undo [agent] — undo the last merge",
  rewind: "/rewind <agent> [turn|undo] [force] — list an agent's turns, or restore its files to before one",
  review: "/review <agent> [reviewer]",
  diff: "/diff <agent>",
  plan: "/plan approve|reject [notes] · /plan show|note <text>|export [--force] — the team's PLAN · /plan <agent> on|off|approve|changes <notes> — plan mode",
  spec: "/spec <task> — spec + failing tests first · /spec approve · /spec changes <notes>",
  recipe: "/recipe <name> <task> — proven workflows",
  approve: "/approve [all]",
  issue: "/issue <n|url> — hand a GitHub issue to the lead",
  pr: "/pr [title] — preview a PR from merged work · /pr confirm to open it",
  train: "/train <pr…> — land PRs one at a time when CI is green · /train stop",
  deny: "/deny [all] [why…] — the reason goes to the agent",
}

const RECIPES: [string, string][] = [
  ["best-of-3", "3 vendors solve it independently; best lands"],
  ["plan-execute", "plan → your approval → parallel execution"],
  ["research-implement", "researcher → implementer → reviewer"],
  ["implement-review", "implement → cross-vendor review → fix"],
  ["debug-hypotheses", "competing theories, evidence decides"],
  ["test-first", "failing tests first, then make them pass"],
  ["shard", "split a mechanical change by directory"],
]

const KNOWN_ADAPTERS = [
  "claude",
  "codex",
  "opencode",
  "gemini",
  "cursor",
  "copilot",
  "goose",
  "qwen",
  "kiro",
  "droid",
  "cline",
  "claude-acp",
  "codex-acp",
  "opencode-acp",
  "acp",
  "mock",
]

/** Adapters /spawn can start: the installed ones (before detection arrives, the well-known ones). Never mock. */
function installedAdapters(client?: BatonClient): { v: string; d: string }[] {
  const found = detectedAgents(client)
  if (!found.length) return KNOWN_ADAPTERS.filter((v) => v !== "mock").map((v) => ({ v, d: "adapter" }))
  return found.filter((a) => a.installed && a.id !== "mock").map((a) => ({ v: a.id, d: a.auth === "missing" ? "adapter · signed out" : "adapter" }))
}

let themeNames: string[] | undefined

export function completions(input: string, run: RunState, config: BatonConfig, client?: BatonClient): Completion[] {
  if (!input) return []
  // /model <agent> <model>: the models that agent's CLI offers (any name can still be typed)
  const mdl = /^\/model\s+(\S+)\s+(\S*)$/.exec(input)
  if (mdl) {
    const [, who = "", q = ""] = mdl
    const a = [...run.agents.values()].find((x) => x.name.toLowerCase() === who.toLowerCase())
    // before the first prompt there is no lead yet: offer the configured lead's models, the pending pick as current
    const lead = !a && /^(orchestrator|lead)$/i.test(who)
    const adapter = lead ? config.orchestrator.agent : a?.adapter
    const current = lead ? (run.leadModel ?? config.orchestrator.model) : a?.model
    return ranked(
      modelsFor(client, adapter).map((v) => ({ v })),
      q,
    )
      .filter((o) => o.v !== q)
      .slice(0, 12)
      .map(({ v: m, hits }) => {
        const d = modelDetailFor(client, adapter, m)
        const about = [d?.displayName && d.displayName !== m ? d.displayName : "", d?.efforts?.length ? `effort ${d.efforts.join("/")}` : ""]
          .filter(Boolean)
          .join(" · ")
        return { replace: `/model ${who} ${m}`, label: m, detail: m === current ? "current" : about || (adapter ?? ""), hits }
      })
  }
  // /effort <agent> <level>: the levels that agent supports
  const eff = /^\/effort\s+(\S+)\s+(\S*)$/.exec(input)
  if (eff) {
    const [, who = "", q = ""] = eff
    const a = [...run.agents.values()].find((x) => x.name.toLowerCase() === who.toLowerCase())
    const lead = !a && /^(orchestrator|lead)$/i.test(who)
    const orch = lead && run.orchestratorId ? run.agents.get(run.orchestratorId) : undefined
    const target = orch ?? a
    const adapter = target ? target.adapter : lead ? config.orchestrator.agent : undefined
    const model = target ? target.model : lead ? (run.leadModel ?? config.orchestrator.model) : undefined
    const current = target ? target.effort : lead ? (run.leadEffort ?? config.orchestrator.effort) : undefined
    const levels = effortLevelsFor(client, adapter, model)
    if (!levels.length) return adapter ? [{ replace: input, label: "not supported", detail: `${adapter} has no effort setting`, hits: [] }] : []
    return levels
      .filter((l) => l.startsWith(q.toLowerCase()) && l !== q)
      .map((l) => ({ replace: `/effort ${who} ${l}`, label: l, detail: l === current ? "current" : (adapter ?? ""), hits: [] }))
  }
  // /command
  const cmd = /^\/([\w-]*)$/.exec(input)
  if (cmd) {
    const q = (cmd[1] ?? "").toLowerCase()
    const builtin = { ...REMOTE_COMMANDS, ...LOCAL_COMMANDS }
    // custom commands (markdown files) never shadow a built-in
    const custom = customCommandOptions(run.projectRoot).filter((o) => !(o.v in builtin))
    const all = [...Object.entries(builtin).map(([v, d]) => ({ v, d })), ...custom]
    return ranked(all, q, 1).map((o) => ({ replace: `/${o.v} `, label: `/${o.v}`, detail: keyText(o.d.replace(/^\/\S+\s*/, "")), hits: o.hits }))
  }
  const arg = /^\/([\w-]+)\s+(\S*)$/.exec(input)
  if (arg) {
    const [, c, q = ""] = arg
    let options: { v: string; d: string }[] = []
    const agents = () =>
      [...run.agents.values()].filter((a) => a.status !== "exited").map((a) => ({ v: a.name, d: `${a.adapter}${a.label ? ` · ${a.label}` : ""}` }))
    switch (c) {
      case "spawn":
        options = [
          ...[...(config.features?.roles === false ? [] : loadRoles(run.projectRoot || process.cwd(), config).values())].map((r) => ({
            v: r.name,
            d: `role · ${r.description}`,
          })),
          ...Object.keys(config.agents).map((k) => ({ v: k, d: `profile → ${config.agents[k]?.adapter}` })),
          ...installedAdapters(client),
        ]
        break
      case "compact":
      case "clear":
        options = agents()
        break
      case "kill":
      case "interrupt":
        options = [{ v: "all", d: "every agent" }, ...agents()]
        break
      case "btw":
        // a side question to that agent's context (default: the lead)
        options = agents().map((a) => ({ v: `@${a.v}`, d: `ask ${a.v}'s context · ${a.d}` }))
        break
      case "mcp":
        options = MCP_SUBCOMMANDS
        break
      case "features":
        options = FEATURES.map((f) => ({ v: f.key, d: `${config.features?.[f.key] ? "on" : "off"} · ${f.what}` }))
        break
      case "model":
        options = [...(run.orchestratorId ? [] : [{ v: "orchestrator", d: `the lead, before its first prompt · ${config.orchestrator.agent}` }]), ...agents()]
        break
      case "effort":
        options = [...(run.orchestratorId ? [] : [{ v: "orchestrator", d: `the lead, before its first prompt · ${config.orchestrator.agent}` }]), ...agents()]
        break
      case "label":
      case "rename":
      case "zoom":
      case "sync":
      case "undo":
      case "rewind":
      case "review":
      case "diff":
        options = agents()
        break
      case "merge":
        options = [{ v: "all", d: "every worktree" }, ...agents()]
        break
      case "recipe":
        options = RECIPES.map((r) => ({ v: r[0], d: r[1] }))
        break
      case "team":
        options = Object.entries(config.teams ?? {}).map(([k, m]) => ({ v: k, d: m.map((x) => x.role ?? x.adapter ?? "worker").join(", ") }))
        break
      case "notes":
        options = [{ v: "add", d: "add a note every new worker starts with (or start a line with #)" }]
        break
      case "vim":
        options = [
          { v: "on", d: "esc for normal mode: hjkl w b 0 $ x dd cw i a A o" },
          { v: "off", d: "plain text box" },
        ]
        break
      case "spec":
        options = [
          { v: "approve", d: "approve the spec and its tests" },
          { v: "changes", d: "send it back to the lead with notes" },
        ]
        break
      case "plan":
        options = [
          { v: "approve", d: "let the orchestrator dispatch" },
          { v: "reject", d: "send it back with notes" },
          { v: "note", d: "add a line to the team's PLAN log" },
          { v: "show", d: "print the team's PLAN" },
          { v: "export", d: "write the team's PLAN to PLAN.md in the project (--force overwrites yours)" },
          // /plan <agent> on|off|approve|changes: that agent's plan mode
          ...agents().map((a) => ({ v: a.v, d: `plan mode: /plan ${a.v} on|off|approve|changes <notes>` })),
        ]
        break
      case "permissions":
        options = [
          { v: "list", d: "every rule, in the order they're tried" },
          { v: "add", d: "allow|deny|ask [kind,…] [@agent] [regex] [--project|--user]" },
          { v: "remove", d: "<id> (s1, u2, p1 …)" },
          { v: "allow", d: "<request> [--project] — approve it and keep allowing ones like it" },
        ]
        break
      case "theme":
        themeNames ??= listThemes({ opencode: true }).map((t) => t.name)
        options = themeNames.map((v) => ({ v, d: "" }))
        break
      case "layout":
        options = [
          ...layoutPresetNames(config.ui.layouts).map((v) => ({
            v,
            d: `preset · ${(Object.hasOwn(config.ui.layouts, v) ? "yours" : BUILTIN_LAYOUT_PRESETS[v]?.description) ?? ""}`,
          })),
          ...["grid", "list", "swarm", "wide"].map((v) => ({ v, d: "base layout" })),
          { v: "base", d: "base layout: /layout base <grid|list|focus|swarm|wide>" },
          { v: "save", d: "save the current arrangement as a preset in this project" },
          { v: "delete", d: "delete one of your presets" },
        ]
        break
      case "icons":
        options = ["auto", "unicode", "nerd", "ascii"].map((v) => ({ v, d: "" }))
        break
      case "border":
        options = ["rounded", "single", "heavy", "double", "ascii", "none"].map((v) => ({ v, d: "" }))
        break
      case "look":
        options = ["native", "unified"].map((v) => ({ v, d: "" }))
        break
      case "style":
        options = [
          ...STYLES.map((s) => ({ v: s.name, d: `look · ${s.description}` })),
          ...listStyles(config.styles).map((s) => ({ v: s.name, d: `answers · ${s.description}` })),
          { v: "off", d: "no output style for the lead (/style off <agent> for one agent)" },
          { v: "list", d: "output styles and who uses which" },
        ]
        break
      case "background":
        options = [
          { v: "theme", d: "Baton paints the theme's background" },
          { v: "terminal", d: "your terminal's own background shows through" },
        ]
        break
      case "frame":
        options = FRAME_STYLES.map((v) => ({ v, d: "" }))
        break
      case "autonomy":
        options = [
          { v: "normal", d: "each agent uses its own setting" },
          { v: "ask", d: "everyone asks before acting" },
          { v: "auto", d: "agents act; destructive commands ask" },
          { v: "yolo", d: "no prompts, no sandbox" },
        ]
        break
      case "new":
        options = [{ v: "force", d: "leave even though agents have unmerged changes" }]
        break
      case "pr":
        options = [{ v: "confirm", d: "push a baton/… branch and open the pull request" }]
        break
      case "skills":
        options = [
          { v: "add", d: "install skills from a git url or owner/repo (shows them first)" },
          { v: "confirm", d: "install the skills /skills add showed" },
          { v: "cancel", d: "drop the pending install" },
          { v: "remove", d: "uninstall a skill installed from git" },
        ]
        break
      case "approve":
      case "deny":
        options = [{ v: "all", d: "every pending request" }]
        break
    }
    return ranked(options, q)
      .filter((o) => o.v !== q)
      .slice(0, 12)
      .map((o) => ({ replace: `/${c} ${o.v} `, label: o.v, detail: o.d, hits: o.hits }))
  }
  // @mention as the last token: agents, then roles, then the project's files
  const m = /(^|\s)@([^\s@]*)$/.exec(input)
  if (m) {
    const raw = m[2] ?? ""
    const prefix = input.slice(0, input.length - raw.length - 1)
    const names = [
      ...[...run.agents.values()]
        .filter((a) => a.status !== "exited")
        .map((a) => ({ v: a.name, d: `${a.adapter}${a.label ? ` · ${a.label}` : ""} · ${a.status}` })),
      { v: "all", d: "broadcast to every agent" },
    ]
    const roles = [...new Set([...run.agents.values()].map((a) => a.role).filter(Boolean))].map((r) => ({ v: `role:${r}`, d: "everyone with this role" }))
    const out: Completion[] = []
    // names can't contain "/": a path query only lists files
    if (!raw.includes("/")) {
      for (const n of [...ranked(names, raw, 1), ...ranked(roles, raw, 1)])
        out.push({ replace: `${prefix}@${n.v} `, label: `@${n.v}`, detail: n.d, hits: n.hits })
    }
    const root = run.projectRoot
    if (root && (raw.length > 0 || out.length === 0)) {
      const ix = fileIndexFor(root)
      for (const { entry, match } of ix.search(raw, Math.max(0, 12 - out.length))) {
        if (entry.path === raw) continue
        const size = entry.dir ? undefined : ix.sizeOf(entry.path)
        out.push({
          // a directory stays open (no trailing space) so tab descends into it
          replace: `${prefix}@${entry.path}${entry.dir ? "" : " "}`,
          label: `@${entry.path}`,
          detail: entry.dir ? "directory" : `file${size === undefined ? "" : ` · ${formatBytes(size)}`}`,
          hits: match.positions.map((p) => p + 1),
        })
      }
    }
    return out.slice(0, 12)
  }
  return []
}

/** `@path` tokens in a message that name files in the project (not agents). */
export function fileMentions(text: string, run: Pick<RunState, "agents" | "projectRoot">): string[] {
  const agentNames = new Set([...run.agents.values()].map((a) => a.name.toLowerCase()))
  const out: string[] = []
  for (const m of text.matchAll(/(^|\s)@([^\s@`]+)/g)) {
    const p = (m[2] ?? "").replace(/[,.;:!?)]+$/, "")
    if (!p || p === "all" || p.startsWith("role:") || agentNames.has(p.toLowerCase())) continue
    if (p.includes("/") || /\.\w+$/.test(p)) out.push(p)
  }
  return [...new Set(out)]
}

/**
 * The daemon routes a message that starts with `@name` to that agent. A message that starts
 * with a file mention is for the lead: quote leading file mentions so they aren't read as names.
 */
export function quoteLeadingFiles(text: string, files: string[]): string {
  if (!files.length) return text
  let rest = text
  let head = ""
  for (let m = /^@(\S+)(\s*)/.exec(rest); m; m = /^@(\S+)(\s*)/.exec(rest)) {
    const tok = (m[1] ?? "").replace(/[,.;:!?)]+$/, "")
    if (!files.includes(tok)) break
    head += `\`@${tok}\`${m[0].slice(1 + tok.length)}`
    rest = rest.slice(m[0].length)
  }
  return head + rest
}

const MCP_SUBCOMMANDS = [
  { v: "add", d: "add <name> [--project] [--env K=V] [--header 'K: V'] <command…|url>" },
  { v: "remove", d: "remove <name> — from Baton's config" },
  { v: "enable", d: "enable <name>" },
  { v: "disable", d: "disable <name> — imported ones too (.mcp.json, ~/.claude.json)" },
  { v: "check", d: "check — connect to each server now: status and tool count" },
  { v: "auth", d: "auth <name> — how to sign a server in" },
]
