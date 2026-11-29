# Roles, skills and team notes

A worker only knows what it's told. These three features make every worker start with the right
instructions, the right know-how and what the team already learned.

| | What it is | Where it lives | See them |
|---|---|---|---|
| **Roles** | What a worker *is*: tester, reviewer, security auditor, your own "api owner" | built in, `.baton/roles/*.md` | `/roles` · `baton roles` |
| **Skills** | What a worker can *look up*: step-by-step know-how for one kind of work | built in, `.baton/skills/<name>/SKILL.md`, `.claude/skills` | `/skills` · `baton skills` |
| **Team notes** | What the team *remembers*: facts about this project | `.baton/notes.md` | `/notes` · `baton notes` |

The orchestrator knows about them and uses them when it spawns workers; you can use them directly
too.

## Turning them on and off

Each feature has its own switch. Switched off, the agents never hear of it: no tools, no text in
their instructions, and the matching `spawn_agent` fields go away.

| Feature | Default | What it does |
|---|---|---|
| `roles` | on | roles for workers; reviews use the read-only reviewer |
| `skills` | on | workers load SKILL.md know-how with `load_skill` |
| `acceptance` | on | a worker's check must pass before its work counts |
| `notes` | **off** | agents keep facts in `.baton/notes.md`, new workers start with them |

Team notes are the one you opt into, because they write a file into your project. `baton init` asks;
later, any of these work:

```sh
baton features                 # see what's on
baton features notes on        # or: /features notes on in the app
```

Or `/settings` → **Team features**, or in `.baton/config.toml`:

```toml
[features]
notes = true
acceptance = false
```

Your own playbooks (`.baton/playbooks/*.md`) can follow the switches too: `{{#notes}}…{{/notes}}`
is kept only when notes are on, `{{^notes}}…{{/notes}}` only when they're off.

## Roles

A role gives a worker:
- **instructions** for that kind of work;
- an **access level**: `read-only` workers can't edit files. Baton refuses their edits, even in YOLO mode;
- a **model size** (`tier`: small, medium, large, mapped to models by `[routing]`);
- optionally an **agent** (`adapter`), an **acceptance check** and **skills**.

### Built-in roles

| Role | For | Access | Size |
|---|---|---|---|
| `reviewer` | reviewing another agent's changes (Baton uses it for every review; starts with `code-review`) | read-only | medium |
| `tester` | writing and fixing tests, without weakening them (starts with `test-driven`, `ui-testing`) | write | medium |
| `debugger` | reproducing a bug, finding the root cause, a minimal fix with a regression test (starts with `debugging`) | write | large |
| `refactorer` | restructuring code without changing behaviour (starts with `lean-code`) | write | large |
| `docs` | READMEs, guides, comments | write | small |
| `security` | auditing for vulnerabilities, with severity and fixes (starts with `security-audit`) | read-only | large |
| `researcher` | answering a question about the code with evidence | read-only | small |
| `frontend` | UI with a designer's eye, proven with screenshots at four widths (starts with `design-taste`, `motion`, `ui-testing`, `visual-qa`, `ui-evidence`) | write | medium |
| `visual-qa` | screenshots a UI at 1440/1024/768/390, reviews what it sees, answers with `submit_review` (starts with `visual-qa`, `design-taste`) | read-only | medium |

A UI change works best as a pair: a `frontend` worker builds it and hands back screenshots, then a
`visual-qa` worker reviews the running app. Its findings (severity, width, selector, screenshot
path, fix) come back as the review notes; `approve` means nothing blocking or major is left.

### Using roles

- **In the app:** `/spawn tester` starts a tester (on the default worker agent). Other forms:
  - `/spawn tester codex` on Codex;
  - `/spawn tester codex 2 auth tests`: two of them, labelled.
- **The orchestrator** sees every role with its description (`list_roles`, and in the `spawn_agent`
  tool). `pick_agent` suggests one for a task: "add tests" → tester, "fix the crash" → debugger.
- **On the cards**, a worker's role shows next to its name, with `r/o` for read-only workers.

### Your own roles

```sh
baton role new api        # → .baton/roles/api.md
```

```markdown
---
description: Owns the HTTP API in src/api
adapter: codex             # optional: who plays it
tier: medium               # optional: small | medium | large
access: write              # optional: read-only | write
acceptance: bun test src/api   # optional: a command that must pass
skills: [rest-conventions] # optional: skills it starts with
---
You own src/api. Every endpoint has a handler in src/api/handlers, a zod schema in
src/api/schemas and a test in test/api. Never change the database layer; message the
"db" worker if you need something there.
```

Roles in `.baton/roles/` are shared with your team when you commit them. Personal roles go in
`~/.config/baton/roles/`. A role file with the same name as a built-in one changes only the fields it
sets: an empty `tester.md` with just `acceptance: bun test` keeps the built-in instructions.

Roles can also live in the config:

```toml
[roles.tester]
acceptance = "bun test"
adapter = "codex"
```

## Worker specs

The orchestrator (or a script, through the SDK) can give a worker more than a task:

| `spawn_agent` field | What happens |
|---|---|
| `role` | the role's instructions, access, size, agent, check and skills |
| `instructions` | extra guidance for this worker only ("the auth module uses argon2; keep it") |
| `skills` | skills it starts with |
| `files` | files / globs it owns, claimed for it: other workers are warned before they touch them |
| `acceptance` | a command that proves it is done (see below) |
| `access` | `read-only` to forbid edits |
| `task_id` | the plan task it works on; it starts with that task's "Done means" block ([task plans](workspaces.md#task-plans)) |
| `review` | `true`: a review loop until a reviewer approves; `false`: left out of a configured loop ([review until approved](orchestration.md#review-until-approved)) |

The orchestrator's instructions include a brief template (objective, context, files, check,
report), so its workers get specific, verifiable tasks.

Long write-ups from read-only workers (an audit, research, review notes) go through `submit_report`:
Baton stores the report under `.baton/reports/<run>/`, links it in the worker's result, and the lead
reads it with `read_report`, page by page if it is long. Nothing gets clipped to fit a message.

Every worker's result is kept whole too. The bus carries a long result's head and tail with
`… 12,340 chars omitted — read_result("claude-5") for the full text (result_id "claude-5-2")`.
`read_result` returns the full text in ~20k-char parts ("part N of M"), so no MCP client cuts it, and
`read_message(id)` does the same for any other clipped message. The texts live under
`.baton/full/<run>/`. In the TUI, `/result [agent]` (<kbd>alt</kbd>+<kbd>o</kbd>, or the command palette)
opens a result in full. In the web view, a clipped card has an **Open full result** button.

### Acceptance checks

When a worker with a check finishes, Baton runs the command in the worker's own copy of the
project. It shows up in the worker's feed as `Acceptance: bun test`.

- **Passes:** the result goes to the lead with `acceptance ✓`.
- **Fails:** the worker gets the output and fixes it, up to two more tries. After that, the lead
  hears the result failed, with the output.
- **Claims are checked:** if a summary says the tests passed but Baton's acceptance run failed, the
  result reaches the lead with a warning on top.
- **Your rules apply:** the check goes through your approval rules like any command. One your
  rules would ask about lands in your inbox first.

## Skills

A skill is a folder with a `SKILL.md`: instructions for one kind of work, plus any examples,
templates or scripts next to it. It's the [Agent Skills](https://docs.claude.com/en/docs/agents-and-tools/agent-skills)
layout Claude Code uses, so your existing skills work as they are.

```sh
baton skill new deploy    # → .baton/skills/deploy/SKILL.md
```

```markdown
---
name: deploy
description: How to deploy this service to staging and production
---
# Deploying
1. `make build`, then `make deploy ENV=staging` …
```

### Built-in skills

Baton ships skills for engineering work and for UI work. Each owns one job and points to the
others where they meet.

**Engineering:**

| Skill | What it covers |
|---|---|
| `debugging` | One command that reproduces the bug, shrinking it, ranked falsifiable hypotheses, a minimal root-cause fix and a regression test that failed first; no guess-fixes |
| `test-driven` | Red/green/refactor in vertical slices, what makes a test worth keeping, mocking only at system boundaries, making flaky tests deterministic |
| `code-review` | For reviewers: no concrete failing case, no finding; severity groups, plain-English findings with `path:line` and a fix, an architecture and maintainability pass, and the `submit_review` verdict |
| `lean-code` | The least code that solves the task: reuse first, delete before adding, design key interfaces twice, deep modules over thin wrappers, refactoring in behaviour-preserving steps |
| `planning` | For the lead: a short spec with assumptions, only shape-changing questions, `plan_tasks` with deps, owned files and acceptance commands, disjoint files for parallel workers, review, merge and a retro |
| `shipping` | Focused commits, a PR description, a changelog line when users would notice, and the hand-off report back to the lead |
| `prototyping` | Throwaway spikes that answer one question: how to scope, label, contain, report and dispose of them |
| `writing-skills` | How to write a Baton skill: layout, frontmatter, `references/` files, agent-agnostic wording, and testing that workers pick it up |

**UI:**

| Skill | What it covers |
|---|---|
| `design-taste` | Avoiding generic design: a concept taken from the subject, one anchor reference for the brand language, plain specific copy (with a list of banned filler words), the tells that make a UI look machine-made and what to do instead, real assets over filler, and interface craft rules for shape, type, colour, layout, motion and accessibility |
| `visual-qa` | Screenshotting a web UI at 1440, 1024, 768 and 390 wide (Playwright, or headless Chrome / Edge on Windows, macOS and Linux), reading every image, the blockers to look for, root-cause fixes in at most two passes, and a findings + verdict report |
| `ui-evidence` | What a worker that changed UI hands back: before/after screenshot paths per width, the commands it ran with results, and what it did not verify |

They're embedded in Baton itself (nothing to install) and have the lowest precedence: a skill
folder with the same name anywhere below replaces the built-in one, so you can write your own
`.baton/skills/design-taste/SKILL.md` with your house style. `skills.builtin = false` hides them all.
Screenshots go under `.baton/shots/`, which `baton init` keeps out of git.

**How agents use them:**
- Workers see each skill's name and one-line description. They load the full text with the
  `load_skill` tool when they reach the work it covers, which keeps their instructions short.
- A skill can come with extra files (`references/*.md`, examples, templates). `load_skill(name)`
  lists them and `load_skill(name, file)` reads one, e.g.
  `load_skill("test-driven", "references/mocking.md")`. Built-in skills carry theirs inside the
  binary; folder skills read them from disk (never outside the skill's folder).
- When the lead spawns a worker without skills (and its role has none), `spawn_agent` answers with
  the skills that fit the task best, matched on each skill's description and its optional
  `keywords:` header list:

  ```markdown
  ---
  name: deploy
  description: How to deploy this service to staging and production
  keywords: [release, rollout, staging]
  ---
  ```
- This works with every agent (Claude, Codex, OpenCode, Gemini, …), not just Claude.
- Agents that can't use Baton's tools get the full text of their assigned skills up front.

**Where Baton looks:**

When two skills share a name, the lower row wins.

| Folder | When |
|---|---|
| built in | `skills.builtin = true` (default) |
| `~/.claude/skills/` (yours) | `skills.claude_user = true` |
| `~/.config/baton/skills/` | always (yours, every project) |
| `.claude/skills/` (the project's) | `skills.claude = true` (default) |
| `.baton/skills/` | always (commit them to share) |
| any folder | `skills.dirs = ["tools/skills"]` |

### Installing skills from git

```sh
baton skills add acme/agent-skills                 # every SKILL.md in github.com/acme/agent-skills
baton skills add acme/agent-skills#v2 --path skills/release --name release
baton skills add https://git.example.com/skills.git --global
baton skills                                       # source, pinned commit, "modified locally"
baton skills update [name]                         # fetch again, show what changed, ask
baton skills remove <name>
```

`baton skills add` takes a git url, `owner/repo` (GitHub) or a local folder, with an optional `#ref`
(branch, tag or commit). It fetches that one commit into a cache, finds every `SKILL.md` (or the one
under `--path`), and shows what it would install: names, descriptions, files, and any scripts. Nothing
is written until you say yes (`--yes` for scripts and CI). Baton never runs a skill's scripts; they are
listed because agents could be told to.

Skills go to `.baton/skills/` (the default, `--project`) or `~/.config/baton/skills/` (`--global`),
and are pinned in a lock file next to them (`.baton/skills.lock` or `~/.config/baton/skills.lock`):
the url, the ref, the commit it resolved to, the folder in the repository, and a hash of what was
installed. `baton skills` shows "modified locally" when the folder no longer matches the hash.
`baton skills update` fetches the ref again (or `--ref <new>`), lists the files added, removed and
changed, and asks before replacing the folder; local edits are replaced, and it says so.

Installed project skills are repository content. In a freshly cloned repo, the skills its
`.baton/skills.lock` lists load only after `baton trust` (like the project's commands and plugins),
pinned by their content: an edit, yours or upstream's, needs trusting again. What you install
yourself is trusted at install. Skill folders that aren't in the lock load as before.

In the app, `/skills` is the gallery: every skill grouped by where it comes from, with the pinned
commit of installed ones. `/skills add <source> [--path <dir>] [--name <name>] [--global]` shows the
same preview; `/skills confirm` installs exactly that commit, `/skills cancel` drops it, and
`/skills remove <name>` uninstalls one. Installing works only in Baton's own terminal app, never from
the web view, MCP clients or schedules.

### Sharing a team

```sh
baton team export frontend -o frontend.team.json   # one portable JSON file (stdout without -o)
baton team import frontend.team.json               # shows what it adds, asks (--yes for scripts)
```

The file carries the `[teams]` entry, the roles it uses (yours; built-in roles stay out), the skills
those members and roles need, and the `[agents.<name>]` profiles the members run on. Skills installed
from git travel as their pinned source (url, ref, commit, folder); hand-written ones travel as their
text (binary files are left out, and the export says so). Secrets never leave: `env` values, keys
that look secret (api keys, tokens, passwords), `cmd:` and `keychain:` references and token-shaped
strings are written as `[REDACTED]`.

On import, skills go through the same path as `baton skills add`: fetched at the exported commit,
written to `.baton/skills/`, pinned in `.baton/skills.lock` and trusted, since you confirmed them.
Roles go to `.baton/roles/`, the team and profiles to `.baton/config.toml`. Redacted values are left
out for you to fill in, a profile you already have is kept as is, and anything that runs commands (a
profile's command, args or env, a role's acceptance check) still waits for `baton trust`.
## Team notes

Team notes are opt-in: turn them on with `baton features notes on`.

When an agent learns something the next one should know, it calls `note`:
- "integration tests need DB_URL";
- "the API uses snake_case";
- "never run `make clean`, it wipes the fixtures".

Notes go into `.baton/notes.md`, and every new worker starts with the latest ones (`notes.max`,
default 30). Agents search all of them with `recall`.

- **Review findings** are saved too. When a reviewer asks for changes, the finding becomes a note,
  so the next worker doesn't repeat the mistake (`notes.reviews`).
- **Add your own:** `/notes add <text>` in the app or `baton notes add "…"`. Edit the file freely:
  it's plain Markdown, one bullet per note.
- **Turn them on:** `baton features notes on`, `/features notes on`, or `features.notes = true`.

## Learning from corrections

When you correct the team, Baton offers to turn the correction into a rule, so the next agent gets it
right the first time. It notices:

- telling an agent off: "no, don't …", "stop adding …", "always / never …", "I told you …", "… instead of …";
- interrupting an agent and redirecting it ("actually, use the existing Button");
- "remember …" / "from now on …";
- editing a message you queued for an agent;
- denying an approval and saying why (<kbd>r</kbd> in the inbox, **Deny, saying why…** in the web view,
  `/deny <why>`); the agent is told the reason too;
- rejecting a hunk of a worker's diff;
- requesting changes in a review, or rejecting the plan with notes.

A card shows up in the inbox (and a line in the lead pane): **Turn this into a rule?** with the proposed
text, your words, the agent and the file. The text comes straight from what you said (fillers dropped,
"stop adding X" becomes "Don't add X"); a rejected hunk becomes "In `file`, keep `old`: the user rejected
changing it to `new`". The lead is told about each offer and may reword it with `propose_rule(text,
target)` so it covers the class of cases, not just this one. You confirm:

| Key | Target | Where it goes |
|---|---|---|
| <kbd>n</kbd> | team note | `.baton/notes.md` (new workers read it when team notes are on) |
| <kbd>s</kbd> | project skill | appended to a hand-written skill in `.baton/skills`, or `.baton/skills/house-style/SKILL.md` (created on first use; every new worker gets it) |
| <kbd>r</kbd> | house rule | `[rules]` in `.baton/config.toml`, comments kept: a `commit_forbid` / `commit_require` pattern or a `forbid_paths` entry. Only for mechanical corrections ("never put Co-Authored-By in commits", "don't touch package.json"). It holds for the next worker at once and is listed in its "House rules" block |
| <kbd>e</kbd> | | edit the text first |
| <kbd>x</kbd> | | dismiss: nothing much like it is offered again |

The feed says `learned: …`. `/learned` lists every rule learned in this project with its date, where
it went and the correction it came from; <kbd>u</kbd> undoes one (it comes out of the notes file,
the skill or `[rules]`). In the web view: **Learned from your corrections…** in the inbox. Everything
is recorded in `.baton/learned.json`. Turn the offers off with `learn.offer = false`, or keep them but
don't tell the lead with `learn.lead = false`.

## Saved teams

Start the same group of workers with one command:

```toml
[teams]
frontend = [{ role = "frontend", adapter = "claude" }, { role = "tester", adapter = "codex" }, { role = "reviewer" }]
audit = [{ role = "security", count = 2 }, { role = "researcher" }]
```

`/team frontend` starts them and tells the orchestrator they're ready.
`/team frontend "rebuild the settings page"` hands it the task too.

