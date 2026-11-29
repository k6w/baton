# Screen tools

Agents that build UIs need to look at them. Baton gives every agent two sandboxed screens on its bus,
so nobody has to drive a real window:

- **a headless browser** for web pages (`browser_*`), and
- **an off-screen terminal** for terminal programs and TUIs, Baton's own included (`term_*`).

Both run off-screen. Input goes only to that page or pseudo-terminal, never to a window on your
desktop, and every file they write lands in the agent's own worktree (by default `.baton/screens/`).

## Browser

| Tool | What |
|---|---|
| `browser_open(url, viewport?)` | open a page in the agent's own headless browser (started on first use, reused after) |
| `browser_click(selector \| text)` | click an element by CSS selector or by its visible text |
| `browser_type(text, selector?)` | type into a field (clicked first), or wherever focus is |
| `browser_press(key)` | `Enter`, `Tab`, `Escape`, `ArrowDown`, `Control+a`, `Shift+Tab`, one character |
| `browser_eval(js)` | evaluate JavaScript in the page (promises are awaited), returns JSON |
| `browser_screenshot(path?, fullPage?, selector?)` | save a PNG of the viewport, the full page or one element; returns its path |
| `browser_close()` | close the browser and free its memory |

**Sandbox.** `browser_open` loads only `http(s)://localhost`, `127.0.0.1`, `[::1]` and `file://` paths
inside the agent's worktree. Every request the page makes afterwards (scripts, images, `fetch`, links it
follows) goes through the same check, and blocked ones are listed in the `browser_open` reply. To let
agents load other hosts, list them:

```toml
[screen]
allow_hosts = ["staging.example.com", "*.internal.dev"]
```

**Which browser.** Baton uses no browser library. It looks for playwright's Chromium (if you ran
`bunx playwright install chromium`), then Edge, Chrome or Chromium, starts it headless with a throwaway
profile and drives it over the DevTools protocol. Set `[screen] browser = "<path>"` or `BATON_BROWSER` to
choose one.

**Memory.** One browser per agent. It closes when the agent exits or goes to sleep, on `browser_close`,
and when the run ends. While free memory is below `resources.min_free_gib`, no new browser starts.

## Terminal

| Tool | What |
|---|---|
| `term_run(command, cols?, rows?)` | start a shell command in an off-screen pseudo-terminal (ConPTY on Windows), cwd = the worktree; returns the first screen |
| `term_send(keys)` | send keys: text as typed plus named keys in braces, e.g. `q`, `hello{Enter}`, `{Ctrl+C}`, `{Up}{Up}{Enter}`, `{Tab}`, `{Esc}`, `{F5}`; `{{}` is a literal `{` |
| `term_screen(wait_for?, timeout_s?)` | the current text frame (optionally waiting for some text to appear) |
| `term_screenshot(path?)` | a PNG of the frame, drawn in the Baton theme (needs one of the browsers above) |
| `term_close()` | stop the program |

The frame comes from a small built-in VT emulator: cursor movement, erase, scroll regions, colors and
the alternate screen, which covers full-screen TUIs. One terminal per agent; `term_run` replaces it.

Testing Baton's own TUI from a worker, for example:

```
term_run("baton demo", 120, 36)
term_screen(wait_for: "orchestrator")
term_send("{Tab}")
term_screenshot(".baton/screens/tui-tab.png")
term_close()
```

## Never drive real windows

The screen tools exist so no agent reaches for global input injection. A shell command that types or
clicks into whatever window has focus (`SendKeys`, `keybd_event` / `SendInput`, `xdotool key/type`,
`osascript … keystroke`, `nircmd sendkey`, AutoHotkey, pyautogui, robotjs, …) lands in *your* windows:
your editor, your Baton session. Baton's policy always asks you before running one, whatever the autonomy
level (yolo included) and whatever you allowed before; your own `deny` rules still deny it outright. The
`ui-testing`, `visual-qa` and `ui-evidence` skills and the worker playbook tell agents the same.
