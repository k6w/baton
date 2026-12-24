# The terminal app

What you can do in Baton's terminal app beyond typing a task: writing messages, reading what agents do,
answering them, and finding old runs. Every key is listed in [keybindings](keybindings.md), and the looks
are in [themes & styles](themes.md).

## Writing messages

The message box at the top talks to the lead. Start with `@name` to talk to one agent.

| Do this | How |
|---|---|
| Send | <kbd>enter</kbd>. To a busy agent it goes into the current turn when the agent can take that (`↳ steering`), otherwise it waits for the next turn (`◌ queued`). |
| Steer a busy agent now | <kbd>alt</kbd>+<kbd>enter</kbd>: into its current turn |
| New line | <kbd>ctrl</kbd>+<kbd>j</kbd>, or <kbd>shift</kbd>+<kbd>enter</kbd> in terminals with the kitty keyboard protocol |
| Mention a file | `@` and part of its path: completion is fuzzy over the project's files (`git ls-files`, up to 100,000). When you send it, Baton adds the file's content to the message, so the agent needn't read it: 100 KB per file, 400 KB per message. A folder lists its entries. Binary files, files outside the project and oversized ones are left out with a note. The message still shows `@path` as you typed it. `ui.mentions_expand = true` does the same in the box itself, for text files up to 16 KB. |
| Attach an image | <kbd>ctrl</kbd>+<kbd>v</kbd> pastes the clipboard's image; drag an image file into the box, or type `@shot.png`. It shows as `[image 1: shot.png 240 KB]`, and <kbd>backspace</kbd> removes it. PNG, JPEG, GIF or WebP files inside the project only: up to 8 per message, 5 MB each. Claude, Codex and the Baton agent on a vision model get the picture; other agents get the saved file's path. |
| Speak instead of typing | <kbd>alt</kbd>+<kbd>v</kbd> or <kbd>f8</kbd>, again to stop, <kbd>esc</kbd> to cancel. The words appear in the box while you speak and are not sent. Private and offline after a one-time download ([Dictation](dictation.md)). |
| Complete a command or agent | `/` or `@`, then <kbd>tab</kbd> |
| Use an earlier message | <kbd>↑</kbd> / <kbd>↓</kbd>, or <kbd>ctrl</kbd>+<kbd>r</kbd> to search (again for older matches). History is kept per project across restarts (`ui.history_size`, default 1000; `ui.history_scope = "global"` shares one). |
| Clear the box | <kbd>esc</kbd> twice; <kbd>ctrl</kbd>+<kbd>z</kbd> brings it back |
| Park a draft | <kbd>ctrl</kbd>+<kbd>s</kbd>; again to bring it back |
| Write it in your editor | <kbd>ctrl</kbd>+<kbd>g</kbd> opens `ui.editor`, else `$VISUAL` or `$EDITOR` (when none is set: `code --wait` or Notepad on Windows, nano or vi elsewhere) |
| Vim keys | `/vim` or `ui.vim = true`. Normal mode: `h j k l`, `w b e`, `0 ^ $`, `gg G`, `x X`, `dd D`, `cw dw cc C`, `yy yw y$`, `p P`, `u`, and `i a I A o O` to insert. `{vim}` in the status line shows the mode. |

Pastes longer than `ui.paste_collapse_lines` (10) collapse to a chip such as `[Pasted text #1 · 214 lines]` and are sent in full. Backspace
right after a chip removes it. Pasted images are saved under `.baton/attachments/` (see the image row above).

Two prefixes change what a line does:

- `$ command` (dollar and a space — so `$ 5 each` is a shell command, not chat) runs a shell command in the project root and shows its output in the orchestrator pane. Nothing goes to an agent. <kbd>ctrl</kbd>+<kbd>c</kbd> cancels it, and it is killed after 2 minutes. It works from the terminal only; the web view needs `"shell"` in `[remote] commands`.
- `#text` adds a team note (the same as `/notes add text`).

`!!command` does the same as `$ command`, and `!name` and `!all` interrupt agents.

## Reading the run

- **Cards** show each worker's latest output, its todo list as the subtitle (`▸ Add test · 2/3`) and,
  if you add them to `ui.card_fields` or `ui.card_status`, its context, cost, branch, elapsed time and
  files ([configuration](configuration.md#card-templates)).
- **Zoom** (<kbd>z</kbd> or <kbd>enter</kbd> on a card) shows one agent's whole transcript. Tool calls
  fold to one line: <kbd>[</kbd> / <kbd>]</kbd> select one, <kbd>enter</kbd> expands it, <kbd>e</kbd>
  expands all. Thinking is a single row.
- **Verbose view** (<kbd>ctrl</kbd>+<kbd>o</kbd>, `/verbose`): thoughts shown, longer tool output, raw
  tool input.
- **Todo lists** (<kbd>alt</kbd>+<kbd>t</kbd>, `/todos`): every agent's list in one place.
- **Code and diffs** are syntax-highlighted (`ui.syntax`). Diffs have a header per file and highlight
  the changed words.
- **The spinner line** under a busy agent shows elapsed time, tokens and cost, and a quiet hint when it
  has gone silent for a while.
- **Context use**: `ctx 42%` on a card (warning above 80%) and in zoom, and `{ctx}` in the status line. Baton shows
  only what the agent reports: Claude Code, Codex and the Baton agent do; for others it stays empty. `/costs` also
  shows each vendor's rate limits when the agent reports them.
- **The bus pane** (<kbd>ctrl</kbd>+<kbd>b</kbd>) shows a request and its answer as one row with the
  reply time; open requests spin.
- **Layout presets** (<kbd>alt</kbd>+<kbd>p</kbd> cycles, `/layout <name>`, `/layout` opens the picker)
  rearrange the screen for a job: `review` puts the changes pane large with the inbox docked beside it,
  `watch` docks the timeline on top of the cards, `focus` leaves only the lead, `default` is your
  layout. `/layout save <name>` keeps the current arrangement for this project, `/layout delete <name>`
  drops it; `/layout base <grid|list|focus|swarm|wide>` (or <kbd>ctrl</kbd>+<kbd>l</kbd>) changes the
  card layout inside a preset ([configuration](configuration.md#layout-presets)).

## One agent at a time

These commands act on one agent. `<agent>` is its name, or `orchestrator` for the lead:

| Command | What it does |
|---|---|
| `/model <agent> <model>` | Switch its model. Before the lead's first prompt, `/model orchestrator <model>` sets it. |
| `/effort <agent> <level>` | How hard it thinks: `low`, `medium`, `high`, `xhigh` or `max`, the levels that agent supports. `/effort` alone lists every agent's level. Claude applies it to its next request, Codex to its next turn, and the `claude-cli` agent from its next session (the message says so). |
| `/compact <agent> [instructions]` | Summarise its conversation to free context. Its worktree and task stay. |
| `/clear <agent>` | Fresh context: same agent, worktree and task, conversation dropped. |
| `/fork <agent> [task…]` | A new agent that starts from this agent's conversation and current files. The original keeps working. |
| `/revive <agent>` | Bring an exited or sleeping worker back with its session and worktree, including work saved on its `baton wip:` branch. |
| `/ps [agent]` | What it has running: pid, command, memory, CPU, age and port. `k` ends the selected process, after a confirmation. `/processes` is the same. In an agent's zoom view, `p` opens it. |
| `/rewind <agent>` | Restore its files to before an earlier turn: [workspaces & reviews](workspaces.md#rewind). |

`/compact` and `/clear` work with Claude Code, Codex and the Baton agent; other agents answer "not supported by <agent>".
`/fork` works with Claude Code, Codex and the Baton agent. Context use shows on each card (see [reading the run](#reading-the-run)).

## Side questions

`/btw [@agent] <question>` asks the lead's context a side question while it keeps working (or a worker's, with
`@name`). The question never reaches the agent's inbox or session, and the answer streams into a panel only you see.
<kbd>alt</kbd>+<kbd>b</kbd> reopens it, follow-ups continue the thread, and <kbd>x</kbd> closes it. Claude agents
answer from a discarded fork of their own session. Other agents, and sleeping or stopped ones, answer from a
summary Baton builds of their work.

## Answering agents

Everything that needs you is in the inbox (<kbd>ctrl</kbd>+<kbd>a</kbd>):

- **Approvals.** `a` allow once, `A` always allow (for this session), `p` always allow (saved to the project's
  config), `d` deny, `r` deny and say why, `D` always deny, `s` deny and stop that agent's turn. The full command is
  shown, and an "always" rule is shown before it is saved; a rule broader than the request asks once more.
- **Questions.** An agent can ask you a multiple-choice question when a decision is yours to make.
  Enter opens the card, number keys pick an option (several, if the question allows it), "Other…"
  takes your own words, Enter moves on and sends, <kbd>ctrl</kbd>+<kbd>d</kbd> declines. A banner in
  the orchestrator pane says a question is waiting, and the agent shows as waiting for you.
- **Plans** to approve, stuck agents and conflicts.
- **Programs an agent left running** once it stopped (a Blender it opened, a dev server): `e` ends all,
  `K` keeps all, `c` chooses per program (`space` end / keep, `r` remember for that program). Kept ones
  are listed in `/mem`. See [troubleshooting](troubleshooting.md#agents).

The same items can be answered from the [web view and your phone](remote.md).

`ui.notify` sets which workers notify you: `needs-you` (asked a question or needs approval; the
default), `needs-you-or-finished`, or `off`. How you are notified (desktop, sound, webhook) is under
`[notify]` in [configuration](configuration.md).

## Permissions and plan mode

**`/permissions`** lists every approval rule with where it comes from: this session, your user config, or the
project. Browse them in the overlay, or use the commands:

```
/permissions                                  list (same as /permissions list)
/permissions add --project allow execute ^npm test   add a rule to the project config (or --session, --user)
/permissions remove p1                        delete one by its id (s1, u2, p1 …)
/permissions allow <request> --project        approve a pending request and keep allowing ones like it
```

Rules from your config and the project's both apply, yours first. Config files are edited in place, comments kept.
A deny rule from a config file beats an "always allow" from this session. Details: [configuration](configuration.md#permission-rules).

**Plan mode** makes an agent read and plan before it changes anything:

- `/plan <agent> on|off` switches it, and `/plan <agent> approve` or `/plan <agent> changes <notes>` answers its plan.
  The plan also waits in the inbox. `PLAN` shows on the agent's card, and it survives a resume.
- Claude uses its own plan mode. Other agents are held read-only by Baton's policy: a strict allowlist of read-only
  commands, and Baton's own spawn, merge and ship tools are blocked.
- Start agents in plan mode with `/spawn … --plan`, or set `defaults.mode = "plan"` for every new worker.
  More in [running a team](orchestration.md#plan-mode).

## Reviewing changes

<kbd>ctrl</kbd>+<kbd>d</kbd> lists every worker's branch. In a diff, <kbd>[</kbd> / <kbd>]</kbd> move
between hunks, <kbd>a</kbd> accepts a hunk and <kbd>x</kbd> rejects it: it is reverted in the worker's
worktree and the worker is told.

**Comments.** <kbd>j</kbd> / <kbd>k</kbd> (or ↑ / ↓) move the line cursor; <kbd>shift</kbd>+↑ / ↓ select a
range in the same file. <kbd>c</kbd> writes a comment on the line or range; it shows under the line as
*pending*. <kbd>C</kbd> asks for an optional overall note, then sends every pending comment to the worker as
**one** message: steered into its current turn if it's working, otherwise its next prompt. The message is a
compact review block:

```
Review of your changes (2 comments) — address each one, then reply with what you changed:

src/app.ts:11-12
  > + const b = 3
  > + const c = 4
  why two constants?

Overall: then run the tests
```

Sent comments stay as threads on their line (`sent → claude-3`) until you resolve them with <kbd>r</kbd> (on a
pending one, <kbd>r</kbd> removes it). The diff reloads when the worker's worktree changes or its turn ends;
a thread whose lines it changed is marked **addressed?**, and one whose lines are gone moves to *earlier
comments* at the end. Comments are kept per worker while the TUI runs, so closing the diff doesn't lose them.
More in [workspaces & reviews](workspaces.md).

## New chat

`/new` ends this chat and starts an empty one without restarting Baton. Agents are stopped, and the old run stays in
`/history` (`/resume` brings it back). The lead's model set with `/model orchestrator <model>` (or `/effort orchestrator
<level>`) before its first prompt survives `/new`.

`/new` refuses while an agent has unmerged worktree changes (exited agents count, and the message names their branch)
until you say `/new force`. Those worktrees stay recoverable. Input is held back for the moment it takes, except `!`
interrupts and `/kill`.

## Past runs

History (<kbd>ctrl</kbd>+<kbd>r</kbd> from the grid, or `/resume`) lists the project's runs:

- `/` searches by task, run name, agent or date;
- `n` names a run, `P` pins it to the top;
- Enter resumes it, `p` replays it, `e` / `h` / `E` export it.

Every run has a **title**: the first sentence of its first task (slash commands and @mentions left out, about
60 characters), which the lead can refine with `set_title` once it understands the task. A name you give
with `n` wins over both. The title is shown in the history list, in the lead pane's frame, in the terminal
tab (`baton · project · title`, with `ui.tab_title`), in the web view and in exports. A resumed run keeps the
title of the run it continues, so typing "continue" doesn't rename it.

Resuming a run brings the lead back with **its own conversation** (the agent's native session), not just the
transcript on screen. If a lead is already up, it makes way for the resumed one (unless it is mid-turn: then it
keeps going and gets a brief of the resumed conversation with its next message). If the lead's session can't
be resumed (the agent CLI no longer has it), the lead pane says so, and the lead's next message carries a brief
of the earlier conversation so it carries on instead of starting over. Runs marked ◐ were left with their lead
up: plain `baton` continues the latest one.

## The command palette

`ctrl+p` (or `ctrl+k`) opens the palette: every command, theme, layout, agent action and open result, fuzzy
searched. Enter runs the selected entry. Entries that change something show a preview beside the list of what
they would do. The preview only reads, loads when you stop on an entry, and is dropped when you move on:

- **Merge: agent**: the files and line counts that would land, whether the house rules pass, conflicts predicted
  with other worktrees, and the merge commit message. **Merge all** lists every worktree that would land.
- **Reject hunk: agent · file**: the hunk that would be reverted in the worker's worktree. Enter reverts exactly
  that hunk. If the diff has changed since the preview, nothing is touched and you're told so.
- **Fork the team from now** / **Fork from replay (#n)**: which workers would start, from which event, and
  whether each is a native session fork or starts from a transcript summary.
- **Kill / Sleep / Interrupt: agent**: whether a turn is running, undelivered messages, open background jobs,
  its process tree, and a warning when it has unmerged files (stopping keeps the worktree).
- **Message: agent**: the agent's state and whether your message would start a turn, steer the running turn
  or wait in the queue.
- **Autonomy: level**: what the level auto-approves (reads, edits, shell commands, risky commands, fetches), what
  it decides for the approvals waiting now, and which agents switch in place or keep their sandbox until restarted.
- **Theme / Layout / Layout preset**: a small drawing (the code-and-diff sample from the theme picker, the layout
  preset drawing from `/layout`).

`tab` (or `shift+enter`) hides or shows the preview. The preview needs a terminal at least 100 columns wide and
is hidden on narrower ones. Previews use read-only control ops (`preview.merge`, `preview.agent`,
`preview.autonomy`, `preview.fork`) and `workspace.diff`. They are available to other clients too.

## Output styles and streamer mode

- **Output styles** change how agents answer. `/style concise`, `/style explanatory` and `/style review-only` are
  built in, and `[styles.<name>]` in the config adds your own. `/style <name>` applies to every agent; `/style <name>
  <agent>` to one; `/style off` turns them off, and `/style list` lists them. `orchestrator.style` and `defaults.style`
  set the starting style. Looks are different: `/style modern` changes the look (see [themes & styles](themes.md)).
- **Streamer mode** (`/streamer`, or `ui.streamer = true`) masks what must not show on a shared screen: secrets,
  emails, IP addresses, phone numbers, your home folder and user name, and this machine's hostname. It also hides share
  links. It covers the web view, what you type in the boxes, the clipboard and exports. Stored events and what agents
  receive are not changed.

## Built-in helpers

- `/doctor` runs the `baton doctor` checks in a modal. Enter on a problem copies or runs its fix.
- `/init` runs the project setup and shows what it wrote as a diff: `k` keeps it, `d` discards it.
- `/login [agent]` runs that agent's own sign-in. The app steps aside for it, and Baton never sees the credentials.
- `/memory` shows the instruction files agents read (AGENTS.md, CLAUDE.md, GEMINI.md). `/memory add <text>` appends
  to AGENTS.md, and `/memory edit` opens it in `$EDITOR`.
- `/hooks` lists the hooks that run, with where each comes from and its last result ([configuration](configuration.md#hooks)).
- `/mcp` lists your MCP servers with their status and tool count ([configuration](configuration.md#mcp-servers)).
- `/commands` lists your custom slash commands. A Markdown file in `.baton/commands/`, `~/.config/baton/commands/`
  or `.claude/commands/` (read-only) becomes `/<file name>`. `$ARGUMENTS` is everything typed after the name, and `$1`
  to `$9` are the words (quotes group). Front matter sets a `description` and an `agent` (who gets the prompt; the lead
  by default). Built-in commands always win, and a project's files need `baton trust`.
- The empty lead pane shows a rotating tip, and `/guide` has short lessons.
- **Carrot logo** (`/settings` → Looks, or `ui.logo_image = true`; off by default) draws Baton's carrot beside the
  wordmark in an empty chat. It needs a terminal that can show images (Kitty or Sixel graphics); others look
  as before ([configuration](configuration.md)).

## Closing Baton

Closing Baton (<kbd>ctrl</kbd>+<kbd>c</kbd> twice, `/quit`, or closing the window) stops the team and every agent it
started. `/detach` leaves them working once, and plain `baton` attaches again later. With `daemon.background = true` every
close does that. `/shutdown` stops the daemon and all agents at once. See [command line](cli.md#housekeeping).
