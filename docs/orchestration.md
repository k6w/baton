# Running a team: reviews, polls, schedules and forecasts

Baton has features that help a whole team of agents finish work, not just start it. This page
covers each one: what it does, how to turn it on, and what you see.

## Results that are really finished

Sometimes a worker starts the test suite in the background, then ends its turn with "waiting
for the test run to finish". That isn't a result yet. Baton spots this in two ways:

- the worker started a background job (`run_in_background`) that hasn't ended, or its agent
  reports one still running at the end of the turn;
- its summary ends by saying it is still waiting or running.

Baton holds that result back and tells the worker once: *your background job is still running,
wait for it, then report your final result*. If the next result still reads as unfinished, it
goes to the lead marked **⚠ PROVISIONAL**, so the lead asks before acting on it.

To turn it off: `[workspace] background_nudge = false`.

## Review until approved

With a review loop, a worker's result doesn't go straight to the lead:

1. A reviewer checks the work. Baton picks a different vendor when one is installed, or else the
   same agent on a different model.
2. If the reviewer asks for changes, its notes go back to the author, who fixes them and
   finishes again.
3. Steps 1 and 2 repeat until the reviewer approves, or until `max_rounds` rounds have run.
4. The lead gets **one** result: the author's last result, with the verdict history on top.

```
result ok (+42 −7)
## Review loop: APPROVED in round 2/3
- round 1 · codex-1: changes requested — handle the empty input case
- round 2 · codex-1: approved — looks right
```

To use it for one worker, the lead passes `review: true` to `spawn_agent`. To use it for every
writing worker the lead starts, add this to `.baton/config.toml`:

```toml
[workspace]
review_loop = { max_rounds = 3 }   # enabled = false turns it off again
```

A worker spawned with `review: false` is left out of the configured loop. If a reviewer ends its
turn without a verdict, Baton reminds it once. A verdict written in its summary ("Verdict:
APPROVED") also counts. If there is still no verdict, the result goes out marked **NO VERDICT**.

## Poll the team

`/ask-all <question>` sends the same question to every live worker and puts their answers side
by side. Use it for decisions ("zod or valibot?", "is this safe to ship?"), not for code; that's
what Compare is for.

```
/ask-all which caching layer should we use?
/ask-all --agents codex-1,claude-2 is the migration reversible?
/ask-all --fresh 3 --adapters claude,codex,gemini what is the root cause of #812?
```

- Every agent answers in its next turn, after any work it already has in progress. While it
  answers, its access is **read-only**: Baton refuses edits.
- `--fresh n` starts n new read-only agents just for the poll and stops them afterwards.
- `/ask-all` returns at once. When the answers are in, they show up as one note: a table with each
  answer's first line, then each answer in full.

The lead has the same feature as the `poll_team` tool. Scripts use the `team.poll` control
method.

## Team templates

```
/team save web          the workers running now, and the recipe you used, saved as "web"
/team                   your saved teams, each with its track record
/team web add a login page    start the team; the lead gets the task (through the saved recipe)
/team remove web
```

The team is written to `[teams]` in `.baton/config.toml` on a single line. Identical workers are
folded into one entry with a `count`:

```toml
[teams]
web = [{ role = "frontend", adapter = "claude", model = "opus", recipe = "implement-review" }, { role = "tester", adapter = "codex", count = 2 }]
```

The list shows each team's score: the success rate and cost per success of its members, taken
from the project's scorecards. That's the same data `pick_agent` uses.

## Forecasts

Baton works out, as the run goes:

- **an ETA for each agent**, from how fast its todo list is getting done. It's blended with how
  long that kind of agent took in earlier runs: the more progress an agent shows, the more its
  own pace counts.
- **the spend rate** in $/h over the last 10 minutes, and a **projected total**: what's spent so
  far plus what the busy agents will spend before they finish.

With `budget.run_usd` set, the lead gets one warning **before** the budget runs out. The warning
comes at `budget.warn_at` (80% by default), or earlier if the current rate would use up the
budget within `budget.forecast_warn_min` minutes (15 by default). Baton still stops new work when
the budget itself is reached.

For clients, the numbers are on the run state: `state.forecast` covers the whole run and
`state.etaOf(agentId)` gives one agent. `formatEta` and `formatForecast` turn them into short text
like `~6m` and `$1.20/h · ~$3.40 of $10`.

## While you were away

`run.digest { since }` sums up what happened since a moment: merges, failures (with why), results,
reviews and cost. It also lists what is waiting on you right now: questions, approvals, a plan.

```
In 18 min: 2 merged · 1 failed (codex-2: acceptance ✗ `bun test`…) · $0.84 · 1 question waiting
```

The kernel's `digest(events, since)` is pure, so the TUI and the web view can show the same card.

## Plan mode

An agent in plan mode reads and plans, and changes nothing until you approve its plan. Use it when you want to see
the approach before any edit happens.

- Start a worker in plan mode with `/spawn <role or agent> --plan`, or let the lead pass `spawn_agent` `mode: "plan"`.
- `defaults.mode = "plan"` makes every new worker start that way.
- The plan waits in your inbox. Approve it, or send notes back. In the app, `/plan <agent> approve` and
  `/plan <agent> changes <notes>` do the same, and `/plan <agent> on|off` switches the mode for a running agent.
- Claude uses its own plan mode. Other agents are held read-only by Baton's policy. The card shows `PLAN` until you
  approve, and the mode survives a resume.

## Forks and revive

- **`/fork <agent> [task…]`** starts a new agent from another agent's conversation and its current files. The original
  keeps working. Claude Code, Codex and the Baton agent can be forked; the others say so. Use it to try a second
  approach from the same point.
- **`/revive <agent>`** brings an exited or sleeping worker of this run back with its session and worktree, including
  work saved on its `baton wip:` branch. The lead comes back with `/resume` instead.

See [the terminal app](tui.md#one-agent-at-a-time) for the other one-agent commands.

## Scheduled and chained runs

```
/schedule "every weekday 9:00" /recipe implement-review triage new issues
/schedule every 30m @codex-1 status?
/schedule "in 20m" /merge all
/schedule "30 8 * * 1-5" /issue 42        a cron line: minute hour day month weekday
/after codex-1 /spawn reviewer review what codex-1 changed
/schedule list
/schedule cancel s3
```

- A command can be any line you could type: a `/command`, `@mentions`, or a task for the lead.
- Times can be `every weekday 9:00`, `every day 18:30`, `daily 9am`, `every mon,thu 10:00`,
  `hourly`, `every 30m`, `in 20m`, `at 18:30`, or a cron line. Times are local.
- `/after <agent>` runs the command once that agent next reports. That's its result if someone
  dispatched it, otherwise the end of its turn.
- Schedules are kept in the project's state, so they survive a daemon restart. A one-off that
  came due while Baton was down runs once at the next start. A repeating schedule just carries on
  from now.

## The HTML run report

`baton export <run> --format html` writes a single page you can share. It has no scripts and no
external files, and it works in light and dark mode. It shows:

- the run in numbers: agents, duration, cost, lines, merges, results, reviews;
- a **timeline** with one lane per agent: turns (failed ones in red), results ●, merges ⎇,
  reviews ◇, time spent waiting on approvals ◆, and errors ✗;
- a card per agent with its role, model, cost, tokens, changes and final result;
- costs per agent, files changed per agent (merged or not), every result and review;
- the full transcript, folded away until you open it.

Secrets are redacted unless you pass `--no-redact`. The footer says whether the page was redacted.
