<p align="center">
  <img src="docs/assets/logo.svg" width="96" height="96" alt="">
</p>

<h1 align="center">Baton</h1>

<p align="center">
  <b>Run your coding agents as one team, from one terminal.</b><br>
  Claude Code, Codex, OpenCode, Gemini and others plan, build and review together, each in its own
  copy of your project. Their work reaches your code only after your checks pass.
</p>

<p align="center">
  <a href="https://k6w.github.io/baton/assets/media/launch.mp4">
    <img src="docs/assets/launch.webp" alt="The launch film: Claude Code, Codex, Gemini and OpenCode grow into place, two rows of agents run past each other and stream into Baton; one task is split across four of them; Claude asks a question and gets an answer with one tap; Codex reviews its code line by line and approves it; the branches merge into main; the names of the agents roll by and stop at Baton" width="100%">
  </a>
</p>

<p align="center">
  <a href="https://k6w.github.io/baton/assets/media/launch.mp4"><b>Watch with sound</b></a> · 19 seconds · 1080p60 ·
  <a href="docs/assets/NOTICE.md">Credits</a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="docs/quickstart.md">Quickstart</a> ·
  <a href="docs/concepts.md">How it works</a> ·
  <a href="#github-action">GitHub Action</a> ·
  <a href="https://k6w.github.io/baton/">Website</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <a href="https://github.com/marketplace/actions/baton-ai-agents"><img src="https://img.shields.io/badge/GitHub_Marketplace-Baton_AI_Agents-purple?logo=github" alt="GitHub Marketplace"></a>
  <a href="https://www.npmjs.com/package/batonsh"><img src="https://img.shields.io/npm/v/batonsh?logo=npm&label=npm" alt="npm"></a>
  <a href="https://pypi.org/project/baton/"><img src="https://img.shields.io/pypi/v/baton?logo=pypi&label=pypi" alt="PyPI"></a>
  <a href="https://github.com/k6w/baton/releases/latest"><img src="https://img.shields.io/github/v/release/k6w/baton?logo=github&label=release" alt="GitHub Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/k6w/baton" alt="License"></a>
</p>

Baton is a terminal app and a local daemon. You describe a task; a lead agent splits it up and hands
the pieces to worker agents from any vendor. Every worker edits a private git worktree, its result is
checked by a command and reviewed by an agent from a different vendor, and only then is it merged
into your branch. You watch every command, edit and message live, and anything that needs you waits
in one inbox: in the terminal, the browser or on your phone.

Baton runs the agents you already have, with your own logins and keys. It is free, open source under the [MIT License](LICENSE),
has no server, and sends nothing anywhere except the calls your agents already make.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/k6w/baton/main/install.sh | sh    # macOS, Linux
```

```powershell
irm https://k6w.github.io/baton/install.ps1 | iex                             # Windows (PowerShell)
```

```sh
brew install k6w/tap/baton        # Homebrew (macOS, Linux)
npm install -g batonsh            # npm (Node 18 or newer, any OS)
```

The installers download one binary for your system, check its SHA-256 against the release and put it
on your PATH (`~/.local/bin`, or `%LOCALAPPDATA%\baton\bin`). `baton update` keeps it current. On
Windows you also need [Git for Windows](https://git-scm.com/download/win); WSL works with the Linux
installer. They also ask whether to install [voice dictation](docs/dictation.md) (681 MB, optional; `BATON_DICTATION=no` skips it).

<details>
<summary>From source</summary>

With [Bun](https://bun.sh) 1.3 or newer:

```sh
git clone https://github.com/k6w/baton && cd baton
bun install && bun run build      # → dist/baton
```
</details>

## Quickstart

```sh
baton doctor        # which agents are installed and signed in, and what to fix
baton demo          # a simulated team: learn the screen without spending tokens
cd my-project
baton               # first run: finds your agents and test command, writes .baton/config.toml
```

<p align="center">
  <img src="docs/assets/demo.gif" alt="A baton demo run: the task goes to a lead, four workers from different vendors start, one asks a multiple-choice question that is answered in the inbox, and their changes are reviewed and merged" width="100%">
</p>

<p align="center"><sub><code>baton demo</code>: the real app with simulated agents.</sub></p>

Then type what you want and press <kbd>Enter</kbd>:

> add rate limiting to the login endpoint, with tests

An agent that isn't signed in? `baton login claude` (or `codex`, `opencode`, …) runs that agent's own
sign-in. Press <kbd>?</kbd> for every key, or type `/guide` for short lessons. The full walkthrough is
in the [quickstart](docs/quickstart.md).

Baton works on the nearest folder with a `.git`, `.baton/config.toml` or `.baton/state.db`, so running it in a
subfolder or a repository nested under another one picks the right project. Your home folder is never picked by walking up.

## New in 0.6.0

- **`/new`**, and `/model orchestrator` before the first prompt: a fresh chat without restarting Baton. [Terminal app](docs/tui.md#new-chat)
- **Reasoning effort** per agent, profile, role and reviewer (`/effort`). [Configuration](docs/configuration.md#reasoning-effort)
- **`/btw`** asks a side question without interrupting an agent. [Terminal app](docs/tui.md#side-questions)
- **Plan mode**, **`/permissions`**, **`/rewind`**, **`/ps`** and **`/compact` / `/clear` / `/fork`** for one agent at a time. [Plan mode](docs/orchestration.md#plan-mode) · [Rewind](docs/workspaces.md#rewind)
- **Your MCP servers** reach every agent. [MCP servers](docs/configuration.md#mcp-servers)
- **`baton acp`**: drive the team from Zed's agent panel. [ACP server](docs/acp-server.md)
- **Disk clean-up** with `baton clean` and `[storage]`, and **streamer mode** for shared screens. [Workspaces](docs/workspaces.md#undo-and-clean-up) · [Terminal app](docs/tui.md#output-styles-and-streamer-mode)

Full list: [changelog](CHANGELOG.md).

## How a run works

<p align="center">
  <img src="docs/assets/media/run.png" alt="How a run works: you ask for something; the lead plans it and splits it between Claude Code, Codex and Gemini, each in its own copy of the project; their work passes the task's check, a review by another AI and your own checks, then is merged into your branch" width="100%">
</p>

1. **The lead plans.** One of your agents reads the request, writes a plan (<kbd>ctrl</kbd>+<kbd>g</kbd>,
   editable) and starts workers with a role, a model size and a "done when" command. It delegates only
   through Baton, so every worker is visible, budgeted and isolated.
2. **Workers build in worktrees.** Each worker gets a private git worktree that starts at your HEAD and
   includes your uncommitted changes. Workers claim files, message each other and report back.
3. **Acceptance.** When a worker finishes, Baton runs its acceptance command (`bun test src/auth`). A
   failure goes back to the worker with the output, up to two more tries.
4. **Review.** An agent from a different vendor reviews the diff inside the author's worktree and
   approves or asks for changes.
5. **Merge.** After your checks (`workspace.verify`) pass, the work lands as one commit on your current
   branch, with only the agent's files. `/undo` takes it back.

The full tour: [how Baton works](docs/concepts.md) and [workspaces & reviews](docs/workspaces.md).

## Features

### Supervising

<p align="center">
  <img src="docs/assets/screenshot.png" alt="The Baton terminal app mid-run: the lead's conversation on top, four worker cards with todo checklists, a highlighted diff, code blocks and context gauges, and the message bus" width="100%">
</p>

<table>
<tr>
<td width="50%"><img src="docs/assets/media/tui-inbox.png" alt="The inbox over the running team: claude-1 asks which approach to take for the theme tokens, with numbered options and a description for each"><br><sub>A question from an agent, answered in the inbox (<kbd>ctrl</kbd>+<kbd>a</kbd>).</sub></td>
<td width="50%"><img src="docs/assets/media/tui-zoom.png" alt="A zoomed worker: its todo list, tool calls folded to one line, a syntax-highlighted code block, and the review and merge notes"><br><sub>Zoom into one agent: todos, folded tool calls, highlighted code.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/assets/media/tui-composer.png" alt="The composer's @file popup: fuzzy matches for login across the project's files"><br><sub>Fuzzy <code>@file</code> mentions in the composer.</sub></td>
<td width="50%"><img src="docs/assets/media/tui-timeline.png" alt="The team timeline: one lane per agent with tool calls, approvals, messages and merges over time"><br><sub>The team timeline (<kbd>alt</kbd>+<kbd>l</kbd>).</sub></td>
</tr>
</table>

- **Inbox** (<kbd>ctrl</kbd>+<kbd>a</kbd>): approvals, questions, plans to confirm, stuck agents and
  conflicts in one list. <kbd>ctrl</kbd>+<kbd>y</kbd> approves the oldest.
- **Questions:** when a decision is yours, an agent asks a multiple-choice question instead of guessing
  (Claude Code's `AskUserQuestion`, the Baton agent's `ask_user`). Answer it in the terminal, the browser
  or on your phone.
- **Approvals show the full command**, not a shortened title, so you know exactly what you allow.
- **Steering:** talk to the lead, or to any agent with `@name`. A message to a busy agent is marked
  queued, or steering when it goes into the current turn (<kbd>alt</kbd>+<kbd>enter</kbd> forces
  steering), and the lead stops waiting on workers to answer you. The same markers show in the terminal, the browser and on the phone.
- **One autonomy dial** for every agent, live (<kbd>shift</kbd>+<kbd>tab</kbd>): `normal` (each
  agent's defaults), `ask` (everything waits for you), `auto` (anything inside the project) and `yolo`
  (no prompts, no sandbox). Your deny rules hold in every mode.
- **Web and phone:** `baton web --lan` prints a QR code that pairs your phone (one-time code, a key per
  device, sign out any time). Follow the run, approve, answer, steer and send tasks from a browser or
  phone; a phone may only run the slash commands you allow.
- **Composer:** saved history with <kbd>ctrl</kbd>+<kbd>r</kbd> search, fuzzy `@file` mentions (their content goes
  along), your `$EDITOR`, paste chips and images, vim keys, `$ command` (or `!!command`) for a quick shell command.
- **Transcripts:** syntax-highlighted code and diffs, tool calls folded to one line, todo lists, a
  context gauge, and a verbose view (<kbd>ctrl</kbd>+<kbd>o</kbd>).
- **Changes** (<kbd>ctrl</kbd>+<kbd>d</kbd>): every agent's diff, to merge or review by hand, down to
  accepting or rejecting single hunks.
- **Costs** (<kbd>ctrl</kbd>+<kbd>e</kbd>): spend per agent, against your budget.
- **Side questions** (`/btw`): ask an agent's context something while it keeps working; the answer stays with you.

### Quality

- **Acceptance checks:** work counts as done only when its command passes.
- **Cross-vendor reviews:** a different model reads every diff before it merges.
- **Roles:** tester, reviewer, debugger, refactorer, docs, security, researcher, frontend and
  visual-qa, or your own in `.baton/roles/*.md`. Each sets instructions, an access level (read-only
  roles can't edit, even in `yolo`), a model size and a "done when" check. `/spawn tester` starts one.
- **Skills:** `.baton/skills/<name>/SKILL.md` (or `.claude/skills`), loaded on demand by any agent, not
  only Claude. Fourteen ship built in: `debugging`, `test-driven`, `code-review`, `lean-code`, `planning`,
  `shipping`, `prototyping`, `writing-skills`, `security-audit`, and for UI work `design-taste`, `motion`,
  `ui-testing`, `visual-qa` and `ui-evidence`. Roles start with the ones that fit, and the lead gets
  suggestions for the rest.
- **Done means done:** plan tasks carry `done_when` conditions, boundaries and evidence. UI workers
  must show screenshots that exist, and a summary that claims passing tests against a failed check is
  flagged.
- **Team notes** (opt-in): facts agents learn go into `.baton/notes.md`, and new workers start with them.
- **Hooks and custom commands:** run your own command on tool calls, and add `/name` commands from Markdown files.
  Project ones wait for `baton trust`.
- **Track record:** Baton learns which agent does what well in your project (`/scores`), and the lead
  uses it to pick.

### Running a team

- **Team views:** a timeline with one lane per agent (<kbd>alt</kbd>+<kbd>l</kbd>), the bus as
  conversations (<kbd>alt</kbd>+<kbd>c</kbd>) and a conflict radar of who touches which files
  (<kbd>alt</kbd>+<kbd>r</kbd>).
- **Review loops:** a reviewer checks the work and sends notes back until it approves.
- **Polls:** `/ask-all` asks every worker the same question and shows the answers side by side.
- **Templates, schedules and forecasts:** save a team with `/team save`, run commands on a schedule
  (`/schedule`, `/after`), and see ETAs, the spend rate and a projected total.
- **Reports:** `baton export <run> --format html` writes one shareable page with a timeline per agent.

More in [running a team](docs/orchestration.md).

<p align="center">
  <img src="docs/assets/media/tui-radar.png" alt="The conflict radar: the files each agent edited or claimed, with overlaps marked" width="100%">
</p>

Each feature has its own switch: `baton features notes on`, or `/settings` → Team features. More in
[roles, skills & notes](docs/roles.md).

### Safety

- **Worktrees:** workers never touch your files. A merge commits only the agent's files, and is left
  uncommitted if you have your own edits in them.
- **Budgets:** `budget.run_usd` and `budget.per_agent_usd` stop work at a limit; `max_agents` and
  `max_depth` cap how many agents spawn.
- **Policy:** `[[policy.rules]]` allow, deny or ask per command, agent or tool. Commands from a new
  repository need `baton trust` first. `/permissions` lists every rule and where it comes from.
- **Plan mode:** an agent reads and plans, and changes nothing until you approve its plan (`/spawn … --plan`).
- **Streamer mode** (`/streamer`) masks secrets, emails, IPs and paths on screen, for streams and recordings.
- **Redaction:** secrets are masked in notifications and exports. `baton export --no-redact` keeps them
  when you need the raw run.
- **Memory:** idle workers sleep after two minutes (session closed, worktree kept) and wake on the next
  message, and no new worker starts while free RAM is low (`[resources]`).
- **History:** every run is saved. `baton --continue` (or History, <kbd>ctrl</kbd>+<kbd>r</kbd>) resumes
  it, with search, names and pins. `baton replay` plays it back, `baton export` writes Markdown or HTML,
  and `baton clean` shows and frees what Baton keeps on disk (unmerged work is kept on its branch).

### Beyond the terminal

<table>
<tr>
<td width="66%"><img src="docs/assets/media/web-desktop.png" alt="The web view in a desktop browser: the inbox with claude-1's question card, options to pick, and an approval below it"></td>
<td width="34%"><img src="docs/assets/media/web-phone.png" alt="The web view on a phone: a working agent's conversation, with a message typed and the button that queues it"></td>
</tr>
</table>

- **Scripts and CI:** `baton run "update the changelog" --approve all --json`.
- **GitHub:** `baton issue 42` starts from an issue; `baton pr` (or `/pr`) opens a draft pull request
  from what the run merged.
- **Editors:** `baton acp` adds the team to Zed (or any ACP editor) as an agent.
- **Other tools:** `baton mcp` lets Claude Desktop, Cursor or any MCP client hand tasks to your team;
  `baton a2a` serves it to other agents. Your own MCP servers reach every agent.

## GitHub Action

Comment `/baton <task>` on any issue or pull request and AI agents fix it, open a PR, and reply.
It is on the [GitHub Marketplace](https://github.com/marketplace/actions/baton-ai-agents).

**1. Add the workflow** (`.github/workflows/baton.yml`):

```yaml
name: Baton
on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]

jobs:
  baton:
    if: contains(github.event.comment.body, '/baton')
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
      issues: write
    steps:
      - uses: k6w/baton@v0
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

**2. Add your API keys** as repository secrets (Settings → Secrets → Actions):

- `ANTHROPIC_API_KEY` – for Claude
- `OPENAI_API_KEY` – for Codex / GPT
- `GEMINI_API_KEY` – for Gemini

Add whichever agents you want to use. Baton picks the first available.

**3. Comment on an issue:** `/baton fix the login bug` – agents start, work, and reply with a PR.

See [action.yml](action.yml) for all inputs (timeout, budget, autonomy, agent selection).

## Supported agents

| Agent | How Baton drives it |
|---|---|
| **Claude Code** | Agent SDK, with your Claude Code login or API key |
| **Codex** | `codex app-server`, with your ChatGPT login or API key |
| **OpenCode** | `opencode serve` |
| **Gemini, Cursor, Copilot, Goose, Kiro, Qwen, Cline, Kimi, Droid, Grok and others** | [Agent Client Protocol](https://agentclientprotocol.com) |
| **Pi** | its RPC mode |
| **Aider, Crush and any other CLI** | a terminal session (PTY) |
| **Remote agents** | [A2A](https://a2a-protocol.org) |
| **Baton's own agent** | built in, for any model provider, local models included |

Baton uses each agent's real interface rather than scraping its screen, so tool calls, diffs, costs,
approvals and usage-limit errors come through from all of them. You need only one: the lead can run
several copies of the same agent, and a second vendor adds cross-reviews. Adding your own agent takes a
few lines of config: [agents & providers](docs/agents.md).

## Configuration

Settings live in `.baton/config.toml` in your project, with your defaults in
`~/.config/baton/config.toml`.
<kbd>ctrl</kbd>+<kbd>s</kbd> edits them in the app, with explanations. From the shell:

```sh
baton config explain policy.autonomy    # the value and where it comes from
baton config defaults                   # every setting with its default
```

Models per task size, budgets, approval rules, worktree setup, notifications, themes and key bindings
are all covered in [configuration](docs/configuration.md). The look is yours too: 11 styles (`/style`),
about 50 themes (<kbd>ctrl</kbd>+<kbd>t</kbd>) and five layouts (<kbd>ctrl</kbd>+<kbd>l</kbd>).

## Documentation

| Start here | Guides | Reference |
|---|---|---|
| [Quickstart](docs/quickstart.md) | [The terminal app](docs/tui.md) · [Running a team](docs/orchestration.md) | [Configuration](docs/configuration.md) |
| [How Baton works](docs/concepts.md) | [Roles, skills & notes](docs/roles.md) · [Workspaces & reviews](docs/workspaces.md) | [Command line](docs/cli.md) |
| [Troubleshooting & FAQ](docs/troubleshooting.md) | [Agents & providers](docs/agents.md) | [Keybindings](docs/keybindings.md) |
| | [Phone & web](docs/remote.md) · [Teams & GitHub](docs/integrations.md) | [Themes & styles](docs/themes.md) |
| | [The Baton agent](docs/native-agent.md) · [A2A](docs/a2a.md) | [SDK & protocol](docs/sdk.md) · [Changelog](CHANGELOG.md) |

Everything is also on the website: [k6w.github.io/baton](https://k6w.github.io/baton/).

## Contributing

```sh
bun install
bun test
bunx tsc -p tsconfig.json --noEmit && bunx biome check .
bun packages/cli/src/main.ts demo           # run from source
```

Baton is a Bun + TypeScript monorepo:

| Package | What it holds |
|---|---|
| `protocol` | events, the adapter contract, the control protocol |
| `kernel` | config, the event store, state, built-in skills |
| `daemon` | the runtime, bus, policy, worktrees, web view |
| `adapters/*` | one package per agent family |
| `tui` | the terminal UI (OpenTUI + Solid) |
| `cli` | the `baton` command |
| `sdk` | the TypeScript client (the Python one is in `sdk-python/`) |

Releases: `bun scripts/version.ts 0.2.0`, commit, then `git tag v0.2.0 && git push --follow-tags`. CI
builds, signs and publishes everything.

## License

Baton is open source under the [MIT License](LICENSE).
