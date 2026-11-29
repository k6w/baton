/**
 * Settings catalogue: every user-facing setting with label, help text and editor type, grouped
 * into sections. Drives the TUI settings screen (and `baton config` docs). Keys are config paths.
 */
export type SettingType =
  | { kind: "enum"; options: readonly string[]; labels?: Record<string, string> }
  | { kind: "bool" }
  | { kind: "number"; min?: number; max?: number; step?: number; optional?: boolean; unit?: string }
  | { kind: "string"; optional?: boolean; placeholder?: string }
  | { kind: "theme" }
  | { kind: "style" }
  /** A layout preset: built-ins and the project's own; enter opens the picker. */
  | { kind: "layout" }
  | { kind: "adapter" }
  /** A model for the agent named by the setting at `adapterKey`: ←→ picks from its list, enter types one. */
  | { kind: "model"; adapterKey: string; placeholder?: string }
  | { kind: "list"; options?: readonly string[] }

export interface SettingDef {
  key: string
  section: string
  label: string
  help: string
  type: SettingType
  /** Applies instantly in the UI (no daemon reload needed). */
  ui?: boolean
}

export interface SettingSection {
  name: string
  icon: string
  /** One line under the section title. */
  blurb: string
}

export const SECTIONS: SettingSection[] = [
  { name: "Looks", icon: "◐", blurb: "Style (shapes) and theme (colors). Everything previews live." },
  { name: "Layout", icon: "▦", blurb: "How panes are arranged and what they show." },
  { name: "Autonomy & safety", icon: "↯", blurb: "How freely agents act, what they may do without you, and what it may cost." },
  { name: "Orchestrator", icon: "✱", blurb: "The lead agent: who plans and coordinates the work." },
  { name: "Agents", icon: "◆", blurb: "Defaults for the workers the orchestrator (or you) starts." },
  {
    name: "Team features",
    icon: "◎",
    blurb: "Switch each on or off: roles (/roles), skills (/skills), acceptance checks and team notes (/notes). Off means agents never hear of it.",
  },
  { name: "Workspaces", icon: "⎇", blurb: "Worktrees, reviews and merges — how changes land in your project." },
  { name: "Notifications", icon: "⚑", blurb: "How Baton gets your attention when something needs you." },
  { name: "Advanced", icon: "⋯", blurb: "Performance, the message bus, input." },
  {
    name: "Keys",
    icon: "⌨",
    blurb: "Every command and its keys. enter: press a new key · a: add one · backspace: unbind · r: reset to the default.",
  },
]

const e = (...options: string[]) => ({ kind: "enum" as const, options })

export const SETTINGS: SettingDef[] = [
  // ── Looks
  {
    key: "ui.style",
    section: "Looks",
    label: "Style",
    help: "The shape of everything: frames, status bar, background. classic · modern · minimal · accent · tabs · neon · retro · zen · paper · glass · brutalist. Enter opens the gallery with a live preview.",
    type: { kind: "style" },
    ui: true,
  },
  {
    key: "ui.theme",
    section: "Looks",
    label: "Theme",
    help: 'Colors. Enter (or ctrl+t) previews them all live. "system" uses your terminal\'s palette.',
    type: { kind: "theme" },
    ui: true,
  },
  {
    key: "ui.appearance",
    section: "Looks",
    label: "Light / dark",
    help: "auto follows the terminal background and switches to a theme's light or dark twin.",
    type: e("auto", "dark", "light"),
    ui: true,
  },
  {
    key: "ui.background",
    section: "Looks",
    label: "Background",
    help: "theme: Baton paints the theme's background · terminal: no background — your terminal's own color, transparency and blur show through.",
    type: e("theme", "terminal"),
    ui: true,
  },
  {
    key: "ui.frame",
    section: "Looks",
    label: "Frames",
    help: "line: rounded boxes · tab: titles in filled tabs · bar: filled title bars · minimal: a title rule only · accent: a colored stripe per pane.",
    type: e("line", "tab", "bar", "minimal", "accent"),
    ui: true,
  },
  {
    key: "ui.border",
    section: "Looks",
    label: "Box lines",
    help: "Line style for line / tab frames.",
    type: e("rounded", "single", "heavy", "double", "ascii", "none"),
    ui: true,
  },
  {
    key: "ui.status_style",
    section: "Looks",
    label: "Status bar",
    help: "plain bar · blocks (chips) · powerline (needs a Nerd Font) · minimal (just text).",
    type: e("plain", "blocks", "powerline", "minimal"),
    ui: true,
  },
  {
    key: "ui.brand_borders",
    section: "Looks",
    label: "Agent colors on cards",
    help: "Tint each agent card's frame with its brand color (Claude orange, Gemini blue, …).",
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "ui.icons",
    section: "Looks",
    label: "Agent icons",
    help: "auto shows real logos where the terminal supports images (Kitty/Sixel), otherwise glyphs. nerd needs a Nerd Font.",
    type: e("auto", "unicode", "nerd", "ascii"),
    ui: true,
  },
  {
    key: "ui.render_style",
    section: "Looks",
    label: "Agent output",
    help: "native: each agent looks like its own CLI (Claude ● ⎿, Codex • └) · unified: one look for all.",
    type: e("native", "unified"),
    ui: true,
  },
  {
    key: "ui.spinner",
    section: "Looks",
    label: "Spinner",
    help: "Animation shown while agents work. custom: your own frames (Spinner frames below).",
    type: e("star", "dots", "circle", "moon", "arc", "pulse", "bounce", "line", "diamond", "custom"),
    ui: true,
  },
  {
    key: "ui.animations",
    section: "Looks",
    label: "Animations",
    help: "Turn off for reduced motion or slow connections.",
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "ui.spinner_frames",
    section: "Looks",
    label: "Spinner frames",
    help: "Your own spinner, frames separated by spaces (e.g. ◐ ◓ ◑ ◒). Setting them switches Spinner to custom.",
    type: { kind: "list" },
    ui: true,
  },
  {
    key: "ui.spinner_interval",
    section: "Looks",
    label: "Spinner speed",
    help: "Milliseconds per frame of your own spinner.",
    type: { kind: "number", min: 16, max: 2000, step: 10, optional: true, unit: "ms" },
    ui: true,
  },
  {
    key: "ui.spinner_color",
    section: "Looks",
    label: "Spinner color",
    help: "A theme colour for the spinner (accent, primary, success, info, warning…) or #rrggbb. Empty = the theme's own.",
    type: { kind: "string", optional: true, placeholder: "spinner" },
    ui: true,
  },
  // ── Layout
  {
    key: "ui.layout",
    section: "Layout",
    label: "Layout",
    help: "grid: lead on top, cards below · list: one row per agent (many agents) · focus: one agent large · swarm: dense grid · wide: lead column on the left. ctrl+l cycles.",
    type: e("grid", "list", "focus", "swarm", "wide"),
    ui: true,
  },
  {
    key: "ui.layout_preset",
    section: "Layout",
    label: "Layout preset",
    help: "default: the Layout above · review: changes large, inbox docked, lead small · watch: timeline on top, cards, lead compact · focus: only the lead. /layout save <name> adds yours. alt+p cycles.",
    type: { kind: "layout" },
    ui: true,
  },
  {
    key: "ui.density",
    section: "Layout",
    label: "Density",
    help: "compact shows fewer diff/output lines per card.",
    type: e("comfy", "compact"),
    ui: true,
  },
  {
    key: "ui.show_bus",
    section: "Layout",
    label: "Bus pane",
    help: "Show the agent-to-agent message log as a grid cell. ctrl+b toggles.",
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "ui.show_thoughts",
    section: "Layout",
    label: "Show reasoning",
    help: "Show agents' thinking text in their cards (/thoughts toggles; ctrl+o switches to the verbose view).",
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "ui.markdown",
    section: "Layout",
    label: "Render Markdown",
    help: "Show agents' bold, lists, tables and code blocks formatted. Off shows the raw text with ** and backticks.",
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "ui.hints",
    section: "Layout",
    label: "Hint bar",
    help: "The one-line bar with the keys that matter right now. auto: a hint retires after you've used its key 3 times · always · never.",
    type: e("auto", "always", "never"),
    ui: true,
  },
  {
    key: "ui.min_card_width",
    section: "Layout",
    label: "Min card width",
    help: "Cards get at least this many columns; more agents than fit are paged.",
    type: { kind: "number", min: 24, max: 200, step: 4, unit: "cols" },
    ui: true,
  },
  {
    key: "ui.max_columns",
    section: "Layout",
    label: "Max columns",
    help: "Upper bound on grid columns.",
    type: { kind: "number", min: 1, max: 8 },
    ui: true,
  },
  {
    key: "ui.timestamp_format",
    section: "Layout",
    label: "Timestamps",
    help: "Bus log time format.",
    type: e("ss.mmm", "hh:mm:ss", "relative"),
    ui: true,
  },
  {
    key: "ui.digest_after_s",
    section: "Layout",
    label: "Away digest after",
    help: 'Coming back after this long away shows "while you were away": merges, failures, spend, what waits on you. 0 = never.',
    type: { kind: "number", min: 0, max: 86400, step: 60, unit: "s" },
    ui: true,
  },
  {
    key: "ui.takeover",
    section: "Layout",
    label: "Take the wheel",
    help: "How /takeover shows an agent's own CLI: embedded = in a pane inside Baton (ctrl+] hands back) · attach = the whole terminal until you quit it.",
    type: e("embedded", "attach"),
    ui: true,
  },
  {
    key: "ui.tab_title",
    section: "Layout",
    label: "Tab title",
    help: 'Show "⚑ 2 baton · project" in the terminal tab title.',
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "ui.card_fields",
    section: "Layout",
    label: "Card fields",
    help: "What a card shows before its agent has output: adapter version model dir approval role session context cost todo branch elapsed files mem.",
    type: {
      kind: "list",
      options: ["adapter", "version", "model", "dir", "approval", "role", "session", "context", "cost", "todo", "branch", "elapsed", "files", "mem"],
    },
    ui: true,
  },
  {
    key: "ui.card_header",
    section: "Layout",
    label: "Card title",
    help: "Card title as a format string: {name} {role} {label} {adapter} {model} {status} {ctx} {context} {cost} {todo} {branch} {elapsed} {files} {progress}. Empty = name and role.",
    type: { kind: "string", optional: true, placeholder: "{name} · {model}" },
    ui: true,
  },
  {
    key: "ui.card_status",
    section: "Layout",
    label: "Card status line",
    help: "An extra line at the bottom of every card, same variables as the title. Empty = none.",
    type: { kind: "string", optional: true, placeholder: "{context} · {cost} · {elapsed}" },
    ui: true,
  },
  {
    key: "ui.verbose",
    section: "Layout",
    label: "Verbose transcripts",
    help: "Thoughts shown, longer tool output, raw tool input. ctrl+o toggles.",
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "ui.syntax",
    section: "Layout",
    label: "Syntax highlighting",
    help: "Colour code blocks and diffs with the theme's syntax colours.",
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "ui.remember",
    section: "Layout",
    label: "Remember tweaks",
    help: "Where looks you change on the fly (ctrl+t, ctrl+l, …) are saved: global = for you everywhere · project = just this project (.baton/ui.json). A project's own [ui] config always wins.",
    type: e("global", "project"),
    ui: true,
  },
  {
    key: "ui.status_command",
    section: "Layout",
    label: "Status command",
    help: "A command whose first output line becomes {custom} in the status bar. It gets the run as JSON on stdin; ANSI colours are kept.",
    type: { kind: "string", optional: true, placeholder: "~/.config/baton/status.sh" },
    ui: true,
  },
  // ── Autonomy & safety
  {
    key: "policy.autonomy",
    section: "Autonomy & safety",
    label: "Autonomy",
    help: "One dial for every agent, including running ones. normal: each agent's own setting · ask: everyone asks first · auto: agents act, destructive commands ask · yolo: no prompts, no sandbox. shift+tab switches it for this run.",
    type: { kind: "enum", options: ["normal", "ask", "auto", "yolo"], labels: { yolo: "YOLO" } },
  },
  {
    key: "policy.preset",
    section: "Autonomy & safety",
    label: "Approval policy",
    help: "Used at autonomy normal. strict: only reads auto-approved · balanced: reads + edits; risky commands ask · yolo: everything.",
    type: e("strict", "balanced", "yolo"),
  },
  {
    key: "orchestrator.approval",
    section: "Autonomy & safety",
    label: "Lead autonomy",
    help: "Used at autonomy normal. ask: approve everything · auto-edit: edits ok · auto: commands ok · yolo: anything.",
    type: e("ask", "auto-edit", "auto", "yolo"),
  },
  {
    key: "defaults.approval",
    section: "Autonomy & safety",
    label: "Worker autonomy",
    help: "Used at autonomy normal. How freely workers act on their own (Baton's policy still sees every request).",
    type: e("ask", "auto-edit", "auto", "yolo"),
  },
  {
    key: "policy.timeout_s",
    section: "Autonomy & safety",
    label: "Auto-deny after",
    help: "Seconds before an unanswered approval is denied (0 = wait forever).",
    type: { kind: "number", min: 0, max: 3600, step: 30, unit: "s" },
  },
  {
    key: "budget.run_usd",
    section: "Autonomy & safety",
    label: "Run budget",
    help: "Stop all new work at this spend (empty = none). Raising it lets work continue.",
    type: { kind: "number", min: 0, step: 1, optional: true, unit: "$" },
  },
  {
    key: "budget.per_agent_usd",
    section: "Autonomy & safety",
    label: "Per-agent budget",
    help: "Stop an agent at this spend.",
    type: { kind: "number", min: 0, step: 0.5, optional: true, unit: "$" },
  },
  {
    key: "budget.max_agents",
    section: "Autonomy & safety",
    label: "Max agents",
    help: "Upper bound on simultaneously running agents.",
    type: { kind: "number", min: 1, max: 64 },
  },
  {
    key: "budget.soft_max_agents",
    section: "Autonomy & safety",
    label: "Ask above",
    help: "Above this many workers the orchestrator needs your OK to start more (0 = never ask).",
    type: { kind: "number", min: 0, max: 64 },
  },
  {
    key: "budget.max_depth",
    section: "Autonomy & safety",
    label: "Spawn depth",
    help: "How deep agents may spawn agents (0 = only the lead spawns).",
    type: { kind: "number", min: 0, max: 5 },
  },
  {
    key: "watchdog.stall_s",
    section: "Autonomy & safety",
    label: "Stuck after",
    help: "Flag a busy agent with no activity for this long (0 = off). Long commands get 3× the time.",
    type: { kind: "number", min: 0, max: 3600, step: 60, unit: "s" },
  },
  {
    key: "resources.idle_sleep_s",
    section: "Autonomy & safety",
    label: "Sleep idle workers after",
    help: "Close an idle worker's session to free memory (worktree and name kept; the next message resumes it). 0 = off.",
    type: { kind: "number", min: 0, max: 7200, step: 60, unit: "s" },
  },
  {
    key: "resources.min_free_gib",
    section: "Autonomy & safety",
    label: "Min free RAM to spawn",
    help: "Refuse new workers while free memory is below this many GiB (0 = off).",
    type: { kind: "number", min: 0, max: 64, step: 0.5, unit: "GiB" },
  },
  // ── Orchestrator
  {
    key: "orchestrator.agent",
    section: "Orchestrator",
    label: "Lead agent",
    help: "Which agent plans and coordinates. Applies to the next orchestrator start (/kill orchestrator to restart).",
    type: { kind: "adapter" },
  },
  {
    key: "orchestrator.model",
    section: "Orchestrator",
    label: "Lead model",
    help: "Model for the lead (empty = the agent's default). ←→ picks from the models the agent offers; enter types any name.",
    type: { kind: "model", adapterKey: "orchestrator.agent", placeholder: "default" },
  },
  {
    key: "orchestrator.mode",
    section: "Orchestrator",
    label: "Playbook",
    help: "System prompt playbook (.baton/playbooks/<name>.md overrides the built-in).",
    type: { kind: "string" },
  },
  {
    key: "orchestrator.plan_approval",
    section: "Orchestrator",
    label: "Approve plans",
    help: "The lead waits for /plan approve before dispatching work.",
    type: { kind: "bool" },
  },
  // ── Agents
  { key: "defaults.worker", section: "Agents", label: "Default worker", help: "Adapter used by /spawn without arguments.", type: { kind: "adapter" } },
  {
    key: "defaults.model",
    section: "Agents",
    label: "Worker model",
    help: "Model for workers on the default worker agent (empty = the agent's default; the lead can still pick per task). ←→ picks from the models the agent offers; enter types any name.",
    type: { kind: "model", adapterKey: "defaults.worker", placeholder: "default" },
  },
  // ── Team features
  {
    key: "features.roles",
    section: "Team features",
    label: "Roles",
    help: "Workers can be a tester, reviewer, debugger, … or your own (.baton/roles): instructions, access level, model size. Reviews use the read-only reviewer. /roles lists them.",
    type: { kind: "bool" },
  },
  {
    key: "features.skills",
    section: "Team features",
    label: "Skills",
    help: "Workers can load SKILL.md know-how (.baton/skills, .claude/skills) with load_skill. /skills lists them.",
    type: { kind: "bool" },
  },
  {
    key: "features.acceptance",
    section: "Team features",
    label: "Acceptance checks",
    help: "A worker given a check (e.g. bun test) only counts as done when Baton ran it and it passed; on failure it gets two more tries.",
    type: { kind: "bool" },
  },
  {
    key: "features.notes",
    section: "Team features",
    label: "Team notes",
    help: "Off by default. Agents record facts about the project (note) and every new worker starts with them. Stored in .baton/notes.md: edit it like any file.",
    type: { kind: "bool" },
  },
  {
    key: "notes.max",
    section: "Team features",
    label: "Notes per worker",
    help: "How many of the latest notes a new worker is given (the rest stay searchable with recall).",
    type: { kind: "number", min: 0, max: 200, step: 5 },
  },
  {
    key: "notes.reviews",
    section: "Team features",
    label: "Keep review findings",
    help: "When a reviewer asks for changes, save the finding as a note so the next worker doesn't repeat it.",
    type: { kind: "bool" },
  },
  {
    key: "skills.claude",
    section: "Team features",
    label: "Project Claude skills",
    help: "Offer the project's .claude/skills to every agent (not just Claude), alongside .baton/skills.",
    type: { kind: "bool" },
  },
  {
    key: "skills.claude_user",
    section: "Team features",
    label: "Your Claude skills",
    help: "Also offer your personal ~/.claude/skills to every agent.",
    type: { kind: "bool" },
  },
  {
    key: "skills.builtin",
    section: "Team features",
    label: "Built-in skills",
    help: "Offer the skills that ship with Baton (debugging, test-driven, code-review, planning, design-taste and more; `baton skills` lists them). A project or personal skill with the same name replaces one.",
    type: { kind: "bool" },
  },
  // ── Workspaces
  {
    key: "workspace.isolation",
    section: "Workspaces",
    label: "Isolation",
    help: "worktree: each worker gets its own git worktree and changes are merged · shared: everyone edits the project.",
    type: e("worktree", "shared"),
  },
  {
    key: "workspace.review",
    section: "Workspaces",
    label: "Reviews",
    help: "suggested: the lead gets cross-vendor reviews · required: merges need an approving review of the exact changes.",
    type: e("off", "suggested", "required"),
  },
  {
    key: "workspace.reviewer",
    section: "Workspaces",
    label: "Reviewer",
    help: "Adapter used for reviews (empty = a different vendor than the author).",
    type: { kind: "string", optional: true, placeholder: "auto" },
  },
  {
    key: "workspace.verify",
    section: "Workspaces",
    label: "Verify command",
    help: "Must pass in the worktree before a merge lands (e.g. bun test).",
    type: { kind: "string", optional: true, placeholder: "none" },
  },
  {
    key: "workspace.setup",
    section: "Workspaces",
    label: "Setup command",
    help: "Runs once in each new worktree (e.g. bun install).",
    type: { kind: "string", optional: true, placeholder: "none" },
  },
  {
    key: "workspace.cleanup",
    section: "Workspaces",
    label: "Cleanup",
    help: "merged keeps worktrees that still hold unmerged work.",
    type: e("merged", "always", "never"),
  },
  {
    key: "workspace.conflict_check",
    section: "Workspaces",
    label: "Predict conflicts",
    help: "Check overlapping edits between workers while they work.",
    type: { kind: "bool" },
  },
  // ── Notifications
  {
    key: "notify.desktop",
    section: "Notifications",
    label: "Desktop notifications",
    help: "Via your terminal (OSC 9/777). Shown when Baton isn't focused.",
    type: { kind: "bool" },
    ui: true,
  },
  { key: "notify.bell", section: "Notifications", label: "Terminal bell", help: "Ring the bell for the same events.", type: { kind: "bool" }, ui: true },
  {
    key: "notify.sound",
    section: "Notifications",
    label: "Sounds",
    help: "system: your computer's own sounds · builtin: Baton's short chimes. A different one for approvals, questions, finished work, errors and merges (also while you're looking at Baton); t plays a test. Your own files: [notify.sounds] approval = \"~/ding.wav\".",
    type: { kind: "enum", options: ["off", "system", "builtin"] },
    ui: true,
  },
  {
    key: "ui.notify",
    section: "Notifications",
    label: "Worker notifications",
    help: "needs-you: a worker asked a question or needs approval · needs-you-or-finished: also when a worker finishes its task · off.",
    type: { kind: "enum", options: ["needs-you", "needs-you-or-finished", "off"] },
    ui: true,
  },
  {
    key: "notify.when_focused",
    section: "Notifications",
    label: "Notify when focused",
    help: "Also notify while you're looking at Baton.",
    type: { kind: "bool" },
    ui: true,
  },
  {
    key: "notify.events",
    section: "Notifications",
    label: "Notify on",
    help: "Which events notify you: approval · question · done · error · merge.",
    type: { kind: "list", options: ["approval", "question", "done", "error", "merge"] },
    ui: true,
  },
  {
    key: "notify.webhook",
    section: "Notifications",
    label: "Webhook URL",
    help: "POST every notification here, even with no TUI attached — e.g. https://ntfy.sh/<topic> for phone push, or a Slack webhook.",
    type: { kind: "string", optional: true, placeholder: "none" },
  },
  {
    key: "notify.webhook_format",
    section: "Notifications",
    label: "Webhook format",
    help: "json · ntfy (ntfy.sh push) · slack (incoming webhook).",
    type: e("json", "ntfy", "slack"),
  },
  {
    key: "notify.command",
    section: "Notifications",
    label: "Notify command",
    help: "Shell command per notification (JSON on stdin, $BATON_TITLE / $BATON_BODY).",
    type: { kind: "string", optional: true, placeholder: "none" },
  },
  // ── Advanced
  {
    key: "ui.fps",
    section: "Advanced",
    label: "Frame rate",
    help: "Max redraws per second (lower = less CPU, e.g. over SSH). Restart to apply.",
    type: { kind: "number", min: 5, max: 120, step: 5, unit: "fps" },
  },
  {
    key: "ui.leader",
    section: "Advanced",
    label: "Leader key",
    help: 'Start of two-key chords: with ctrl+x, a [keys] binding "<leader> m" is ctrl+x then m. Empty = no chords.',
    type: { kind: "string", optional: true, placeholder: "ctrl+x" },
    ui: true,
  },
  {
    key: "ui.vim",
    section: "Advanced",
    label: "Vim mode",
    help: "Normal and insert modes in the message box (hjkl w b 0 $ x dd cw i a A o). /vim toggles.",
    type: { kind: "bool" },
    ui: true,
  },
  { key: "ui.mouse", section: "Advanced", label: "Mouse", help: "Click to focus, double-click to zoom. Restart to apply.", type: { kind: "bool" } },
  {
    key: "bus.heartbeat_s",
    section: "Advanced",
    label: "Heartbeat",
    help: "Workers report liveness/progress to the lead this often (0 = off).",
    type: { kind: "number", min: 0, max: 600, step: 5, unit: "s" },
  },
  {
    key: "bus.contact",
    section: "Advanced",
    label: "Who may message whom",
    help: "open: anyone · tree: only parent/children/siblings.",
    type: e("open", "tree"),
  },
]

export const SETTING_SECTIONS = SECTIONS.map((s) => s.name)
