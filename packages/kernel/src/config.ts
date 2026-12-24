/**
 * Layered configuration.
 *
 *   built-in defaults → ~/.config/baton/config.toml → <project>/.baton/config.toml
 *   → BATON_* environment → CLI overrides → runtime overrides
 *
 * Later layers deep-merge over earlier ones; arrays replace. Every leaf remembers which
 * layer set it (provenance) so `baton config explain <key>` can tell you why.
 */
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { shellCommand } from "@batonsh/protocol"
import { parse as parseToml } from "smol-toml"
import { z } from "zod"
import { roleFileSurface } from "./catalog.ts"
import { customCommandSurface } from "./custom-commands.ts"
import { LayoutPreset } from "./layout-presets.ts"
import { McpConfig } from "./mcp-config.ts"
import { mcpJsonSurface } from "./mcp-import.ts"
import { installedSkillSurface } from "./skill-lock.ts"
import { PROJECT_LAYERS, stripUntrusted, type TrustEntry, trustedIds, trustSurface } from "./trust.ts"

const Approval = z.enum(["ask", "auto-edit", "auto", "yolo"])

export const AgentConfig = z.object({
  adapter: z.string(),
  model: z.string().optional(),
  /** Reasoning effort (low | medium | high | xhigh | max) for agents that support it; empty = the agent's default. */
  effort: z.string().optional(),
  provider: z.string().optional(),
  approval: Approval.optional(),
  role: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
  /** Spawn this many instances at startup. */
  autostart: z.number().int().nonnegative().default(0),
  label: z.string().optional(),
})
export type AgentConfig = z.infer<typeof AgentConfig>

export const ProviderConfig = z.object({
  kind: z.string(),
  base_url: z.string().optional(),
  api_key: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  models: z.record(z.string(), z.string()).optional(),
})
export type ProviderConfig = z.infer<typeof ProviderConfig>

export const Access = z.enum(["read-only", "write"])
export type Access = z.infer<typeof Access>

export const RoleConfig = z.object({
  /** Instructions added to the worker's system prompt. */
  prompt: z.string().optional(),
  /** One line: what the role is for (shown to the lead and in /roles). */
  description: z.string().optional(),
  adapter: z.string().optional(),
  model: z.string().optional(),
  /** Reasoning effort (low | medium | high | xhigh | max) for agents that support it; empty = the agent's default. */
  effort: z.string().optional(),
  tier: z.enum(["small", "medium", "large"]).optional(),
  /** read-only: may not edit files (enforced by Baton's policy, even in yolo). */
  access: Access.optional(),
  /** A command that must pass before the worker's result counts as done. */
  acceptance: z.string().optional(),
  /** Skills the role starts with (names). */
  skills: z.array(z.string()).optional(),
})
export type RoleConfig = z.infer<typeof RoleConfig>

export const TeamMember = z.object({
  role: z.string().optional(),
  adapter: z.string().optional(),
  count: z.number().int().min(1).max(10).default(1),
  label: z.string().optional(),
})

export const PolicyRule = z.object({
  /** Tool kinds this rule matches ("execute", "edit", …); empty = any. */
  kinds: z.array(z.string()).optional(),
  /** Regex tested against the request title / command. */
  match: z.string().optional(),
  /** Agent names or adapter ids; empty = any. */
  agents: z.array(z.string()).optional(),
  action: z.enum(["allow", "deny", "ask"]),
})
export type PolicyRule = z.infer<typeof PolicyRule>

export const AgentStyle = z.object({
  icon: z.string().optional(),
  color: z.string().optional(),
  name_pattern: z.string().optional(),
})

const UiConfigObject = z.object({
  /** What plain \`baton\` opens: the terminal UI, or the web view in your browser (\`baton web\`). */
  start: z.enum(["tui", "web"]).default("tui"),
  theme: z.string().default("baton"),
  /** Style preset (shapes, not colors): classic · modern · minimal · accent · tabs · neon · retro · zen · paper · glass · brutalist. Sets the keys below. */
  style: z.string().default("classic"),
  /** Pane frames: line (boxes) · tab · bar (filled title bars) · minimal (title rule only) · accent (colored stripe). */
  frame: z.enum(["line", "tab", "bar", "minimal", "accent"]).default("line"),
  /** Status bar: plain · blocks (chips) · powerline (needs a Nerd Font) · minimal (no fill). */
  status_style: z.enum(["plain", "blocks", "powerline", "minimal"]).default("plain"),
  /** theme: paint the theme background · terminal: keep your terminal's own background (transparent). */
  background: z.enum(["theme", "terminal"]).default("theme"),
  /** Tint each agent card's border with the agent's brand color. */
  brand_borders: z.boolean().default(false),
  appearance: z.enum(["auto", "dark", "light"]).default("auto"),
  layout: z.enum(["grid", "list", "focus", "swarm", "wide"]).default("grid"),
  /** Layout preset at startup: default · review · watch · focus, or one of your [ui.layouts.<name>]. alt+p cycles, /layout <name> switches. */
  layout_preset: z.string().default("default"),
  /** Your layout presets (/layout save <name> writes them): base, lead, body, bus, dock, dock_side, dock_size. */
  layouts: z.record(z.string(), LayoutPreset).prefault({}),
  icons: z.enum(["auto", "unicode", "nerd", "ascii"]).default("auto"),
  /** Draw Baton's carrot beside the wordmark in an empty chat, in terminals that can show images (Kitty / Sixel). */
  logo_image: z.boolean().default(false),
  border: z.enum(["rounded", "single", "heavy", "double", "ascii", "none"]).default("rounded"),
  density: z.enum(["comfy", "compact"]).default("comfy"),
  /** native = each agent mimics its own CLI's look; unified = one look for all. */
  render_style: z.enum(["native", "unified"]).default("native"),
  /** A spinner by name (star, dots, moon, …) or "custom" with spinner_frames (also: spinner = { frames = [...], interval = 80 }). */
  spinner: z.string().default("star"),
  /** Frames of your own spinner (ui.spinner = "custom"). */
  spinner_frames: z.array(z.string().min(1)).optional(),
  /** Milliseconds per frame of your own spinner. */
  spinner_interval: z.number().int().min(16).max(2000).optional(),
  /** Spinner colour: a theme token name (accent, primary, success, …) or "#rrggbb". Empty = the theme's spinner colour. */
  spinner_color: z.string().default(""),
  verbs: z.array(z.string()).optional(),
  animations: z.boolean().default(true),
  fps: z.number().int().min(5).max(120).default(30),
  min_card_width: z.number().int().min(20).default(44),
  min_card_height: z.number().int().min(4).default(9),
  max_columns: z.number().int().min(1).default(4),
  show_bus: z.boolean().default(true),
  show_thoughts: z.boolean().default(false),
  /** Verbose transcripts: thoughts shown, longer tool output, raw tool input (ctrl+o). */
  verbose: z.boolean().default(false),
  /** Vim-style normal/insert modes in the message box (/vim). */
  vim: z.boolean().default(false),
  /** Syntax highlighting in code blocks and diffs. */
  syntax: z.boolean().default(true),
  /** Composer: editor for ctrl+g ("" = $VISUAL, then $EDITOR, then a platform default). */
  editor: z.string().default(""),
  /** Composer: how many sent messages to keep in the saved input history. */
  history_size: z.number().int().min(1).max(100_000).default(1000),
  /** Composer: keep input history per project or one shared history. */
  history_scope: z.enum(["project", "global"]).default("project"),
  /** Composer: a paste with more lines than this becomes a chip (0 = never). */
  paste_collapse_lines: z.number().int().min(0).default(10),
  /** Composer: inline small @file mentions into the message when sending. */
  mentions_expand: z.boolean().default(false),
  /** Shown on a card before its agent has output: adapter version model dir approval role session context cost todo branch elapsed files. */
  card_fields: z.array(z.string()).prefault(["adapter", "version", "model", "dir", "approval"]),
  /** Card title as a format string, e.g. "{name} · {model}" ({name} {role} {label} {adapter} {model} {status} {ctx} {context} {cost} {todo} {branch} {elapsed} {files} {progress}). Empty = name and role. */
  card_header: z.string().default(""),
  /** An extra line at the bottom of every card, same variables, e.g. "{context} · {cost} · {elapsed}". Empty = none. */
  card_status: z.string().default(""),
  status_left: z.string().default("{trust} {focus} {dot} {running}/{total} {noun} running · {calls} calls · {msgs} msgs  {attention}"),
  status_right: z.string().default("{viewers}  {unmerged}  {model} · {ctx}  {cost}  {added} {removed}  {repo}@{branch}"),
  /** A command whose first output line becomes {custom}: it gets the run as JSON on stdin (ANSI colours kept). */
  status_command: z.string().default(""),
  /** How often the status command runs (ms). */
  status_command_interval_ms: z.number().int().min(250).default(2000),
  timestamp_format: z.enum(["ss.mmm", "hh:mm:ss", "relative"]).default("ss.mmm"),
  mouse: z.boolean().default(true),
  /** Streamer mode: mask secrets, emails, IPs, phone numbers, your home path and hostname on screen, and hide share links (/streamer). */
  streamer: z.boolean().default(false),
  /** Leader key for chords: with "ctrl+x", a [keys] binding "<leader> m" means ctrl+x then m. Empty = none. */
  leader: z.string().default(""),
  /** Where runtime tweaks (ctrl+t, ctrl+l, …) are saved: global = for you everywhere · project = this project only (.baton/ui.json). */
  remember: z.enum(["global", "project"]).default("global"),
  /** One-line hint bar with the keys that matter right now: auto = each hint retires once you've used its key 3 times · always · never (true/false still work). */
  hints: z.preprocess((v) => (v === true ? "auto" : v === false ? "never" : v), z.enum(["auto", "always", "never"])).default("auto"),
  /** Show "⚑ 2 baton · project" in the terminal tab title. */
  tab_title: z.boolean().default(true),
  /** Render agents' Markdown (bold, lists, tables, code blocks); off shows the raw text. */
  markdown: z.boolean().default(true),
  /** Per-worker notifications: needs-you = a worker asked a question or needs approval · needs-you-or-finished = also when one finishes its task · off. */
  notify: z.enum(["needs-you", "needs-you-or-finished", "off"]).default("needs-you"),
  /** Coming back after this many seconds away (terminal unfocused, or focus mode) shows a "while you were away" card. 0 = never. */
  digest_after_s: z.number().int().min(0).default(300),
  /** Take the wheel: embedded = the agent's CLI in a pane inside Baton · attach = it gets the whole terminal while Baton waits. */
  takeover: z.enum(["embedded", "attach"]).default("embedded"),
})

/**
 * `spinner = { frames = ["◐", "◓", "◑", "◒"], interval = 120 }` is your own spinner: it becomes
 * spinner = "custom" with spinner_frames / spinner_interval.
 */
function liftSpinner(v: unknown): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v
  const ui = v as Record<string, unknown>
  const sp = ui.spinner
  if (!sp || typeof sp !== "object" || Array.isArray(sp)) return v
  const { frames, interval } = sp as { frames?: unknown; interval?: unknown }
  return {
    ...ui,
    spinner: "custom",
    ...(frames !== undefined ? { spinner_frames: frames } : {}),
    ...(interval !== undefined ? { spinner_interval: interval } : {}),
  }
}

export const UiConfig = z.preprocess(liftSpinner, UiConfigObject)
export type UiConfig = z.infer<typeof UiConfigObject>

/**
 * Slash commands a phone may run through the web view by default: reading the run, answering, steering and
 * merging. /spawn takes only your roles and profiles there, /autonomy only a stricter mode.
 */
export const REMOTE_COMMANDS = [
  "agents",
  "approve",
  "deny",
  "plan",
  "spec",
  "interrupt",
  "kill",
  "merge",
  "diff",
  "review",
  "sync",
  "undo",
  "label",
  "rename",
  "roles",
  "skills",
  "spawn",
  "autonomy",
  // read-only: a side question the agent never sees (the answer comes back as the command's output)
  "btw",
] as const

export const BatonConfig = z.object({
  project: z.object({ name: z.string().optional() }).prefault({}),
  orchestrator: z
    .object({
      enabled: z.boolean().default(true),
      agent: z.string().default("claude"),
      model: z.string().optional(),
      /** Reasoning effort (low | medium | high | xhigh | max) for agents that support it; empty = the agent's default. */
      effort: z.string().optional(),
      approval: Approval.default("auto-edit"),
      mode: z.string().default("orchestrator"),
      /** Extra instructions appended to the orchestrator playbook. */
      instructions: z.string().optional(),
      /** Require the user to approve the orchestrator's task plan before it dispatches work. */
      plan_approval: z.boolean().default(false),
      /**
       * Spec-first: before any code the lead writes SPEC.md and failing acceptance tests
       * (propose_spec); you approve both in one card; the tests become the workers' acceptance.
       */
      spec_first: z.boolean().default(false),
      /** Output style for the lead (a built-in or a [styles.<name>]; /style changes it live). */
      style: z.string().optional(),
    })
    .prefault({ enabled: true, agent: "claude", approval: "auto-edit", mode: "orchestrator", plan_approval: false, spec_first: false }),
  defaults: z
    .object({
      approval: Approval.default("ask"),
      worker: z.string().default("codex"),
      /** Model for workers on the default worker agent (empty = the agent's own default). */
      model: z.string().optional(),
      /** Reasoning effort for workers on the default worker agent (empty = the agent's own default). */
      effort: z.string().optional(),
      /** plan: new workers start in plan mode (read-only until you approve their plan; /plan <agent> on|off). */
      mode: z.enum(["normal", "plan"]).default("normal"),
      /** Output style for workers (a built-in or a [styles.<name>]). */
      style: z.string().optional(),
    })
    .prefault({ approval: "ask", worker: "codex", mode: "normal" }),
  /** Output styles: `[styles.<name>] instructions = "…"` adds instructions to an agent's turns (/style). */
  styles: z.record(z.string(), z.object({ instructions: z.string().optional(), description: z.string().optional() })).prefault({}),
  agents: z.record(z.string(), AgentConfig).prefault({}),
  providers: z.record(z.string(), ProviderConfig).prefault({}),
  /**
   * Roles for workers ("tester", "security", …): built-in ones, plus .baton/roles/*.md,
   * ~/.config/baton/roles/*.md and these entries (later wins, field by field).
   */
  roles: z.record(z.string(), RoleConfig).prefault({}),
  /** Skills: folders with a SKILL.md that workers can load on demand (load_skill). */
  skills: z
    .object({
      /** Extra skill folders (each containing <skill>/SKILL.md). */
      dirs: z.array(z.string()).prefault([]),
      /** Also offer the project's .claude/skills. */
      claude: z.boolean().default(true),
      /** Also offer your personal ~/.claude/skills. */
      claude_user: z.boolean().default(false),
      /** Offer the skills that ship with Baton (engineering, UI and planning know-how; `baton skills` lists them). */
      builtin: z.boolean().default(true),
    })
    .prefault({ dirs: [], claude: true, claude_user: false, builtin: true }),
  /**
   * Team features, each on its own switch. Off means the agents never hear of it: no tools, no
   * prompt text, and the matching spawn fields are ignored.
   */
  features: z
    .object({
      /** Roles for workers (tester, reviewer, …, .baton/roles): instructions, access, size. Reviews use the read-only reviewer role. */
      roles: z.boolean().default(true),
      /** Skills (SKILL.md folders) workers can load with load_skill. */
      skills: z.boolean().default(true),
      /** Acceptance checks: a command Baton runs when a worker finishes; its result counts only if it passes. */
      acceptance: z.boolean().default(true),
      /** Team notes: agents record facts (note / recall) in .baton/notes.md and new workers start with them. Opt-in. */
      notes: z.boolean().default(false),
      /** UI evidence: frontend / visual-qa workers (or tasks with evidence: "screenshots") must list screenshots that exist. */
      ui_evidence: z.boolean().default(true),
    })
    .prefault({ roles: true, skills: true, acceptance: true, notes: false, ui_evidence: true }),
  /** Learning from corrections: when the user corrects the team, offer to turn it into a rule. */
  learn: z
    .object({
      /** Offer "turn this into a rule?" cards in the inbox when the user corrects an agent. */
      offer: z.boolean().default(true),
      /** Tell the lead about each offer, so it can refine the wording with propose_rule. */
      lead: z.boolean().default(true),
    })
    .prefault({ offer: true, lead: true }),
  /** Team notes settings (turn them on with features.notes). */
  notes: z
    .object({
      /** Notes given to each new worker (the most recent). */
      max: z.number().int().nonnegative().default(30),
      /** Save review findings (changes requested) as notes. */
      reviews: z.boolean().default(true),
    })
    .prefault({ max: 30, reviews: true }),
  /** Saved teams for /team <name>: who to start. */
  teams: z.record(z.string(), z.array(TeamMember)).prefault({}),
  budget: z
    .object({
      run_usd: z.number().positive().optional(),
      per_agent_usd: z.number().positive().optional(),
      max_agents: z.number().int().positive().default(16),
      /** Above this many live workers, the orchestrator must get your OK to spawn more (0 = never ask). */
      soft_max_agents: z.number().int().nonnegative().default(4),
      max_depth: z.number().int().nonnegative().default(2),
      warn_at: z.number().min(0).max(1).default(0.8),
    })
    .prefault({ max_agents: 16, soft_max_agents: 4, max_depth: 2, warn_at: 0.8 }),
  policy: z
    .object({
      preset: z.enum(["strict", "balanced", "yolo"]).default("balanced"),
      /**
       * One dial for every agent in the run (lead + workers, also ones already running):
       * normal = use the per-agent settings · ask = everyone asks first · auto = agents act on
       * their own, destructive commands still ask · yolo = no prompts, no sandbox.
       * Switch live with shift+tab or /autonomy.
       */
      autonomy: z.enum(["normal", "ask", "auto", "yolo"]).default("normal"),
      rules: z.array(PolicyRule).prefault([]),
      /** Seconds before an unanswered approval is auto-denied (0 = never). */
      timeout_s: z.number().int().nonnegative().default(0),
    })
    .prefault({ preset: "balanced", autonomy: "normal", rules: [], timeout_s: 0 }),
  bus: z
    .object({
      heartbeat_s: z.number().int().nonnegative().default(15),
      /** Who may message whom: open = anyone; tree = only parent/children/siblings. */
      contact: z.enum(["open", "tree"]).default("open"),
      max_body: z.number().int().positive().default(8000),
    })
    .prefault({ heartbeat_s: 15, contact: "open", max_body: 8000 }),
  ui: UiConfig.default(UiConfig.parse({})),
  agent_style: z.record(z.string(), AgentStyle).prefault({}),
  keys: z.record(z.string(), z.union([z.string(), z.array(z.string())])).prefault({}),
  /**
   * Plugin modules (paths relative to the config file that lists them, or package names).
   * A plugin default-exports an adapter, an array of adapters, or `definePlugin({ adapters })`.
   * Project-level plugins only load after `baton trust` (they run code from the repo).
   */
  plugins: z.array(z.string()).prefault([]),
  /**
   * Model per difficulty tier, per adapter: spawn_agent(tier: "small") picks routing.<adapter>.small.
   * Scalar keys next to the adapter tables (min_success, min_samples, auto_escalate, default_tier,
   * auto) are routing settings: read them with routingSettings().
   */
  routing: z
    .preprocess(
      (v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x && typeof x === "object")) : v),
      z.record(z.string(), z.object({ small: z.string().optional(), medium: z.string().optional(), large: z.string().optional() })),
    )
    .prefault({
      claude: { small: "haiku", medium: "sonnet", large: "opus" },
    }),
  /** `baton update --local`: the Baton source checkout to build from (when not run inside it). */
  update: z
    .object({
      source: z.string().optional(),
    })
    .prefault({}),
  telemetry: z
    .object({
      /** OTLP/HTTP base URL (e.g. http://localhost:4318). Empty = off. */
      otlp_endpoint: z.string().optional(),
      headers: z.record(z.string(), z.string()).prefault({}),
      service_name: z.string().default("baton"),
    })
    .prefault({ headers: {}, service_name: "baton" }),
  watchdog: z
    .object({
      /** Flag a busy agent with no activity for this long (seconds, 0 = off). */
      stall_s: z.number().int().nonnegative().default(300),
      /** Flag an agent repeating the same tool call this many times in a row (0 = off). */
      loop_repeats: z.number().int().nonnegative().default(4),
    })
    .prefault({ stall_s: 300, loop_repeats: 4 }),
  /** Memory hygiene: idle workers sleep (session closed, worktree kept) and spawns stop when RAM runs low. */
  resources: z
    .object({
      /**
       * Close the session of a worker idle this long (seconds, 0 = off). It keeps its worktree,
       * claims and name; the next message or task resumes it. Never the lead, never one with
       * pending approvals, questions, queued input or a merge in progress.
       */
      idle_sleep_s: z.number().int().nonnegative().default(120),
      /** Keep at most one warm idle worker per this many GiB of RAM (0 = no cap); the longest-idle sleep first. */
      warm_per_gib: z.number().nonnegative().default(8),
      /** …but always allow this many warm idle workers. */
      warm_min: z.number().int().nonnegative().default(2),
      /** Refuse new spawns while free RAM is below this (GiB, 0 = off). */
      min_free_gib: z.number().nonnegative().default(1.5),
      /**
       * Programs an agent leaves running once it stops (detached ones: a Blender it opened, a dev
       * server started with nohup / Start-Process): ask = one inbox item to end or keep them ·
       * end = end them · keep = leave them running (they show in /mem).
       */
      leftovers: z.enum(["ask", "end", "keep"]).default("ask"),
      /** Per program, by name (blender, node, python…): what to do without asking, e.g. { blender = "keep" }. */
      leftover_rules: z.record(z.string(), z.enum(["end", "keep"])).prefault({}),
      /**
       * Acceptance checks, house-rule checks and merge verifies run at once in this project; the
       * rest wait in a queue (several test suites at once starve each other into false timeouts).
       */
      max_checks: z.number().int().min(1).default(1),
    })
    .prefault({ idle_sleep_s: 120, warm_per_gib: 8, warm_min: 2, min_free_gib: 1.5, leftovers: "ask", leftover_rules: {}, max_checks: 1 }),
  notify: z
    .object({
      /** Desktop notifications (OSC 9/777 via the terminal). */
      desktop: z.boolean().default(true),
      /** Ring the terminal bell. */
      bell: z.boolean().default(false),
      /** Play a sound: system = a different system sound per kind · builtin = Baton's own short chimes · off. */
      sound: z.enum(["off", "system", "builtin"]).default("off"),
      /** Your own sound files per kind, e.g. { approval = "~/sounds/ding.wav" }. */
      sounds: z.record(z.string(), z.string()).prefault({}),
      /** Also notify while the Baton window has focus. */
      when_focused: z.boolean().default(false),
      /** approval = an agent needs your OK · question = an agent asked you something · done = the orchestrator finished · error = an agent failed · merge = a merge landed or failed */
      events: z.array(z.enum(["approval", "question", "done", "error", "merge"])).prefault(["approval", "question", "done", "error"]),
      /** POST notifications here even when no TUI is attached (phone, chat). */
      webhook: z.string().optional(),
      /** json: {title, body, kind, …} · ntfy: ntfy.sh-style text + headers · slack: {text} */
      webhook_format: z.enum(["json", "ntfy", "slack"]).default("json"),
      /** Shell command run per notification; receives JSON on stdin and BATON_TITLE/BATON_BODY env vars. */
      command: z.string().optional(),
    })
    .prefault({
      desktop: true,
      bell: false,
      sound: "off",
      sounds: {},
      when_focused: false,
      events: ["approval", "question", "done", "error"],
      webhook_format: "json",
    }),
  workspace: z
    .object({
      /** worktree: every worker gets its own git worktree; shared: everyone edits the project directly. */
      isolation: z.enum(["worktree", "shared"]).default("worktree"),
      /** Where worktrees live (default: ~/.local/state/baton/worktrees/<project>). Outside the repo so test runners never see them. */
      dir: z.string().optional(),
      /** Symlinked from the project into each worktree when present (dependency folders). */
      link: z.array(z.string()).prefault(["node_modules", ".venv", "vendor"]),
      /**
       * Linked paths that get a real per-worktree copy instead of a symlink (bundlers like Turbopack
       * reject a node_modules symlink; `bun add` in a worker must not change your checkout):
       * copy-on-write clone, else the package manager's install, else the symlink after all.
       */
      clone: z.array(z.string()).prefault(["node_modules"]),
      /** Copied into each worktree when present (usually git-ignored secrets). */
      copy: z.array(z.string()).prefault([".env", ".env.local", ".env.development.local"]),
      /** Command run once in each new worktree (e.g. "bun install"). */
      setup: z.string().optional(),
      /** Command that must pass in the worktree before its changes are merged. */
      verify: z.string().optional(),
      /** commit: a merge lands as a commit on your current branch ("baton: <agent> — <task>"), unless you have uncommitted edits in the same files; working-tree: left as uncommitted changes. */
      merge: z.enum(["commit", "working-tree"]).default("commit"),
      /** off | suggested (orchestrator is told to get reviews) | required (merge refuses without an approval). */
      review: z.enum(["off", "suggested", "required"]).default("suggested"),
      /** Adapter used for reviews (default: a different vendor than the author). */
      reviewer: z.string().optional(),
      /** Model for reviews by the configured reviewer agent (empty = the agent's default). */
      reviewer_model: z.string().optional(),
      /** Reasoning effort for reviews by the configured reviewer agent (empty = the agent's default). */
      reviewer_effort: z.string().optional(),
      /**
       * What happens to a worktree when its agent is removed (killed, exited, merged, run ended).
       * merged/always: the folder is deleted; work that isn't merged is first committed to the agent's
       * branch (`baton wip: …`), and resuming the run checks it out again. never: folders stay.
       */
      cleanup: z.enum(["merged", "always", "never"]).default("merged"),
      /** Stop a worker once its work is merged (it leaves the swarm and its worktree is cleaned up per `cleanup`); false keeps merged workers. */
      kill_merged: z.boolean().default(true),
      /** Ports reserved per worktree: BATON_PORT_0..N-1 (and PORT = the first) so dev servers don't collide. */
      ports: z.number().int().min(0).max(20).default(2),
      /** First port handed out; each worker gets a block of 10. */
      port_base: z.number().int().min(1024).max(60000).default(4100),
      /** Predict merge conflicts between workers as they edit. */
      conflict_check: z.boolean().default(true),
      /**
       * When two busy workers' changes overlap on the same lines: pause = the one that should yield
       * is steered to stop and wait, then synced and resumed once the other's work is merged;
       * warn = only the lead is told (with both hunks); off = just the conflict prediction above.
       */
      conflict_prevention: z.enum(["pause", "warn", "off"]).default("pause"),
      /** Overlapping lines (in the common base) that count as the same code; fewer = only predicted, never paused. */
      conflict_min_lines: z.number().int().min(1).default(1),
      /** Adapters that can't take a steer mid-turn: interrupt the yielding worker's turn (else the message waits for it). */
      conflict_interrupt: z.boolean().default(false),
      /** Who wins an overlap, highest first: role or agent names (unlisted = lowest). Ahead of edit order, after the lead and claims. */
      conflict_priority: z.array(z.string()).prefault([]),
      /**
       * Every this many seconds of busy time Baton asks a worker to save a checkpoint ("where I
       * am": goal, done, files, next steps), so a crash or a fresh session continues instead of
       * starting over. 0 = off (no prompting, no automatic checkpoints).
       */
      checkpoint_every_s: z.number().int().min(0).default(300),
      /** Snapshot each agent's files before every turn (private git refs) so /rewind can restore them. */
      rewind: z.boolean().default(true),
      /** Turn snapshots kept per agent (older ones are dropped). */
      rewind_keep: z.number().int().min(1).default(50),
    })
    .prefault({
      isolation: "worktree",
      link: ["node_modules", ".venv", "vendor"],
      clone: ["node_modules"],
      merge: "commit",
      copy: [".env", ".env.local", ".env.development.local"],
      review: "suggested",
      cleanup: "merged",
      kill_merged: true,
      ports: 2,
      port_base: 4100,
      conflict_check: true,
      conflict_prevention: "pause",
      conflict_min_lines: 1,
      conflict_interrupt: false,
      conflict_priority: [],
      checkpoint_every_s: 300,
      rewind: true,
      rewind_keep: 50,
    }),
  /**
   * House rules: project rules Baton enforces before a worker's result counts (and before a
   * merge lands). Empty by default; `baton init` proposes rules detected from the project.
   */
  rules: z
    .object({
      /** Formatter run in the worker's worktree before the checks (its changes are kept), e.g. "bunx biome check --write .". */
      format: z.string().optional(),
      /** Commands that must pass in the worker's worktree, on top of the task's acceptance check. */
      checks: z.array(z.string()).prefault([]),
      /** Regexes (multiline) no commit message may match: the worker's own commits and the merge commit Baton writes. */
      commit_forbid: z.array(z.string()).prefault([]),
      /** Regexes (multiline) every commit the worker created must match. */
      commit_require: z.array(z.string()).prefault([]),
      /** Most lines (added + removed) one worker's change may have. */
      max_diff_lines: z.number().int().positive().optional(),
      /** Globs of paths workers must not change (e.g. lockfiles). */
      forbid_paths: z.array(z.string()).prefault([]),
    })
    .prefault({ checks: [], commit_forbid: [], commit_require: [], forbid_paths: [] }),
  github: z
    .object({
      /** API base (GitHub Enterprise: https://ghe.example.com/api/v3). */
      api_url: z.string().default("https://api.github.com"),
      /** Token reference (env:VAR · cmd:… · keychain:…). Default: $GITHUB_TOKEN / $GH_TOKEN / \`gh auth token\`. */
      token: z.string().optional(),
      /** Remote to push PR branches to. */
      remote: z.string().default("origin"),
      /** Open pull requests as drafts. */
      draft: z.boolean().default(true),
    })
    .prefault({ api_url: "https://api.github.com", remote: "origin", draft: true }),
  a2a: z
    .object({
      /** Serve the A2A endpoint with the daemon (otherwise: \`baton a2a\`). */
      autostart: z.boolean().default(false),
      host: z.string().default("127.0.0.1"),
      port: z.number().int().min(0).max(65535).default(0),
      /** Where other agents reach this endpoint (advertised in the agent card). */
      public_url: z.string().optional(),
      /** Require a bearer token (printed by \`baton a2a\`). */
      token: z.boolean().default(true),
      /** How long the team must be quiet before a task counts as done (ms). */
      idle_ms: z.number().int().min(200).default(2000),
      /** Allow push-notification webhooks on private / loopback addresses (SSRF guard off — local setups only). */
      allow_private_push: z.boolean().default(false),
      /** A lead's final message that asks the requester something becomes input-required instead of completed. */
      questions_as_input: z.boolean().default(true),
    })
    .prefault({ autostart: false, host: "127.0.0.1", port: 0, token: true, idle_ms: 2000, allow_private_push: false, questions_as_input: true }),
  /** Disk hygiene: what Baton keeps on disk and for how long (`baton clean`, the daemon's periodic sweep). */
  storage: z
    .object({
      /** Days a past run's history (events in .baton/state.db) is kept; 0 = forever. A run that still has a `baton/<run>/…` branch (unmerged work) keeps its history, so it can be resumed. */
      run_days: z.number().int().min(0).default(30),
      /** Days run artifacts (.baton/full, reports, screens, shots, attachments, exports) are kept; 0 = forever. */
      artifact_days: z.number().int().min(0).default(14),
      /** Size cap (MB) for those artifacts per project: the oldest go first beyond it; 0 = no cap. */
      artifact_max_mb: z.number().int().min(0).default(500),
      /**
       * Days (counted from the newest file inside) before a worktree folder git no longer lists is deleted:
       * one whose repository is gone, or this repository's whose registration was pruned (its files are
       * saved under refs/baton/stray/ first). Another repository's worktrees are never touched.
       */
      stray_days: z.number().int().min(0).default(7),
      /** Minutes between the daemon's clean-up sweeps (also at start and shutdown); 0 = only at start and shutdown. */
      sweep_every_min: z.number().int().min(0).default(60),
    })
    .prefault({ run_days: 30, artifact_days: 14, artifact_max_mb: 500, stray_days: 7, sweep_every_min: 60 }),
  remote: z
    .object({
      /** Start the web view with the daemon (otherwise: `baton web` / `/web`). */
      autostart: z.boolean().default(false),
      /** Listen on all interfaces so a phone on the same network can connect (default: this machine only). */
      lan: z.boolean().default(false),
      /** Fixed port (0 = pick a free one). A fixed port keeps bookmarks working. */
      port: z.number().int().min(0).max(65535).default(0),
      /** off: plain HTTP · self-signed: HTTPS with a certificate Baton creates (your phone will ask you to trust it once). */
      tls: z.enum(["off", "self-signed"]).default("off"),
      /** Publish through \`tailscale serve\`: a real HTTPS certificate on your tailnet, reachable from anywhere you're logged in. */
      tailscale: z.boolean().default(false),
      /** How phones reach the web view (e.g. a Tailscale / tunnel URL); used for one-tap approve buttons in notifications. */
      public_url: z.string().optional(),
      /**
       * Slash commands a phone (the web view) may run. Replaces the default list; add "yolo", "features",
       * "spawn:any" (raw adapters), "autonomy:any" (auto), "mode", "model", "pr", … to allow more.
       */
      commands: z.array(z.string().toLowerCase()).prefault([...REMOTE_COMMANDS]),
      /**
       * Who gets every command in the web view, including /yolo, any adapter and /autonomy auto. "local": a
       * browser on this machine paired from the `baton web` link. "all": every paired device and the shared link.
       * "none": nobody. The others are held to `commands`. Share-link viewers only ever watch.
       */
      full_control: z.enum(["local", "all", "none"]).default("local"),
      /** How long a read-only share link (`baton web --share`, `/share`) works: "2h", "30m", "1d". */
      share_ttl: z.string().default("2h"),
      /** Browsers that may watch through one share link at the same time. */
      share_max_viewers: z.number().int().min(1).max(50).default(5),
    })
    .prefault({
      autostart: false,
      lan: false,
      port: 0,
      tls: "off",
      tailscale: false,
      commands: [...REMOTE_COMMANDS],
      full_control: "local",
      share_ttl: "2h",
      share_max_viewers: 5,
    }),
  /** Speak a message instead of typing it (docs/dictation.md). The text lands in the message box; it is never sent by itself. */
  dictation: z
    .object({
      enabled: z.boolean().default(true),
      /** Local speech model: parakeet (25 European languages) · whisper-small · whisper-base (about 100). Unset = the one picked at setup. */
      model: z.enum(["parakeet", "whisper-small", "whisper-base"]).optional(),
      /** The language you speak ("en", "pt-BR"), or "auto". Parakeet always detects it. */
      language: z
        .string()
        .regex(/^(auto|[A-Za-z]{2,3}(-[A-Za-z]{2,4})?)$/, 'must be "auto" or a language code like "en"')
        .default("auto"),
      /** Longest recording for `command` or `endpoint` (seconds); it stops and is transcribed there. The local engine writes while you speak, without a limit. */
      max_seconds: z.number().int().min(5).max(600).default(120),
      /** How long the local model stays in memory after the last use (seconds). */
      keep_warm_s: z.number().int().min(0).max(86_400).default(600),
      /** Microphone for the terminal app, as `/dictate devices` lists it. Unset = the system's default. */
      device: z.string().optional(),
      /** Your own speech-to-text instead of the local engine: a command given a WAV file ({file}, {language}) that prints the text. */
      command: z.string().optional(),
      /** …or an OpenAI-compatible API base, e.g. "https://api.openai.com/v1": recordings are sent there. */
      endpoint: z.url({ protocol: /^https?$/ }).optional(),
      endpoint_model: z.string().default("whisper-1"),
      /** Key for the endpoint (env:VAR · cmd:… · keychain:…). */
      api_key: z.string().optional(),
    })
    .prefault({ enabled: true, language: "auto", max_seconds: 120, keep_warm_s: 600, endpoint_model: "whisper-1" }),
  daemon: z
    .object({
      /** Keep the daemon alive after the last client detaches. */
      persist: z.boolean().default(true),
      /**
       * Closing Baton (ctrl+c twice, /quit, closing the window) leaves the team working in the
       * background instead of stopping it. Off by default: closing Baton stops everything; \`/detach\` does it once.
       */
      background: z.boolean().default(false),
      mcp_port: z.number().int().nonnegative().default(0),
    })
    .prefault({ persist: true, background: false, mcp_port: 0 }),
  /** Your own MCP servers for every agent (see mcp-config.ts). */
  mcp: McpConfig,
  /** Workers' sandboxed screen tools (browser_* / term_*): headless browser and off-screen terminal. */
  screen: z
    .object({
      /** Hosts browser_open may load besides localhost / 127.0.0.1 / ::1 (e.g. ["example.com", "*.internal.dev"]). */
      allow_hosts: z.array(z.string()).prefault([]),
      /** Browser executable to use (default: playwright's Chromium if installed, else system Edge / Chrome / Chromium). */
      browser: z.string().optional(),
    })
    .prefault({ allow_hosts: [] }),
})
export type BatonConfig = z.infer<typeof BatonConfig>
export type BatonConfigInput = z.input<typeof BatonConfig>

export interface LayerSource {
  name: string
  path?: string
  data: Record<string, unknown>
}

export interface LoadedConfig {
  config: BatonConfig
  provenance: Record<string, string>
  layers: LayerSource[]
  errors: string[]
  /** Project entries held back until `baton trust` (commands, plugins, widened permissions). */
  untrusted: TrustEntry[]
  /** Config files that exist but failed to parse (their settings are missing from `config`). */
  failed: string[]
}

export function configDir(): string {
  return process.env.BATON_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "baton")
}

export function stateDir(): string {
  return process.env.BATON_STATE_DIR ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "baton")
}

export function projectBatonDir(root: string): string {
  return join(root, ".baton")
}

function readToml(path: string, errors: string[], failed?: string[]): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined
  try {
    return parseToml(readFileSync(path, "utf8")) as Record<string, unknown>
  } catch (e) {
    failed?.push(path)
    errors.push(`${path}: ${e instanceof Error ? e.message : String(e)}`)
    return undefined
  }
}

/** BATON_UI__THEME=nord → { ui: { theme: "nord" } }. Values parse as JSON when possible. */
export function envLayer(env: Record<string, string | undefined> = process.env): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const shortcuts: Record<string, string> = { BATON_THEME: "ui.theme", BATON_LAYOUT: "ui.layout", BATON_ICONS: "ui.icons" }
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    let path: string | undefined = shortcuts[k]
    if (!path && k.startsWith("BATON_") && k.includes("__")) path = k.slice(6).toLowerCase().split("__").join(".")
    if (!path) continue
    let value: unknown = v
    try {
      value = JSON.parse(v)
    } catch {}
    setPath(out, path, value)
  }
  if (env.NO_COLOR) setPath(out, "ui.theme", "mono")
  return out
}

export function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".")
  let cur: Record<string, unknown> = obj
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i] as string
    if (typeof cur[p] !== "object" || cur[p] === null || Array.isArray(cur[p])) cur[p] = {}
    cur = cur[p] as Record<string, unknown>
  }
  cur[parts[parts.length - 1] as string] = value
}

export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj
  for (const p of path.split(".")) {
    if (typeof cur !== "object" || cur === null) return undefined
    cur = (cur as Record<string, unknown>)[p]
  }
  return cur
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function mergeInto(target: Record<string, unknown>, src: Record<string, unknown>, layer: string, prov: Record<string, string>, prefix = ""): void {
  for (const [k, v] of Object.entries(src)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (isPlainObject(v)) {
      if (!isPlainObject(target[k])) target[k] = {}
      mergeInto(target[k] as Record<string, unknown>, v, layer, prov, key)
    } else {
      // permission rules add up across files (the user's own first: the first match decides)
      target[k] = key === "policy.rules" && Array.isArray(v) && Array.isArray(target[k]) ? [...(target[k] as unknown[]), ...v] : v
      prov[key] = layer
    }
  }
}

export interface LoadConfigOptions {
  projectRoot?: string
  overrides?: Record<string, unknown>
  env?: Record<string, string | undefined>
  /** Apply project entries that need trust without asking (tests, explicit opt-in). */
  trustAll?: boolean
}

export function loadConfig(opts: LoadConfigOptions = {}): LoadedConfig {
  const errors: string[] = []
  const untrusted: TrustEntry[] = []
  const failed: string[] = []
  const layers: LayerSource[] = []
  const globalPath = join(configDir(), "config.toml")
  const g = readToml(globalPath, errors, failed)
  if (g) layers.push({ name: "global", path: globalPath, data: g })
  if (opts.projectRoot) {
    const projectPath = join(projectBatonDir(opts.projectRoot), "config.toml")
    const p = readToml(projectPath, errors, failed)
    if (p) layers.push({ name: "project", path: projectPath, data: p })
    const localPath = join(projectBatonDir(opts.projectRoot), "config.local.toml")
    const l = readToml(localPath, errors, failed)
    if (l) layers.push({ name: "project-local", path: localPath, data: l })
  }
  const e = envLayer(opts.env)
  if (Object.keys(e).length) layers.push({ name: "env", data: e })
  if (opts.overrides && Object.keys(opts.overrides).length) layers.push({ name: "cli", data: opts.overrides })

  const merged: Record<string, unknown> = {}
  const provenance: Record<string, string> = {}
  const trusted = opts.projectRoot && !opts.trustAll ? trustedIds(opts.projectRoot) : undefined
  for (const layer of layers) {
    let data = layer.data
    if (trusted && opts.projectRoot && PROJECT_LAYERS.has(layer.name)) {
      const held = trustSurface(opts.projectRoot, data).filter((e) => !trusted.has(e.id))
      if (held.length) {
        untrusted.push(...held)
        data = stripUntrusted(data, held)
      }
    }
    mergeInto(merged, data, layer.name, provenance)
  }
  // role files are applied by loadRoles; they only need listing here so `baton trust` covers them
  if (trusted && opts.projectRoot) untrusted.push(...roleFileSurface(opts.projectRoot).filter((e) => !trusted.has(e.id)))
  // so are the project's custom slash commands (prompts a repository wrote for your agents)
  if (trusted && opts.projectRoot) untrusted.push(...customCommandSurface(opts.projectRoot).filter((e) => !trusted.has(e.id)))
  // so are skills the repository installed (.baton/skills.lock): loadSkills holds them back until trusted
  if (trusted && opts.projectRoot) untrusted.push(...installedSkillSurface(opts.projectRoot).filter((e) => !trusted.has(e.id)))
  // and the project's .mcp.json servers (imported for agents once trusted, unless mcp.import = false)
  if (trusted && opts.projectRoot && getPath(merged, "mcp.import") !== false)
    untrusted.push(...mcpJsonSurface(opts.projectRoot).filter((e) => !trusted.has(e.id)))

  // One bad key must not take the whole config down: drop each invalid leaf (reporting
  // where it came from) and re-validate, so every other setting still applies.
  for (let attempt = 0; attempt < 20; attempt++) {
    const parsed = BatonConfig.safeParse(merged)
    if (parsed.success) return { config: parsed.data, provenance, layers, errors, untrusted, failed }
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".")
      const from = provenance[key] ?? Object.entries(provenance).find(([k]) => k.startsWith(`${key}.`))?.[1]
      errors.push(`config ${key || "(root)"}${from ? ` (from ${from})` : ""}: ${issue.message} — ignored`)
      if (issue.path.length === 0) return { config: BatonConfig.parse({}), provenance: {}, layers, errors, untrusted, failed }
      deletePath(merged, issue.path.map(String))
      for (const k of Object.keys(provenance)) if (k === key || k.startsWith(`${key}.`)) delete provenance[k]
    }
  }
  return { config: BatonConfig.parse({}), provenance: {}, layers, errors, untrusted, failed }
}

/**
 * The `[ui]` keys this project sets itself (.baton/config.toml, then .baton/config.local.toml, then
 * BATON_UI__* env vars). They win over the runtime prefs you saved elsewhere (ctrl+t, ctrl+l, …).
 */
export function projectUiOverrides(projectRoot: string | undefined, env: Record<string, string | undefined> = process.env): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const ignore: string[] = []
  const add = (data: Record<string, unknown> | undefined) => {
    const ui = data?.ui
    if (ui && typeof ui === "object" && !Array.isArray(ui)) Object.assign(out, ui)
  }
  if (projectRoot) {
    add(readToml(join(projectBatonDir(projectRoot), "config.toml"), ignore))
    add(readToml(join(projectBatonDir(projectRoot), "config.local.toml"), ignore))
  }
  add(envLayer(env))
  return out
}

/**
 * Remove the value at path. When the leaf is already gone (a required key is missing), remove
 * the nearest container entry instead — an array element is spliced out, a record entry
 * (e.g. agents.<name>) is deleted — so validation always makes progress.
 */
function deletePath(obj: Record<string, unknown>, path: string[]): void {
  for (let depth = path.length; depth > 0; depth--) {
    let cur: unknown = obj
    for (let i = 0; i < depth - 1; i++) {
      if (typeof cur !== "object" || cur === null) return
      cur = (cur as Record<string, unknown>)[path[i] as string]
    }
    if (typeof cur !== "object" || cur === null) continue
    const last = path[depth - 1] as string
    if (Array.isArray(cur)) {
      const idx = Number(last)
      if (Number.isInteger(idx) && idx < cur.length) {
        cur.splice(idx, 1)
        return
      }
      continue
    }
    if (Object.hasOwn(cur, last)) {
      delete (cur as Record<string, unknown>)[last]
      return
    }
  }
}

export function configJsonSchema(): unknown {
  return z.toJSONSchema(BatonConfig, { io: "input" })
}

/**
 * Resolve "env:VAR", "cmd:<shell>", "keychain:<service>" secret references. With `timeoutMs`, a
 * command / keychain lookup still running by then is killed and the call throws SecretTimeoutError.
 */
export async function resolveSecret(ref: string | undefined, opts: { timeoutMs?: number } = {}): Promise<string | undefined> {
  if (!ref) return undefined
  if (ref.startsWith("env:")) return process.env[ref.slice(4)]
  if (ref.startsWith("cmd:")) return secretOutput(shellCommand(ref.slice(4)), opts.timeoutMs)
  if (ref.startsWith("keychain:")) return secretOutput(["security", "find-generic-password", "-s", ref.slice(9), "-w"], opts.timeoutMs)
  return ref
}

export class SecretTimeoutError extends Error {
  constructor(ms: number) {
    super(`timed out after ${Math.round(ms / 1000)} s`)
  }
}

async function secretOutput(cmd: string[], timeoutMs?: number): Promise<string | undefined> {
  const p = Bun.spawn(cmd, { windowsHide: true, stdout: "pipe", stderr: "ignore" })
  const work = (async () => {
    const out = (await new Response(p.stdout).text()).trim()
    return (await p.exited) === 0 ? out : undefined
  })()
  if (!timeoutMs) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      p.kill("SIGKILL")
      reject(new SecretTimeoutError(timeoutMs))
    }, timeoutMs)
  })
  // not waiting for its output to close: a child it started may still hold the pipe
  work.catch(() => {})
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}
