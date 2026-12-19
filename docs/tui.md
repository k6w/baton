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
| Mention a file | `@` and part of its path: completion is fuzzy over the project's files (`git ls-files`). With `ui.mentions_expand = true`, small text files (up to 16 KB) are added to the message so the agent needn't read them. |
| Complete a command or agent | `/` or `@`, then <kbd>tab</kbd> |
| Use an earlier message | <kbd>↑</kbd> / <kbd>↓</kbd>, or <kbd>ctrl</kbd>+<kbd>r</kbd> to search (again for older matches). History is kept per project across restarts (`ui.history_size`, default 1000; `ui.history_scope = "global"` shares one). |
| Clear the box | <kbd>esc</kbd> twice; <kbd>ctrl</kbd>+<kbd>z</kbd> brings it back |
| Park a draft | <kbd>ctrl</kbd>+<kbd>s</kbd>; again to bring it back |
| Write it in your editor | <kbd>ctrl</kbd>+<kbd>g</kbd> opens `ui.editor`, else `$VISUAL` or `$EDITOR` (when none is set: `code --wait` or Notepad on Windows, nano or vi elsewhere) |
| Vim keys | `/vim` or `ui.vim = true`: normal and insert modes; `{vim}` in the status line shows which |

Pastes longer than `ui.paste_collapse_lines` (10) collapse to a chip such as `[Pasted text #1 · 214 lines]` and are sent in full. Backspace
right after a chip removes it. A pasted image, or a pasted path to one, is saved under
`.baton/attachments/` and shows as `[Image #1]`; the agent gets the file's path.

Two prefixes change what a line does:

- `$ command` (dollar and a space — so `$ 5 each` is a shell command, not chat) and `!!command` run a shell command in the project root and shows its output in the orchestrator pane.
  It is killed after 2 minutes, logged, and only works from the terminal, never from the web view.
- `#text` adds a team note (the same as `/notes add text`).

`!name` and `!all` interrupt agents.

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
- **Context use**: a gauge on cards and in zoom, and `{ctx}` in the status line, from the numbers the
  agent reports. Claude Code and the Baton agent report it; for others it stays empty.
- **The bus pane** (<kbd>ctrl</kbd>+<kbd>b</kbd>) shows a request and its answer as one row with the
  reply time; open requests spin.
- **Layout presets** (<kbd>alt</kbd>+<kbd>p</kbd> cycles, `/layout <name>`, `/layout` opens the picker)
  rearrange the screen for a job: `review` puts the changes pane large with the inbox docked beside it,
  `watch` docks the timeline on top of the cards, `focus` leaves only the lead, `default` is your
  layout. `/layout save <name>` keeps the current arrangement for this project, `/layout delete <name>`
  drops it; `/layout base <grid|list|focus|swarm|wide>` (or <kbd>ctrl</kbd>+<kbd>l</kbd>) changes the
  card layout inside a preset ([configuration](configuration.md#layout-presets)).

## Answering agents

Everything that needs you is in the inbox (<kbd>ctrl</kbd>+<kbd>a</kbd>):

- **Approvals.** `a` allow once, `A` always, `d` deny, `D` always deny, `s` deny and stop that agent's
  turn. The full command is shown.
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

## Built-in helpers

- `/doctor` runs the `baton doctor` checks in a modal. Enter on a problem copies or runs its fix.
- `/init` runs the project setup and shows what it wrote as a diff: `k` keeps it, `d` discards it.
- The empty lead pane shows a rotating tip, and `/guide` has short lessons.
