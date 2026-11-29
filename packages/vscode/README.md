# Baton for VS Code

Run and steer a [Baton](https://github.com/k6w/baton) multi-agent team without leaving your editor. Works in VS Code, Cursor and Windsurf.

Baton runs a lead agent and its workers (Claude Code, Codex, OpenCode and more) from a local daemon. This extension attaches to that daemon over its control socket. It shows what the team is doing and what is waiting on you, and lets you act on it.

## Features

**Inbox**: everything that waits on you, most urgent first.

- **Approvals** show the full command and its working directory. You choose an option in a dialog. The extension never approves anything by itself, and closing the dialog decides nothing.
- **Questions** from agents (multiple choice, single or multi-select) are answered with a picker, plus a free-text "Other…" answer.
- **Plans** proposed by the lead can be approved, or rejected with notes.
- **Finished work** can be merged into your working tree.

**Agents**: the lead and every worker, with status, task label, progress, cost and context use. Each agent's todo list appears as child rows. Click an agent to open its transcript.

**Changes**: unmerged files per worker worktree. Click a file to open a diff of the base version against the worker's copy. **Revert Hunk…** undoes a single hunk in the worker's worktree, and **Merge** brings the work in.

**Status bar**: the lead's status, how many things wait on you, and the run's cost. Click it to open the inbox.

**Notifications** for questions and approvals, with buttons. Approving always goes through the dialog that shows the full command.

### Commands

| Command | |
| --- | --- |
| Baton: Start / Attach | Attach to the project's daemon, starting it with the `baton` CLI if needed |
| Baton: Send Task to Lead | Give the team a task |
| Baton: Message Agent… | Send a message to one agent |
| Baton: Interrupt Agent / Stop Agent | Stop a turn, or end an agent |
| Baton: Switch Autonomy… | normal / ask / auto / yolo (yolo asks you to confirm) |
| Baton: Open Web View | Opens Baton's web view in your browser |
| Baton: Open Agent Transcript | A read-only document that updates live |
| Baton: Take Over in Terminal | Parks the agent and opens its own CLI (`claude --resume`, `codex resume`, `opencode --session`) on its session in a terminal. Closing the terminal hands it back to Baton |

## Settings

| Setting | Default | |
| --- | --- | --- |
| `baton.path` | `baton` | Path to the Baton CLI |
| `baton.autoStart` | `false` | Start the daemon when a Baton project (a folder with `.baton/`) opens, and when a command needs it |
| `baton.notifications` | `questions` | `all` (also plans and failures), `questions` (questions and approvals), or `off` |

## Requirements

The Baton CLI (`baton`) must be installed. The extension finds the project the same way the CLI does: the nearest folder with `.baton/config.toml` or a git repository.

## Security

- Agent text is shown only in native tree views, plain-text tooltips, dialogs and read-only text documents. The extension has no webviews, so agent output can't run script or inject links.
- Approvals always show the complete command and working directory, and need an explicit choice.
- The extension talks only to the local daemon socket of the open project. Opening the web view is the one exception: it opens the daemon's local URL in your browser.
