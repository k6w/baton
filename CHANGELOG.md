# Changelog

All notable changes to Baton. Versions follow [semver](https://semver.org); the control protocol
(`baton protocol`) and the event log format (BEP) carry their own version numbers.

## Unreleased

## Unreleased

- Fixed: dictation in the terminal app on a Mac could say that no microphone could be opened. Baton now records by itself there, with nothing to install, and `/dictate devices` lists the microphones.
- `ctrl+f` starts and stops dictation too. It works with every keyboard language; what option+v types on a Mac depends on it.

## 0.7.2 — 2026-12-24

- Dictation writes while you speak: the words appear in the message box as you say them, in the terminal and the web app, instead of all at once when you stop. The clock, the two-minute limit and the × are gone. Enter while the microphone is on waits for the last words and sends; esc takes the words back. With your own speech command or endpoint the text still comes when you stop. The speech model now stays in memory for ten minutes after the last use instead of two (`dictation.keep_warm_s`), so the next message starts without loading it again.
- Fixed: on a Mac, option shortcuts such as option+v (dictation) did nothing in most terminals, which turn them into characters like `√`. Baton now recognises those characters, and shows `option` instead of `alt` on a Mac. A few shortcuts still need a terminal setting: see `docs/keybindings.md`.

## 0.7.1 — 2026-12-24

0.7.0 was tagged but its apps were never published, so this is the first release with all of this.

- Dictation in the terminal app and the web app: press `alt+v` or `f8` (or `/dictate`, or the web app's microphone button), speak, and the text appears in the message box for you to edit; it is never sent by itself. It runs on your computer, in 25 European languages or about 100 with Whisper, and works offline after a one-time download that Baton asks about first. Your own command or an OpenAI-compatible API can be used instead (`[dictation]`): see `docs/dictation.md`.
- Voice dictation is optional when you install Baton: `install.sh` and `install.ps1` ask once (Enter installs it), and `--dictation` / `--no-dictation`, `-Dictation` / `-NoDictation` or `BATON_DICTATION=yes|no` answer without a question. After a no, the key, `/dictate` and the web app's microphone say it isn't installed and how to install it, and nothing offers the download by itself. `baton dictation install | remove | skip` does it from the command line. Alpine Linux, which has no speech engine, is no longer offered the download.
- After an update to this version, one line at the message box (terminal and web app) says once that voice dictation is there and how to set it up. Nothing is downloaded without your yes.
- Fixed: resuming a run started a second one. Resuming now goes on with the run itself, under its own id: its conversation and agents are on screen when Baton says it is resumed (terminal and web view), new messages append to it, its lead keeps its native session, and the history shows it once, at the top. Runs that older versions split this way show as one entry; nothing is deleted.
- Fixed: `baton --continue` could go back to the run before the last one, a lead that was resumed but not prompted lost its session for the next resume, and `--new` still opened the last conversation. Resuming another run while agents are working is refused with a message instead of mixing the two conversations.
- When you resume a past run, `budget.run_usd` counts from there, so a run that had used up its budget can go on; the total cost shown is the whole run's. When Baton continues a run by itself (after a restart, an update or a crash), the budget keeps counting.
- Optional, off by default: `ui.logo_image` (**Carrot logo** in `/settings`) draws the carrot beside the wordmark in an empty chat. It needs a terminal that can show images (Kitty or Sixel graphics).
- The web view is new: plain black with glass cards, every agent's own logo, a list of working agents on the left and more actions on the right. The message box appears only in chats and lets you queue a message, steer the current turn, or stop and send. The model picker lists every agent CLI on the computer with its models. It reconnects by itself.
- Slash commands work in the browser, including starting agents. By default only a browser paired on this computer gets all of them (`[remote] full_control`: `local`, `all` or `none`); shell commands stay in the terminal.
- The terminal app stays quick in long conversations: opening every folded block no longer freezes it, and long runs use less processor time and memory.
- After a merge, the worker, its reviewer and their worktrees are removed.
- Fixed: a long paste could be sent as its placeholder instead of the text, in the terminal and the web view.
- The website and the install scripts are at [baton.drwn.net](https://baton.drwn.net); the old address keeps working.
- New logo: a carrot, on the website, the web view, the browser tab and the VS Code extension. How to use it: `docs/brand.md`.
- A launch film, and new screenshots, demo recording and social card of the current version. The scripts that make them are in `scripts/media`.
- Baton without a terminal: `baton web --install-shortcut` adds it to the Start menu (`--desktop`: the desktop too), macOS Applications or the Linux app menu. The shortcut opens your last project in the browser with no console window, and closing the page stops the team once it has finished its work. `baton web --app` does the same from a terminal, `--remove-shortcut` takes the entry away.
- Web app: a live view of every working agent side by side, each answered and steered from its own pane; browser notifications when an agent needs you or the team is done (off until you turn them on), and a mark on the tab's icon; an installable app with its own window; merge and ask for a review from the diff you comment on; what each agent, model and day cost; search in what was said in past chats; `?` for every shortcut. See `docs/remote.md`.

## 0.6.2 — 2026-12-19

- Fixed: the lead could ignore a message typed while it waited for workers. A `wait_for_results` or `read_inbox` call the lead's client had cancelled (Esc, a tool timeout) stayed alive in the daemon and took the user's next message into a reply nobody read. A cancelled call now ends at once and leaves the message for the live turn.
- Waiting is one row: the repeated `Wait(results)` calls of a lead (or any agent) fold into a single live `Waiting for claude-2, claude-3 · 6m 12s` row, a wait that brought something reads `Results from claude-2`, and waits that returned nothing are not drawn. Verbose mode still shows every call. The lead no longer posts a status line after each empty wait.

## 0.6.1 — 2026-12-19

- Fixed: no worker could get a worktree ("could not create a worktree … paths are ignored by one of your .gitignore files") in a project whose `.gitignore` lists Baton's runtime files, such as `.baton/run/` or `.baton/state.db*`, or the whole `.baton/` folder. The same refusal could stop a stray worktree's files from being saved during clean-up.
- A slash command's answer no longer squeezes into a notification. Anything longer than one short line (`/mcp`, `/roles`, `/skills`, `/notes`, `/agents`, `/features`, `/clean`, `/login`, …) is a block in the lead's conversation: the command as typed, then its output with columns kept, there until it scrolls away. A command that fails shows its message the same way, in the error colour. With an agent zoomed or a panel open, a one-line notification says the answer is in the lead's conversation.
- Notifications are for one-line messages only. They are a single compact row at the top right and no longer cover the input box.

## 0.6.0 — 2026-12-19

**New chat, and the lead's model before the first prompt**
- `/new [force]` ends this chat and starts an empty one without restarting Baton. Agents are stopped, the old run stays in `/history` and `/resume` brings it back. It refuses while an agent has unmerged worktree changes (exited agents count; the message names their branch) until you say `/new force`; the worktrees stay recoverable. Input is held back for the moment it takes, except `!` interrupts and `/kill`.
- `/model orchestrator <model>` (or `lead`) now works before the first prompt: the lead starts with that model, it shows in the status bar and the empty pane, and it survives `/new`. `/model` completion offers `orchestrator` and the lead adapter's models.

**Reasoning effort**
- Set how hard an agent thinks, for the agents that support it: Claude Code (SDK and `claude-cli`) takes `low`, `medium`, `high`, `xhigh` or `max`, Codex `low` to `xhigh` (and `max` on models that list it) (levels are checked against the chosen model's own list where the agent reports it: Claude's model list, Codex's `model/list`); other agents have no effort setting and say "not supported by <agent>" instead of ignoring it.
- `/effort <agent|orchestrator> <level>` changes it on a running agent (Claude: for its very next request; Codex: from its next turn; `claude-cli`: from its next session, the message says which) and `/effort` alone lists every agent's level. Before the first prompt `/effort orchestrator <level>` is kept for the lead, like the lead's model, and survives `/new`.
- Settings: `orchestrator.effort`, `defaults.effort` (workers on the default worker agent), `workspace.reviewer_effort`, `effort` in an `[agents.*]` profile and in a role (also `effort:` in a role file), each a picker over the levels the chosen agent supports. The lead can pass `effort` to `spawn_agent` per task. An effort shows next to the model on the card and in the status bar when one is set.

**Project folder**
- Baton no longer lands in your home folder or the filesystem root by walking up: the nearest `.git` (folder or file), `.baton/config.toml` or `.baton/state.db` wins, home and `/` are skipped when walking up (starting in home still works), and with no marker the folder you are in is the project. A stray `~/.baton` or a dotfiles repo no longer captures every folder below it; Windows paths compare case-insensitively. The "wrong project" banner and `baton move` follow the same rules, and the empty chat shows the folder in use.

**Agents and reviewers**
- Agent pickers (`/spawn`, `/settings`, default worker and reviewer) list only the agents installed here, never the mock one. Fixed: Enter in the `/settings` search skipped agents (it took two steps).
- Reviewer: pick the reviewing agent and its model with `workspace.reviewer_model` (empty: the agent's default).
- No duplicate agents: names are reserved while an agent starts, a run is resumed once, and cards left by a dead daemon are cleared.
- Killing is fast: sessions close within a bounded time and the agent's process tree is ended.
- A worker is stopped once its work is merged (`workspace.kill_merged`, on by default); `/undo` still works.
- Fewer false alarms: scope warnings skip tests/benches of claimed files, new files beside a claim, lockfiles and files the brief names, and arrive once per turn; "Conflict ahead" is said once per pair.
- Acceptance checks, house-rule checks and merge verifies are queued (`resources.max_checks`, default 1) so several test suites don't starve each other. A check's whole process tree is ended on timeout, cancel and exit, and one that failed only because the machine was overloaded is reported as inconclusive.
- Agents that aren't installed are shown muted, not as errors; signed-out ones get a warning tone. Detection is cached on disk, and a slow or timed-out probe no longer makes an installed agent look missing.

**Side questions**
- `/btw [@agent] <question>`: ask the lead's (or a worker's) context a side question while it keeps working. It never sees the question, nothing reaches its inbox or session, and the answer streams into a panel only you see (alt+b reopens it; follow-ups continue the thread; x closes it). Claude agents answer from a discarded fork of their own session; other agents, and sleeping or stopped ones, answer from a summary Baton builds of their work.

**Your MCP servers, plan mode and permissions**
- Your own MCP servers reach every agent: add `[mcp.servers.<name>]` to the config (a command for stdio, or a url for http/sse, with `enabled` and an `agents` allow-list). Servers in `.mcp.json` and `~/.claude.json` are picked up automatically (`mcp.import`). A repository's servers wait for `baton trust`, which shows every command a server would run, and they can't use `cmd:`/`keychain:` references.
- `/mcp` lists your servers with status and tool count; `/mcp add|remove|enable|disable|check` and `baton mcp add|list|remove` manage them. Bare `baton mcp` is unchanged (Baton as an MCP server).
- stdio, http and SSE servers work with Claude (SDK and CLI), Codex (no SSE), opencode, native, ACP, amp and qwen. Agents that can't take a server say "MCP servers not supported by <agent>" instead of dropping it. Tokens never appear on an agent's command line or in `/mcp`, `baton mcp list` or `baton trust`; an unset token reference is left out with a warning. qwen no longer auto-trusts your MCP servers: their tool calls go through Baton's approvals.
- Plan mode per agent: `/spawn … --plan`, `spawn_agent mode: "plan"`, `defaults.mode`, `/plan <agent> on|off|approve|changes`. The agent only reads and plans until you approve its plan in the inbox; "PLAN" shows on its card and it survives a resume. Claude uses its own plan mode; other agents are held read-only by Baton's policy (a strict allowlist of read-only commands; Baton's spawn/merge/ship tools are blocked).
- `/permissions`: see every approval rule with where it comes from (session, user, project), add and delete them (overlay or commands). Config files are edited in place, comments kept. "Always allow" on an approval saves a rule (this session; `p` saves it to the project); for Claude the rule is its own suggestion, e.g. `Bash(npm test:*)`. The card shows the exact rule before it is saved, and a rule broader than the request asks once more.
- Permission rules from your own config and the project's now both apply (yours first), and deny rules from config files beat session "always allow" rules.

**Files, images and shell in the prompt**
- `@file` mentions are inlined by the daemon (path + content, 100 KB per file, 400 KB per message; binary, oversized and outside-project files are left out; directories list their entries), so the web view and SDK get them too. The `@` file index handles up to 100k files.
- Images in prompts: paste a screenshot with ctrl+v (macOS, Windows, Linux wl-paste/xclip), drag an image file in, or type `@path/to/shot.png`. It shows as `[image 1: shot.png 240 KB]`; backspace removes it. Claude, Codex and the native agent (on vision models) receive real images; other agents get the saved file's path. Images are checked (real PNG/JPEG/GIF/WebP, 5 MB each, at most 8, inside the project) and stored under `.baton/attachments/`; history and export show `[image: name]`, never the bytes.
- `$ <command>` (dollar + space) runs a shell command in the project and shows the output without going to an agent; ctrl+c cancels it (also for `!!`). The web view needs `"shell"` in `[remote] commands`.
- Vim mode (`ui.vim`): `gg`, `G`, `yy`, `yw`, `p`, `P`, `u`, and the mode is shown in the orchestrator's border.

**Context, forks and rewind**
- `/compact <agent> [instructions]` and `/clear <agent>`: free an agent's context, or start it fresh with the same agent, worktree and task (Claude, Codex, native; other agents say "not supported").
- Agent cards show `ctx 42%` when the agent reports its context window (warning above 80%); the window is no longer guessed from the model name. Codex agents now report theirs.
- `/costs` shows each vendor's rate limits when the agent reports them ("Codex: 62% of 5 h window, resets 18:27").
- `/fork <agent> [task…]` starts a new agent from another agent's conversation and current files; the original keeps working (Claude, Codex and native; others say so). `/revive <agent>` brings an exited or sleeping agent of this run back with its session and worktree, including work saved on its `baton wip:` branch.
- `/rewind <agent> [turn|undo] [force]`: Baton snapshots each agent's files before every turn (private git refs, skipped when nothing changed) and can restore them to before any turn; `undo` reverses it. The lead gets a confirm step and files it didn't create are left alone. Only files are rewound, not the conversation. Settings: `workspace.rewind` (on), `workspace.rewind_keep` (50). Disk clean-up removes the snapshots with their run.
- `/ps [agent]` (alias `/processes`, and `p` in an agent's zoom view) lists what each agent has running: pid, command, memory, cpu, age and port; `k` ends one after confirming.

**Hooks, custom commands and in-app tools**
- Hooks: `[[hooks]]` in config run a command on `pre_tool`, `post_tool`, `agent_stop`, `session_start`, `user_prompt` and `merge`, with a JSON payload on stdin. A `pre_tool` hook that exits 2 (or prints `{"decision":"block"}`) blocks the tool and sends its reason to the agent. Project hooks need `baton trust`; every hook has a timeout (default 30 s). `hooks_import = true` reads the hooks of `.claude/settings.json`. `/hooks` lists them with their last result.
- Custom slash commands: Markdown files in `.baton/commands/`, `~/.config/baton/commands/` and `.claude/commands/` (read-only) become `/name`, with `$ARGUMENTS`/`$1..$9`, `description` and `agent` frontmatter; built-ins win; project files need `baton trust`; `/commands` lists them.
- `/memory`: shows the instruction files agents read, `/memory add <text>` appends to AGENTS.md, `/memory edit` opens it in `$EDITOR`.
- `/doctor`, `/init` and `/login <agent>` run inside the app; the app steps aside for the interactive sign-in.
- Output styles: `/style <name> [agent|all]`, `/style off`, `/style list`; built-ins concise, explanatory, review-only; `[styles.<name>]` in config; `orchestrator.style` and `defaults.style` settings.

**Editors**
- `baton acp`: Baton as an Agent Client Protocol agent on stdio. Add it to Zed (or any ACP editor) and drive the whole team from the agent panel: streamed messages, tool calls with status, the task plan, approvals and questions, and cancel. Closing the editor stops what the session started. Images in a prompt are passed on. See docs/acp-server.md.

**Closing Baton, and the web view as the interface**
- Closing Baton (ctrl+c twice, `/quit`, closing the window) now stops the team and everything it started. `/detach` leaves it running once; `daemon.background = true` does so every time.
- `baton web` (also `baton --web`, or `ui.start = "web"`) runs Baton with the web view as its interface and no TUI, opens your browser (`--no-open` to skip) and stops everything on ctrl+c. `baton web --stop`, `--share`, `--devices` and `--revoke` still manage a running web view.

**Speed**
- Event pipeline: events are sent to clients in batches, the timeline updates incrementally and process sampling is cached.
- TUI render caches: markdown and styled text are cached and drawn in blocks.
- Fewer git processes while agents work: worktree changes are watched instead of polled, and conflict prediction is cached per pair.
- Faster start: the TUI loads while the daemon starts, and the branch and git user are read from files instead of running git.

**Streamer mode**
- `/streamer` (or `ui.streamer = true`) masks secrets, emails, IPs, phone numbers, your home path and your hostname on screen, and hides share links. It also covers the web view, what you type in input boxes, the clipboard and exports.

**Disk clean-up**
- Worktree folders are removed when their agent is done; work that isn't merged is first committed to the agent's branch (`baton wip: …`) and resuming the run checks it out again. Cloned dependency folders are cleaned up too.
- `baton clean` (`--dry-run`, `--all`, `--yes`) and `/clean` show what Baton keeps on disk per project and remove it (`baton gc` is the same command); the daemon also sweeps periodically. The new `[storage]` settings set how long history (`run_days`, 30), run artifacts (`artifact_days`, 14; `artifact_max_mb`, 500), stray worktree folders (`stray_days`, 7) are kept, and how often the sweep runs (`sweep_every_min`, 60).

**Fixes**
- Fixed: object and list defaults in the config were shared between loaded configs, so one project's settings could leak into another.
- Fixed: Enter in the `/settings` search skipped an option (it took two steps).
- Fixed (Windows): stopping a daemon could kill an unrelated program that had reused its process id; Baton now checks what the process is first.
- Fixed (Windows): your git name is read from `$HOME/.gitconfig` when `HOME` is set, as Git for Windows does.
- Fixed: a prompt sent from an editor (`baton acp`) could hang when the daemon was slow to answer; it now ends on the start timeout or a cancel.

**Behaviour changes**
- `/quit` and closing the window now stop the agents (it used to leave them running).
- Plain `baton web` now runs in the foreground, opens a browser and stops everything on ctrl+c; it used to start the web view in the daemon and return.
- Worktree folders are no longer kept after an agent ends (`workspace.cleanup = "merged"` or `"always"`); unmerged work lives on its branch. `"never"` keeps them.
- Daemons started by `baton move` and `baton update` are bound to the session that reconnects to them and stop when it ends.
- In a git project every agent turn starts with a file snapshot for `/rewind` (`workspace.rewind = false` turns it off).
- Permission rules from all config files now add up (they used to replace each other), and config deny rules beat session allows.
- `baton gc` is now the same command as `baton clean`.

## 0.5.3 — 2026-11-29

## 0.5.2 — 2026-11-29

## 0.5.1 — 2026-11-29

## 0.5.0 — 2026-11-29

**Programs agents leave running**
- When an agent stops (kill, finish and stop, sleep, run end, Baton exit), Baton ends its process tree as before, then
  looks for programs that detached from it (`start` / Start-Process, `nohup &`, `setsid`, a Blender it opened, a dev
  server). Found through a Windows Job Object per agent, the `BATON_AGENT_ID` marker on Linux, and processes working in
  the agent's own worktree. One inbox item ("codex-1 left 3 programs running", each with memory, age and port) offers
  End all / Keep all / Choose…, plus "remember for <program>"; nothing is ended while undecided. Kept ones show in `/mem`
  under "Left running by agents" (`k` ends one). `[resources] leftovers = "ask" | "end" | "keep"` and
  `[resources.leftover_rules]` decide without asking.
**The team's PLAN: one living doc every agent reads and updates**
- Each run has a shared markdown PLAN (goal, approach, decisions, open questions, who does what, a log), seeded
  from the lead's `plan_tasks` and kept in the run state dir. Agents use `plan_read`, `plan_edit(section, text,
  base_version)` (a stale version is refused with the current doc to merge and retry) and `plan_note`; every edit
  is attributed and timed, and new workers start with its summary. `alt+n` / `/planmd` shows it with who changed
  what (`e` edits it in $EDITOR), `dock = "plan"` docks it in a layout preset, the web view has a Plan tab (viewers
  read only), and `/plan export` writes it to PLAN.md.
**Command palette previews**
- The palette (`ctrl+p`) shows what the selected entry would do before you run it: what a merge would land (files,
  house rules, predicted conflicts, commit message), the hunk a reject reverts, who a fork starts and how, what
  stopping an agent leaves behind, whether a message steers or queues, what an autonomy level auto-approves, and a
  small drawing for themes and layouts. Previews only read, load lazily, cancel when you move on, and `tab` toggles
  the pane (hidden under 100 columns). New entries: Sleep, Fork the team from now / from replay, Reject hunk. New
  read-only control ops: `preview.merge`, `preview.agent`, `preview.autonomy`, `preview.fork`.
**Live conflict prevention**
- When two busy workers change the same lines, the one that should yield (never the lead; then `conflict_priority`,
  file claims, who started editing there later) is steered to stop and wait, and its card shows `waiting on <other>`.
  The lead gets both overlapping hunks and the options. Once the other's work is merged, Baton syncs the paused
  worktree and resumes it. `[workspace] conflict_prevention = "pause" | "warn" | "off"`, `conflict_min_lines`,
  `conflict_interrupt`. See "Conflict prevention" in docs/workspaces.md.

**Cost-aware routing and a run budget the lead plans against**
- Spawns without a model or tier go to the cheapest adapter + model that cleared `[routing] min_success`
  (0.8, over `min_samples` outcomes) on this kind of task here, otherwise `default_tier`. The response
  explains the pick ("routed to sonnet: 12/13 similar tasks passed, ~$0.08 each"). A routed worker that fails
  acceptance twice is retried one tier up (suggested, or done with `auto_escalate = true`), and the outcome
  feeds the scorecards. `spawn_agent` / `plan_tasks` show the budget spent, left and forecast. A worker
  projected past what's left needs your inbox OK to raise the budget, and `/budget <usd>` sets it for the run.
  The costs overlay shows spend per tier, and `{budget}` shows spent / budget and what's left.

**Answer from push notifications**
- Questions reach ntfy / Slack / webhooks too, with their options as one-tap answer buttons (up to three) and Open
  for the rest; approvals show the full command (redacted, clipped with "…+N lines") and its folder, and the confirm
  page shows agent, reason, command and folder before Allow. One-tap links expire after 15 minutes, work once, and
  say "Already answered" when the request was answered elsewhere. See "Answer from a notification" in docs/remote.md.
**Spec-first**
- `[orchestrator] spec_first = true` or `/spec <task>`: before any code the lead proposes `SPEC.md` and failing
  acceptance tests (`propose_spec`). Baton runs them once in a scratch worktree (red; tests that already pass or fail
  for the wrong reason are flagged) and shows spec, tests and red run in one inbox card (TUI and web): approve,
  request changes, or edit `SPEC.md` in `$EDITOR`. Approved tests are committed, become every worker's acceptance
  check and are protected by `forbid_paths`; `check_spec()` reports green. See "Spec-first" in the workspace docs.
**Resume continues the conversation; run titles**
- Reopening Baton in a project whose last run was left with its lead up continues that run (`baton --new` for a
  fresh one), and resuming a run now always brings the lead back with that run's own session: before, a lead
  that was already up (a second resume, or one you had typed to) kept its conversation while the old transcript
  was only shown above it, so "continue" landed in a new chat. A lead whose session can't be resumed says so in
  its pane and gets a brief of the earlier conversation. Every run gets a title from its first task (the lead can
  refine it with `set_title`), shown in the history list, the lead pane, the terminal tab, the web view,
  `baton history` and exports.
**Diff comments to the worker**
- Comment on lines of a worker's diff and send them all as one steering message: in the TUI diff view
  `c` on a line or a `shift+↑/↓` range, `C` sends (with an optional overall note), `r` resolves; in the web
  view, Review diff in Changes, tap a line, Comment, Send to the agent. The message quotes each file:line with
  its lines. Sent comments stay as threads (`sent → claude-3`) and show **addressed?** once the worker changes
  those lines.
**Merge train**
- Lead tools to ship work to GitHub one PR at a time: `ship(agent|branch)` opens a PR from a worker's work as one
  commit off `origin/<default>`, `ci_status(pr)` shows each check with the failing log lines (bun `(fail)`, test:ci
  FLAKY/FAILING, tsc, biome), `pr_update(pr)` merges the default branch in and hands conflicts to the PR's worker,
  `pr_merge(pr)` squash-merges only when green (or with your yes in the inbox). `train(prs)` / `/train 41 42` lands
  them in order, retrying a flaky or infrastructural failure once. See "Shipping with a merge train" in the docs.
**Worker checkpoints**
- Workers save "where I am" with the `checkpoint(note)` bus tool; Baton asks every `workspace.checkpoint_every_s`
  of busy time (default 300, 0 = off), when a turn ends with uncommitted work and when the context is nearly full,
  and writes automatic ones (todo list, last message, files) for agents without MCP. A worker that comes back in a
  fresh session (resume unsupported or failed) gets its checkpoint, worktree state and original task with its
  first prompt. Cards show `ckpt 4m`; the lead has `read_checkpoint(agent)`.

**Read-only share links**
- `baton web --share [--expires 2h] [--name "Sam"]` or `/share` makes a link someone can watch the run live
  through without acting on it: every action route refuses it, everything it receives is redacted, it expires
  (`[remote] share_ttl`, default 2h), caps concurrent viewers and is revocable from the devices list; viewers
  show up as `2 watching: Sam (read-only), iPhone` (docs/remote.md, "Sharing a read-only view").
**Learning from corrections**
- When you correct the team (telling an agent "no, don't …" / "always …" / "I told you …", interrupting
  and redirecting it, "remember …", editing a queued message, denying an approval with a reason, rejecting
  a hunk, requesting changes in a review or on the plan), the inbox and the lead pane offer **Turn this into
  a rule?** with text drawn from your words: <kbd>n</kbd> team note, <kbd>s</kbd> a project skill
  (`.baton/skills/house-style/SKILL.md` by default, given to every new worker), <kbd>r</kbd> a house rule
  (`commit_forbid` / `commit_require` / `forbid_paths`, written to `[rules]` with comments kept),
  <kbd>e</kbd> edit, <kbd>x</kbd> dismiss (nothing similar is offered again). The lead can reword an offer
  with `propose_rule`. `/learned` (and the web inbox) lists what was learned, with its source, and undoes it.
  Denying with a reason (<kbd>r</kbd> in the inbox, `/deny <why>`, the web view) tells the agent why.

**Agent self-test**
- `baton selftest [agent…]` shows which agent integrations still work after a CLI update: detect, a free
  session start, and with `--real` a small real task under a cost cap. It remembers the last good version
  and says `broke since <version>`. `/selftest` in the app posts the table as a note and notifies you when
  an agent is broken. Schedule it with `/schedule "every day 9:00" /selftest`.
**Layout presets**
- Named arrangements of the TUI: `review` (changes pane large, inbox docked beside it, lead small),
  `watch` (timeline docked on top, cards, lead compact), `focus` (only the lead) and `default`. Switch with
  `/layout <name>`, <kbd>alt</kbd>+<kbd>p</kbd>, the palette or Settings (picker with a preview);
  `ui.layout_preset` is the startup preset and `{layout}` shows it in the status bar. `/layout save <name>`
  stores the current arrangement in `.baton/config.toml` `[ui.layouts.<name>]` (or `.baton/ui.json` with
  `ui.remember = "project"`), `/layout delete <name>` removes it. `/layout focus` now picks the focus preset;
  the single-agent layout is `/layout base focus` (or ctrl+l).
**GitHub app mode**
- Comment `/baton <task>` on an issue or pull request and a GitHub Action runs Baton headless: an issue gets a
  `baton/issue-<n>` branch and a PR that closes it, a PR gets commits pushed to its branch, and a review comment
  gets a follow-up run answered in its thread (optionally, any change request on a `baton/*` PR). Only users with
  write/maintain/admin can trigger it, fork PRs are refused, runs are capped by time, cost and agents, and every
  reply (summary, checks run, cost, or a failure with the log tail) is redacted. `baton github init` writes the
  workflow; see docs/github.md.

**Skills from git**
- `baton skills add <git url | owner/repo>[#ref]` installs skills from a repository: it shows the names,
  files and scripts first and asks (`--yes` for CI), then pins url, ref, commit and a content hash in
  `.baton/skills.lock` (or `~/.config/baton/skills.lock` with `--global`). `baton skills` shows the source,
  the pinned commit and "modified locally"; `baton skills update [name]` shows what changed and asks again;
  `baton skills remove <name>`. In the app: `/skills` is a gallery by source, `/skills add` previews and
  `/skills confirm` installs. A cloned repo's installed skills load only after `baton trust`.
- `baton team export <name> [-o file]` writes a saved team as one portable JSON file (its roles, skills
  as pinned git sources or embedded text, and agent profiles, with env values, keys and tokens redacted);
  `baton team import <file>` shows what it adds, asks, and installs the skills the same locked, trusted way.
**Screen tools: look at and drive UIs without touching real windows**
- Every agent gets a sandboxed headless browser (`browser_open/click/type/press/eval/screenshot/close`, over CDP to
  playwright's Chromium, Edge or Chrome: localhost and its own worktree only, plus `[screen] allow_hosts`) and an
  off-screen terminal (`term_run/send/screen/screenshot/close`) to test TUIs; screenshots land in `.baton/screens/`.
  Shell commands that inject keystrokes into real windows (SendKeys, keybd_event, xdotool, AppleScript `keystroke`,
  nircmd, AutoHotkey, …) now always ask, even in yolo. See [docs/screen.md](docs/screen.md).
**Full results, never clipped away**
- Every worker result (and every bus message too long for `bus.max_body`) is stored whole under `.baton/full/<run>/`. A clipped result keeps its head and tail and says how much was cut: `… 12,340 chars omitted — read_result("claude-5") for the full text`. New bus tools: `read_result(agent, part?)` and `read_message(id, part?)` return the full text in ~20k-char parts ("part N of M"). In the TUI, `/result [agent]` (alt+o, or the palette) opens a result in full. In the web view, clipped cards get **Open full result**. New control method: `bus.full`.

**House rules**
- `[rules]` in `.baton/config.toml`: a formatter, checks, commit-message regexes (`commit_forbid`,
  `commit_require`), `forbid_paths` and `max_diff_lines` that Baton enforces before a worker's result counts.
  Failures go back to the worker with the exact output, then reach the lead as `house rules failed: …`.
  Merges refuse a worktree that breaks them unless you approve it in the inbox. `baton init` proposes rules
  from the project's tools; results show a `rules ✓` / `rules ✗` badge.

**`baton update --local`, and updates that keep the run**
- `baton update --local [--source <dir>]` builds Baton from a source checkout and installs it; every update (release or local) is checked before and after the swap and restores the previous binary on failure, keeps it for `baton update --rollback`, and restarts the daemon (`--all`: every project's) with the run resumed — busy agents finish their turn first (`--now` interrupts them) and open TUIs reconnect.

**Agents can ask you questions**
- When an agent needs a decision only you can make, it asks a multiple-choice question (1–4 questions,
  2–4 options each, and you can always type your own answer). Claude Code's `AskUserQuestion` and the
  Baton agent's `ask_user` both come to you instead of guessing.
- Answer in the TUI inbox (<kbd>ctrl</kbd>+<kbd>a</kbd>; number keys pick, Enter sends, ctrl+d declines),
  in the web view's inbox or inline in its conversation, or on your phone. A banner in the orchestrator
  pane says a question is waiting, and the agent shows as waiting for you.
- Questions are their own `question` notification kind, on by default.

**Built-in skills**
- Engineering skills ship inside the binary: `debugging`, `test-driven`, `code-review`, `lean-code`,
  `planning`, `shipping`, `prototyping`, `writing-skills` and `security-audit`. UI skills: `design-taste`,
  `motion`, `ui-testing`, `visual-qa` and `ui-evidence`. `baton skills` lists them.
- Roles start with the skills that fit them (the reviewer with `code-review`, the debugger with
  `debugging`, the frontend role with the UI skills, …), and the lead loads `planning` for multi-worker
  work.
- A skill can carry reference files: `load_skill(name)` lists them, `load_skill("name/file")` reads one.
- When the lead starts a worker without skills, `spawn_agent` and `pick_agent` suggest the skills that
  match the task, from each skill's description and its optional `keywords:` list.
- A skill folder with the same name replaces a built-in one; `skills.builtin = false` hides them all.
- A read-only `visual-qa` role screenshots a UI at 1440, 1024, 768 and 390 wide, reviews what it sees
  and answers with `submit_review`.

**Quality gates**
- Plan tasks can say what "done" means: `done_when` conditions, `boundaries` (what not to touch) and
  `evidence`. A worker spawned for a task starts with a "Done means" block, and the TUI and web plan
  show it.
- UI evidence: `frontend` and `visual-qa` workers, and tasks that ask for screenshots, must list
  screenshots that exist. A result without them is sent back once. Switch: `[features] ui_evidence`.
- Read-only workers can hand back long reports with `submit_report`. They are stored under
  `.baton/reports/<run>/`, linked from the result, and the lead reads them with `read_report`.
- The lead is warned when a summary says tests passed but Baton's own acceptance run failed.
- A worker that ends its turn while a background job (a test run, a build) is still going is told to
  wait for it. If its next result still isn't final, the lead gets it marked provisional.
  `workspace.background_nudge = false` turns this off.

**Running a team** ([guide](docs/orchestration.md))
- Review loops: `workspace.review_loop = { max_rounds = 3 }` (or `review: true` on one spawn) sends a
  worker's result to a reviewer, the notes back to the author, and repeats until it is approved or the
  rounds run out. The lead gets one result with the verdict history.
- Poll the team: `/ask-all <question>` (the lead's `poll_team` tool) asks every live worker the same
  question, read-only, and shows the answers side by side. `--agents` picks who, `--fresh n` starts new
  agents just for the poll.
- Team templates: `/team save <name>` saves the running workers and recipe to `[teams]`;
  `/team <name> [task]` starts them again. The list shows each team's track record.
- Forecasts: an ETA per agent, the spend rate and a projected total. With a budget set, the lead is
  warned before it runs out (at `budget.warn_at`, or earlier if the current rate would use it up within
  `budget.forecast_warn_min` minutes).
- While you were away: a summary of merges, failures, results, reviews and cost since you left, and
  what is waiting on you. The web view shows it after 5 minutes in the background.
- Scheduled and chained commands: `/schedule "every weekday 9:00" <command>` (plain words or a cron
  line), `/schedule list`, `/schedule cancel <id>`, and `/after <agent> <command>` once that agent
  reports. Schedules survive a restart.
- `baton export <run> --format html` writes a self-contained report: a timeline per agent, agent cards,
  costs, changes, results, reviews and the transcript.

**Terminal app: writing messages**
- Input history is saved per project (`ui.history_size`, `ui.history_scope`). ↑/↓ moves through it and
  <kbd>ctrl</kbd>+<kbd>r</kbd> searches it.
- Fuzzy completion for `/commands`, `@agents` and `@path` mentions of the project's files;
  `ui.mentions_expand` adds small mentioned files to the message.
- <kbd>esc</kbd> twice clears the message (<kbd>ctrl</kbd>+<kbd>z</kbd> brings it back);
  <kbd>ctrl</kbd>+<kbd>s</kbd> stashes the draft; <kbd>ctrl</kbd>+<kbd>g</kbd> opens it in `ui.editor`,
  `$VISUAL` or `$EDITOR`.
- Pastes longer than `ui.paste_collapse_lines` (10) collapse to a chip (`[Pasted text #1 · 214 lines]`) and expand when sent. Pasted images
  are saved under `.baton/attachments/` and the agent gets the path.
- Vim normal and insert modes (`ui.vim`, `/vim`).
- Input modes: `!!command` runs a shell command in the project root and shows its output in the
  orchestrator pane; `#text` adds a team note.
- <kbd>alt</kbd>+<kbd>enter</kbd> sends a message as steering, into a busy agent's current turn.

**Terminal app: reading the run**
- Syntax highlighting in code blocks and diffs (`ui.syntax`), with syntax colours in every theme.
- Diffs have a header per file, line-number backgrounds and word-level highlights of changed lines.
- Agents' todo lists show as checklists; a card's subtitle shows the current item, and
  <kbd>alt</kbd>+<kbd>t</kbd> shows every agent's list.
- In a zoomed agent, tool calls fold to one line (`[` / `]` select, Enter expands, `e` expands all).
  <kbd>ctrl</kbd>+<kbd>o</kbd> switches to the verbose view (thoughts, full tool output). Thinking shows
  as one row.
- The spinner line always shows time, tokens and cost, and says when an agent has been quiet for a
  while.
- A context gauge on cards and in the zoom view, from the numbers the agent reports (Claude Code and
  the Baton agent).
- The bus pane shows a request and its answer as one row with the reply time; heartbeats become an
  alive count.

**Terminal app: reviewing and history**
- Per-hunk review in the diff view: `a` accepts a hunk, `x` rejects it (reverted in the worker's
  worktree, and the worker is told).
- History: `/` searches runs by task, name, agent or date; `n` names a run; `P` pins it to the top.
- `s` on an approval card stops that agent's turn as well as denying.
- Per-worker notifications when a worker asks a question, needs approval or (optionally) finishes:
  `ui.notify = "needs-you"`, `"needs-you-or-finished"` or `"off"`.
- Sounds on Windows. `notify.sound = "builtin"` plays Baton's own chimes, one per kind; `t` in Settings
  plays a test.

**Terminal app: making it yours**
- Status line: `ui.status_command` runs your own script (the run as JSON on stdin) and shows its first
  line as `{custom}`. New variables `{model}` `{ctx}` `{ctx_bar}` `{elapsed}` `{burn}` `{budget}` `{vim}`
  `{queue}`; the default right side shows the lead's model and context use.
- Settings › Keys rebinds any command: Enter and the new key (clashes are flagged), `a` adds a key,
  backspace unbinds, `r` resets. Leader-key chords: with `ui.leader = "ctrl+x"`, `"<leader> m"` is
  ctrl+x then m.
- The theme picker filters as you type, has all / dark / light tabs and previews code and a diff.
  `/theme export [name]` writes the current theme to `.baton/themes/` to edit.
- Cards: `ui.card_header` and `ui.card_status` format strings, and `ui.card_fields` gains context, cost,
  todo, branch, elapsed and files. All three are in Settings › Layout.
- The hint bar follows what you're doing; `ui.hints = "auto"` (the default) retires a hint once you've
  used its key three times.
- Your own spinner: `ui.spinner = { frames = ["◐", "◓", "◑", "◒"], interval = 120 }`, and
  `ui.spinner_color`.
- `ui.remember = "project"` saves the looks you change on the fly to `.baton/ui.json`, for this project
  only. Settings marks each value `(project)` or `(you)`.
- `/doctor` runs the `baton doctor` checks in a modal; Enter on a problem copies or runs its fix.
  `/init` runs `baton init` and shows what it wrote as a diff to keep or discard. The empty lead pane
  shows a rotating tip; the welcome screen lists each agent's version and login state.
- Take the wheel: <kbd>T</kbd> on a worker card or `/takeover <agent>` parks the worker and opens its own
  CLI (Claude Code, Codex or OpenCode) on the same session in its worktree, inside Baton;
  <kbd>ctrl</kbd>+<kbd>]</kbd> or quitting the CLI hands it back. `ui.takeover = "attach"` gives the CLI the
  whole terminal instead.
- Team views: <kbd>alt</kbd>+<kbd>l</kbd> / `/timeline` (one lane per agent: turns, tool calls, approvals with
  their wait, messages, merges, ETA; Enter opens the replay at that moment), <kbd>alt</kbd>+<kbd>c</kbd> / `/talk`
  (bus traffic as conversations, unanswered requests pinned, <kbd>r</kbd> to reply) and
  <kbd>alt</kbd>+<kbd>r</kbd> / `/radar` (files the team edited or claimed, overlaps in red; <kbd>s</kbd> syncs,
  <kbd>m</kbd> messages the agents).
- <kbd>f</kbd> in a replay, or `/fork <event#>`, forks the team from that moment (Claude, Codex and the native
  agent fork their session; others start from a transcript summary).
- A while-you-were-away card when you come back after `ui.digest_after_s` (default 300 s); `/away` opens it.

**Web and phone**
- Pair a phone with a one-time QR code (valid 10 minutes). Each device gets its own key; list, rename
  and sign out devices from `/web`, the web view, or `baton web --devices` / `--revoke <id|legacy|all>`.
- A phone may only run the slash commands in `[remote] commands` (a safe default list). There,
  `/spawn` takes your roles and profiles only, and `/autonomy` only goes stricter, unless you allow more.
- The composer completes `/commands`, `@agents` and `@files`, keeps a history per device with your
  draft, and turns long pastes into chips. While an agent is busy, a toggle picks queue or steer.
- Code blocks are highlighted, tool calls fold to one line (with a verbose switch), and agents' todo
  lists and context are shown. Cards show elapsed time, cost, todo count and context; sleeping agents
  have their own status light.
- Steering in the web view and on the phone: messages show as queued or steering, like in the
  terminal, with a delivery marker once the agent has them. Pending messages can be edited or
  cancelled.
- The web view is redesigned: clearer depth and status, a five-tab phone layout with a Changes tab,
  larger touch targets, and full keyboard and screen-reader labels.
- The website is redesigned, with a docs sidebar, on-page contents and search.

**Agents**
- New presets: Grok (`grok`, over ACP), Pi (`pi`, its RPC mode) and `agy-acp`. None of them is tested
  here yet.
- Antigravity (`agy`) is also found in its installer folder, and its auto-updater is turned off.
- Claude Code: the model list comes from the CLI itself, with the effort levels each model takes, so
  new models show up without a Baton update.
- The Baton agent gains `multi_edit`, a todo list, `ask_user`, skills, `web_search`, retries with
  backoff, clear quota and API-key errors, and context usage ([details](docs/native-agent.md)).
- Claude workers report background work still running at the end of a turn.

**Resources and robustness**
- Idle workers sleep: after `resources.idle_sleep_s` (120 s) a worker's session is closed to save
  memory and resumes on its next message, with its worktree, claims and name kept. Never the lead, and
  never with approvals, questions, queued input or a merge pending.
- Baton refuses to start new workers while free RAM is below `resources.min_free_gib` (1.5 GiB), and
  keeps at most one warm idle worker per `resources.warm_per_gib` (8) GiB of RAM. `baton doctor` checks
  free RAM against the limit.
- `baton gc [--dry-run]` removes worktrees and base pins of ended runs that hold nothing unmerged; the
  daemon sweeps them at start too.
- `/undo` of a merge survives a restart (the last 20 merges are kept).
- A slow browser or phone gets the run's backlog in pages instead of being disconnected; one that
  falls too far behind is resynced.
- Stopping agents no longer blocks the app on Windows: process trees are killed in the background.
- Secrets are redacted in notifications and exports. `baton export --no-redact` writes the raw run.
- Approvals show the full command instead of a shortened title.
- Wrong project? When Baton runs in your home folder, in a folder above the repo, or in a folder of
  several repos, the lead pane (and the web view) says so and offers to move. `baton move <dir>` /
  `/move <dir>` re-roots a running session: workers are merged or stopped first (you choose), then the
  lead resumes its conversation in the new folder with its queued messages and the plan.

**Changed**
- An agent's question to you is the `question` notification kind (it was `approval`). It's in the
  default `notify.events`; if you set `events` yourself, add `"question"` to keep hearing about them.
- A project's own `[ui]` settings (`.baton/config.toml`, `config.local.toml`) now win over the looks you
  saved at runtime with ctrl+t, ctrl+l or Settings. To keep your own look in a project that sets one,
  remove it from that project's `[ui]` or set it in `.baton/config.local.toml`.
- In the orchestrator input, alt+enter now sends as steering instead of adding a newline. Use ctrl+j
  (or shift+enter in terminals with the kitty keyboard protocol) for a new line.
- ctrl+o toggles the verbose view instead of only thoughts (`/thoughts` still toggles them). While
  you type, ctrl+r, ctrl+g and ctrl+s belong to the message box (history search, editor, stash);
  from the grid they still open History, the task plan and Settings (f2 opens Settings everywhere).
- The project is the nearest folder with a `.baton/` folder or a git repository. A stray
  `~/.baton/config.toml` no longer turns every repository under your home folder into one project, and
  `baton doctor` points it out.
- The orchestrator delegates only through `spawn_agent`. A Claude lead runs with Claude Code's own
  Agent/Task tools turned off, so every worker is visible, isolated and on the budget.
- Claude workers load your user, project and local settings explicitly (CLAUDE.md, allowlists, hooks)
  and no longer connect to your IDE (`CLAUDE_CODE_AUTO_CONNECT_IDE=0` unless you set it).

**Fixes**
- Windows: multi-line or long prompts reach `.cmd`-shimmed CLIs intact (aider via `--message-file`,
  crush via stdin), and Baton runs the `.exe` behind an npm shim when it finds one.
- Hunk reverts work for files with spaces or non-ASCII characters in their names.
- Agents waiting on their own question show as waiting for you, not as needing approval.
- An agent stopped while it was still starting no longer leaves its process running.
- Setup and verify commands that time out kill their whole process tree, so a backgrounded server can't
  hang the merge queue. Hung git calls time out too (60 s; 10 min for large adds).
- Resuming a run uses each worktree's current base, so work that was already merged doesn't show up as
  changes again.
- Long results keep their beginning and end (the verdict is usually last), clipped in the middle to fit
  `bus.max_body`.
- A git repository an agent creates inside its worktree is left out of snapshots instead of breaking them.
- Snapshots reuse the index's stat data instead of rehashing every file on each refresh.
- A worktree folder deleted by hand no longer blocks the next agent with the same name.
- Claude: stopping an agent kills the CLI's whole process tree; a plan's usage limit shows as an error
  with its reset time instead of a stalled agent; a session resumes after its worktree moved; start
  failures include the CLI's stderr.

## 0.4.0 — 2026-11-14

**Changed**
- A merge now lands as a commit on your **current branch** (`baton: <agent> — <task>`), not as uncommitted
  changes. Only the agent's files go into it. If you have uncommitted or staged edits in any of those
  files, the merge is left uncommitted, so your own work is never swept into Baton's commit. `/undo` takes
  the commit back off the branch while it is still the tip. Set `workspace.merge = "working-tree"` to get
  the old behaviour.
- `/pr` also counts merged changes that are committed but not pushed yet (also on a branch with no
  upstream). When everything is committed, the PR is one commit with only Baton's files. If the PR
  would also carry unpushed commits that aren't Baton merges, `/pr` says so.

**Fixes**
- Worker branches start at your real HEAD. Your uncommitted edits and untracked files are written into
  the worktree as uncommitted changes instead of being committed onto every worker branch.
- Each worktree gets a real `node_modules` (setting: `workspace.clone`, default `["node_modules"]`)
  instead of a symlink to your checkout, which Turbopack rejects and which `bun add` in a worker used to
  change. It is a copy-on-write clone on macOS (APFS) and on Linux filesystems with reflinks (btrfs, XFS).
  **On other Linux filesystems (e.g. ext4) it is a full copy per worker**, which is slower and uses disk
  space. If the copy fails, the project's package manager installs it (up to 10 minutes); the old
  symlink is the last resort. Set `workspace.clone = []` to keep symlinking.
- No more conflict warnings for a change that was already in the other worker's base.
- Results report the worktree's real `+/−` line counts (files written by shell commands were missed).
- Codex workers no longer sit in `awaiting_approval` forever: approvals Codex raises outside a turn
  (MCP elicitations, MCP startup) stay answerable, answering one clears the status, and MCP tool
  approvals show the tool's description and arguments.
- The orchestrator hears at once when a worker is blocked on an approval (what it asks, the request id),
  and again every 2 minutes while it waits. New tools `list_approvals` and `answer_approval` let it see
  and answer them; `list_agents` shows them too. Answers given while an agent is still starting are
  delivered once it is up.
- `wait_for_results` and `read_inbox` no longer report "timed out" after about a minute: clients that
  accept progress get keep-alives and the full timeout, others get an honest "still waiting after Ns"
  reply. Results already in the inbox count, so none end up only in `read_inbox`.
- `get_diff` has `stat: true` (per-file `+/−`) and pages large diffs (`offset`, `max_bytes`) instead of
  failing.
- `list_agents` shows "last activity 8s ago" instead of `0 tok` while an agent works.
- A review verdict reaches the orchestrator once, not twice.
- Loop detection ignores read-only commands (`cd`, `ls`, `cat`, `rg`, `git status` …) and counts edits or
  changed output as progress. Out-of-scope warnings name only the unexpected files.
- A message that arrives while a worker's acceptance check runs waits for its result, then gets its own
  turn; results no longer say "(no summary)" when there is one.

**TUI**
- The orchestrator pane scrolls like the agent panes (wheel; PgUp/PgDn while typing) and stays pinned to
  the bottom only while you're there.
- The orchestrator and peek inputs are multi-line: they wrap and grow to 8 rows. Enter sends; Alt+Enter
  (or Shift+Enter in terminals with the kitty keyboard protocol) adds a newline.
- What you send shows up in the orchestrator pane at once, marked `◌ queued` while the agent is busy
  (and pinned above the input) or `↳ steering` when it goes into the current turn.

## 0.3.9 — 2026-10-27

**Fixes**
- The event log no longer grows with Baton's own agent or ACP agents (Gemini, Qwen, …) either: their
  running commands' output is shown live and stored once, like Claude's and Codex's. Logs are compacted
  once more, and a command whose result doesn't repeat its output keeps its last output.
- `baton -c "task"` (or `--resume` with a task) could start a second lead next to the resumed one; the
  task now goes to the resumed lead. Whatever asks for a lead at the same moment gets the same one.
- `--continue` resumes the last run that had agents (not the empty run `baton history` starts).
- Compacting the log waits for a daemon that is still shutting down (on macOS and Linux it could lose the
  run's last events).
- `ctrl+c` twice quits only right after its "press again" warning: a `ctrl+c` that closed a menu, cleared
  what you typed or left a text box no longer counts.
- Windows: a client that stops reading (a suspended laptop, a stalled phone) is disconnected instead of
  making the daemon hold everything for it, and lagging clients skip live output.
- HTML exports and replays show agents that stopped in full again.
- A long-running daemon checks for updates every day, not just when it starts.
- `/web` in the app: the other addresses it lists carry the access key.
- A worktree that can't be checked says why in one line.

## 0.3.8 — 2026-10-27

**A new web view** (`baton web`, `/web`)
- Redesigned from scratch: black, quiet, with a faint touch of depth (controls that look pressable, status
  lights, recessed code). A sidebar with the run, the autonomy switch and every agent on a desktop; tabs on
  a phone.
- Agents' work is readable: tool calls grouped and described in words (Run `npm test`, Edit `src/app.ts`)
  with their output and diffs a click away; thinking folded; Markdown with code blocks, tables and task lists;
  long messages shortened until you open them; worktree paths shortened to the part that matters.
- What agents send each other shows as cards: who to whom, done or failed, lines changed, acceptance checks,
  work waiting to be merged — without the instructions Baton adds for the agents.
- New views: Activity (the plan and the conversation between agents) and Changes (all unmerged work, with
  Merge). An inspector shows an agent's details, files and conflicts.
- The inbox lets you dismiss old problems; the tab title shows how many things need you.
- A command menu (Ctrl K), single-key navigation, `@` and `/` suggestions and message history in the input.
- Live updates no longer redraw the page: what you've opened, selected or scrolled to stays put, and only
  the agents whose work changed are sent again.
- Names in any script work (the page used to stay on "Connecting…" for a name like Łukasz or 山田).
- Agent text: a heading followed by many spaces no longer hangs the page or an HTML export, and file
  names and URLs keep their underscores (`__init__.py` isn't bold any more).

## 0.3.7 — 2026-10-27

**The event log stays small** (`.baton/state.db`)
- A running command's output was stored again with every new chunk, all of it each time: one
  long command could add hundreds of megabytes, and a busy project's log reached gigabytes.
  Output is now shown live (a few times a second) and stored once, with the command's result.
  Big raw tool results that repeat what the card shows aren't stored either.
- Logs from earlier versions are compacted once, the next time you start `baton` in the
  project (a 3.6 GB log became 170 MB). `baton compact` does it on demand.
- After updating, `baton` notices a daemon still running the older version and offers to
  restart it (`--yes` to just do it): the log gets compacted and the agents that were running
  come back.

**Knows when there's a new version**
- Once a day the daemon looks for a newer Baton release and says so in the orchestrator's feed,
  with the command that updates your install (`baton update`, npm or Homebrew). Leaving the
  app repeats it. Starting Baton never waits on this. `BATON_NO_UPDATE_CHECK=1` turns it off.

**Resume brings back what was running, quickly**
- Resuming a run starts only the agents that were still running when it ended. Agents you
  killed, or that failed or finished earlier, stay gone, and an agent restarted under the
  same name comes back once. (It used to bring back every agent the run ever had, including
  every agent an earlier resume had brought back.)
- The run list (`/resume`, `/history`, `baton history`) opens right away: it no longer
  reads every past run in full. Resuming reads only the agents' lifecycle and latest events.
- `baton --continue` (`-c`) resumes the last run, `baton --resume <run>` a given one, and
  `baton --resume` opens the list to pick from. `baton resume [run]` does the same.

**Several Baton windows at once**
- Starting Baton while another one was busy could crash it ("Failed to start HTTP Client
  thread") when the machine was short on memory. Baton now uses much less memory (bounded
  tool output and history per agent, nothing kept for agents that are gone, slow clients
  can't make the daemon queue without limit), checks agents a few at a time instead of all
  at once, and only contacts a local Ollama / LM Studio when something is listening there.

**Keys and copying**
- `ctrl+c` twice quits and stops all agents, from anywhere in the app. `/quit` still leaves
  them running in the background.
- Selecting text with the mouse copies it to the clipboard when you let go.
- `/web` shows the whole link (and the other addresses it's reachable at), and `c` copies it.
- Copying on Windows keeps non-English characters intact.

## 0.3.6 — 2026-10-11

**Resume brings the conversation back**
- Resuming a past run (`/history`, now also `/resume`) shows each agent's earlier conversation on
  its card, above an "earlier, from the resumed run" marker. Agents that support it (Claude,
  Codex, OpenCode, Gemini, …) also continue their own session, so they remember it too.
- The orchestrator is resumed as well: a lead that hasn't done anything yet makes way for the
  resumed one; a busy lead gets the earlier conversation shown above its own.

**Select the orchestrator like any agent**
- `tab` from the input (or ↑ from the top row of cards) selects the orchestrator: `z` zooms it,
  and the other card keys work on it too. `esc` goes back to typing.

**npm**
- Packages carry the repository link in the form npm expects (no more warnings on publish).

## 0.3.5 — 2026-10-11

**Pick models from a list**
- Worker model (`defaults.model`): the model for workers on your default worker agent, in
  `/settings` → Agents. ←→ cycles through the models that agent offers, enter types any name.
- Lead model works the same way, and both show what the agent offers.
- `/model <agent> ` suggests that agent's models as you type.
- The lists come from the agents themselves: Codex's model cache, `opencode models`, Claude's
  model names. An agent that can't say still takes any model you type.

## 0.3.4 — 2026-10-11

**Approvals with several Codex workers**
- Every Codex worker numbered its approval requests the same way, so when two of them were
  waiting, the newer request replaced the older one: the inbox showed only the last worker's
  request (or none, once that one was answered) while the other worker sat at "Waiting for
  approval". Requests are now unique across agents, so the inbox lists every one and approves
  the one you select.

## 0.3.3 — 2026-10-11

**Phone & web view**
- Closing the QR code screen and opening it again no longer fails with "port already in use".
  Reopening `/web` shows the running web view as it is (phone access stays on, same link), and
  esc says that it keeps running.
- When the web view does restart (switching phone access, HTTPS or Tailscale), it waits for the
  old port to free up, then picks a free one if it has to. A port you set yourself
  (`remote.port`) gets a clear message instead.

**Releases**
- npm publishing works without a token (trusted publishing), skips versions already up, and can
  be re-run for a released version (`only: npm`).

## 0.3.2 — 2026-10-11

**Windows: no more flashing console windows**
- Baton's background process has no console, so every command it started (git, agent CLIs,
  checks) used to pop up a console window that closed right away, sometimes dozens in a row.
  Every process Baton starts is now hidden, and a test keeps it that way.
- The verify command before a merge, `cmd:` secrets and notification commands now run in Git
  Bash or PowerShell on Windows instead of `sh`, which isn't there.

## 0.3.1 — 2026-10-11

**Every team feature has its own switch**
- `[features]` in the config: `roles`, `skills`, `acceptance` and `notes`. Switched off, the agents
  never hear of it: no tools, no text in their instructions, and the matching `spawn_agent` fields
  go away.
- Team notes are now opt-in (they write a file into your project). `baton init` asks.
- `baton features [name on|off]`, `/features [name on|off]` in the app, and a Team features page
  in `/settings`.
- `ui.markdown`: turn Markdown rendering off to see agents' raw text (`/settings` → Layout).
- Your own playbooks can follow the switches with `{{#notes}}…{{/notes}}` and `{{^notes}}…{{/notes}}`.
- `notes.enabled` is replaced by `features.notes`.

## 0.3.0 — 2026-10-11

**Roles, skills and team memory**
- Roles: tester, reviewer, debugger, refactorer, docs, security, researcher and frontend are built
  in, plus your own in `.baton/roles/*.md` (`baton role new`). A role brings instructions, an
  access level, a model size, an agent, an acceptance check and skills. `/spawn tester`, `/roles`.
- Worker specs: the lead's `spawn_agent` takes `instructions`, `skills`, `files` (claimed for the
  worker), `acceptance` and `access`. Its instructions now include a brief template with examples.
- Acceptance checks: Baton runs the command when the worker finishes. The work counts only when it
  passes, with two retries on failure, and the check goes through your approval rules.
- Read-only workers can't edit files, even in YOLO. Reviews now use the reviewer role.
- Skills (Agent Skills layout, from `.baton/skills` and `.claude/skills`) for every agent, not just
  Claude: a menu in their instructions and `load_skill` to read one. `baton skill new`, `/skills`.
- Team notes in `.baton/notes.md`: agents `note` and `recall` facts, new workers start with them,
  and review findings are kept. `/notes`, `baton notes`.
- Saved teams: `[teams]` plus `/team <name> [task]`.
- `pick_agent` suggests a role. Cards show the worker's role, and `r/o` for read-only workers.
- Reviews prefer agents confirmed to be signed in.

**Markdown everywhere**
- Agent messages render as Markdown in the TUI (bold, italics, code, lists, task lists, quotes,
  tables, code blocks, links) instead of showing `**` and backticks.
- The phone/web view and HTML exports render it too, with a renderer that escapes everything
  first, so agent text can't inject markup.

## 0.2.0 — 2026-10-11

**Windows**
- Baton runs natively on Windows 10 and 11: `irm https://k6w.github.io/baton/install.ps1 | iex`,
  or `npm i -g batonsh`. CI tests it on Windows alongside macOS and Linux.
- The daemon listens on a named pipe. Processes are cleaned up with taskkill. npm-installed agent
  CLIs (`codex.cmd`, …) are found and started. The Baton agent runs commands with Git Bash, or
  PowerShell without it.
- Worktrees are byte-exact copies even with `core.autocrlf` (no more CRLF churn on merges).
- `baton update` replaces a running `baton.exe` safely. `baton doctor` checks Git for Windows.

**Fixes**
- The lead's pane no longer shows "approval pending" after you've approved.
- In the agent grid, Tab moves to the next agent and Esc goes back to the input (the hint said so;
  the keys didn't).
- Plain text symbols instead of emoji everywhere in the app (↯ auto, ▲ YOLO, ‖ paused, …).
- Inbox entries read "codex-1: Bash(…)".
- Relative paths are shown with "/" on every platform.

**Docs**
- A new README and website with full docs, a plain-words guide to how Baton works, a command-line
  reference, and a re-recorded demo.

## 0.1.0 — first release

The first public version: one terminal for a team of coding agents.

**Team**
- An orchestrator (Claude Code, Codex, OpenCode or Baton's own agent) plans, spawns workers, routes
  messages and lands their work. Every agent gets its own git worktree and a 3-way merge queue that
  runs your checks first.
- Cross-vendor reviews (Codex reviews Claude and vice versa). Merges wait for an unresolved review
  unless forced, and a reviewer that fails is reported as "no review".
- Track record per agent and task kind (`pick_agent`, `/scores`), model routing tiers, best-of-N
  compare.
- Agents: Claude Code, Codex, OpenCode, every ACP agent (Gemini, Cursor, Copilot, Goose, Qwen,
  Kimi, Cline…), any prompt-taking CLI in a PTY, A2A agents, and Baton's own agent on any provider.

**Control**
- One autonomy dial for every agent (normal · ask · auto · yolo, shift+tab), deny rules that hold in
  yolo, project trust for anything executable in a repo's config.
- Plan approval and editing, diff review with inline comments, undo merge, budgets, a watchdog for
  stuck and looping agents. Acknowledgments and agent-to-agent ping-pong no longer burn turns.

**Everywhere**
- TUI with 5 layouts, 11 styles and 40+ themes, a guided welcome, lessons and recipes.
- Phone and web view with one-tap approvals (LAN, HTTPS, Tailscale), ntfy/Slack/webhook
  notifications, shared runs with presence.
- `baton run` for scripts and CI, `baton mcp` (Baton as an MCP server), `baton a2a`, GitHub issues
  → runs → pull requests, replay, HTML/Markdown export, OpenTelemetry, TypeScript and Python SDKs.

**Safety**
- Agents that aren't signed in, or whose plan ran out of quota, are refused up front with the reason,
  and the orchestrator is told which agents are ready.
- The Baton agent's commands run sandboxed: seatbelt on macOS; bubblewrap, firejail or Landlock on
  Linux; or a docker/podman container on any OS. It also has `web_search` and `web_fetch`.
- DNS-rebinding protection on every server Baton runs, and on outgoing fetches and webhooks.

**Install**
- One binary for macOS and Linux (x64 and arm64, plus musl), from `install.sh`, npm or Homebrew,
  verified against `SHA256SUMS`. `baton update` updates in place. A Python SDK is on PyPI.
