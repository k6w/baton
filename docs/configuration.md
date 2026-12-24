# Configuration

Baton reads TOML config in layers. Later layers win; tables are deep-merged, arrays are replaced.

| # | Layer | Where |
|---|---|---|
| 1 | built-in defaults | `baton config defaults` prints them |
| 2 | global | `~/.config/baton/config.toml` (`$XDG_CONFIG_HOME`, or `BATON_CONFIG_DIR`) |
| 3 | project | `<project>/.baton/config.toml` (commit this) |
| 4 | project-local | `<project>/.baton/config.local.toml` (git-ignored, for your personal overrides) |
| 5 | environment | `BATON_<SECTION>__<KEY>=value`, e.g. `BATON_UI__THEME=nord`, `BATON_BUDGET__RUN_USD=5` (values are parsed as JSON when possible), plus the shortcuts `BATON_THEME`, `BATON_LAYOUT`, `BATON_ICONS`; `NO_COLOR` selects the `mono` theme |
| 6 | CLI flags | `--theme`, `--layout`, `--orchestrator` |
| 7 | runtime prefs | choices you make inside the TUI (theme, layout, icons, …) are stored in `~/.local/state/baton/ui.json` (or `<project>/.baton/ui.json` with `ui.remember = "project"`). They are **never** written back into your config files |

**Looks: the project wins.** For the `[ui]` looks you can also change on the fly (theme, style, layout,
icons, …) the order is: built-in → global config → your runtime prefs → the project's own `[ui]`
(`config.toml`, `config.local.toml`, `BATON_UI__*`). So a repository can pin its theme or layout, and the
last theme you picked elsewhere doesn't override it. Settings marks each value `(project)` or `(you)`. To
keep your own look in a project that sets one, put it in that project's `.baton/config.local.toml`.

Most of this is also in the **settings screen** (`f2`, or `ctrl+s` when you are not typing): search, change values with live preview, and choose
whether they're written to the project or global file (comments are preserved).

`baton config explain ui.theme` tells you which layer set a value. An invalid value is reported and ignored
on its own: every other setting still applies. `baton config schema` prints a JSON Schema you can use for
editor autocompletion.

## Autonomy (and YOLO)

`policy.autonomy` is one dial for **every** agent in a run — the lead and all workers, including agents that are
already running:

| Level | What happens |
|---|---|
| `normal` (default) | each agent uses its own `approval` setting and the `policy.preset` decides what they ask |
| `ask` | everyone asks before editing or running anything (strict policy) |
| `auto` | agents act on their own; destructive commands (rm -rf, git push, sudo…) still ask |
| `yolo` | no prompts and no sandbox for anyone. Your `deny` rules still apply |

Switch it for the current run with `shift+tab` in the input (normal → auto → YOLO → ask), `/autonomy <level>`,
`/yolo`, the command palette, or start with `baton --yolo` / `--autonomy auto`. Agents whose CLI can change modes
mid-session (Claude Code, Codex, ACP agents that expose modes, the mock agent) switch in place; the rest keep their
start-up sandbox until restarted while Baton's policy auto-decides what they ask. Requests already waiting in your
inbox are re-decided under the new level. The current level shows in the status bar and on the lead's pane (red in
YOLO).

## Permission rules

`[[policy.rules]]` decide what an agent may do without asking: `allow`, `deny` or `ask`, matched against the
request's kind and title. Rules from every config file add up: yours (global) first, then the project's
`config.toml`, then `config.local.toml`. A `deny` from a config file beats any "always allow" from the session.

Approvals create rules too. `A` in the inbox allows like it for this session, `p` saves the rule to the project's
config. `/permissions` lists every rule with where it comes from, adds and removes them, and edits the files in place
(comments kept). See [the terminal app](tui.md#permissions-and-plan-mode).

## Reasoning effort

`effort` sets how hard an agent thinks, for the agents that have that setting. The levels are `low`, `medium`,
`high`, `xhigh` and `max`, and each agent accepts the ones it supports (Claude Code all five, Codex `low` to `xhigh`,
and `max` on models that list it). Other agents have no effort setting and say so.

```toml
[orchestrator]
effort = "high"            # the lead

[defaults]
effort = "medium"          # workers on the default worker agent

[workspace]
reviewer_effort = "high"   # reviews by the reviewer agent

[agents.reviewer]
adapter = "claude"
effort = "max"             # a profile: /spawn reviewer

[roles.security]
effort = "high"            # a role (or `effort:` in its .md file)
```

The lead can also pass `effort` to `spawn_agent` for one task. `/effort` changes a running agent, and the card shows
the level. See [the terminal app](tui.md#one-agent-at-a-time).

## Output styles

A style is an instruction the agent gets with every turn. Three are built in (`concise`, `explanatory`,
`review-only`). Add your own:

```toml
[styles.terse-sql]
description = "SQL only, no prose"
instructions = "Answer with SQL and one line of explanation. Never restate the question."

[defaults]
style = "concise"          # workers start with this style (/style changes it live)

[orchestrator]
style = "explanatory"      # the lead's style
```

## MCP servers

Your own MCP servers reach every agent next to Baton's bus. Add them under `[mcp.servers.<name>]`, with a
`command` (stdio) or a `url` (http or sse):

```toml
[mcp.servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
env = { GITHUB_TOKEN = "env:GH_TOKEN" }
agents = ["claude-*", "orchestrator"]   # optional: only these agents (names, adapters, roles, `*` globs)

[mcp.servers.docs]
url = "https://example.com/mcp"
headers = { Authorization = "env:DOCS_TOKEN" }
enabled = true

[mcp]
import = true              # also pick up .mcp.json and ~/.claude.json (default: true)
```

- **Imports.** Servers in the project's `.mcp.json` and in `~/.claude.json` are used automatically. An entry with only
  `enabled = false` switches an imported one off.
- **Trust.** A repository's servers wait for `baton trust`, which lists every command a server would run. A repository
  can't use `cmd:` or `keychain:` references for them.
- **Secrets.** `env:VAR`, `keychain:<service>`, `cmd:<command>` and `${VAR}` are resolved when a session starts.
  Tokens never appear on an agent's command line, in `/mcp`, in `baton mcp list` or in `baton trust`.
- **Agents.** stdio, http and SSE servers work with Claude Code, opencode, the Baton agent, ACP agents, amp and qwen;
  Codex takes stdio and http. An agent that can't take a server says "MCP servers not supported by <agent>" rather than
  dropping it. Add, list and remove them with `/mcp` or [`baton mcp`](cli.md#your-agents).

## Storage and clean-up

Baton keeps history, run files and worktrees on disk. `[storage]` sets how long each kind is kept. The daemon removes
what is out of date every `sweep_every_min` minutes and at start and shutdown, and `baton clean` (or `/clean`) shows what
Baton keeps per project and removes it. Worktrees are covered in [workspaces](workspaces.md#undo-and-clean-up).

## Trusting a project

Cloning a repository must never be enough to run its commands. Project config (`.baton/config.toml` and
`config.local.toml`) is applied normally, **except** for settings that execute code or widen what agents may do.
Those are held back until you run `baton trust` in the project:

| Held back until trusted | Why |
|---|---|
| `plugins` (pinned by file content) | runs code from the repo |
| `agents.<name>.command` / `args` / `env` / `options.command` … | chooses what binary runs |
| `workspace.setup`, `workspace.verify`, `workspace.dir` | shell commands, file locations |
| `rules.format`, `rules.checks` | shell commands run on every finished task |
| `notify.command`, `notify.webhook`, `telemetry.otlp_endpoint` / `headers` | runs commands / sends run data elsewhere |
| `dictation.command`, `dictation.endpoint` / `api_key`, `dictation.device` | runs a command / sends your voice elsewhere / picks a microphone |
| `remote.lan` / `autostart` / `public_url`, `a2a.host` / `autostart` / `public_url` / `token = false` | expose the run on the network |
| `github.api_url`, `github.token` | a repo-chosen endpoint would receive your GitHub token |
| `providers.<name>.base_url` / `api_key` / `headers` | `cmd:` secrets run commands; a repo endpoint could receive your key |
| `approval = "auto"` / `"yolo"`, `policy.preset = "yolo"`, `policy.autonomy = "auto"` / `"yolo"`, `[[policy.rules]]` with `action = "allow"` | widen permissions |
| `[[hooks]]` (commands run on tool calls and events) | runs commands |
| `[mcp.servers.<name>]` `command`, `args`, `env`, `url`, `headers` | starts a program or sends requests to a URL. Your own config may use `cmd:` and `keychain:` references in a server's `env` and `headers`; a project's may not |

`baton trust` lists exactly what it would allow and asks first (`-y` to skip the question). Trust is pinned to the
values: when one of them changes (or a plugin file is edited), that entry is held back again. `baton doctor`
and the daemon log say what is held back; `baton config explain <key>` marks it; `baton trust --revoke` undoes
everything. Values you set yourself in the settings screen are trusted automatically. Your global config is
always trusted.

A config file that fails to parse while the daemon is running (a half-saved edit) doesn't reset anything: the
previous settings stay active until the file is valid again (`baton config reload` re-reads it).

## Cost-aware routing and the run budget

When the lead starts a worker without naming a model or tier (and its role or profile doesn't
either), Baton picks one. It classifies the task (bugfix, tests, docs, …) and looks up how each
adapter + model did on that kind of task **in this project**: merged work and approved reviews
count as passes; failed merges, requested changes, failed turns and acceptance checks that failed
twice count as setbacks. The cheapest model (average spend per worker) with at least
`[routing] min_samples` outcomes and a pass rate of at least `min_success` wins. Without such
a record the spawn uses `default_tier`, or the adapter's default model. The spawn response says
why:

```
spawned: claude-3 (task dispatched)
routing: routed to sonnet (medium tier): 12/13 similar bugfix tasks passed, ~$0.08 each
budget: $1.20 spent · $8.80 left of $10 · forecast $0.90/h · ~$2.10 of $10
```

An explicit `model` or `tier` (on the spawn, its role or its profile) always wins.

**Escalation.** When a routed worker fails its acceptance check twice, Baton tells the lead to retry
one tier up (small → medium → large, skipping tiers with no model). With `auto_escalate = true`
Baton starts that retry itself, with the same task, files and acceptance check, and the first
worker's result goes back as failed with a note. The failures go into the scorecards, so the next
task of that kind skips the cheap tier until it has a better record.

**The run budget.** The lead sees `[budget] run_usd` in every `spawn_agent` and `plan_tasks`
response (spent, left, the forecast). If a new worker's expected cost from its track record is more
than what's left, Baton asks you in the inbox to raise the budget by the shortfall. If you say no,
the worker isn't started and the lead gets told why. `/budget <usd>` sets or raises the budget
for the current run (it outlasts config reloads); `/budget` alone shows what's spent and what's
left. The costs overlay (ctrl+e) breaks spend down per tier.

## Full reference

```toml
plugins = []                      # adapter plugins, see agents.md (project plugins need `baton trust`, see above)

[project]
name = "portfolio"                # shown in the status bar (default: folder name)

[orchestrator]
enabled = true
agent = "claude"                  # adapter id or a profile from [agents.*]
model = "sonnet"                  # optional; passed to the adapter
approval = "auto-edit"            # ask | auto-edit | auto | yolo — how freely the agent itself acts
mode = "orchestrator"             # playbook: .baton/playbooks/<mode>.md overrides the built-in one
instructions = "Prefer Codex for reviews."   # appended to the playbook
plan_approval = false             # true: the orchestrator's plan_tasks waits for /plan approve|reject
spec_first = false                # true: the lead proposes SPEC.md + failing acceptance tests (propose_spec) before any code
# effort = "high"                 # reasoning effort (low | medium | high | xhigh | max), agents that support it
# style = "concise"               # output style for the lead (see Output styles)

[defaults]
worker = "codex"                  # default adapter for /spawn suggestions
# model = "gpt-5"                 # model for workers on that agent (/settings → Worker model lists what it offers)
# effort = "medium"               # reasoning effort for workers on that agent
mode = "normal"                   # plan: new workers start read-only until you approve their plan
# style = "concise"               # output style for workers
approval = "ask"                  # approval mode for workers without a profile

[agents.reviewer]                 # a *profile*: /spawn reviewer, or spawn_agent(adapter: "reviewer")
adapter = "codex"
model = "gpt-5-codex"
provider = "openrouter"           # a [providers.*] entry
approval = "auto-edit"
role = "reviewer"                 # picks up [roles.reviewer].prompt; addressable as @role:reviewer
label = "review"                  # card label
autostart = 1                     # start this many when the daemon starts
command = "/opt/bin/codex"        # override the binary
args = []                         # extra args (generic ACP agents: the full command line)
env = { CODEX_HOME = "/tmp/x" }
options = { shellDiffs = true }   # adapter-specific options

[providers.openrouter]
kind = "openai-compatible"        # anthropic | openai | openai-compatible | bedrock | vertex | azure | ollama | lmstudio
base_url = "https://openrouter.ai/api/v1"
api_key = "env:OPENROUTER_API_KEY"   # env:VAR · cmd:<shell command> · keychain:<service> · or a literal
headers = {}
models = { kimi = "moonshotai/kimi-k2" }   # aliases: model = "kimi"

[features]                        # each one on its own switch: off = agents never hear of it (baton features)
roles = true                      # roles for workers; reviews use the read-only reviewer
skills = true                     # SKILL.md folders workers load with load_skill
acceptance = true                 # run a worker's check before its result counts
notes = false                     # team notes (opt-in): agents note facts, new workers start with them
ui_evidence = true                # frontend / visual-qa workers and screenshot tasks must list screenshots that exist

[roles.tester]                    # built-in roles, .baton/roles/*.md and these merge field by field (see roles.md)
description = "Writes and fixes tests"
prompt = "Use the fixtures in test/fixtures; never mock the database."
adapter = "codex"                 # who plays it (default: whoever the lead picks)
tier = "medium"                   # small | medium | large → [routing]
access = "write"                  # read-only: Baton refuses its edits, even in yolo
acceptance = "bun test"           # must pass before its result counts (2 retries)
skills = ["bun-testing"]          # skills it starts with

[skills]
dirs = []                         # extra folders of <name>/SKILL.md
claude = true                     # offer the project's .claude/skills to every agent
claude_user = false               # and your ~/.claude/skills
builtin = true                    # the skills that ship with Baton (engineering and UI skills; `baton skills` lists them)

[notes]                           # used when features.notes = true
max = 30                          # notes given to each new worker (all stay searchable with recall)
reviews = true                    # save review findings (changes requested) as notes

[learn]                           # learning from corrections (docs/roles.md)
offer = true                      # offer "turn this into a rule?" when you correct the team
lead = true                       # tell the lead, so it can reword the offer (propose_rule)

[teams]                           # /team <name> [task] starts these
frontend = [{ role = "frontend", adapter = "claude" }, { role = "tester", adapter = "codex" }]

[budget]
run_usd = 10                      # interrupt everything at $10 (warn at warn_at × limit); the lead plans against it
per_agent_usd = 3
max_agents = 16
soft_max_agents = 4               # above this, the orchestrator must get your OK to spawn more
max_depth = 2                     # how deep agents may spawn agents
warn_at = 0.8
forecast_warn_min = 15            # also warn the lead early if the current spend rate would hit run_usd within 15 min

[policy]
autonomy = "normal"               # normal | ask | auto | yolo — one dial for every agent (shift+tab switches it live)
preset = "balanced"               # strict | balanced | yolo (used at autonomy = normal)
timeout_s = 0                     # auto-deny unanswered requests after N seconds (0 = never)
[[policy.rules]]                  # checked first, top to bottom; first match wins
kinds = ["execute"]               # read edit delete move search execute think fetch other …
match = "^Bash\\((bun|npm) test"  # regex against the request title + detail
agents = ["codex-1", "codex"]     # agent names or adapter ids (optional)
action = "allow"                  # allow | deny | ask

[workspace]
isolation = "worktree"            # worktree: each worker gets its own git worktree · shared: everyone edits the project
reviewer_model = ""               # model for reviews by the reviewer agent (empty = its default)
reviewer_effort = ""              # reasoning effort for reviews (see Reasoning effort)
cleanup = "merged"                # merged (delete folders; unmerged work is committed to its branch) | always | never
kill_merged = true                # stop a worker once its work is merged (/undo still works)
rewind = true                     # snapshot each agent's files before every turn, for /rewind
rewind_keep = 50                  # snapshots kept per agent
# dir = "~/worktrees"             # default ~/.local/state/baton/worktrees/<project> (outside the repo, so test runners never see it)
link = ["node_modules", ".venv", "vendor"]   # symlinked into each worktree when present
copy = [".env", ".env.local"]     # copied into each worktree when present
setup = "bun install"             # run once in each new worktree (optional)
verify = "bun test"               # must pass in the worktree before a merge lands (optional)
review = "suggested"              # off | suggested | required (merge refuses without an approving review)
reviewer = "codex"                # adapter for reviews (default: a different vendor than the author)
conflict_check = true             # predict conflicts between workers while they edit
ports = 2                         # BATON_PORT_0..1 and PORT per worktree (blocks of 10 from port_base)
port_base = 4100
review_loop = { max_rounds = 3 }  # review every writing worker until approved (enabled = false turns it off; docs/orchestration.md)
background_nudge = true           # hold a result while the worker's background job still runs, and tell it once
checkpoint_every_s = 300          # ask workers to save "where I am" every 5 min of busy time (0 = off; docs/workspaces.md)

[rules]                           # house rules Baton enforces before a worker's result counts (docs/workspaces.md)
# format = "bunx biome check --write ."        # formatter run in the worker's worktree first (changes kept)
checks = []                       # commands that must pass in the worker's worktree, e.g. ["bunx tsc --noEmit"]
commit_forbid = []                # regexes no commit message may match, e.g. ["^Co-Authored-By:"] (also Baton's merge commit)
commit_require = []               # regexes every commit the worker created must match
# max_diff_lines = 2000           # largest change (added + removed lines) one worker may hand in
forbid_paths = []                 # globs workers must not change, e.g. ["bun.lock"]; merges refuse them too

[watchdog]
stall_s = 300                     # flag a busy agent with no activity for 5 minutes (0 = off)
loop_repeats = 4                  # flag the same tool call 4× in a row (0 = off)

[resources]
idle_sleep_s = 120                # close an idle worker's session after 2 minutes (0 = off); worktree, claims and
                                  # name stay, the next message resumes it. Never the lead, never with pending
                                  # approvals, queued input or a merge in progress
warm_per_gib = 8                  # at most one warm idle worker per 8 GiB of RAM (0 = no cap); longest-idle sleep first
warm_min = 2                      # …but always allow this many
min_free_gib = 1.5                # refuse new workers while free RAM is below this (0 = off)
leftovers = "ask"                 # programs an agent leaves running once it stops: ask (one inbox item) · end · keep
max_checks = 1                    # acceptance, house-rule and merge checks that run at once (the rest queue)

[storage]                         # how long Baton keeps what it writes to disk (baton clean)
run_days = 30                     # past runs' history (0 = forever); runs with unmerged branches keep theirs
artifact_days = 14                # reports, screenshots, attachments, exports (0 = forever)
artifact_max_mb = 500             # size cap for those, per project; the oldest go first (0 = no cap)
stray_days = 7                    # worktree folders git no longer lists are deleted after this
sweep_every_min = 60              # how often the daemon sweeps (0 = only at start and shutdown)

[mcp]                             # your MCP servers for every agent (see MCP servers)
import = true                     # also use .mcp.json and ~/.claude.json
# [mcp.servers.<name>]            # command = "…" (stdio) or url = "…" (http / sse) · enabled · agents

[resources.leftover_rules]        # per program, without asking ("remember for …" in the inbox adds these)
# blender = "keep"
# node = "end"

[screen]                          # workers' screen tools (browser_* / term_*), see screen.md
allow_hosts = []                  # hosts browser_open may load besides localhost / 127.0.0.1, e.g. ["staging.example.com", "*.internal.dev"]
# browser = "C:/path/to/chrome.exe"   # default: playwright's Chromium if installed, else Edge / Chrome / Chromium

[notify]
desktop = true                    # via the terminal (OSC 9/777); only when Baton isn't focused…
when_focused = false              # …unless this is on
bell = false
sound = "off"                     # off | system (your OS's sounds) | builtin (Baton's chimes); a different one per kind, plays even while focused
# sounds = { approval = "~/sounds/ding.wav" }   # your own files per kind (approval question done error merge)
events = ["approval", "question", "done", "error"]   # + "merge"
# webhook = "https://ntfy.sh/my-baton"     # reach you when no TUI is attached (phone push via ntfy)
# webhook_format = "ntfy"                 # json | ntfy | slack
# command = "say \"$BATON_TITLE\""         # any command; JSON on stdin

[remote]                          # the phone / web view (docs/remote.md)
autostart = false
lan = false                       # reachable from other devices on your network
port = 0                          # fixed port keeps bookmarks working
tls = "off"                       # off | self-signed (HTTPS with a certificate Baton creates)
tailscale = false                 # publish via `tailscale serve` (real certificate on your tailnet)
# public_url = "https://my-mac.tailnet.ts.net:4777"   # for one-tap approve buttons in notifications
# commands = ["agents", "approve", "deny", …]   # slash commands a phone may run (replaces the default list; docs/remote.md)
full_control = "local"            # who gets every command: local (this machine's browser) | all (every paired device) | none
share_ttl = "2h"                  # how long a read-only share link works (baton web --share, /share)
share_max_viewers = 5             # browsers that may watch through one share link at once

[dictation]                       # speak a message (docs/dictation.md)
enabled = true
# model = "parakeet"              # parakeet | whisper-small | whisper-base (unset = the one picked at setup)
language = "auto"                 # or "en", "pt-BR", …
max_seconds = 120                 # longest recording for your own command or endpoint
keep_warm_s = 600                 # how long the model stays in memory after the last use
# device = "Microphone (USB)"     # as /dictate devices lists it
# command = "my-transcriber {file}"            # your own speech-to-text instead of the local engine
# endpoint = "https://api.openai.com/v1"       # or an OpenAI-compatible API (recordings are sent there)
endpoint_model = "whisper-1"
# api_key = "env:OPENAI_API_KEY"

[a2a]                             # serve the team as an A2A agent (docs/a2a.md)
autostart = false
host = "127.0.0.1"
port = 0
token = true                      # require the bearer token printed by `baton a2a`
idle_ms = 2000                    # quiet time before a task counts as done
questions_as_input = true         # a lead's closing question becomes input-required
allow_private_push = false        # allow push webhooks to private/loopback addresses (local setups only)

[github]                          # /issue and /pr (docs/integrations.md)
api_url = "https://api.github.com"   # GitHub Enterprise: https://ghe.example.com/api/v3
# token = "env:GITHUB_TOKEN"      # default: $GITHUB_TOKEN, $GH_TOKEN or `gh auth token`
remote = "origin"
draft = true

[update]
# source = "~/code/baton"        # baton update --local builds from this checkout (when not run inside one)

[telemetry]
# otlp_endpoint = "http://localhost:4318"   # OpenTelemetry traces: invoke_agent / execute_tool spans (no content)
# headers = { "x-honeycomb-team" = "…" }

[routing]                         # spawn_agent(tier: …) → model; no tier/model → Baton routes by track record
claude = { small = "haiku", medium = "sonnet", large = "opus" }
# codex = { small = "…", large = "…" }
min_success = 0.8                 # route to a model only if ≥80% of its similar tasks here passed …
min_samples = 3                   # … over at least 3 outcomes (merges, reviews, acceptance checks)
# default_tier = "medium"         # without enough history (unset: the adapter's default model)
auto_escalate = false             # true: a routed worker failing acceptance twice is retried one tier up
# auto = false                    # turn automatic routing off

[bus]
heartbeat_s = 15                  # worker → lead heartbeats/progress in the bus log (0 = off)
contact = "open"                  # open | tree (only parent/children/siblings may message each other)
max_body = 8000

[ui]
theme = "baton"                   # see themes.md; "system" = your terminal's palette
style = "classic"                 # classic | modern | minimal | accent | tabs | neon | retro | zen (sets the next five)
frame = "line"                    # line | tab | bar | minimal | accent — how panes are framed
status_style = "plain"            # plain | blocks | powerline | minimal
background = "theme"              # theme | terminal (transparent: your terminal's own background)
brand_borders = false             # tint agent cards with their brand color
appearance = "auto"               # auto | dark | light — picks a theme's light/dark counterpart
layout = "grid"                   # grid | list | focus | swarm | wide
layout_preset = "default"         # startup layout preset: default | review | watch | focus | one of yours (alt+p cycles)
hints = "auto"                    # key-hint bar: auto (a hint retires after you've used its key 3 times) | always | never
remember = "global"               # where runtime tweaks (ctrl+t, ctrl+l, …) are saved: global | project (.baton/ui.json)
leader = ""                       # leader key for chords, e.g. "ctrl+x" → [keys] "costs.open" = "<leader> c"
start = "tui"                     # tui | web: plain `baton` opens the terminal app or the web view (--tui / --web override)
streamer = false                  # mask secrets, emails, IPs and paths on screen (/streamer)
verbose = false                   # verbose transcripts: thoughts, longer tool output (ctrl+o)
syntax = true                     # syntax highlighting in code blocks and diffs
vim = false                       # vim normal / insert modes in the message box (/vim)
editor = ""                       # editor for ctrl+g while typing; "" = $VISUAL, then $EDITOR, then code --wait / notepad (Windows) or nano / vi
history_size = 1000               # sent messages kept in the saved input history
history_scope = "project"         # project (one history per project) | global (one shared history)
paste_collapse_lines = 10         # a paste with more lines becomes a chip; 0 = never
mentions_expand = false           # append small text files you @mention (up to 16 KB each) to the message
tab_title = true                  # "⚑2 baton · project" in the terminal tab
notify = "needs-you"              # per-worker notifications: needs-you (asked a question / needs approval) | needs-you-or-finished | off
icons = "auto"                    # auto (logos if the terminal supports images) | unicode | nerd | ascii
logo_image = false                # true: the carrot beside the wordmark in an empty chat (needs a terminal that shows images)
border = "rounded"                # rounded | single | heavy | double | ascii | none
density = "comfy"                 # comfy | compact
render_style = "native"           # native (each agent looks like its own CLI) | unified
spinner = "star"                  # star dots circle moon arc pulse bounce line diamond, or { frames = ["◐", "◓", "◑", "◒"], interval = 120 }
spinner_color = ""                # a theme token (accent, primary, …) or "#rrggbb"; empty = the theme's spinner colour
verbs = ["Spelunking", "Wrangling", "Schlepping"]   # spinner words
animations = true
fps = 30
mouse = true
min_card_width = 44
min_card_height = 9
max_columns = 4
show_bus = true
show_thoughts = false
markdown = true                   # render agents' Markdown (bold, lists, tables, code); false = raw text
card_fields = ["adapter", "version", "model", "dir", "approval"]   # before output (+ role session context cost todo branch elapsed files mem)
card_header = ""                  # card title as a format string, e.g. "{name} · {model}"; empty = name and role
card_status = ""                  # an extra line at the bottom of each card, e.g. "{context} · {cost} · {elapsed}"
status_left = "{trust} {focus} {dot} {running}/{total} {noun} running · {calls} calls · {msgs} msgs  {attention}"
status_right = "{viewers}  {unmerged}  {model} · {ctx}  {cost}  {added} {removed}  {repo}@{branch}"
status_command = ""               # your own script: its first output line is {custom} (see below)
status_command_interval_ms = 2000
timestamp_format = "ss.mmm"       # ss.mmm | hh:mm:ss | relative

[agent_style.claude]              # per adapter (or per agent name)
icon = "✻"
color = "#d97757"
name_pattern = "claude-{n}"       # how new agents of this adapter are named

[keys]                            # see keybindings.md
"pane.zoom" = ["z", "enter"]

[daemon]
persist = true
background = false                # true: closing Baton leaves the team working (/detach does it once)
mcp_port = 0                      # 0 = random free port on 127.0.0.1
```

`logo_image` (**Carrot logo** in `/settings`) is off by default. When on, the empty lead chat shows Baton's carrot
beside the wordmark. It needs a terminal that can show images: Kitty graphics (Kitty, Ghostty) or Sixel (Windows
Terminal 1.22+, foot, WezTerm, iTerm2). In other terminals, inside tmux, or with `BATON_NO_IMAGES=1`, the screen is
the same as with the setting off. It is also not drawn with `icons = "ascii"`, or when the chat has less than about
40 columns or 8 free rows. The first message removes it.

### Layout presets

A layout preset is a named arrangement: the base layout of the cards, how much room the lead pane
gets, what fills the area beside it and an optional pane docked next to everything. Switch with
`/layout <name>`, <kbd>alt</kbd>+<kbd>p</kbd> (cycles), the palette ("Layout preset: …") or Settings ›
Layout › Layout preset (enter opens a picker with a drawing of each). `ui.layout_preset` is the one
you start in.

| Preset | Arrangement |
|---|---|
| `default` | today's: your `ui.layout`, nothing docked |
| `review` | the changes pane large, the inbox docked to its right, the lead small |
| `watch` | the team timeline docked on top, the agent cards below, the lead compact (two rows) |
| `focus` | only the lead pane, full height; cards hidden |

`/layout save <name>` captures the current arrangement (the active preset's panes plus your current
layout and bus setting) into this project: `.baton/config.toml` as `[ui.layouts.<name>]` (comments
kept), or `.baton/ui.json` when `ui.remember = "project"`. `/layout delete <name>` removes it; a saved
preset with a built-in's name overrides it until you delete yours. You can also write them by hand:

```toml
[ui.layouts.triage]
base = "list"            # grid | list | focus | swarm | wide (unset = keep ui.layout)
lead = "small"           # auto | small | compact (two rows) | full (nothing else)
body = "cards"           # cards | none | changes | inbox | timeline | radar | plan
bus = false              # show the bus pane among the cards (unset = keep ui.show_bus)
dock = "radar"           # none | changes | inbox | timeline | radar | plan (the team's PLAN)
dock_side = "left"       # top | right | bottom | left
dock_size = 30           # percent of the screen, 10-80
```

Docked panes are live, read-only views; their key (<kbd>ctrl</kbd>+<kbd>a</kbd>, <kbd>ctrl</kbd>+<kbd>d</kbd>,
<kbd>alt</kbd>+<kbd>l</kbd>, <kbd>alt</kbd>+<kbd>r</kbd>) still opens the full view. On a screen too small
for a dock it is left out rather than squeezed. A preset with a name that doesn't exist (or doesn't
validate) falls back to `default`.

### Status bar variables

`{dot} {running} {total} {noun} {calls} {msgs} {cost} {tokens} {added} {removed} {unmerged} {repo} {branch}
{mode} {approvals} {spark} {theme} {layout} {style} {trust} {autonomy} {attention} {focus} {viewers}`, plus:

| Variable | Shows |
|---|---|
| `{layout}` | the layout preset in use, or the base layout under `default` |
| `{model}` | the lead's model |
| `{ctx}` / `{ctx_bar}` | how full the lead's context window is: `ctx 62%` / `ctx ▰▰▰▱▱ 62%` (warning from 80 %, error from 95 %) |
| `{elapsed}` | how long the run has been going |
| `{burn}` | spend rate over the last 10 minutes, `$0.41/h` |
| `{budget}` | spend against the run budget and what is left, `$1.20/$5 · $3.80 left` (follows `/budget`) |
| `{vim}` | `NORMAL` / `INSERT` when vim mode is on |
| `{queue}` | messages waiting for a busy agent, `◌ 2 queued` |
| `{custom}` | the first line your `status_command` printed |
| `{mem}` | RAM Baton uses: the daemon plus every agent's process tree, `mem 2.3 GB` (amber / red as free memory runs low) |

Variables with no value are dropped, along with any separator left dangling. Context % is what the agent
reports; when it reports nothing, `{ctx}` shows nothing.

### Your own status line

`ui.status_command` runs a command every `status_command_interval_ms` (2 s). Baton writes the run to its
stdin as JSON and shows the first line it prints as `{custom}`. ANSI colours are kept; other escape codes
are dropped. A run that fails or takes longer than 500 ms is ignored and the last good line stays.

```json
{ "run": { "id": "…", "mode": "orchestrator", "autonomy": "normal", "cost": 0.42, "tokens": 18200, "branch": "main", "repo": "app" },
  "agents": [{ "name": "codex-1", "adapter": "codex", "model": "gpt-5", "status": "busy", "contextPct": 31, "cost": 0.12 }],
  "attention": 1 }
```

```toml
[ui]
status_command = "~/.config/baton/status.sh"
status_right = "{custom}  {cost}  {repo}@{branch}"
```

```sh
#!/bin/sh
# status.sh: the number of busy agents, in green
jq -r '"\u001b[32m" + ([.agents[] | select(.status == "busy")] | length | tostring) + " busy"'
```

### Card templates

`ui.card_header` and `ui.card_status` use the same `{name}` syntax with per-agent variables: `{name} {role}
{label} {adapter} {model} {status} {ctx} {context} {cost} {todo} {branch} {elapsed} {files} {progress}`.
`{todo}` is the agent's own todo list as `▸ Add test · 2/3`.

### Playbooks

The orchestrator's system prompt is a Markdown playbook. To change how it plans, delegates and verifies,
drop `orchestrator.md` (or any `<mode>.md`, selected with `/mode <name>`) into `.baton/playbooks/` or
`~/.config/baton/playbooks/`. Workers use `worker.md`.

## Hooks

Run your own commands on events. User config always applies; a project's `[[hooks]]` only run after `baton trust`.

```toml
[[hooks]]
event = "pre_tool"        # pre_tool | post_tool | agent_stop | session_start | user_prompt | merge
match = "Bash"            # optional: tool name glob, agent name or adapter ("Edit|Write" = either)
command = "./scripts/check-tool.sh"
timeout_s = 30            # default 30; the command's process tree is killed after it

hooks_import = true       # also read the hooks of .claude/settings.json (PreToolUse, PostToolUse, Stop, SessionStart, UserPromptSubmit)
```

The command runs in the agent's worktree with JSON on stdin (`event`, `run_id`, `agent`, `cwd`, `tool_name`,
`tool_input`, …). A `pre_tool` hook that exits 2 (or prints `{"decision":"block","reason":"…"}`) blocks the tool and
the reason goes to the agent. Careful: a broken script that exits 2 (python on a missing file, a bash syntax error) blocks every matching tool until you fix it; any other failure is shown once and never blocks. `post_tool` / `agent_stop` output shows
as a note. `pre_tool` only sees tools that ask Baton for approval; tools an agent's CLI auto-approves run unchecked
(`/hooks` says so). `/hooks` lists the active hooks with source and last result.
