/**
 * Main-input router. One line from the user can be:
 *   /command args          → daemon command (spawn, kill, mode, …)
 *   @name [@name2] text    → straight to those agents (bypassing the orchestrator)
 *   @all text / @role:x    → broadcast
 *   !name                  → interrupt that agent (!all for everyone)
 *   !!command              → run a shell command in the project root (output shown to you)
 *   anything else          → the orchestrator
 */
import { resolve } from "node:path"
import { addNote, FEATURES, type FeatureKey, isFeature, readNotes, setFeature } from "@batonsh/kernel"
import { resolveEffort, runCapture, shellCommand } from "@batonsh/protocol"
import { collectImages } from "./attachments.ts"
import { askBtw, btwLimits, closeBtw, parseBtw } from "./btw.ts"
import { CONTEXT_COMMANDS, runContextCommand } from "./context-cmd.ts"
import { commandsListing, runCustomCommand, warnCustomCommands } from "./custom-commands.ts"
import { forgetRawConfig } from "./extra-config.ts"
import { inlineFileMentions, mentionedPaths } from "./file-mentions.ts"
import { FORK_COMMANDS, runForkCommand } from "./fork-cmd.ts"
import { fetchIssue, issueTask, openPr, planPr } from "./github.ts"
import { describeHooks } from "./hooks.ts"
import { runDoctor, runInit, runLogin } from "./inapp-cli.ts"
import { MCP_USAGE, mcpCommand, splitWords } from "./mcp-servers.ts"
import { runMemoryCommand } from "./memory-cmd.ts"
import { moveSession, projectWarning } from "./move.ts"
import { isStartingNewChat, startNewChat } from "./newchat.ts"
import { PERMISSIONS_USAGE, permissionsCommand } from "./permissions-cmd.ts"
import { planCommand } from "./planmode.ts"
import { formatPoll, startPoll } from "./poll.ts"
import { listRecipes, renderRecipe } from "./recipes.ts"
import { remoteInputRefusal } from "./remote-allow.ts"
import { REWIND_USAGE, rewindCommand } from "./rewind.ts"
import type { Runtime } from "./runtime.ts"
import { type Clock, describeWhen, scheduleLines, schedulerFor, splitSchedule } from "./schedule.ts"
import { formatSelftest, realEstimate, runSelftest, type SelftestOptions, type SelftestReport, selftestOverrides, selftestTargets } from "./selftest.ts"
import { cancelShells, parseShellPass, shellPassRefusal, trackShell } from "./shell-pass.ts"
import { cancelSkillAdd, confirmSkillAdd, previewSkillAdd, removeSkill, skillsGallery } from "./skills-gallery.ts"
import { specFirstTask } from "./spec.ts"
import { runStyleCommand, styleListing } from "./styles.ts"
import { handBack } from "./takeover.ts"
import { describeMembers, noteRecipe, readTeams, recipeUsed, removeTeam, saveTeam, teamLines } from "./teams.ts"
import { parsePrList, startTrain, trainFor } from "./train.ts"

export interface InputResult {
  routedTo: string[]
  /** The pending inputs it created (see `input.pending`): cancel / edit them by id until delivered. */
  inputIds?: string[]
  command?: string
  output?: string
  /** `!!command`: what ran and what it printed. */
  shell?: ShellRun
}

export interface ShellRun {
  command: string
  output: string
  exitCode: number | null
  timedOut: boolean
  durationMs: number
}

/** `!!` commands are killed (with their whole process tree) after this long. */
export const SHELL_TIMEOUT_MS = 120_000
/** Output kept from a `!!` command (its tail). */
const SHELL_MAX_OUTPUT = 64_000

/**
 * `!!command`: the user runs a shell command in the project root. It goes through the policy like
 * any execute action — the user typed it, so it is allowed whatever the rules say — and is logged.
 */
export async function runUserShell(
  rt: Runtime,
  command: string,
  opts: { who?: string; timeoutMs?: number; signal?: AbortSignal; prefix?: string } = {},
): Promise<ShellRun> {
  const who = opts.who ?? "user"
  const decision = rt.policy.decide({ agentId: "user", agentName: who, adapter: "user", title: `Bash(${command})`, kind: "execute", detail: command })
  rt.emit({
    type: "log",
    data: { level: "info", message: `${who} ran ${opts.prefix ?? "!!"}${command} in ${rt.projectRoot} (policy: ${decision}; allowed: typed by the user)` },
  })
  const started = Date.now()
  const timeoutMs = opts.timeoutMs ?? SHELL_TIMEOUT_MS
  // only a tail is ever held (`!!yes` must not fill the daemon's memory); the rest is drained and dropped
  const r: Awaited<ReturnType<typeof runCapture>> = await runCapture(shellCommand(command), {
    cwd: rt.projectRoot,
    timeoutMs,
    maxBytes: SHELL_MAX_OUTPUT * 4,
    signal: opts.signal,
  }).catch((e: unknown) => ({
    code: null as number | null,
    stdout: "",
    stderr: e instanceof Error ? e.message : String(e),
    timedOut: false,
  }))
  let output = `${r.stdout}${r.stderr}`.replace(/\s+$/, "")
  if (output.length > SHELL_MAX_OUTPUT || r.dropped) {
    const cut = Math.max(0, output.length - SHELL_MAX_OUTPUT)
    output = `… (${r.dropped ? `earlier output (${r.dropped} bytes) and ${cut}` : cut} characters cut)\n${output.slice(-SHELL_MAX_OUTPUT)}`
  }
  if (r.timedOut) output += `${output ? "\n" : ""}(timed out after ${Math.round(timeoutMs / 1000)}s — stopped)`
  if (r.aborted) output += `${output ? "\n" : ""}(cancelled)`
  const run = { command, output, exitCode: r.timedOut || r.aborted ? null : r.code, timedOut: r.timedOut, durationMs: Date.now() - started }
  rt.emit({
    type: "log",
    data: {
      level: run.exitCode === 0 ? "info" : "warn",
      message: `${opts.prefix ?? "!!"}${command} → ${r.timedOut ? "timed out" : r.aborted ? "cancelled" : `exit ${r.code}`}`,
    },
  })
  return run
}

export const DAEMON_COMMANDS: Record<string, string> = {
  spawn: "/spawn <adapter|profile> [count] [label…] — start agents (e.g. /spawn codex 5 typo hunt)",
  new: "/new [force] — end this chat and start an empty one (the old one stays in /history)",
  kill: "/kill <name|all> — stop agents",
  interrupt: "/interrupt <name|all> — interrupt current turns",
  mode: "/mode <orchestrator|solo|…> — switch orchestrator playbook",
  autonomy: "/autonomy <normal|ask|auto|yolo> — how freely every agent acts (shift+tab cycles)",
  yolo: "/yolo — toggle YOLO for every agent: no prompts, no sandbox",
  model: "/model <name> <model> — switch an agent's model",
  effort: "/effort [<name|orchestrator> <level>] — reasoning effort (low … max) for agents that support it; no arguments lists them",
  label: "/label <name> <text> — set an agent's card label",
  rename: "/rename <name> <new-name>",
  agents: "/agents — list agents and installed adapters",
  merge: "/merge <agent|all> — merge worktree changes into the project",
  undo: "/undo [agent] — undo the last merge (three-way: later edits are kept)",
  rewind: REWIND_USAGE,
  sync: "/sync <agent> — bring the project's latest state into an agent's worktree",
  review: "/review <agent> [reviewer] — cross-vendor review of an agent's changes",
  diff: "/diff <agent> — show what an agent changed",
  move: "/move [folder] [--merge|--stop] — move this session to another folder (wrong project?)",
  plan: "/plan approve|reject [notes] — decide on the orchestrator's proposed plan · /plan show|note <text>|export [--force] — the team's PLAN · /plan <agent> on|off|approve|changes <notes> — an agent's plan mode",
  permissions: PERMISSIONS_USAGE,
  spec: "/spec <task> — the lead writes SPEC.md + failing acceptance tests first · /spec approve [notes] · /spec changes <notes>",
  recipe: "/recipe <name> <task> — run a proven multi-agent workflow (best-of-3, plan-execute, …)",
  issue: "/issue <n|url> — hand a GitHub issue to the orchestrator",
  pr: "/pr [title] — preview a pull request from what this run merged · /pr confirm [title] — push + open it",
  train: "/train <pr…> — land PRs one at a time when CI is green (merge train) · /train — show it · /train stop",
  team: "/team [name [task]] · /team save <name> · /team remove <name> — saved teams with their track record",
  schedule:
    '/schedule "<when>" <command> — run it later / repeatedly ("every weekday 9:00", "every 30m", "in 20m", cron) · /schedule list · /schedule cancel <id>',
  after: "/after <agent> <command> — run it when that agent next reports",
  selftest:
    "/selftest [agent…] [--real] — check which agent integrations still work, in the background (free; --real runs a small paid task) · the table arrives as a note",
  mcp: MCP_USAGE,
  ...CONTEXT_COMMANDS,
  hooks: "/hooks — list the active user hooks ([[hooks]] in config) with source and last result",
  btw: "/btw [@agent] <question> — ask the lead's (or an agent's) context on the side: it keeps working and never sees it",
  "ask-all": "/ask-all [--fresh n] [--agents a,b] [--adapters x,y] <question> — ask agents the same read-only question, answers side by side",
  memory: "/memory — the instruction files agents read here · /memory add <text> appends to AGENTS.md · /memory edit opens it in $EDITOR",
  doctor: "/doctor — check terminal, agents, sign-ins and config",
  init: "/init — set this project up (AGENTS.md, .baton/config.toml); never overwrites",
  login: "/login [agent] — sign in to an agent with its own login (the app steps aside for it)",
  style: "/style [<name> [agent|all]|off [agent|all]|list] — output style: concise, explanatory, review-only or your own [styles.<name>]",
  commands: "/commands — your custom slash commands (.baton/commands/*.md, ~/.config/baton/commands, .claude/commands)",
  approve: "/approve [all] — approve the oldest (or all) pending requests",
  deny: "/deny [all] — deny the oldest (or all) pending requests",
}

/**
 * `who`: the person who typed it (shared runs) — the receiving agent's next turn is attributed to them.
 * `delivery`: how it reaches a busy agent (`auto`: steer when the adapter can, else queue).
 * `shell`: `!!command` may run (only for someone at this machine's terminal: never the web view or MCP clients).
 */
export async function handleInput(
  rt: Runtime,
  raw: string,
  opts: {
    who?: string
    shell?: boolean
    delivery?: "auto" | "steer" | "queue"
    /** `remote`: typed in the web view: commands it schedules are held to `[remote] commands` too. */
    origin?: "remote"
    /** The web view's owner (full control): may change memory and skills, and what they schedule isn't held to `[remote] commands`. */
    owner?: boolean
    /** A plain message for the lead: no /command, !interrupt, !!shell or @mention, whatever it starts with. */
    plain?: boolean
  } = {},
): Promise<InputResult> {
  const text = raw.trim()
  // while /new switches runs nothing may start a lead in the old one; stopping things stays possible (!interrupt, /kill)
  if (isStartingNewChat(rt) && (opts.plain || !/^(!(?!!)|\/kill(\s|$))/.test(text))) throw new Error("starting a new chat — try again in a moment")
  const mode = opts.delivery === "steer" || opts.delivery === "queue" ? opts.delivery : undefined
  if (!text) return { routedTo: [] }
  if (opts.plain) {
    const orch = await rt.ensureOrchestrator()
    const img = collectImages(text, rt.projectRoot, agentNames(rt))
    const attach = inlineFileMentions(img.text, rt.projectRoot, agentNames(rt))
    return { routedTo: [orch.info.name], inputIds: [await rt.userInput(orch.info.agentId, img.text, { who: opts.who, mode, attach, images: img.images })] }
  }

  if (text.startsWith("/")) return await handleCommand(rt, text, opts)

  const pass = parseShellPass(text)
  if (pass !== undefined) {
    if (!pass) throw new Error("usage: $ <command> — runs it in the project root (output is shown to you only)")
    const refusal = shellPassRefusal(rt, opts)
    if (refusal) throw new Error(refusal)
    const job = trackShell(rt)
    try {
      return { routedTo: [], command: "shell", shell: await runUserShell(rt, pass, { who: opts.who, signal: job.signal, prefix: "$ " }) }
    } finally {
      job.done()
    }
  }

  if (text.startsWith("!!")) {
    const command = text.slice(2).trim()
    if (!command) throw new Error("usage: !!<command> — runs it in the project root")
    if (!opts.shell) throw new Error("!!commands only run from Baton in your terminal")
    const job = trackShell(rt)
    try {
      return { routedTo: [], command: "shell", shell: await runUserShell(rt, command, { who: opts.who, signal: job.signal }) }
    } finally {
      job.done()
    }
  }

  if (text.startsWith("!")) {
    const target = text.slice(1).trim() || "all"
    // `!shell` (ctrl+c on a running `$` command) stops it — unless an agent is really named that
    if (target === "shell" && !rt.findAgent("shell")) return { routedTo: [], command: `cancelled ${cancelShells(rt)} shell command(s)` }
    const targets = target === "all" ? [...rt.agents.values()].filter((a) => a.busy) : [rt.findAgent(target)].filter(Boolean)
    for (const t of targets) await rt.interrupt(t!.info.agentId)
    return { routedTo: targets.map((t) => t!.info.name), command: "interrupt" }
  }

  // leading @mentions
  const mentions: string[] = []
  let rest = text
  while (true) {
    const m = /^@([\w.:*-]+)[,\s]*/.exec(rest)
    if (!m) break
    // `@README.md …` from a client that doesn't quote it: a file for the lead, not an agent address
    const tok = /^@(\S+)/.exec(rest)?.[1] ?? ""
    if (mentionedPaths(`@${tok}`, agentNames(rt)).length && !rt.resolveRecipients(m[1] as string).length) break
    mentions.push(m[1] as string)
    rest = rest.slice(m[0].length)
  }
  if (mentions.length) {
    if (!rest.trim()) throw new Error("message is empty")
    const targets = new Map<string, { agentId: string; name: string }>()
    const img = collectImages(rest, rt.projectRoot, agentNames(rt))
    const attach = inlineFileMentions(img.text, rt.projectRoot, agentNames(rt))
    for (const mention of mentions) {
      const recipients = rt.resolveRecipients(mention === "all" ? "*" : mention)
      if (recipients.length === 0) throw new Error(`no agent matches @${mention}`)
      for (const r of recipients) targets.set(r.info.agentId, { agentId: r.info.agentId, name: r.info.name })
    }
    // each agent gets it as the user's own input: pending until it reads it (input.* events)
    const inputIds: string[] = []
    for (const t of targets.values()) inputIds.push(await rt.userInput(t.agentId, img.text, { who: opts.who, mode, attach, images: img.images }))
    return { routedTo: [...targets.values()].map((t) => t.name), inputIds }
  }

  const orch = await rt.ensureOrchestrator()
  const img = collectImages(text, rt.projectRoot, agentNames(rt))
  const attach = inlineFileMentions(img.text, rt.projectRoot, agentNames(rt))
  const inputId = await rt.userInput(orch.info.agentId, img.text, { who: opts.who, mode, attach, images: img.images })
  return { routedTo: [orch.info.name], inputIds: [inputId] }
}

const agentNames = (rt: Runtime) => [...rt.agents.values()].map((a) => a.info.name)

const selftests = new WeakMap<Runtime, Promise<SelftestReport | undefined>>()

/**
 * `/selftest`: run it off the input path and post the table as a note (on the lead's card when
 * there is one). A broken agent makes it an error note, which notifies you like a failed agent does.
 */
export async function runSelftestInBackground(rt: Runtime, o: SelftestOptions & { agents: string[] }): Promise<SelftestReport | undefined> {
  const lead = () => rt.orchestrator()?.info.agentId
  try {
    const report = await runSelftest(rt.registry, { overrides: selftestOverrides(rt.config), ...o })
    const broken = report.rows.filter((r) => report.broken.includes(r.agent))
    const head = broken.length
      ? `selftest: ${broken.map((b) => `${b.agent} broke${b.brokeSince ? ` since ${b.brokeSince}` : ""}`).join(", ")}`
      : `selftest: nothing broken`
    rt.emit({ type: "orch.note", data: { level: broken.length ? "error" : "info", text: `${head}\n${formatSelftest(report)}` } }, lead())
    // the registry's cached detect results may predate an update the selftest just saw
    for (const r of report.rows) rt.registry.forget(r.agent)
    return report
  } catch (e) {
    rt.emit({ type: "orch.note", data: { level: "error", text: `selftest: couldn't run (${e instanceof Error ? e.message : String(e)})` } }, lead())
    return undefined
  }
}

/** Start the runtime's scheduler: due commands run as if typed (by the person who scheduled them). */
export function startScheduler(rt: Runtime, clock?: Clock) {
  return schedulerFor(
    rt,
    async (command, entry) => {
      // scheduled from a phone: still only what a phone may run (checked again: the config may have changed)
      const refused = entry.origin === "remote" ? remoteInputRefusal(rt, command) : undefined
      if (refused) throw new Error(refused)
      return handleInput(rt, command, { who: entry.who ?? "schedule", ...(entry.origin ? { origin: entry.origin } : {}) })
    },
    clock,
  )
}

/** What a command scheduled now is held to: the web view's allowlist, unless the owner scheduled it. */
const scheduledOrigin = (opts: { origin?: "remote"; owner?: boolean }) => (opts.owner ? undefined : opts.origin)

/** A command a phone schedules must itself pass the phone's allowlist. */
function checkScheduled(rt: Runtime, command: string, origin: "remote" | undefined) {
  const refused = origin === "remote" ? remoteInputRefusal(rt, command) : undefined
  if (refused) throw new Error(refused)
}

async function handleCommand(
  rt: Runtime,
  text: string,
  opts: { who?: string; origin?: "remote"; shell?: boolean; owner?: boolean } = {},
): Promise<InputResult> {
  const [cmdRaw, ...args] = text.slice(1).split(/\s+/)
  const cmd = (cmdRaw ?? "").toLowerCase()
  /** The command's text after its name, as typed (quotes kept). */
  const rest = text.slice(1 + (cmdRaw ?? "").length).trim()
  const byName = (n: string | undefined) => {
    if (!n) throw new Error("agent name required")
    const a = rt.findAgent(n)
    if (!a) throw new Error(`no agent "${n}"`)
    return a
  }
  // a switched-off feature explains how to turn it on instead of acting as if it were empty
  const off = (key: FeatureKey) => {
    const f = FEATURES.find((x) => x.key === key)
    return { routedTo: [], command: cmd, output: `${f?.label ?? key} are off. /features ${key} on turns them on (or /settings → Team features).` }
  }
  warnCustomCommands(rt)
  switch (cmd) {
    case "memory":
      return { routedTo: [], command: cmd, ...runMemoryCommand(rt, args, rest, { shell: opts.shell || opts.owner }) }
    case "doctor":
      return { routedTo: [], command: cmd, output: await runDoctor(rt) }
    case "init":
      return { routedTo: [], command: cmd, output: await runInit(rt) }
    case "login":
      return { routedTo: [], command: cmd, output: await runLogin(rt, args) }
    case "style":
    case "styles":
      return { command: cmd, ...(cmd === "styles" ? { routedTo: [], output: styleListing(rt) } : runStyleCommand(rt, args)) }
    case "commands":
      return { routedTo: [], command: cmd, output: commandsListing(rt) }
    case "features": {
      // /features · /features notes on · /features roles off
      const [key, val] = [args[0]?.toLowerCase(), args[1]?.toLowerCase()]
      if (key && isFeature(key)) {
        const on = val ? ["on", "true", "yes", "1"].includes(val) : !rt.config.features[key]
        setFeature(rt.projectRoot, key, on)
        rt.config.features[key] = on
        return {
          routedTo: [],
          command: cmd,
          output: `${FEATURES.find((f) => f.key === key)?.label}: ${on ? "on" : "off"} (.baton/config.toml) · applies to agents started from now on`,
        }
      }
      if (key) throw new Error(`no feature "${key}" (${FEATURES.map((f) => f.key).join(", ")})`)
      return {
        routedTo: [],
        command: cmd,
        output: `${FEATURES.map((f) => `${rt.config.features[f.key] ? "✓" : "✗"} ${f.key.padEnd(11)} ${f.what}`).join("\n")}\n/features <name> on|off`,
      }
    }
    case "spawn": {
      // /spawn [role] [adapter] [count] [label…] — any part optional: `/spawn tester`, `/spawn codex 3 hunt`,
      // `/spawn tester codex 2 auth tests`; no adapter → the role's, else the default worker
      // --plan / mode:plan anywhere: it starts in plan mode
      const planIdx = args.findIndex((x) => /^(--plan|mode[:=]plan)$/i.test(x))
      const mode = planIdx >= 0 ? ("plan" as const) : undefined
      if (planIdx >= 0) args.splice(planIdx, 1)
      const roles = rt.roles()
      const known = (x?: string) => !!x && (!!rt.registry.get(x) || !!rt.config.agents[x])
      let role: string | undefined
      if (args[0] && roles.has(args[0].toLowerCase()) && !known(args[0])) role = args.shift()?.toLowerCase()
      const adapter = known(args[0]) ? (args.shift() as string) : ""
      let count = 1
      if (args[0] && /^\d+$/.test(args[0])) count = Math.min(16, Number(args.shift()))
      const label = args.join(" ") || role || undefined
      const names: string[] = []
      for (let i = 0; i < count; i++) names.push((await rt.spawn({ adapter, label, ...(role ? { role } : {}), ...(mode ? { mode } : {}) })).name)
      return { routedTo: names, command: cmd, output: `spawned ${names.join(", ")}${role ? ` as ${role}` : ""}${mode ? " in plan mode" : ""}` }
    }
    case "roles": {
      if (!rt.config.features.roles) return off("roles")
      const lines = [...rt.roles().values()].map(
        (r) => `${r.name.padEnd(12)} ${r.description}${r.access === "read-only" ? " · read-only" : ""}${r.source !== "builtin" ? ` · ${r.source}` : ""}`,
      )
      return { routedTo: [], command: cmd, output: `${lines.join("\n")}\n/spawn <role> starts one · add your own in .baton/roles/<name>.md` }
    }
    case "skills": {
      if (!rt.config.features.skills) return off("skills")
      const sub = args[0]?.toLowerCase()
      if (sub === "add" || sub === "install" || sub === "confirm" || sub === "cancel" || sub === "remove") {
        // installing writes files agents will follow: only for the person at this machine's terminal
        if (!opts.shell && !opts.owner)
          throw new Error(`/skills ${sub} only works in Baton's own terminal app (or baton skills ${sub === "confirm" ? "add" : sub} in a shell)`)
        const output =
          sub === "confirm"
            ? confirmSkillAdd(rt)
            : sub === "cancel"
              ? cancelSkillAdd(rt)
              : sub === "remove"
                ? removeSkill(rt, args[1])
                : await previewSkillAdd(rt, args.slice(1))
        return { routedTo: [], command: cmd, output }
      }
      return { routedTo: [], command: cmd, output: skillsGallery(rt) }
    }
    case "learned": {
      // /learned · /learned undo <id>
      if (args[0] === "undo") {
        if (!args[1]) throw new Error("usage: /learned undo <id>")
        const l = rt.learning.undo(args[1])
        return { routedTo: [], command: cmd, output: `unlearned: ${l.text} (out of ${l.where})` }
      }
      const { learned } = rt.learning.list()
      return {
        routedTo: [],
        command: cmd,
        output: learned.length
          ? `${learned.map((l) => `${l.id}  ${l.date}  ${l.text}  → ${l.where}\n    ${l.source.context ?? l.source.kind}: "${l.source.quote}"`).join("\n")}\n/learned undo <id> takes one back`
          : "nothing learned yet: when you correct the team, Baton offers to save it as a rule (in the inbox)",
      }
    }
    case "notes": {
      if (!rt.config.features.notes) return off("notes")
      if (args[0] === "add" && args.length > 1) {
        const added = addNote(rt.projectRoot, opts.who ?? "you", args.slice(1).join(" "))
        return { routedTo: [], command: cmd, output: added ? "noted: every new worker will start with it" : "already noted" }
      }
      const notes = readNotes(rt.projectRoot)
      return {
        routedTo: [],
        command: cmd,
        output: notes.length
          ? `${notes.map((n) => `• ${n.text}`).join("\n")}\n(.baton/notes.md · /notes add <text>)`
          : "no team notes yet (/notes add <text>, or agents add them with the note tool)",
      }
    }
    case "team":
    case "teams": {
      const sub = args[0]?.toLowerCase()
      if (sub === "save") {
        const name = args[1]
        if (!name) throw new Error("usage: /team save <name> — saves the workers running now (and the recipe used) to [teams]")
        const r = saveTeam(rt, name, recipeUsed(rt))
        return {
          routedTo: [],
          command: "team",
          output: `saved team ${name}: ${describeMembers(r.members)}${r.members[0]?.recipe ? ` · recipe ${r.members[0].recipe}` : ""} (${r.path}) · /team ${name} [task] starts it`,
        }
      }
      if (sub === "remove" || sub === "delete") {
        if (!args[1]) throw new Error("usage: /team remove <name>")
        const removed = removeTeam(rt.projectRoot, args[1])
        forgetRawConfig(rt.config)
        if (removed) delete rt.config.teams[args[1]]
        return { routedTo: [], command: "team", output: removed ? `removed team ${args[1]}` : `no team "${args[1]}" in .baton/config.toml` }
      }
      const teams = readTeams(rt)
      const team = sub && sub !== "list" ? teams.find((t) => t.name === args[0]) : undefined
      if (!team) {
        if (sub && sub !== "list") throw new Error(`no team "${args[0]}"${teams.length ? ` (teams: ${teams.map((t) => t.name).join(", ")})` : ""}`)
        return {
          routedTo: [],
          command: "team",
          output: teams.length
            ? `${teamLines(rt).join("\n")}\n/team <name> [task] starts one · /team save <name> saves the workers running now`
            : 'no teams yet: /team save <name> saves the workers running now, or [teams] frontend = [{ role = "frontend" }, { role = "tester", adapter = "codex" }] in .baton/config.toml',
        }
      }
      const lead = rt.orchestrator()
      const names: string[] = []
      for (const m of team.members)
        for (let i = 0; i < (m.count ?? 1); i++)
          names.push(
            (
              await rt.spawn({
                adapter: m.adapter ?? "",
                ...(m.role ? { role: m.role } : {}),
                ...(m.model ? { model: m.model } : {}),
                ...(m.skills?.length ? { skills: m.skills } : {}),
                label: m.label ?? m.role,
                ...(lead ? { parentId: lead.info.agentId } : {}),
              })
            ).name,
          )
      const task = args.slice(1).join(" ").trim()
      const recipe = task && team.recipe ? listRecipes(rt.projectRoot).find((x) => x.name === team.recipe) : undefined
      // the lead coordinates the team it was given (and gets the task — through the team's recipe when it has one)
      if (lead)
        await rt.promptAgent(
          lead.info.agentId,
          `[baton] Team "${team.name}" is ready: ${names.join(", ")}. Give them work with send_message (they are idle).${
            recipe ? `\n\n${renderRecipe(recipe, task)}` : task ? `\n\nTask: ${task}` : ""
          }`,
          { from: "user" },
        )
      if (recipe) noteRecipe(rt, recipe.name)
      return { routedTo: names, command: "team", output: `team ${team.name}: ${names.join(", ")}${recipe ? ` · recipe ${recipe.name}` : ""}` }
    }
    case "mcp":
      // quotes kept: --header "Authorization: Bearer …"
      return {
        routedTo: [],
        command: cmd,
        output: await mcpCommand(rt.projectRoot, rt.config, splitWords(rest), {
          onProbed: (text) => rt.emit({ type: "orch.note", data: { level: "info", text: `MCP servers:\n${text}` } }),
        }),
      }
    case "new": {
      if (args[0] && args[0] !== "force") throw new Error(DAEMON_COMMANDS.new!)
      return { routedTo: [], command: cmd, output: await startNewChat(rt, args[0] === "force") }
    }
    case "kill": {
      const targets = args[0] === "all" ? [...rt.agents.values()].filter((a) => !a.info.isOrchestrator && !a.closing) : [byName(args[0])]
      await Promise.all(targets.map((t) => rt.kill(t.info.agentId)))
      return { routedTo: targets.map((t) => t.info.name), command: cmd, output: `killed ${targets.length}` }
    }
    case "handback": {
      // give a taken-over worker back to Baton without its take-over window (e.g. after a crash)
      const targets = args[0] === "all" || !args[0] ? [...rt.agents.values()].filter((a) => a.held) : [byName(args[0])]
      if (!targets.length) return { routedTo: [], command: cmd, output: "nothing is taken over" }
      const back = targets.filter((t) => handBack(rt, t.info.agentId).ok)
      if (!back.length) throw new Error(`${targets[0]?.info.name} isn't taken over`)
      return { routedTo: back.map((t) => t.info.name), command: cmd, output: `handed back: ${back.map((t) => t.info.name).join(", ")}` }
    }
    case "interrupt": {
      const targets = !args[0] || args[0] === "all" ? [...rt.agents.values()].filter((a) => a.busy) : [byName(args[0])]
      for (const t of targets) await rt.interrupt(t.info.agentId)
      return { routedTo: targets.map((t) => t.info.name), command: cmd }
    }
    case "issue": {
      if (!args[0]) throw new Error("usage: /issue <number|#n|owner/repo#n|url>")
      const issue = await fetchIssue(rt, args[0])
      const lead = await rt.ensureOrchestrator()
      await rt.promptAgent(lead.info.agentId, issueTask(issue), { from: "user" })
      return { routedTo: [lead.info.name], command: cmd, output: `issue #${issue.number}: ${issue.title} → orchestrator` }
    }
    case "pr": {
      if (args[0] === "confirm") {
        const r = await openPr(rt, args.slice(1).join(" ") || undefined)
        return { routedTo: [], command: cmd, output: `opened ${r.url} (${r.files.length} files on ${r.branch})${r.warning ? `\nwarning: ${r.warning}` : ""}` }
      }
      const p = await planPr(rt, args.join(" ") || undefined)
      return {
        routedTo: [],
        command: cmd,
        output: `PR preview: "${p.title}" · ${p.files.length} file${p.files.length === 1 ? "" : "s"} (${p.files.slice(0, 6).join(", ")}${p.files.length > 6 ? ", …" : ""}) · ${p.repo.owner}/${p.repo.repo} ${p.branch} → ${p.base}${rt.config.github.draft ? " (draft)" : ""}. Your working tree and branch stay as they are. Run /pr confirm to push and open it.`,
      }
    }
    case "train": {
      if (!args.length) {
        const t = trainFor(rt)
        return { routedTo: [], command: cmd, output: `${t.line()}${t.running ? "" : " (idle)"} · ${DAEMON_COMMANDS.train}` }
      }
      if (args[0] === "stop") {
        const t = trainFor(rt)
        t.stop()
        return { routedTo: [], command: cmd, output: `stopping after the current step: ${t.line()}` }
      }
      return { routedTo: [], command: cmd, output: startTrain(rt, parsePrList(args)) }
    }
    case "autonomy":
    case "yolo": {
      const levels = ["normal", "ask", "auto", "yolo"] as const
      const want = cmd === "yolo" ? (rt.autonomy === "yolo" ? "normal" : "yolo") : args[0]
      if (!want) return { routedTo: [], command: cmd, output: `autonomy: ${rt.autonomy}` }
      if (!levels.includes(want as (typeof levels)[number])) throw new Error(`autonomy levels: ${levels.join(", ")}`)
      const r = await rt.setAutonomy(want as (typeof levels)[number])
      return { routedTo: [], command: cmd, output: autonomySummary(r) }
    }
    case "mode": {
      if (!args[0]) return { routedTo: [], command: cmd, output: `mode: ${rt.state.mode}` }
      rt.setMode(args[0])
      return { routedTo: [], command: cmd, output: `mode: ${args[0]}` }
    }
    case "model": {
      // the lead doesn't exist until the first prompt: the choice is kept and the lead starts with it
      if (args[0] && /^(orchestrator|lead)$/i.test(args[0]) && args[1] && !rt.orchestrator()) {
        if (!rt.config.orchestrator.enabled) throw new Error("orchestrator is disabled (orchestrator.enabled = false)")
        rt.emit({ type: "orch.model", data: { model: args[1] } })
        return { routedTo: [], command: cmd, output: `the orchestrator will start with ${args[1]}` }
      }
      const a = byName(args[0])
      if (!args[1]) throw new Error("usage: /model <name> <model>")
      if (!a.session?.setModel) throw new Error(`${a.info.name} can't switch models at runtime`)
      await a.session.setModel(args[1])
      rt.emit({ type: "agent.updated", data: { model: args[1] } }, a.info.agentId)
      // the new model may not take the effort the old one ran at: clear it rather than send a level it refuses
      const effort = rt.state.agents.get(a.info.agentId)?.effort
      if (effort && !resolveEffort(effort, await rt.registry.effortsFor(a.info.adapter, args[1])).level) {
        await a.session.setEffort?.(null).catch(() => {})
        rt.emit({ type: "agent.updated", data: { effort: "" } }, a.info.agentId)
        return { routedTo: [a.info.name], command: cmd, output: `${a.info.name}: ${args[1]} doesn't support effort ${effort}; back to its default effort` }
      }
      return { routedTo: [a.info.name], command: cmd }
    }
    case "effort": {
      if (!args[0]) {
        const lines = [...rt.agents.values()]
          .filter((a) => !a.closing)
          .map((a) => `${a.info.name}: ${a.info.effort ?? "default"}${a.caps.efforts?.length ? ` (${a.caps.efforts.join(" | ")})` : " (no effort setting)"}`)
        const pending = rt.state.leadEffort ?? rt.config.orchestrator.effort
        if (!rt.orchestrator()) lines.unshift(`orchestrator (not started): ${pending ?? "default"}`)
        return { routedTo: [], command: cmd, output: lines.join("\n") || "no agents yet" }
      }
      const level = args[1]
      if (!level) throw new Error("usage: /effort <name|orchestrator> <level>")
      // the lead doesn't exist until the first prompt: the choice is kept and the lead starts with it
      if (/^(orchestrator|lead)$/i.test(args[0]) && !rt.orchestrator()) {
        if (!rt.config.orchestrator.enabled) throw new Error("orchestrator is disabled (orchestrator.enabled = false)")
        if (/^(default|off|none)$/i.test(level)) {
          rt.emit({ type: "orch.effort", data: {} })
          return { routedTo: [], command: cmd, output: "the orchestrator will start with its default effort" }
        }
        const ref = rt.config.orchestrator.agent
        const adapter = rt.registry.get(rt.config.agents[ref]?.adapter ?? ref)
        const lm = rt.state.leadModel ?? rt.config.orchestrator.model
        const r = resolveEffort(level, await rt.registry.effortsFor(adapter?.id ?? ref, lm))
        if (!r.level) throw new Error(`not supported by ${adapter?.displayName ?? ref}: it ${r.problem}`)
        rt.emit({ type: "orch.effort", data: { effort: r.level } })
        return { routedTo: [], command: cmd, output: `the orchestrator will start with effort ${r.level}` }
      }
      const a = /^(orchestrator|lead)$/i.test(args[0]) ? rt.orchestrator()! : byName(args[0])
      if (/^(default|off|none)$/i.test(level))
        throw new Error(`${a.info.name} is running: pick a level (${a.caps.efforts?.join(", ") ?? "none"}); default applies from a new session`)
      const r = resolveEffort(level, await rt.registry.effortsFor(a.info.adapter, a.info.model))
      if (!r.level) throw new Error(`not supported by ${a.info.name} (${a.adapter.displayName}): it ${r.problem}`)
      const when = a.session?.setEffort ? await a.session.setEffort(r.level) : "next-session"
      rt.emit({ type: "agent.updated", data: { effort: r.level } }, a.info.agentId)
      const note = {
        now: "",
        "next-turn": " — applies from its next turn",
        "next-session": " — applies from its next session (it can't change while running; /resume or respawn it)",
      }[when]
      return { routedTo: [a.info.name], command: cmd, output: `${a.info.name}: effort ${r.level}${note}` }
    }
    case "label": {
      const a = byName(args[0])
      rt.rename(a.info.agentId, undefined, args.slice(1).join(" "))
      return { routedTo: [a.info.name], command: cmd }
    }
    case "rename": {
      const a = byName(args[0])
      rt.rename(a.info.agentId, args[1])
      return { routedTo: [a.info.name], command: cmd }
    }
    case "agents": {
      // asked for explicitly: probe again (a probe that times out keeps the last good answer)
      const detected = await rt.registry.detectAll(true)
      const lines = detected
        .sort((a, b) => Number(b.installed) - Number(a.installed))
        .map(
          (d) =>
            `${d.installed ? "●" : "○"} ${d.id.padEnd(14)} ${d.installed ? `v${d.version ?? "?"}` : "not installed"}${d.installed ? ` · auth ${d.auth}` : ""}`,
        )
      return { routedTo: [], command: cmd, output: lines.join("\n") }
    }
    case "merge": {
      const targets =
        args[0] === "all"
          ? [...rt.collab.workspaces.byAgent.values()]
              .filter((w) => w.mode === "worktree")
              .map((w) => rt.agents.get(w.agentId)!)
              .filter(Boolean)
          : [byName(args[0])]
      const lines: string[] = []
      for (const t of targets) {
        const r = await rt.collab.merge(t.info.agentId)
        lines.push(
          r.status === "merged"
            ? `✓ ${t.info.name}: ${r.files.length} file(s) merged`
            : r.status === "empty"
              ? `· ${t.info.name}: nothing to merge`
              : `✗ ${t.info.name}: ${r.status} — ${r.detail ?? ""}`,
        )
      }
      return { routedTo: targets.map((t) => t.info.name), command: cmd, output: lines.join("\n") || "no worktrees" }
    }
    case "undo": {
      // a worker stopped after its merge can still be named
      const undoId = args[0] ? (rt.findAgent(args[0])?.info.agentId ?? rt.state.findAgent(args[0])?.agentId) : undefined
      if (args[0] && !undoId) throw new Error(`no agent "${args[0]}"`)
      const r = await rt.collab.undoMerge(undoId)
      if (!r.ok) throw new Error(`undo failed: ${r.detail ?? ""}`)
      return {
        routedTo: r.agentName ? [r.agentName] : [],
        command: cmd,
        output: `undid ${r.agentName}'s merge (${r.files.join(", ")}) — its changes are unmerged again`,
      }
    }
    case "sync": {
      const t = byName(args[0])
      const r = await rt.collab.sync(t.info.agentId)
      return {
        routedTo: [t.info.name],
        command: cmd,
        output: r.clean ? `${t.info.name} is up to date` : `${t.info.name}: conflicts in ${r.conflicts.join(", ")} — asked to resolve`,
      }
    }
    case "review": {
      const t = byName(args[0])
      const r = await rt.collab.requestReview(t.info.agentId, { reviewer: args[1] })
      return { routedTo: [t.info.name], command: cmd, output: `${r.reviewer} is reviewing ${t.info.name}` }
    }
    case "diff": {
      const t = byName(args[0])
      const ws = await rt.collab.refresh(t.info.agentId)
      const files = ws?.files ?? []
      return {
        routedTo: [t.info.name],
        command: cmd,
        output: files.length ? files.map((f) => `${f.path}  +${f.added} −${f.removed}`).join("\n") : `${t.info.name}: no unmerged changes`,
      }
    }
    case "recipe": {
      const recipes = listRecipes(rt.projectRoot)
      const name = args[0]
      const r = recipes.find((x) => x.name === name)
      if (!r) return { routedTo: [], command: cmd, output: recipes.map((x) => `${x.name.padEnd(20)} ${x.description}`).join("\n") }
      const task = args.slice(1).join(" ").trim()
      if (!task) throw new Error(`usage: /recipe ${r.name} <task>`)
      const orch = await rt.ensureOrchestrator()
      await rt.promptAgent(orch.info.agentId, renderRecipe(r, task), { from: "user" })
      noteRecipe(rt, r.name)
      return { routedTo: [orch.info.name], command: cmd, output: `${r.title}: started` }
    }
    case "plan": {
      const verdict = args[0]
      if (verdict === "show") return { routedTo: [], command: cmd, output: rt.planDoc.read().text }
      if (verdict === "note") {
        const text = args.slice(1).join(" ").trim()
        if (!text) throw new Error("usage: /plan note <text>")
        const doc = rt.planDoc.note(text, opts.who ? `${opts.who} (user)` : "user", true)
        return { routedTo: [], command: cmd, output: `logged in the PLAN (v${doc.version})` }
      }
      if (verdict === "export") {
        const r = rt.planDoc.export(args.includes("--force"))
        if (!r.ok) throw new Error(r.error ?? "export failed")
        return { routedTo: [], command: cmd, output: `the PLAN is in ${r.path}` }
      }
      // /plan <agent> on|off|approve|changes: an agent's own plan mode (planmode.ts)
      if (verdict && verdict !== "approve" && verdict !== "reject") return { routedTo: [], command: cmd, output: await planCommand(rt, args, opts.who) }
      if (verdict !== "approve" && verdict !== "reject") throw new Error(DAEMON_COMMANDS.plan)
      const ok = rt.collab.decidePlan(verdict === "approve", args.slice(1).join(" ") || undefined)
      return { routedTo: [], command: cmd, output: ok ? `plan ${verdict === "approve" ? "approved" : "rejected"}` : "no plan is waiting for approval" }
    }
    case "permissions":
      return { routedTo: [], command: cmd, output: await permissionsCommand(rt, rest, opts.who) }
    case "spec": {
      const verdict = args[0]?.toLowerCase()
      const notes = args.slice(1).join(" ").trim() || undefined
      if (verdict === "approve" || verdict === "changes" || verdict === "reject") {
        if (verdict !== "approve" && !notes) throw new Error("usage: /spec changes <what to change>")
        const ok = rt.spec.decide(verdict === "approve", notes)
        return {
          routedTo: [],
          command: cmd,
          output: ok ? (verdict === "approve" ? "spec approved" : "changes requested: sent to the lead") : "no spec is waiting for approval",
        }
      }
      const task = rest.trim()
      if (!task) throw new Error(DAEMON_COMMANDS.spec)
      const orch = await rt.ensureOrchestrator()
      await rt.promptAgent(orch.info.agentId, specFirstTask(task), { from: "user" })
      return { routedTo: [orch.info.name], command: cmd, output: "spec-first: the lead writes the spec and its tests first" }
    }
    case "schedule":
    case "schedules": {
      const sched = startScheduler(rt)
      const sub = args[0]?.toLowerCase()
      if (!sub || sub === "list") {
        const lines = scheduleLines(sched)
        return { routedTo: [], command: "schedule", output: lines.length ? lines.join("\n") : `nothing scheduled · ${DAEMON_COMMANDS.schedule}` }
      }
      if (sub === "cancel" || sub === "rm" || sub === "remove") {
        const ids = args.slice(1)
        if (!ids.length) throw new Error("usage: /schedule cancel <id> (ids are in /schedule list)")
        const gone = ids.filter((id) => sched.cancel(id))
        if (!gone.length) throw new Error(`no scheduled entry ${ids.join(", ")} (see /schedule list)`)
        return { routedTo: [], command: "schedule", output: `cancelled ${gone.join(", ")}` }
      }
      const parsed = splitSchedule(rest, Date.now())
      if (!parsed?.command) throw new Error(`usage: ${DAEMON_COMMANDS.schedule}`)
      checkScheduled(rt, parsed.command, scheduledOrigin(opts))
      const e = sched.add(parsed.when.text, parsed.command, opts.who, scheduledOrigin(opts))
      return { routedTo: [], command: "schedule", output: `${e.id}: ${describeWhen(e)} → ${e.command} (next ${new Date(e.nextAt as number).toLocaleString()})` }
    }
    case "selftest": {
      const real = args.includes("--real")
      const agents = args.filter((a) => a && !a.startsWith("--"))
      const running = selftests.get(rt)
      if (running) return { routedTo: [], command: "selftest", output: "a selftest is already running: its table arrives as a note" }
      const targets = agents.length ? agents : await selftestTargets(rt.registry)
      const job = runSelftestInBackground(rt, { agents: targets, real })
      selftests.set(rt, job)
      void job.finally(() => selftests.delete(rt))
      return {
        routedTo: [],
        command: "selftest",
        output: `${real ? `${realEstimate(targets.length)}\n` : ""}checking ${targets.join(", ") || "no agents"} in the background${real ? "" : " (no tokens spent)"}: the table arrives as a note`,
      }
    }
    case "fork":
    case "revive":
      return runForkCommand(rt, cmd, rest)
    case "after": {
      const sched = startScheduler(rt)
      if (args[0]?.toLowerCase() === "cancel") {
        if (!args[1] || !sched.cancel(args[1])) throw new Error("usage: /after cancel <id> (ids are in /schedule list)")
        return { routedTo: [], command: "after", output: `cancelled ${args[1]}` }
      }
      const agent = args[0]
      const command = rest.slice((agent ?? "").length).trim()
      if (!agent || !command) throw new Error(`usage: ${DAEMON_COMMANDS.after}`)
      checkScheduled(rt, command, scheduledOrigin(opts))
      const e = sched.after(agent.replace(/^@/, ""), command, opts.who, scheduledOrigin(opts))
      return { routedTo: [], command: "after", output: `${e.id}: when ${e.agent} reports → ${e.command}` }
    }
    case "rewind":
      return { routedTo: [], command: "rewind", output: await rewindCommand(rt, args) }
    case "compact":
    case "clear":
      return runContextCommand(rt, cmd, args)
    case "hooks":
      return { routedTo: [], command: "hooks", output: describeHooks(rt.hooks.list()) }
    case "btw": {
      const p = parseBtw(rt, rest)
      if (!p.question) throw new Error(`usage: ${DAEMON_COMMANDS.btw}`)
      const b = askBtw(rt, { ...p, ...(opts.who ? { who: opts.who } : {}) })
      // the web view has no side panel: it waits and shows the answer as the command's output
      if (opts.origin === "remote") {
        // held at most a minute: a slower answer is stopped
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<undefined>((res) => {
          timer = setTimeout(() => res(undefined), btwLimits.remoteWaitMs)
        })
        const r = await Promise.race([b.done, late]).finally(() => clearTimeout(timer))
        if (!r) {
          closeBtw(rt, b.threadId)
          return {
            routedTo: [],
            command: "btw",
            output: `/btw ${b.agent}: still thinking after ${btwLimits.remoteWaitMs / 1000}s, took too long — stopped. Try a narrower question.`,
          }
        }
        return { routedTo: [], command: "btw", output: r.error ? `/btw ${b.agent}: ${r.error}` : `${b.agent} (side answer, only you see it):\n${r.text}` }
      }
      // the answer streams to your screen only (btw.* events); nothing is routed to the agent
      return { routedTo: [], command: "btw", output: `side question to ${b.agent} (${b.path === "fork" ? "its own context" : "a summary of its work"})` }
    }
    case "ask-all":
    case "askall":
    case "poll": {
      const p = parseAskAll(args)
      if (!p.question) throw new Error(`usage: ${DAEMON_COMMANDS["ask-all"]}`)
      const poll = await startPoll(rt, { ...p, question: p.question, from: opts.who ?? "the user" })
      const asked = poll.snapshot().answers.map((a) => a.agent)
      // answers arrive as one note (on the lead's card when there is one) once everyone answered
      void poll.done.then(
        (r) => rt.emit({ type: "orch.note", data: { level: "info", text: formatPoll(r) } }, rt.orchestrator()?.info.agentId),
        () => {},
      )
      return { routedTo: asked, command: "ask-all", output: `poll ${poll.pollId}: asking ${asked.join(", ")} — answers appear side by side when they are in` }
    }
    case "approve":
    case "deny": {
      // /deny [all] [why…]: the reason goes to the agent (and Baton may offer to learn a rule from it)
      const pending = [...rt.state.approvals.values()].sort((a, b) => a.ts - b.ts)
      const all = args[0] === "all"
      const targets = all ? pending : pending.slice(0, 1)
      const reason =
        cmd === "deny"
          ? args
              .slice(all ? 1 : 0)
              .join(" ")
              .trim() || undefined
          : undefined
      for (const p of targets) {
        const want = cmd === "approve" ? "allow_once" : "reject_once"
        const opt = p.options.find((o) => o.kind === want) ?? p.options.find((o) => o.kind.startsWith(cmd === "approve" ? "allow" : "reject"))
        await rt.resolvePermission(p.agentId, p.requestId, opt?.optionId ?? null, "user", opts.who, reason)
      }
      return { routedTo: [], command: cmd, output: `${cmd === "approve" ? "approved" : "denied"} ${targets.length}` }
    }
    case "move": {
      // /move <folder> [--merge|--stop] (the TUI handles its own /move; this is the web view's and the CLI's).
      // The user's call: from the terminal, or a phone allowed to by [remote] commands — never an agent's connection
      if (opts.origin !== "remote" && !opts.shell) throw new Error("/move only works from Baton in your terminal or the web view")
      const workers = args.includes("--merge") ? "merge" : args.includes("--stop") ? "stop" : undefined
      const dir = args.filter((a) => a !== "--merge" && a !== "--stop").join(" ") || projectWarning(rt)?.guess
      if (!dir) return { routedTo: [], command: cmd, output: DAEMON_COMMANDS.move }
      const r = await moveSession(rt, { to: resolve(rt.projectRoot, dir), ...(workers ? { workers } : {}) })
      const output = r.ok
        ? `moving the session to ${r.to}…`
        : r.workers?.length
          ? `${r.error} — /move ${dir} --merge (land their work) or /move ${dir} --stop`
          : (r.error ?? "could not move")
      return { routedTo: [], command: cmd, output }
    }
    default: {
      const custom = await runCustomCommand(rt, cmd, rest, { who: opts.who })
      if (custom) return custom
      throw new Error(`unknown command /${cmd}`)
    }
  }
}

/** `/ask-all --fresh 2 --adapters claude,codex should we use zod?` → poll options. */
export function parseAskAll(args: string[]): { question: string; fresh?: number; agents?: string[]; adapters?: string[] } {
  const out: { question: string; fresh?: number; agents?: string[]; adapters?: string[] } = { question: "" }
  const rest: string[] = []
  const list = (v: string | undefined) =>
    (v ?? "")
      .split(",")
      .map((x) => x.trim().replace(/^@/, ""))
      .filter(Boolean)
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (a === "--fresh" && /^\d+$/.test(args[i + 1] ?? "")) out.fresh = Math.min(8, Math.max(1, Number(args[++i])))
    else if (a === "--agents") out.agents = list(args[++i])
    else if (a === "--adapters") out.adapters = list(args[++i])
    else rest.push(a)
  }
  out.question = rest.join(" ").trim()
  return out
}

/** "autonomy: yolo — 3 agents switched; codex-2 keeps its sandbox until restarted" */
export function autonomySummary(r: { mode: string; live: string[]; pending: string[] }): string {
  const parts = [`autonomy: ${r.mode}`]
  if (r.live.length) parts.push(`${r.live.length} agent${r.live.length === 1 ? "" : "s"} switched`)
  if (r.pending.length) parts.push(`${r.pending.join(", ")} keep${r.pending.length === 1 ? "s" : ""} its start-up mode until restarted (asks are auto-decided)`)
  return parts.join(" — ")
}

// /fork and /revive (fork-cmd.ts) join the command list
Object.assign(DAEMON_COMMANDS, FORK_COMMANDS)
