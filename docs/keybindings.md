# Keybindings

Every action is a command with an id, and bindings are just data. The easiest way to rebind is
**Settings › Keys** (`f2`, then the last section): it lists every command with its keys. Press enter and
then the new key to rebind, `a` to add a second key, backspace to unbind and `r` to reset to the default.
A key that another command already uses is flagged on the row. Changes are written to `[keys]` in the
project or global config (`s` switches), comments kept, and apply at once.

You can also edit `[keys]` by hand:

```toml
[keys]
"app.palette" = ["ctrl+k"]
"pane.zoom" = ["z", "enter", "space"]
"toggle.icons" = "alt+i"            # commands without a default binding can get one
"app.shutdown" = []                 # unbind
```

Key syntax: modifiers `ctrl`, `alt` (`meta`, `option` and `cmd` are aliases) and `shift`, joined with `+`.
On a Mac, `alt` is the **option** key and Baton shows it as `option+v`. See [the option key on a Mac](#the-option-key-on-a-mac).
Avoid `ctrl+i`, `ctrl+m` and `ctrl+[`: terminals send them as Tab, Enter and Escape.
Names: letters, digits, symbols (`?`, `@`, `/`), `enter`, `escape`, `tab`, `space`, `backspace`, `up` /
`down` / `left` / `right`, `pageup` / `pagedown`, `home` / `end`, `f1`–`f12`.

**Leader chords.** Set `ui.leader = "ctrl+x"` and use `<leader>` in a binding for a two-key chord:

```toml
[ui]
leader = "ctrl+x"

[keys]
"costs.open" = "<leader> c"     # ctrl+x, then c
"scores.open" = "<leader> s"
```

After the leader the hint bar shows `ctrl+x …` and the keys that can follow. A key that matches no chord
cancels it; so does waiting 1.5 s. Plain two-key sequences work too (`"g g"` in the grid context).

**Contexts.** A binding is active in one context:
- `global`: everywhere. While you're typing, only bindings with modifier keys or special keys fire.
- `input`: the main input has focus. Input bindings win over global ones with the same key, so
  ctrl+r, ctrl+g and ctrl+s act on the message box while you type and do their global job everywhere else.
- `grid`: an agent card has focus (press `tab`).
- `zoom`: one agent is zoomed.

The `?` overlay lists your current bindings and flags any conflicts.

| Command | Default | Context |
|---|---|---|
| `app.palette` | `ctrl+p`, `ctrl+k` | global |
| `app.help` | `?`, `f1` | grid |
| `app.quit` (stops the team and every agent; `/quit` and closing the window do the same; `/detach` leaves them running) | `ctrl+c` ×2 | global |
| `app.shutdown` (stop daemon + agents) | `ctrl+q` | global |
| `inbox.open` (everything that needs you) / `approvals.allow` | `ctrl+a` / `ctrl+y` | global |
| `attention.next` (jump to the next ⚑) | `ctrl+n` | global |
| `settings.open` | `ctrl+s`, `f2` (while typing, ctrl+s stashes the draft: use f2) | global |
| `history.open` (past runs: resume, export) | `ctrl+r` (from the grid; while typing it searches your messages) | global |
| `costs.open` | `ctrl+e` | global |
| `guide.open`, `recipes.open`, `welcome.open` | (unbound; `/guide`, `/recipes`, `/welcome`) | global |
| `theme.pick` | `ctrl+t` | global |
| `style.pick` (style gallery), `toggle.background` | (unbound; `/style`, `/background`) | global |
| `autonomy.cycle` (normal → auto → YOLO → ask, every agent) | `shift+tab` | input |
| `autonomy.yolo` (toggle YOLO) | (unbound; `/yolo`) | global |
| `changes.open` (worker branches, diff, merge) | `ctrl+d` | global |
| `tasks.open` (task plan) | `ctrl+g` (from the grid; while typing it opens your editor) | global |
| `input.historySearch` (search your past messages; again for older) | `ctrl+r` | input |
| `input.editor` (write the message in `$VISUAL` / `$EDITOR`) | `ctrl+g` | input |
| `input.stash` (park the draft; again to bring it back) | `ctrl+s` | input |
| `input.dictate` ([speak a message](dictation.md); again to stop, `esc` cancels) | `alt+v`, `f8`, `ctrl+f` | input |
| `input.undoClear` (bring back the draft esc cleared) | `ctrl+z` | input |
| `view.verbose` (verbose transcripts: thoughts, full tool output) | `ctrl+o` | global |
| `view.todos` (every agent's todo list) | `alt+t` | global |
| `pane.diff` | `d` | grid |
| `layout.cycle` (base layout: grid / list / focus / swarm / wide) | `ctrl+l` | global |
| `layout.preset` (cycle layout presets: default / review / watch / focus / yours) | `alt+p` | global |
| `layout.pick` (layout preset picker; `/layout`) | (unbound) | global |
| `focus.next` / `focus.prev` | `tab` / `shift+tab` | global |
| `focus.input` | `esc`, `i`, `/`, `@` | grid |
| `grid.left/right/up/down` | arrows, `hjkl` | grid |
| `grid.pageDown` / `grid.pageUp` | `pagedown` / `pageup` | global |
| `pane.peek` (peek & reply / answer its approval) | `space` | grid |
| `pane.zoom` | `z`, `enter` | grid |
| `pane.copyPath` (worktree path) | `o` | grid |
| `pane.message` | `m` (prefills `@name `) | grid |
| `pane.interrupt` / `pane.kill` | `x` / `shift+x` | grid |
| `zoom.close` | `escape`, `q`, `z` | zoom |
| `zoom.search` / `zoom.next` / `zoom.prev` | `/` / `n` / `shift+n` | zoom |
| `zoom.copy` / `zoom.copyAll` / `zoom.save` | `y` / `shift+y` / `w` | zoom |
| `zoom.top` / `zoom.bottom` | `g` / `shift+g` | zoom |
| `zoom.nextTool` / `zoom.prevTool` (select a tool call) | `]` / `[` | zoom |
| `zoom.toggleTool` (expand / collapse it) / `zoom.expandAll` | `enter` / `e` | zoom |
| `orch.interrupt` | `escape` (clears the input first) | input |
| `toggle.bus` / `toggle.thoughts` | `ctrl+b` / (unbound; `/thoughts`) | global |
| `toggle.icons`, `toggle.border`, `toggle.look`, `toggle.density`, `toggle.animations` | (unbound; in the palette) | global |
| `timeline.open` (team timeline) | `alt+l` (`/timeline`) | global |
| `talk.open` (conversations between agents) | `alt+c` (`/talk [agent]`); `b` on a card opens that agent's | global, grid |
| `radar.open` (conflict radar) | `alt+r` (`/radar`) | global |
| `mem.open` (memory per agent) | `alt+m` (`/mem`) | global |
| `plandoc.open` (the team's PLAN) | `alt+n` (`/planmd`) | global |
| `result.open` (a worker's full result: the focused one's, else the newest) | `alt+o` (`/result [agent]`) | global |
| `pane.takeover` (take the wheel of the focused worker) | `shift+t` (`/takeover <agent>`) | grid |
| `digest.open` (while you were away, last 30 min) | (unbound; `/away [minutes]`) | global |
| `btw.open` (reopen the last `/btw` side answer) | `alt+b` | global |
| `ps.open` (processes: what each agent runs, end one) | (unbound; `/ps [agent]`, `/processes`) | global |
| `zoom.processes` (this agent's processes) | `p` | zoom |
| `toggle.streamer` (mask secrets and personal details on screen) | (unbound; `/streamer [on\|off]`) | global |
| `input.pasteImage` (paste the clipboard's image as an `[image]` chip) | `ctrl+v` | input |

In the approvals inbox: `a` allow once · `A` always allow (this session) · `p` always allow (saved to the project) · `d` deny · `r` deny and say why · `D` always deny · `s` stop that agent's turn (and deny).
In `/ps`: ↑/↓ move, `k` end the selected process (asks first), `r` refresh, Esc close.
In Changes: Enter/`v` diff · `m` merge · `u` undo merge · `s` sync · `r` review.
In the inbox: `a`/`A`/`d`/`D` answer approvals, Enter jumps to anything else. In a peek: `a`/`d` answer, `r` reply, `z` zoom, `v` diff, `x` stop. In the diff view: `j`/`k` move, `shift+↑`/`shift+↓` (or `J`/`K`) select a range, `[`/`]` previous/next hunk, `a` accept the hunk, `x` reject it (reverted in the worker's worktree; the worker is told), `c` comment on the line or range, `C` send the pending comments (with an optional overall note) to the worker as one steering message, `r` resolve the comments on a line, `m` merge, Esc clears a selection, then goes back.
In the task plan: `a` approve / `x` reject a proposed plan.
In the timeline: ←/→ scrub (shift: 8 columns), ↑/↓ lane, `+`/`-` zoom, `home`/`end` start / now, Enter opens the replay at that moment.
In conversations: ↑/↓ conversation, PgUp/PgDn scroll, `r` write into the thread as you (sent to both agents).
In the conflict radar: ↑/↓ file, Enter fold a folder, `s` sync the agents on it, `m` message them about it.
In the PLAN: ↑/↓ PgUp/PgDn `g`/`G` scroll, `e` edit it in your $EDITOR (saved as your edit).
In the memory view: ↑/↓ agent or process, `s` put the agent to sleep now, `k` end the selected helper process (asks first; never the agent's own CLI), `x` stop the agent (asks first), `r` refresh.
Taking the wheel: the worker's own CLI (`claude --resume`, `codex resume`, `opencode --session`) runs in its worktree inside Baton; every key goes to it, ctrl+c included. ctrl+] (or quitting the CLI) hands it back, and Baton resumes the same session. With `ui.takeover = "attach"` the CLI gets the whole terminal instead.
In a replay: `f` forks the team at that moment (`/fork <event#> [agents…]` from the live run).
"While you were away": coming back to the terminal (or out of focus mode) after `ui.digest_after_s` (300 s; 0 = never) shows what happened, and number keys jump to it.
In History: `/` search (task, run name, agent, date), `n` name a run, `P` pin it to the top, Enter resume, `p` replay, `e`/`h`/`E` export.
In the input: `!name` / `!all` interrupts; `!!command` or `$ command` (dollar + space; ctrl+c stops it) runs a shell command in the project root and shows its output in the orchestrator pane (killed after 2 minutes, logged; only from the terminal, never the web view). Tab completes `@names`, `/commands` and their arguments; ↑/↓ moves through history.
Mouse: click a card to focus it, double-click to zoom.

**Hint bar.** The bar above the status line shows the keys that matter right now, and changes with what
you're doing: completions open, history search, vim normal mode, a chord waiting for its second key.
`ui.hints = "auto"` (default) retires a hint once you've used its key three times; `"always"` keeps them
and `"never"` hides the bar.

## The option key on a Mac

Mac terminals usually turn option and a letter into a character: option+v types `√`. Baton knows the characters of its
own shortcuts and runs the shortcut instead. Four need a setting in your terminal, because the character is also an
ordinary letter or nothing arrives at all: option+c, option+o and option+p while the message box has the keyboard, and option+n
anywhere. option+r and option+m work while the message box is empty.

What option and a letter type depends on the language of your keyboard. Where option+v gives another character, use
<kbd>ctrl</kbd>+<kbd>f</kbd> or <kbd>f8</kbd> (<kbd>fn</kbd>+<kbd>f8</kbd>) to dictate: both work with every keyboard.

To make every option shortcut work, let the terminal send option as a key:

| Terminal | Setting |
|---|---|
| Terminal | Settings › Profiles › Keyboard › **Use Option as Meta key** |
| iTerm2 | Settings › Profiles › Keys › Left Option key: **Esc+** |
| Ghostty | `macos-option-as-alt = true` |
| Kitty | `macos_option_as_alt yes` |
| VS Code | `"terminal.integrated.macOptionIsMeta": true` |

Everything is also in the command palette (`ctrl+p`), and `/dictate` starts dictation without a shortcut.
