# Troubleshooting & FAQ

Start with `baton doctor`: it checks your terminal, every agent (installed? signed in?), your
config and the daemon, and says what to do about each problem.

## Agents

**"claude is not signed in" (or codex, opencode…)**
Run `baton login claude`, which runs Claude Code's own sign-in. Using Claude Code in another
app (an IDE extension, the desktop app) doesn't sign in the `claude` command itself: check with
`claude auth status`. Baton refuses to start an agent that isn't signed in, and the orchestrator
is told which agents are ready instead.

If you sign in with a long-lived token (`claude setup-token`, exported as
`CLAUDE_CODE_OAUTH_TOKEN` in your shell profile), start Baton from a shell that has it. Baton
passes your environment to the official `claude` binary unchanged and never reads the token
itself. A daemon started earlier without it keeps running without it: run `baton stop` first.
`ANTHROPIC_API_KEY` works too.

**"out of quota" / "Free usage exceeded" / "usage limit"**
That agent's plan or credits ran out. Baton stops its turn, tells the orchestrator to use a
different agent, and keeps that agent out of new work for 30 minutes. Upgrade the plan, switch
models (`/model`), or let the others carry on.

**An agent "has shown no activity for 5 minutes"**
The watchdog noticed a busy agent going silent. The message includes its last status, which
usually explains it ("retrying…", a long build). Peek with `space`, nudge it with `@name …`,
interrupt it with `!name`, or let the orchestrator reassign the work. The threshold is
`watchdog.stall_s`.

**An agent shows "sleeping"**
It was idle for `resources.idle_sleep_s` (2 minutes), so Baton closed its session to save memory. Its
worktree, claims and name are kept; the next message or task wakes it with its conversation. Set
`resources.idle_sleep_s = 0` to keep idle workers running.

**"low memory: … GB free" when a worker starts**
Free RAM is below `resources.min_free_gib` (1.5 GiB). Wait for workers to finish or stop idle ones,
then spawn again. `baton doctor` shows free RAM against the limit; `resources.min_free_gib = 0` turns
the check off. `/mem` (alt+m) shows which agents and which of their processes (MCP servers, dev
servers, browsers) use the memory: `s` puts one to sleep, `k` ends a helper process.

**"codex-1 left 3 programs running"** (programs agents leave running)
Stopping an agent (kill, finish and stop, sleep, end of the run) ends its whole process tree. Some
programs detach from that tree and would survive it: a Blender it opened, a dev server started with
`nohup … &`, `setsid`, `start` / `Start-Process` on Windows, tools that daemonize. Baton looks for them
once the tree is gone and asks you in one inbox item, listing each program with its memory, age and the
port it listens on. Nothing is ended while you decide.

- TUI inbox: `e` ends all, `K` keeps all, `c` (or enter) chooses: `space` toggles end / keep per program,
  `r` remembers that choice for the program, enter applies. The web inbox has End all, Keep all and Choose….
- Kept programs are listed in `/mem` under "Left running by agents" until they exit; `k` ends one there.
- "Remember for blender" writes `[resources.leftover_rules] blender = "keep"` to your own config
  (`~/.config/baton/config.toml`), so the next time nobody is asked. `resources.leftovers = "end"` or
  `"keep"` decides for every program without a rule.
- When Baton itself exits, rules and `resources.leftovers` still apply; programs nobody decided on keep running.

How Baton knows they are the agent's: on Windows every agent CLI runs in a Job Object, which the programs
it starts stay in even when they detach (nothing in it ends when the job is let go). On Linux every agent
process carries `BATON_AGENT_ID`. On every OS, processes working inside the agent's own worktree (their
working directory or paths on their command line) that started after the agent count too, with whatever
they started. Programs you started yourself are never listed: nothing in the project folder (only in a
worker's own worktree), nothing older than the agent, and never Baton or what it runs in.

**Agents keep asking for permission**
Raise the autonomy dial (`shift+tab`: normal → auto → yolo), or allow specific actions:

```toml
[[policy.rules]]
match = "Bash(bun test*)"
action = "allow"
```

**The orchestrator merged something unreviewed**
It can't do that by accident: `merge` refuses while a review is pending, failed or asked for
changes, unless the lead passes `force: true`. In that case it must tell you the work was
unreviewed. Set `workspace.review = "required"` to forbid unreviewed merges entirely.

**Two agents keep messaging each other**
Acknowledgments ("thanks", "got it") never start a new turn. After 6 messages between the same
two workers in 5 minutes, further chat waits in their inboxes and the orchestrator is told.

## Daemon

**"baton daemon exited" / it won't start**
Look at `.baton/run/batond.log` in the project: startup errors are written there. `baton stop`
then `baton` gives you a fresh daemon. `baton ps` shows what's running.

**After `baton update` something behaves like the old version**
`baton update` restarts this project's daemon (`--all`: every project's). Other projects' daemons,
or ones updated with `--no-restart`, keep the version they started with: start `baton` there and it
offers to restart it (the agents that were running come back). `baton update --all` restarts them
all; `baton stop` then `baton --continue` does the same by hand.

**The update said "the old daemon is still shutting down"**
An agent was still finishing its turn when the wait (`--timeout`, default 120 s) ran out. Once it
is gone, `baton` starts the new daemon and resumes the run. `--now` interrupts busy agents instead.

**The new version is broken**
`baton update --rollback` puts the previous binary (`baton.old` / `baton.exe.old`, next to the
installed one) back and restarts the daemon on it. A binary that doesn't run is never installed in
the first place: it is checked before and after the swap, and the old one is restored on failure.

**`baton update --local` says there's no source**
Run it inside a Baton checkout, pass `--source <dir>`, or set `update.source` in your global config.
Building needs `bun` on PATH.

**Baton is running in the wrong folder**
Baton works on the project it was started in: the nearest folder with a `.git` (folder or file),
`.baton/config.toml` or `.baton/state.db`, walking up from where you are. Your home folder and the filesystem
root are never picked when walking up (starting in home still works).

With no such folder, the folder you are in is the project.

Started in your home folder, or in a folder that holds several repos,
it can't give workers worktrees of the repo you meant. Baton notices when the project is your home
folder, a folder that isn't a git repo while the one you launched in (or its only sub-folder repo) is,
or a folder with several repos, and the lead pane says
`Baton is running in <folder> — wrong project? [m] move to <repo> · [i] ignore`
(the keys work while the message box is empty; the web view shows Move and Ignore buttons).

- **m** / `baton move <dir>` / `/move <dir>`: the session moves. Workers still running are merged
  (`--merge`) or stopped (`--stop`) first — Baton asks if you didn't say. Then the daemon stops, one
  starts in the new folder, and the lead comes back there with its conversation (a Claude session is
  copied to the new folder so it can resume), its queued messages and the plan. The TUI reconnects by
  itself; a web view or phone link belongs to the old folder, so open `baton web` again there.
- **i** / `/move ignore`: Baton won't ask about that folder again.

A stray `~/.baton/config.toml` used to make the home folder the project even inside a repo below it;
`baton doctor` flags one. Settings for every project belong in `~/.config/baton/config.toml`.

**Where is everything stored?**
- `.baton/config.toml`: project settings (commit it).
- `.baton/state.db`: the event log of every run, used by history, replay and export (ignored by git).
- Worktrees: `~/.local/state/baton/worktrees/`. `baton clean` shows what Baton keeps per project and removes what can go
  (unmerged work is committed to its branch first).
- `.baton/reports/`: long reports workers handed back; `.baton/attachments/`: images you pasted.
- Global settings: `~/.config/baton/config.toml`.

## Terminal

**Icons show as boxes**
Install a [Nerd Font](https://www.nerdfonts.com) and select it in your terminal, or switch to
plain icons in `/settings` (`ui.icons = "ascii"`).

**Colors look wrong, or the background doesn't match my terminal**
`/background terminal` keeps your terminal's own (even transparent) background. `ctrl+t` picks a
theme. Every built-in theme meets WCAG contrast.

**tmux**
Add `set -g extended-keys on` and `set -as terminal-features 'xterm*:extkeys'` so that
`shift+tab` and `ctrl+` combinations reach Baton. `set -g allow-passthrough on` lets desktop
notifications through.

**Screen readers / plain output**
`baton watch` is a linear, screen-reader-friendly view with typed input.

**Windows**
Baton runs natively on Windows 10 and 11 (x64; Windows on Arm runs it through emulation). Install
with `irm https://k6w.github.io/baton/install.ps1 | iex` in PowerShell, and use Windows Terminal.
- It needs [Git for Windows](https://git-scm.com/download/win) for worktrees. Its bash is also
  what the Baton agent runs commands with (PowerShell otherwise).
- Agent CLIs installed with npm (`codex.cmd`, `claude.cmd`, …) are found and started like any
  other program. `baton doctor` shows what Baton found. When it can, Baton runs the `.exe` behind
  an npm `.cmd` shim directly, and a multi-line prompt for a shimmed CLI goes through a file or stdin
  (a `.cmd` shim cuts arguments at the first line break).
- Sounds (`notify.sound = "system"` or `"builtin"`) play through PowerShell.
- There are no OS sandboxes on Windows: for confinement, use `sandbox = "container"` with Docker
  Desktop, or run Baton in WSL with the Linux installer.

## FAQ

**Does Baton use my Claude/ChatGPT subscription directly?**
No. Baton runs the official agent CLIs, and they use their own logins. Baton never reads,
stores or forwards their credentials. Baton's built-in agent uses API keys you configure.

**Does my code leave my machine?**
Only the way it already does with the agents you run: each agent talks to its own provider.
Baton has no server. The phone view is served by the daemon on your machine, telemetry is off
unless you configure an OTLP endpoint, and nothing is sent to the Baton project.

**How much does it cost?**
Baton is free (MIT). Agents cost what they cost you anyway. `ctrl+e` shows spend per agent,
and `budget.run_usd` / `budget.per_agent_usd` stop work at a limit.

**Does closing Baton stop my agents?**
Yes. Closing it (ctrl+c twice, `/quit`, or closing the window) stops the team and every agent it started. `/detach`
leaves them working until you reattach, and `daemon.background = true` does that on every close.

**Can I use it in CI?**
Yes: `baton run "<task>" --approve all --json` streams events as JSON lines and exits non-zero
on failure.
