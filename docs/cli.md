# Command line

Every `baton` command, with its options. `baton --help` prints the short version, and a mistyped
command suggests the right one.

## Starting

| Command | What it does |
|---|---|
| `baton` | Open Baton in this project. The first time, it sets the folder up (finds your agents and test command, writes `.baton/config.toml`). If Baton is already running here, this re-attaches to it. |
| `baton "<task>"` | Open Baton and hand the task straight to the orchestrator. |
| `baton demo [task]` | Simulated agents, no tokens: learn the screen safely. `--workers 8` sets the team size, `--speed 2` slows it down, and `--no-task` waits for you to type one. |
| `baton init` | Run the project setup again. `-y` accepts the defaults. |

Options for `baton` and `baton demo`:

| Option | Meaning |
|---|---|
| `--orchestrator <agent>` | Which agent leads, for this session (`claude`, `codex`, `opencode`, …). |
| `--autonomy <normal\|auto\|yolo\|ask>` | Start with this autonomy level for every agent. `--yolo` is short for `--autonomy yolo`. |
| `--theme <name>` · `--layout <grid\|list\|focus\|swarm\|wide>` | Looks for this session (saved settings are untouched). |
| `-c`, `--continue` | Bring back the agents that were running when the last run ended. |
| `--new` | Start a fresh conversation. Without it, plain `baton` (no task) continues the last run if its lead was still up when you left: the lead comes back with its own session, so typing "continue" continues. |
| `--resume [run]` | The same for a given run (an id, or its end, from `baton history`); alone, it opens the list to pick from. |
| `--web` · `--tui` | Open the web view as the interface (no terminal app), or the terminal app even when `ui.start = "web"` is set. See `baton web`. |
| `-y`, `--yes` | Accept setup defaults without asking. |

## Running without the screen

```sh
baton run "update the changelog for the last release" --approve all --json
```

| Option | Meaning |
|---|---|
| `--approve ask` (default) | Ask on the terminal when an agent needs permission. |
| `--approve all` / `--approve none` | Allow / deny everything your policy doesn't settle itself. Use one of these in CI. |
| `--json` | Print every event as one JSON line (for scripts). |
| `--timeout <seconds>` | Give up after this long (default 3600). |
| `--autonomy`, `--yolo`, `--orchestrator` | As above. |
| `--detach` | Hand the task to the lead and return at once; the team keeps working in the background (follow it with `baton ps` or `baton`). |
| `--root <dir>` | The project to run in (default: the one around the current directory). |

The exit code is `0` when the run finished cleanly and `1` when it failed or timed out.

## Your agents

| Command | What it does |
|---|---|
| `baton doctor` | Check everything: your terminal, every agent (installed? signed in?), your config, the daemon. Start here when something's off. |
| `baton agents` | List the agent tools Baton found, with versions and sign-in status. |
| `baton selftest [agent…]` | Check which agent integrations still work, for example after a CLI update. It's free by default: each session starts and no prompt is sent. `--real` adds a small real task (it prints an estimate and the cap first, `--cap <usd>` sets the cap), and `--json` prints the report. Failures say `broke since <version>` ([checking your agents](agents.md#checking-your-agents)). |
| `baton login [agent]` | Run an agent's own sign-in (`baton login claude`, `baton login codex`, …). Without a name, it shows who needs one. Baton never sees your credentials. |

## Roles, skills and notes

| Command | What it does |
|---|---|
| `baton roles` | Every role workers can have (built-in and yours), with access, size and agent. |
| `baton role new <name>` | Scaffold `.baton/roles/<name>.md` to edit. |
| `baton skills` | Every skill workers can load, and where it comes from. |
| `baton skill new <name>` | Scaffold `.baton/skills/<name>/SKILL.md`. |
| `baton skills add <git url \| owner/repo>[#ref]` | Install skills from git: shows names, files and scripts, asks, then pins the commit in `skills.lock`. `--path <dir>`, `--name <name>`, `--project` (default) or `--global`, `--yes`. |
| `baton skills update [name]` · `baton skills remove <name>` | Fetch the pinned ref again (or `--ref <new>`), show what changed and ask; or uninstall. |
| `baton team export <name> [-o file]` | A saved team as one JSON file: the [teams] entry, its roles, skills and agent profiles, secrets redacted. |
| `baton team import <file>` | Show what a team file adds, ask (`--yes` to skip), then write it; skills are installed and locked like `baton skills add`. |
| `baton notes` · `baton notes add "<fact>"` | The team's notes about this project, or add one. |
| `baton features` · `baton features <name> on\|off` | Which team features are on (roles, skills, acceptance, notes), or switch one. |

In the app: `/features [name on|off]`, `/roles`, `/skills [add <source> · confirm · cancel · remove <name>]`, `/notes [add <text>]`, `/spawn <role> [agent] [count] [label]`,
`/team <name> [task]`. See [roles, skills and notes](roles.md).

## Runs and history

| Command | What it does |
|---|---|
| `baton history` | List past runs in this project, each with its title (or the name you gave it); ◐ marks runs left with their lead up. In the app, History (<kbd>ctrl</kbd>+<kbd>r</kbd> from the grid, or `/resume`) resumes one; `/` there searches by task, run name, agent or date, `n` names a run and `P` pins it to the top. |
| `baton resume [run]` | Resume a run: the agents that were still running when it ended come back with their conversations. The last run by default. |
| `baton compact` | Shrink this project's event log (`.baton/state.db`). Logs from before 0.3.7 are compacted once automatically. Stop the daemon first (`baton stop`). |
| `baton replay [run]` | Play a run back like a video: <kbd>space</kbd> pause, <kbd>,</kbd> <kbd>.</kbd> jump between moments, <kbd>-</kbd> <kbd>+</kbd> speed. |
| `baton export <run> [--format md\|html\|jsonl] [--no-redact]` | Write a run out as Markdown (default), a standalone HTML page, or raw events. Secrets (API keys, tokens, private keys, passwords in URLs or `key=value`) are replaced with `[REDACTED]` unless `--no-redact`. |
| `baton watch` | A plain, line-by-line view with typed input: screen-reader friendly, and good over slow connections. |

## From anywhere

| Command | What it does |
|---|---|
| `baton web` | Baton in your browser, with no terminal app: it opens the page and stops the team on ctrl+c. `--no-open` skips the browser, `--lan` lets your phone on the same Wi-Fi connect (it prints a QR code), `--https` adds encryption with a certificate Baton makes for you, `--tailscale` publishes it on your tailnet, `--rotate` makes a new legacy access link. If a terminal app is already open on the team, it prints the link instead and leaves the team running. `baton --web` is the same. |
| `baton web --app` | Open Baton in your browser and return: no terminal stays open. It opens the project you used last; `--root <dir>` picks another. Closing the page stops the team once it has finished its work ([details](remote.md#without-a-terminal)). |
| `baton web --install-shortcut [--desktop]` · `--remove-shortcut` | Add Baton to the Start menu (`--desktop`: to the desktop too), to `~/Applications` on macOS or to your app menu on Linux; it runs `baton web --app` with no terminal window. |
| `baton dictation [install\|remove\|skip]` | Voice dictation: whether it is set up, download it (`--model <name>`, `--yes`), delete it, or stop offering it ([dictation](dictation.md#installing-it-or-not)). |
| `baton web --share` | A read-only link to watch the run: `--expires 2h`, `--name "Sam"`, `--max-viewers 5`, and `--lan`, `--https` or `--tailscale` to reach it from another device. |
| `baton web --devices` · `--revoke <id\|legacy\|all>` · `--stop` | Lists paired devices, signs one out (or everyone), or turns the running web view off ([pairing](remote.md#pairing-and-devices)). |
| `baton mcp` | Run Baton as an MCP server, so Claude Desktop, Cursor or any MCP client can hand tasks to your team ([remote](remote.md)). It only sets Baton up automatically inside a git repository; elsewhere pass `--root <project>`, or `--init` to set the folder up anyway. |
| `baton mcp add <name> [--project] [--env K=V] [--header 'K: V'] <command…\|url>` · `list` · `remove <name>` · `enable` / `disable <name>` · `auth <name>` | Your own MCP servers, handed to every agent ([configuration](configuration.md#mcp-servers)). `list` shows status without tokens; add `--no-probe` to skip starting them. |
| `baton acp` | Baton as an [ACP](https://agentclientprotocol.com) agent on stdio: add it to Zed (or another ACP editor) and drive the team from its agent panel ([ACP server](acp-server.md)). `--root <dir>`, `--init`. |
| `baton a2a` | Serve your team as an A2A agent. `--port`, `--host`, `--public-url`, `--rotate`, `--stop` ([A2A](a2a.md)). |
| `baton issue <number\|url>` | Start with a GitHub issue as the task. |
| `baton pr [-y] [--title …]` | Open a draft pull request from what this run merged. Without `-y`, it shows the plan first ([integrations](integrations.md)). |
| `baton github init [--secret anthropic\|openai\|both] [--follow-reviews] [--force]` | Write `.github/workflows/baton.yml` so `/baton <task>` comments on issues and PRs start a run in GitHub Actions ([github](github.md)). |

## Housekeeping

| Command | What it does |
|---|---|
| `baton ps [--json] [--root dir]` | Is Baton running in this project? Which agents? `--json` adds what needs a decision (approvals, questions, plans), for editor integrations like the Zed extension. |
| `baton stop` | Stop Baton and every agent in this project. |
| `baton move [dir] [--merge\|--stop]` | Move the running session to another folder (it started in the wrong one — see [troubleshooting](troubleshooting.md#daemon)). Workers are merged (`--merge`) or stopped (`--stop`) first; without either it asks. The lead, its queued messages and the plan go along. Without `dir` it moves to the repo Baton suggests. |
| `baton clean [--dry-run] [--all] [--yes]` | Show what Baton keeps on disk for this project, per kind (worktrees, history, artifacts), ask, and remove what can go. `--all` covers every project and the state folder's leftovers; `--dry-run` only shows; `--yes` skips the question. Unmerged work is committed to its branch first (`baton wip: …`). `baton gc` is the same command. The daemon sweeps on its own too ([storage](configuration.md#storage-and-clean-up)). |
| `baton trust [--revoke]` | Allow (or take back) commands and safety changes that come from this project's `.baton/config.toml`. A cloned repo can't run anything until you do. |
| `baton config path` | Where the config files are. |
| `baton config get [key]` | The effective value of a setting (all of them without a key). |
| `baton config explain <key>` | Which file a value comes from, and what it means. |
| `baton config schema` · `defaults` | The JSON schema, or every default value. |
| `baton theme list` · `set <name>` | List themes, or pick one. |
| `baton update [--check] [version]` | Update to the latest release (checksum-verified), then restart this project's daemon on it with the run kept ([updating](#updating)). Installed through npm or Homebrew? It tells you the right command instead. |
| `baton update --local [--source <dir>]` | Build Baton from a source checkout (`bun install` + `bun scripts/build.ts`) and install that binary, the same safe way. |
| `baton update --rollback` | Put the previous binary back (`baton.old`); running it again goes forward. |
| `baton protocol` | Protocol versions and handshake details (for SDK authors). |
| `baton --version` · `--help` | |

## Updating

`baton update` (a release) and `baton update --local` (your own build) install the same way:

1. The new binary is copied next to the installed one and checked: `--version` must answer (the
   expected version, for a release) and `baton config schema` must work. Nothing moves before that.
2. The installed binary becomes `baton.old` (the previous `.old` is set aside until step 4 worked),
   and the new one is moved in. Windows can't overwrite a running `.exe` but can rename it, so the
   running one is always moved, never written over.
3. The installed binary is checked again. If any step fails, the previous binary is put back: the
   install is never left without a working `baton`.
4. The project's daemon restarts on the new version and keeps the run: agents that are mid-turn get
   up to `--timeout` seconds (default 120) to finish it (`--now` interrupts them right away), then
   the daemon stops, and the new one resumes the run: the same agents, with their sessions and
   worktrees. Open TUIs reconnect by themselves and say "Baton updated to …" once.

| Flag | |
|---|---|
| `--source <dir>` | The checkout to build (`--local`). Default: the Baton repo you're in, else `update.source` from the config. |
| `--all` | Restart every project's running daemon, not just this one. |
| `--now` | Interrupt busy agents instead of waiting for their turn to end (they resume with their sessions). |
| `--timeout <s>` | How long busy agents get to finish their turn (default 120). |
| `--no-restart` | Only install; daemons keep running the old version until `baton` offers to switch. |
| `--install-dir <dir>` | Where the binary is installed (default: `BATON_INSTALL_DIR`, else the running binary's folder). |

## Commands in the app

Type `/` in the message box for the full list, with completion. A few that have no key:

| Command | What it does |
|---|---|
| `/ask-all [--agents a,b] [--fresh n] <question>` | Ask every live worker the same read-only question; the answers come back side by side ([running a team](orchestration.md#poll-the-team)). |
| `/schedule "<when>" <command>` · `list` · `cancel <id>` | Run a command later or on repeat: `"every weekday 9:00"`, `every 30m`, `"in 20m"` or a cron line ([schedules](orchestration.md#scheduled-and-chained-runs)). |
| `/after <agent> <command>` | Run a command once that agent next reports. |
| `/selftest [agent…] [--real]` | Run `baton selftest` in the background. The table arrives as a note, and a broken agent sends a desktop notification. `/schedule "every day 9:00" /selftest` checks every morning. |
| `/team save <name>` · `/team <name> [task]` | Save the running workers as a team, or start a saved one. |
| `/doctor` · `/init` | The `baton doctor` checks in a modal (Enter on a problem runs or copies its fix); project setup, shown as a diff to keep or discard. |
| `/vim` · `/verbose` · `/todos` | Vim modes in the message box; the verbose transcript (<kbd>ctrl</kbd>+<kbd>o</kbd>); every agent's todo list (<kbd>alt</kbd>+<kbd>t</kbd>). |
| `/theme export [name]` | Write the current theme, every colour spelled out, to `.baton/themes/` to edit. |
| `/web` | The phone and web link with its QR code, and your paired devices. |
| `/move [folder] [--merge\|--stop]` · `/move ignore` | Move this session to another folder, like `baton move`; the screen reconnects there by itself. `/move ignore` stops the wrong-project banner for this folder. |
| `/new [force]` | End this chat and start an empty one; the old run stays in `/history` ([the terminal app](tui.md#new-chat)). |
| `/effort <agent\|orchestrator> <level>` · `/model orchestrator <model>` | Reasoning effort and model for one agent (the lead can be set before its first prompt). |
| `/compact <agent> [instructions]` · `/clear <agent>` | Free an agent's context, or start it fresh with the same agent, worktree and task. |
| `/fork <agent> [task…]` · `/revive <agent>` | Branch a new agent from another's conversation and files, or bring an exited or sleeping one back. |
| `/btw [@agent] <question>` | A side question to the lead's (or an agent's) context, answered in a panel without the agent seeing it. |
| `/ps [agent]` (`/processes`) | What each agent has running: pid, command, memory, CPU, age and port. |
| `/permissions …` · `/plan <agent> on\|off\|approve\|changes <notes>` | Approval rules with where each comes from; plan mode for one agent ([permissions and plan mode](tui.md#permissions-and-plan-mode)). |
| `/rewind <agent> [turn\|undo] [force]` | List an agent's turns, or restore its files to before one ([workspaces](workspaces.md#rewind)). |
| `/mcp [add \| remove \| enable \| disable \| check]` · `/hooks` · `/commands` · `/memory` | Your MCP servers, the hooks that run, your custom commands, and the instruction files agents read. |
| `/style <name> [agent\|all]` · `/style off` · `/style list` | Output style: how the agents answer ([output styles](tui.md#output-styles-and-streamer-mode)). |
| `/streamer [on\|off]` | Mask secrets and personal details on screen, for a shared screen. |
| `/clean [dry]` · `/costs` | What Baton keeps on disk (the same as `baton clean`), and spend with each vendor's rate limits. |
| `/login [agent]` | Sign in to an agent with its own login; the app steps aside for it. |

In the message box, `!!command` runs a shell command in the project root and shows its output in the
orchestrator pane, and `#text` adds a team note. Every key is in [keybindings](keybindings.md).

## Environment variables

| Variable | Effect |
|---|---|
| `BATON_THEME`, `BATON_LAYOUT`, `BATON_ICONS` | Override `ui.theme`, `ui.layout`, `ui.icons`. |
| `BATON_USER` | Your name in shared runs (default: your git `user.name`). |
| `BATON_NO_WELCOME=1` | Skip the first-run welcome. |
| `BATON_NO_IMAGES=1` | Never draw agent logos as images (glyphs instead). |
| `BATON_CONFIG_DIR` | Use a different global config folder (default `~/.config/baton`). |
| `BATON_INSTALL_DIR` | Where the installers and `baton update` put the binary. |
| `BATON_DICTATION=yes\|no` | The installers install voice dictation, or leave it out, without asking. |
| `BATON_REPO`, `BATON_DOWNLOAD_BASE` | Where `install.sh` and `baton update` download from (forks, mirrors). |
| `BATON_NO_UPDATE_CHECK=1` | Don't look for new releases (the daemon checks once a day and says so in the orchestrator's feed). `BATON_OFFLINE=1` turns it off too. |

Every other setting has an entry in [configuration](configuration.md).
