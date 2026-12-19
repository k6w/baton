# Workspaces, merging & reviews

Parallel agents editing one working tree overwrite each other. Baton gives every **worker** its own git
worktree and lands their work through a merge queue. Only the orchestrator works in your project directly.

```
your project (working tree, your index untouched)
   ▲ merge = 3-way (git merge-tree) against the project *as it is now*, applied as a patch
   │
   ├── ~/.local/state/baton/worktrees/<project>/codex-1   branch baton/<run>/codex-1
   ├── …/claude-1                                         branch baton/<run>/claude-1
   └── …/opencode-1                                       branch baton/<run>/opencode-1
```

## Lifecycle

1. **Spawn.** The worker gets a worktree branched from a snapshot of the project *including your uncommitted
   changes*, so it starts from exactly what you see.
   - Dependency folders (`node_modules`, `.venv`, `vendor`) are symlinked in, and `.env` files are copied.
   - `workspace.setup` runs once in the new worktree, if set.
   - Worktrees live outside the repository, so test runners and file watchers in your project never see them.
2. **Work.** After each edit or command, Baton recomputes the worker's changes and shows them on its card (`⎇ 3 files +12 −4`).
   - If two workers' changes overlap, Baton checks them with `git merge-tree`.
   - When they truly conflict, both cards show `▲ conflicts with …` and the orchestrator is told **before** anyone tries to merge.
   - When two busy workers change the **same lines**, one of them is paused until the other's work is merged
     (see [Conflict prevention](#conflict-prevention)).
3. **Review** (optional or required). `request_review` (the orchestrator tool), `/review <agent>` or `r` in the Changes overlay starts the review.
   - Baton spawns a reviewer from a **different vendor** (Codex reviews Claude's work, Claude reviews Codex's, …) inside the author's worktree, with the full diff in its prompt.
   - The reviewer answers with `submit_review(approve | changes_requested, notes)`.
   - "Changes requested" goes back to the author as a task; the verdict goes to the orchestrator.
   - The reviewer's model and effort are `workspace.reviewer_model` and `workspace.reviewer_effort` (empty = the agent's
     defaults), next to `workspace.reviewer`. See [configuration](configuration.md#reasoning-effort).
4. **Merge.** `merge` (the orchestrator tool), `/merge <agent|all>` or `m` in the Changes overlay or diff view:
   1. Runs `workspace.verify` in the worktree, if set. If it fails, nothing lands.
   2. Commits the worker's changes on its own branch.
   3. Three-way merges them against a **fresh snapshot of your project**, so your own edits made in the meantime are preserved.
   4. Applies the result to your working tree. Your index and your branch are never touched: you review and commit the result yourself.
5. **Conflicts.** If the merge conflicts, run `sync <agent>`. It brings the project's current state into the worker's
   worktree, with conflict markers, and asks the worker to resolve them. Then merge again.
6. **Cleanup.** When an agent ends, its worktree folder is deleted (`workspace.cleanup = "merged"`, the default; `"always"`
   too; `"never"` keeps folders). Unmerged work isn't lost: it is committed to the agent's branch as a `baton wip: …`
   commit first, and resuming the run checks it out again. Branches with unmerged work stay. Once a worker's work is
   merged, the worker is stopped on its own (`workspace.kill_merged = true`); `/undo` still works.

## House rules

Rules that live only in a prompt get skipped: a worker forgets the full lint run, or adds a
`Co-Authored-By:` trailer you don't want. `[rules]` in `.baton/config.toml` makes Baton enforce them itself:

```toml
[rules]
format = "bunx biome check --write ."               # run in the worker's worktree first; its changes are kept
checks = ["bunx biome check .", "bunx tsc --noEmit"] # must pass, on top of the task's acceptance check
commit_forbid = ["^Co-Authored-By:"]                 # no commit message may match (any line)
commit_require = []                                  # every commit the worker made must match
max_diff_lines = 2000                                # optional cap on the change size
forbid_paths = ["bun.lock"]                          # globs the worker must not change
```

- **When a worker finishes**, Baton runs `format` and then every check in its workspace (each shows as a
  `House rules: …` tool call), and looks at the commits the worker created, the files it changed and the
  size of its change. This happens before the acceptance check, so the check sees the formatted code.
- **A failure sends the worker back** with the exact output, the offending commit (`commit 1a2b3c4d "feat: x":
  matches forbidden /^Co-Authored-By:/`) or the forbidden file. It shares the acceptance check's budget: two
  more tries. After that the lead gets a failed result saying `house rules failed: …`.
- **Merges check again.** A worktree whose commits, paths or size break the rules, or whose task label would
  put a forbidden pattern into Baton's own merge commit message, is refused with the reason. The lead's
  `merge(force: true)` doesn't skip this: it asks you in the inbox, and only your yes lands it (for exactly the
  state you were shown). A merge you start yourself (`/merge`, `m`) asks you the same way.
- The worker's playbook gets a short **House rules** block listing them. Results carry `house rules ✓ …`,
  shown as a `rules ✓` / `rules ✗` badge on the result in the TUI bus and the web view.
- `format` and `checks` are shell commands, so a repository's values only apply after `baton trust`. The
  commit and path rules only restrict, so they apply right away.
- `baton init` proposes rules from what the project uses (Biome, Prettier, ESLint, `tsc`, `cargo fmt` /
  clippy, Ruff, `go vet`) and trusts the commands it wrote itself.
- The lead and read-only workers (reviewers, researchers) aren't checked: they don't change the project.

## In the TUI

| | |
|---|---|
| card badge | `⎇ 2 files +9 −1 · review ✓`, `▲ conflicts with codex-2 a.ts`, `‖ waiting on codex-2` (paused by conflict prevention), `◐ verifying…`, `✓ merged`, `⚑ src/auth/**` (file claims) |
| status bar | `⎇ 7 unmerged` or `▲ 1 conflict` |
| `ctrl+d` Changes | every worker branch with its files, `+/−`, review and merge state · `enter` diff · `m` merge · `s` sync · `r` review |
| `d` on a focused card | that agent's diff (`m` merges from there) |
| diff view | `[` / `]` previous / next hunk · `a` accept the hunk · `x` reject it: it is reverted in the worker's worktree and the worker is told · `c` comment on a line, `C` send the comments |
| `ctrl+g` Task plan | the orchestrator's plan with states, owners and dependencies · `a` approve / `x` reject when a plan is proposed |

## File claims

Workers can call `claim_files(["src/auth/**"])` before they start editing. Another worker that tries to claim an
overlapping path is told who holds it. If a worker edits a claimed file anyway, it gets an immediate message
asking it to coordinate. Claims expire (30 minutes by default) and are released when the agent is removed.

## Conflict prevention

Predicting a conflict doesn't stop it: both workers keep going and someone untangles it at merge time. So when
the prediction shows two busy workers changing the same lines (overlapping hunks in `git merge-tree`, not just
the same file), Baton steps in:

1. **One yields.** Never the lead. Then, in this order: the one ranked lower in `conflict_priority`, the one
   whose file claim doesn't cover the code, the one that started editing there later.
2. **It is paused.** It gets a steering message: "Stop editing a.ts lines 10-14: claude-2 is changing the same
   code (…). Finish your current step, don't touch those lines, and wait — I'll tell you when it's merged."
   Its card shows `‖ waiting on claude-2` (TUI and web). An agent that can't take a steer mid-turn gets the
   message when its turn ends; with `conflict_interrupt = true` its turn is interrupted instead.
3. **The lead is told** (a note and a message), with both workers' overlapping hunks and the options: let the
   other finish and merge it (Baton then syncs the paused one), reassign the code, or merge both in either
   order and `sync` the second.
4. **It resumes.** When the other worker's work is merged, Baton syncs the paused worktree (the merged change
   comes in; conflict markers, if any, are handed to the worker to resolve) and resumes it with a note of what
   changed. It also resumes, without a sync, when the other change stops overlapping or the other worker stops.

Changes that touch the same file in different places are never paused. Neither are adjacent edits that
`merge-tree` calls a conflict without a shared line: those are only predicted, as before.

```toml
[workspace]
conflict_prevention = "pause"   # "warn": only tell the lead (with both hunks) · "off": prediction only
conflict_min_lines = 1          # overlapping lines before two edits count as the same code
conflict_interrupt = false      # interrupt a yielding agent that can't take a steer mid-turn
conflict_priority = ["backend"] # roles or agent names, highest first; unlisted rank lowest
```

Prevention needs `conflict_check = true` (the default).

## Task plans

The orchestrator records its plan with `plan_tasks` (ids, titles, dependencies, owned files, acceptance checks)
and links workers to tasks with `spawn_agent(task_id: …)`. Task states update as results come back.

A task can also say what "done" means:

| Field | Meaning |
|---|---|
| `done_when` | plain-language conditions ("the empty-input case returns 400") |
| `boundaries` | what the worker must not touch ("don't change src/api") |
| `evidence` | `"screenshots"`: the result must list screenshots that exist · `"none"`: no evidence needed, even for a UI role |

A worker spawned with `task_id` starts with a **Done means** block built from these and the acceptance check.
The plan view (`ctrl+g`) and the web plan show them. With `[features] ui_evidence` on (the default),
`frontend` and `visual-qa` workers and tasks with `evidence = "screenshots"` must end with an Evidence section
whose screenshot paths exist; Baton sends a result without them back once.

With `orchestrator.plan_approval = true`, `plan_tasks` waits for you:
- `ctrl+g` shows the plan.
- `/plan approve` lets the orchestrator dispatch.
- `/plan reject <why>` sends your notes back so it revises the plan.

## Spec-first

Before any code, the lead writes the spec and the acceptance tests; you approve both in one card; the tests are
then what every worker has to pass.

Turn it on for every task with

```toml
[orchestrator]
spec_first = true
```

or for one task with `/spec <task>`.

1. **The lead proposes.** It calls `propose_spec(spec_markdown, tests, acceptance_command)`: `SPEC.md` (goal,
   non-goals, assumptions, interfaces, acceptance criteria as concrete checks), the test files themselves
   (`[{path, content}]`, relative to the project) and the one command that runs them.
2. **The red run.** Baton writes the files into a scratch worktree (never your tree), runs the command once and
   throws the worktree away. The tests should fail. The card says how it went:
   - **red ✓**: they fail, as they should before the work exists;
   - **already PASS**: they test nothing new (flagged);
   - **maybe the wrong reason**: they fail, but the output looks like a missing command, no tests found or a
     test file that doesn't parse (flagged);
   - **skipped**: not a git repository, or the policy didn't allow the command.
   The command goes through the policy like an acceptance check.
3. **One decision.** The card is in the TUI inbox (`ctrl+a`) and the web inbox. It shows the rendered spec, the test
   files (collapsed; `t` opens them all, `1`–`9` one of them, highlighted), the red run and the command.
   - `a` (web: **Approve spec + tests**) approves spec and tests together.
   - `r` (web: **Request changes…**) puts `/spec changes ` in the composer: your notes go back to the lead,
     which revises and proposes again.
   - `e` opens `SPEC.md` in your `$EDITOR` (`ui.editor`, then `$VISUAL`, then `$EDITOR`). What you save replaces
     the card's spec; approve it when it reads right.

   `/spec approve [notes]` and `/spec changes <notes>` do the same from the prompt (and from the web, where `spec`
   is in `[remote] commands` by default).
4. **After approval.**
   - The files are written into the project and committed on their own (`baton: spec — <goal>`, with
     `git commit --only`: your other changes, staged or not, stay as they were). If the commit fails (a hook, say)
     they stay as uncommitted files; new workers' worktrees include them either way.
   - Every writing worker spawned from then on gets the approved command as its acceptance check (an explicit
     `acceptance` on the spawn or the plan task still wins), and plan tasks without one get it too.
   - `SPEC.md` and the test files join the house rules' `forbid_paths`: a worker that changes them gets its result
     sent back, and a merge that changes them is refused (or asks you, for a merge you start). Workers are told so
     in their prompt. Only a new spec the lead proposes and you approve replaces them.
5. **Green.** After merging, the lead calls `check_spec()`: it runs the command in the project (and notices a spec
   test that no longer matches what you approved). Green marks the spec done; the lead reports.

## The team's PLAN

Next to the task DAG, every run has one living markdown doc the whole team shares: the PLAN. It holds what
the task list can't: the goal, the approach, the decisions made on the way, the open questions, who does what,
and a log.

- **Seeded by the lead.** When the lead records its plan with `plan_tasks`, Baton writes the PLAN from it (the
  run's title as the goal, the tasks as the approach and as "Who does what"); the lead then fills in Goal,
  Approach, Decisions and Open questions. Assignments keep "Who does what" current. Anyone who reads it before
  there is a plan gets a fresh one with the same sections.
- **Every agent reads and updates it.** `plan_read()` returns the doc and its version; `plan_edit(section, text,
  base_version, mode?)` replaces a section (or appends to it with `mode: "append"`; a section that doesn't exist
  is added before the Log); `plan_note(text)` adds a timed, attributed line to the Log. Workers' playbooks point
  at it, and a new worker starts with the PLAN's summary (goal, approach, decisions, open questions).
- **No lost updates.** `base_version` is the version the agent read. If the section it writes (or the whole doc)
  changed after that, nothing is written: the agent gets the current doc and retries with the new version.
  Edits to different sections from the same version both land.
- **Attributed.** Every change records who made it, when, which section and the version it made.
- **Stored with the run**, in `.baton/run/plan/<run id>.json`, not in your repo. A resumed run carries it over.
  `/plan export` writes it to `PLAN.md` in the project when you want it there (a `PLAN.md` Baton didn't write is
  only replaced with `/plan export --force`).

In the TUI, `alt+n` (or `/planmd`) opens it rendered, each heading tagged with who changed it last; sections
changed in the last five minutes get a bar in that agent's color. `e` opens it in your `$EDITOR` (or `ui.editor`)
and saves it as your edit; if an agent changed it meanwhile, nothing is overwritten and `e` reopens your text to
merge. A layout preset can dock it: `dock = "plan"` (or `body = "plan"`) in `[ui.layouts.<name>]`. `/plan show`
prints it and `/plan note <text>` logs a line as you. In the web view the **Plan** tab renders it (read-only)
and lets you add a note to the Log; read-only share links can read it but not add to it.

## Flaky tests

Under load (several workers plus a full `bun test`) tests that pass alone can time out. `bun run test:ci`
runs the suite, reruns every failing test file alone, and labels each failure **FLAKY** (passed alone) or
**FAILING** (failed alone too). It exits non-zero only for FAILING tests (`--strict` also fails on flaky
ones), writes `.baton/test-report.json`, and keeps a count of flaky tests in `.baton/flaky-history.json`.
Pass-through args go to `bun test`: `bun run test:ci packages/kernel`.

Give workers the same behaviour by wrapping the acceptance check:

```toml
acceptance = "bun run test:ci"
```

For other test runners, name the command and a per-file rerun (`{file}` is replaced by the failing file):

```
bun scripts/test-flaky.ts --cmd "pytest -q" --rerun "pytest -q {file}"
```

Failures are recognised from `(fail) name` or TAP `not ok N - name` lines.

## Shipping with a merge train

When the work should land on GitHub one pull request at a time (instead of one PR for the whole run), the lead
has five tools. They use the GitHub CLI (`gh`, logged in with `gh auth login`) and the `github.remote` remote.

| Tool | What it does |
|---|---|
| `ship(agent \| branch, title?, body?)` | The worker's work (merged into the project or still in its worktree), or a branch, as **one commit** on a fresh `baton/ship-…` branch off `origin/<default>`. Pushes it and opens the PR; the body is the worker's result plus a **Verification** section (acceptance check, house rules, reviews, `workspace.verify`). Returns the PR number. Your working tree and branch are untouched. |
| `ci_status(pr)` | Every check with its state. For failed jobs, the lines that matter from the job log: bun `(fail)` lines with the assertion above them, `test:ci` FLAKY / FAILING verdicts, `tsc` and biome errors, `##[error]` annotations — and whether it looks **flaky**, **infra** (runner setup, install, network) or **real**. |
| `pr_update(pr)` | Merges `origin/<default>` into the PR branch and pushes. On conflicts it names the files and, when the worker that wrote the PR is still alive, hands them to it: the merge waits in a worktree for it to resolve the markers, and the next `pr_update(pr)` commits and pushes the fix. |
| `pr_merge(pr, force?)` | Squash-merges when every check passed, refuses otherwise. `force: true` asks **you** in the inbox; only your yes merges. |
| `train(prs)` · `/train 41 42 43` | Queues PRs and lands them one at a time in the background (below). `train()` / `/train` shows it, `/train stop` halts it after the current step. |

The train, for each PR in order: update it from the default branch, wait for its checks (polling with backoff, or
`gh run watch` when `gh` is installed), squash-merge it when green, then the next. A failure that `test:ci` calls
FLAKY, or one in runner setup / install / the network, is retried once (`gh run rerun --failed`); anything else —
a real failure, a second failure, a conflict, a refused merge, checks that never finish — stops the train and
messages the lead with the log excerpt. Progress shows as a note on the lead's card:

```
train: #41 ✓ merged · #42 ⏳ 2/3 ubuntu · #43 waiting
```

Guardrails: pushes are never forced and never go to the default branch, `gh pr merge` never gets `--admin` (branch
protection and repository rules still apply), it merges only the head commit it checked, and the generated commit
messages (the ship commit, the update merge, the squash) are held to the house rules' `commit_forbid`.
## Checkpoints

A crash, a restart or a session that can't be resumed would leave a worker with an empty context, rediscovering
its own progress from its worktree. Checkpoints keep "where I am" instead:

- Workers save one with the `checkpoint(note)` bus tool: goal, done so far, files touched, next steps, open questions.
- Baton asks for one every `workspace.checkpoint_every_s` seconds of busy time (default 300), when a turn ends with
  uncommitted work in the worktree, and when the context window is nearly full (85%). A busy worker gets a short
  steer; an idle one finds the request with its next message (it never starts a turn of its own).
- At the same moments Baton writes an automatic checkpoint from what it saw: the todo list, the head of the last
  message, the files changed. Agents that can't call tools (no MCP) get only these.
- They are kept per agent in `.baton/run/checkpoints/<agent id>.json` (the latest one it wrote, the latest automatic
  one, and the last 20). The card shows `ckpt 4m` (`auto` when Baton wrote it); the agent's own checkpoints appear in
  its feed and zoom. The lead reads one with `read_checkpoint(agent)`.
- When a worker comes back (a resumed run, waking from idle sleep, a hand-back after take-over, the restart after
  `baton update`) and its adapter resumes the native session, nothing changes. When it starts fresh instead (no
  resume support, or the session is gone), its first prompt opens with its latest checkpoint, its worktree's
  `git status` / diff stat / recent commits and its original task, so it continues rather than starting over.

`checkpoint_every_s = 0` turns the prompting and the automatic checkpoints off (the tool still works).

## Rewind

`/rewind <agent>` restores an agent's files to how they were before one of its turns. Baton takes a snapshot of
each agent's files before every turn (private git refs, skipped when nothing changed), in a git project.

- `/rewind <agent>` lists its turns.
- `/rewind <agent> <turn> [force]` restores the files to before that turn.
- `/rewind <agent> undo` goes back to before the last rewind.

Only files are rewound, not the conversation. The agent still remembers those turns, so tell it what you changed,
or use `/clear <agent>` for a fresh context. The lead, and any agent in `isolation = "shared"`, first gets a list of
every file to confirm, and files Baton didn't create are left alone. A prompt queued into a busy agent starts its
turn with no snapshot.

```toml
[workspace]
rewind = true        # false turns snapshots off
rewind_keep = 50     # snapshots kept per agent
```

## Undo and clean-up

`/undo` (or `u` in Changes) takes a merge back off the branch while it is still the tip. The undo record is
kept in the event log and its commits are pinned under `refs/baton/undo/`, so undo still works after a restart
or a resumed run. The last 20 merges are kept.

Worktree folders are removed when their agent ends. Work that isn't merged is first committed to the agent's
branch (`baton wip: …`), and resuming the run checks it out again. Cloned dependency folders are removed with them.
`workspace.cleanup = "never"` keeps the folders.

To see and free what Baton keeps on disk, run `baton clean` (`--dry-run` to only look, `--all` for every project,
`--yes` to skip the question), or `/clean` in the app. The daemon sweeps on its own too. How long each kind is kept is in
[`[storage]`](configuration.md#storage-and-clean-up). Anything with unmerged work is kept and listed.

## Opting out

`workspace.isolation = "shared"` makes every agent edit the project directly, the way most multi-agent tools
work. There's no merge step then, so keep the agents' files disjoint. Folders that aren't git repositories always
use shared mode.
