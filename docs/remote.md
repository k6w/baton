# Remote access: phone, web, other agents

## The web view

```
baton web          # Baton in your browser, this machine only; ctrl+c stops the team
baton web --lan    # reachable from your phone on the same network — scan the QR code
```

`baton web` runs Baton with the web view as its interface and no terminal app: it opens the page, and ctrl+c stops
everything it started. If a terminal app is already open on the team, it prints the link and leaves the team running.
`ui.start = "web"` makes plain `baton` start this way.

Or `/web` inside the TUI (press `l` there to allow your network, `c` to copy the link). Scan the QR code with
your phone to pair it (see [Pairing and devices](#pairing-and-devices)). You get one page that works on a phone
and on a big screen:

- **Inbox:** everything that needs you. Allow / Always allow / Deny for approvals (`Y` / `N` on a keyboard),
  Approve / Reject for plans, Merge for finished work. Problems (a crashed agent, a stuck one) can be dismissed
  one at a time or all at once; one that changes comes back.
- **Lead** and every **agent**: the conversation, readable. Tool calls are grouped ("3 commands · 1 edit"),
  each one says what it did (Run `npm test`, Edit `src/app.ts`) and opens to its output or diff. Thinking is
  folded, results agents send each other are cards (done or failed, lines changed, acceptance checks, work
  waiting to be merged), and Baton's own coordination calls are hidden until you ask for them. A line at the
  end shows what a working agent is doing right now. Code blocks are syntax-highlighted, each tool call is
  one line until you open it, and the **verbose** switch opens all of them. An agent's todo list and context
  use are shown with it.
- **Questions** an agent asks you: answer them in the inbox or right in the conversation, by picking an option
  or typing your own answer.
- **Agents:** cards with status, current step, progress, changes, cost, elapsed time, todo count, context and an
  ETA; sleeping agents have their own status light; filter by working / needs you /
  idle / stopped. An agent's page has Message, Interrupt, Merge and Stop.
- **Live** (`V`): every working agent side by side, each with its latest calls, output and words, how long it has
  been at it, and a line to steer it. Questions and approvals are answered in the agent's own pane. An agent that
  finishes stays until you leave the page; **Everyone** adds the idle ones. On a phone it is one column, opened from
  the Team page.
- **Activity:** the plan with its progress, and what agents tell each other, newest first.
- **Changes:** every worktree with unmerged work, its files and a Merge button. **Review diff** opens the
  worker's diff: tap a line (tap another in the same file for a range), **Comment**, and the comment shows
  under the line as pending. **Send to <agent>** sends every pending comment, with an optional overall note,
  as one message: steered into its current turn if it's working, else its next prompt (the same review block
  as the TUI's `C`). Sent comments stay on their line as threads, are marked **addressed?** once the worker
  changes those lines, and are kept on the device until you resolve them. Needs `diff` in `[remote] commands`.
  **Merge** and **Ask for a review** are on the same page; merging says so when comments haven't been sent yet.
- **History** (`H`): every chat in this project. The search box looks through titles and through what was said, by you
  and by agents, the latest chats first; a result opens its chat. Secrets are masked before anything is matched, so
  a search can't confirm one.
- **Usage** (`U`, or **Details** beside the spending): cost, tokens and time in turns for each agent and model in this
  chat, and per day over all of this project's chats (7, 30 or 90 days), as a chart or a table.
- **The autonomy switch** (normal · auto · YOLO · ask) and an input for tasks, `@agent` messages and `/commands`,
  with fuzzy suggestions as you type (`@` for agents and project files, `/` for commands). ↑ goes through earlier
  messages; the history and your unsent draft are kept per device. A long paste becomes a chip. While the agent
  you're writing to is busy, **Auto / Steer / Queue** picks how the message reaches it (Auto steers when the agent
  can take it, else waits for its turn to end).
- **Ctrl K** opens a command menu (go to any view or agent, merge, interrupt, switch autonomy, show coordination
  calls). `?` shows every keyboard shortcut.
- **Notify me when I'm away** (off until you turn it on, in the details on the right): a browser notification, without a
  sound, when an agent needs you or the team is done while the page is in the background. The tab's title and icon
  always show that something needs you. Only on this computer or over HTTPS: browsers don't allow it elsewhere.
- **Install:** Chrome and Edge offer to install the page as an app with its own window and icon (also as **Install
  Baton as an app** in the details). Like notifications, this needs this computer or HTTPS with a trusted certificate.
- **Dictation:** the microphone button beside the message box (<kbd>alt</kbd>+<kbd>v</kbd>) turns speech into text for
  you to edit; it never sends. From another device it needs HTTPS (`--https` or `--tailscale`). See
  [Dictation](dictation.md).

Come back after five minutes or more with the page in the background and a **While you were away** card sums
up what happened (merges, failures, results, reviews, cost) and what is waiting on you. Secrets in it are
redacted. The run totals include the spend rate and a projected total.

On a desktop the run's details sit on the right (an agent's model, cost, files and conflicts; otherwise totals,
the plan and what's waiting to be merged). On a phone the views are tabs at the bottom.

It updates live and keeps running inside the daemon after the command exits; `baton web --stop` turns it off.
`[remote] autostart = true` starts it with the daemon.

## Without a terminal

```
baton web --install-shortcut             # Start menu, ~/Applications or your Linux app menu
baton web --install-shortcut --desktop   # Windows: on the desktop too
baton web --remove-shortcut
```

The shortcut opens the web view in your default browser, already paired, with no terminal window. It runs
`baton web --app`, which you can also type yourself.

- **Project:** it opens the one you used last. Run the install command inside a project to start with that one,
  or `baton web --app --root <dir>` to open another.
- **Stopping:** if Baton is already running there, the shortcut only opens the page. If it started Baton, closing the
  page stops the team once it has finished its work. A queued message, or an approval or question waiting for you,
  keeps it up too. Then it waits 15 seconds, or 10 minutes when the page disappeared without closing properly (the
  browser crashed or unloaded the tab). Opening the page again cancels the wait. With `daemon.background = true` it
  keeps running.
- **When it fails:** a page in the browser says why and shows the end of the log. The launcher's own log is
  `app/launcher.log` in Baton's state folder (`~/.local/state/baton`).
- **After you move or reinstall Baton,** or on macOS and Linux when an agent's command moved to another folder,
  run the install command again: the shortcut remembers where Baton is, and there also your `PATH`.

## Reconnecting

A paired device keeps working after a network drop, sleep, or a restart of Baton; you don't pair it again.

- The web view listens on the **same port** each time for a project (`port = 0` picks one once and remembers it),
  so the open tab and bookmarks still point at it, and the browser still has its key (browsers keep it per
  address). If another program holds that port, Baton takes a free one and devices have to pair again; set
  `port = 4777` to make that an error instead.
- After `baton update`, a crash, or a reboot or logout that stops the background daemon, the next daemon turns the web view back on as it was (including
  `--lan`). After `baton web --stop` or stopping Baton it stays off until `baton web` or `/web`, then uses the
  same port and keys.
- A new LAN address (another network, a new DHCP lease) is a new address to the browser: open the new link, or
  use `--tailscale`, whose name doesn't change.

## Pairing and devices

The QR code (and the link under it) carries a **one-time pairing code**, also shown as `ABCD-EFGH`. It works
once and expires after 10 minutes; `p` in `/web` (or running `baton web` again) shows a new one. Opening it
trades the code for a key of that device's own, named after the browser ("iPhone · Safari"; rename it from the
page). The code sits in the URL *fragment*, which browsers never send to a server, and the page drops it from
the address bar right away.

Paired devices are listed with when they were paired and last seen:

- **TUI** `/web`: ↑↓ to pick one, `x` twice to sign it out, `X` twice to sign out every device and the legacy link.
- **Web view**: command menu (`Ctrl K`) → *Paired devices*: rename, sign out one, or sign out everything.
- **CLI**: `baton web --devices`, `baton web --revoke <id|legacy|all>`.

A signed-out device is cut off at once (its live connection ends) and is asked to pair again.

Links from before pairing (`…/#t=<token>`, one key shared by everyone who has the link) keep working and are
listed as **legacy link**. Revoke it once your devices are paired; `baton web --rotate` makes a new one.

Devices are kept next to the link token in Baton's state directory (`<state>/remote/<project>.devices.json`,
readable by you only). Only a hash of each device's key is stored.

## Full control: your own browser

A browser on the machine running Baton, paired from the link `baton web` opens (`http://127.0.0.1:…`), can run
every command the terminal app can, including `/yolo`, `/autonomy auto` and `/spawn` with any agent. With `--lan`
or `--tailscale`, `baton web` still opens (or prints) that local link for this machine.

```toml
[remote]
full_control = "local"   # "local" (default) · "all": every paired device and the legacy link · "none"
```

"Local" means both: the device was paired from this machine, and the request comes straight from it now. With
`remote.public_url` set, nobody counts as local (a proxy there can look exactly like your own browser): use
`full_control = "all"` if every paired device is yours. Devices
on your network or tailnet, anything arriving through `tailscale serve` or another proxy, and the legacy link are
held to the list below. A proxy that forwards to `127.0.0.1` while hiding where requests come from (rewrites the
host name and adds no forwarding header) would make its visitors look local: set `public_url` to its address, or
`full_control = "none"`, if you run one. A device paired with an older Baton has to be paired once more to count as local.

Shell commands (`$ …`, `!!…`) are not part of full control: they run from the terminal app (the phone only with
`"shell"` in `commands`, as before). `/takeover`, `/vim` and the terminal's look settings have no web form.

## What a phone can do

Without full control, the web view only offers: reading the run, answering approvals, plans and questions,
sending tasks and `@agent` messages (and editing or cancelling them before they're read), interrupting or
stopping an agent, and merging an agent's work (the page asks first; the API refuses a merge without
`confirm: true`).

Slash commands typed there are limited to `[remote] commands`. The same list governs the web app's spawn dialog
(`"model"` / `"effort"` to choose those) and its history page (`"resume"`, `"new"`, and `"history"` to rename or
pin runs; listing runs is allowed to paired devices). The default list:

```toml
[remote]
commands = ["agents", "approve", "deny", "plan", "spec", "interrupt", "kill", "merge", "diff", "review", "sync",
            "undo", "label", "rename", "roles", "skills", "spawn", "autonomy", "btw"]
# add "shell" to allow `$ command` from the phone, "yolo" to allow /yolo
```

- `/spawn` from a phone starts your own roles and `[agents.x]` profiles only, not a raw adapter
  (`/spawn codex`); add `"spawn:any"` to allow those.
- `/autonomy` and the autonomy switch only go stricter (normal, ask); add `"autonomy:any"` for auto and `"yolo"`
  for YOLO.
- Anything else (`/yolo`, `/features`, `/mode`, `/model`, `/team`, `/recipe`, `/issue`, `/pr`, `/notes`, …) is
  refused with a message saying which word to add. Setting `commands` replaces the default list, so list
  everything you want. A repository's own `.baton/config.toml` can't change it without `baton trust`.

**Security.**
- Off by default and bound to 127.0.0.1 unless you ask for `--lan`. Only the page and its images and fonts load
  without a key.
- Every API call needs a key: a paired device's own, or the legacy link token. Pairing codes and the legacy
  token travel only in the URL *fragment*, which browsers never send to a server; the page keeps its key in
  local storage.
- `baton web --rotate` makes a new legacy link token and invalidates old links; paired devices keep working.
- Requests must address the server by IP, `localhost`, this machine's name, its Tailscale name or `remote.public_url`.
  Other host names get `421`, so a web page can't reach the server through DNS rebinding.
- Encryption: `--https` serves it with a certificate Baton creates for this machine (your phone asks you to trust it
  once; `baton web` prints its SHA-256 fingerprint to compare), and `--tailscale` publishes it with
  `tailscale serve` on your tailnet name with a real certificate, reachable wherever you're signed in to Tailscale
  (`[remote] tls = "self-signed"` / `tailscale = true` make either the default). Without them it's plain HTTP:
  fine on your own machine, use `--lan` only on networks you trust.
- A repository's config can't turn remote access on for you: `remote.lan`, `remote.autostart` and
  `remote.public_url` from project config need `baton trust`, and so do `remote.commands` and
  `remote.full_control`.

## Answer from a notification

With a webhook set to [ntfy](https://ntfy.sh) (`notify.webhook = "https://ntfy.sh/<topic>"`,
`notify.webhook_format = "ntfy"`), approvals and questions reach your phone as push notifications you can answer
without opening anything. Slack (`webhook_format = "slack"`) gets the same text with links; `json` webhooks and
`notify.command` get every field (`command`, `cwd`, `question.options[].url`, `actions`, `open`). The buttons work
when your phone can reach the web view: `baton web --lan` on the same network, `baton web --tailscale`, or
`remote.public_url` set to how the phone reaches this machine.

**Approvals** show the full command (multi-line, secrets redacted) and the folder it runs in. Long commands are
cut to whole lines with `…+N lines` (ntfy: 25 lines / 2,500 characters; Slack: 60 / 6,000). Buttons: **Allow**
and **Deny**, and **Open** (the web view at that request; tapping the notification does the same). A shell
command never gets a button that allows it blind: its first button is **Review**, which opens a confirm page with
the agent, the reason, the whole command and the folder, then **Allow**.

**Questions** show the question and its options. A single question with one choice gets up to three answer
buttons (with more options: the first two and **Open**); several questions, multi-select or your own answer
("Other") go through **Open**.

**Links are safe to forward by mistake.** Each one is signed for one request and one answer and carries no
token. It works once and for 15 minutes: after that, or once the request was answered anywhere (TUI, web view,
another notification), it shows "Already answered" or "This link expired". Opening a link in a browser (or a chat
app's link preview) only shows the confirm page: nothing is answered without a POST.

**Web Push** isn't built in: the web view's own notifications need its page open somewhere (a tab in the background is
enough). Push to a closed page needs the web view served
over a certificate your phone fully trusts plus a service worker. ntfy is the recommended path: install the app,
subscribe to a topic only you know (or self-host ntfy), and set `notify.webhook` to it.

## Baton as an MCP server

`baton mcp` serves Baton over MCP (stdio), so another agent or app can hand work to your Baton team:

```
claude mcp add baton -- baton mcp --root /path/to/project
```

| Tool | |
|---|---|
| `run_task` | give the lead a task; waits until the team is done or needs a decision, then reports |
| `status` · `wait` | agents, unmerged changes, everything that needs a decision |
| `answer` | allow / always / deny a pending approval |
| `diff` · `merge` | review and land an agent's changes |
| `message` · `interrupt` · `set_autonomy` | steer the team |

## Sharing a read-only view

A **share link** lets someone watch the run live — a teammate, a reviewer, you on another screen — without
being able to change anything. It is a separate, view-only kind of key:

```sh
baton web --share                         # read-only link, works for 2 hours
baton web --share --name "Sam" --expires 30m --max-viewers 2
baton web --share --lan                   # so someone on your network can open it (or --tailscale / --https)
```

In the app, `/share [name] [duration]` (e.g. `/share Sam 1h`) makes one and copies it; `v` in `/web` does too.

What a viewer gets:

- The same live page (inbox, the lead's thread, agents, activity, changes and diffs), with a
  **watching (read-only)** badge that says who shared it and how long the link has left.
- Every control that acts on the run is gone: no composer, autonomy switch, approvals, answers, merges,
  interrupts, sleep, command menu or device list, and no past chats, search or usage. The server enforces it, not the page: every action route
  (and any route that isn't explicitly a reading one) answers **403** for a share key.
- Everything it receives — feeds, tool output, diffs, names — goes through Baton's secret redaction first.
- The viewer shows up in presence under the link's name, marked read-only: the status bar's `{viewers}`
  reads `◎ 2 watching: Sam (read-only), iPhone`, the web view's sidebar says the same, and the TUI notes
  when someone starts watching.

Safety:

- A share link carries only its own key (`…/#v=…`), never a device's or the legacy link's. The key sits in
  the URL fragment (never sent to a server), and the page keeps it for that tab only, so opening a share link
  on a paired phone doesn't sign that phone out.
- Links expire: 2 hours by default (`[remote] share_ttl = "2h"`; `--expires` per link, a week at most). An
  open page is cut off the moment its link expires or is revoked.
- A link may be open in at most `[remote] share_max_viewers` browsers at once (default 5; `--max-viewers`);
  the next one is turned away. At most 20 links can be active per project.
- Wrong share keys are rate-limited per address, like pairing codes.
- Baton warns loudly when the link can only work on this machine (no `--lan`, `--tailscale` or
  `public_url`), when it goes out over plain HTTP on your network, and whenever it is reachable beyond
  localhost: anyone holding the link can watch until it expires.

Share links are listed with paired devices — `/web` (`x` twice revokes one), `baton web --devices` (with how
many are watching), `baton web --revoke <id>` — and `X X` / `--revoke all` ends them too. Only a hash of each
key is stored (`<state>/remote/<project>.shares.json`, readable by you only).

## Sharing a run

`baton export <run> --format html` (or `h` in the history screen, `ctrl+r`) writes the whole run as one
self-contained page: a summary, then every agent's messages, tool calls (with diffs), bus traffic, reviews and
merges on one timeline. No scripts or external assets, so it can be attached or hosted anywhere.
