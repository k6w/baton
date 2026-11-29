# Baton on GitHub

Comment `/baton <task>` on an issue or a pull request and a headless Baton run does the work in GitHub
Actions: it opens a pull request for an issue, pushes commits to a pull request, and answers review
comments. It runs as a GitHub Action in your repository, on your runners and your API keys. There is
no hosted service.

## Setup

```sh
baton github init            # writes .github/workflows/baton.yml
```

Options: `--secret anthropic|openai|both` (which key the workflow passes, default both),
`--follow-reviews` (see below), `--ref owner/repo@ref` (pin the action, for example to a release tag),
`--force` (overwrite).

Then:

1. Add the agent's API key as a repository secret (**Settings → Secrets and variables → Actions**):
   `ANTHROPIC_API_KEY` for the `claude` agent (and the `baton` agent on Anthropic models), or
   `OPENAI_API_KEY` for `codex` (and the `baton` agent on OpenAI models).
   A Claude Pro/Max/Team subscription login **can't** be used in CI. Anthropic's terms keep
   subscription credentials to Claude Code and Anthropic's apps (see
   [agents.md → Signing in](agents.md#signing-in-and-your-claude-subscription)). Use an API key.
2. Commit the workflow file to the default branch. Comment-triggered workflows only run from there.
3. Optional: under **Settings → Actions → General**, allow "GitHub Actions to create and approve pull
   requests". Without it, issue runs push the branch but can't open the PR.

The workflow `init` writes:

```yaml
on:
  issue_comment: { types: [created] }
  pull_request_review_comment: { types: [created] }
  pull_request_review: { types: [submitted] }
permissions:
  contents: write        # push the branch / PR commits
  pull-requests: write   # open PRs, reply to review comments
  issues: write          # reply on issues and PR conversations
jobs:
  baton:
    runs-on: ubuntu-latest
    steps:
      - uses: k6w/baton@main
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          timeout-minutes: 45
          max-cost-usd: 5
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

## What each comment does

| Where you comment | What Baton does |
|---|---|
| An issue: `/baton fix this and add a test` (or just `/baton`) | Checks out `baton/issue-<n>` (created from the default branch, or the existing branch for a follow-up), runs the task with the issue's title and body as context, commits, pushes and opens a PR with `Closes #<n>`. Then it replies on the issue with a summary. |
| A pull request's conversation: `/baton rename q to query` | Runs on the PR's head branch, pushes the new commits to it, and replies with the summary. |
| A line in the diff (review comment): `/baton use the shared helper here` | Same, with the file, line and diff hunk in the task. The reply goes in that comment's thread. |
| A review whose body has `/baton …` | Runs with the review's text as the task. |
| A review requesting changes on a `baton/*` branch, with `follow-reviews: true` | Runs a follow-up with the review body and its line comments as the task. No `/baton` needed. |

`/baton` has to start a line. Quoted lines (`> /baton`) and code blocks don't trigger a run. Baton
reacts with 👀 when it starts. The reply lists what changed (files, +/- lines), the checks it saw run
(tests, type checks, linters, each marked pass or fail), the cost, the pushed commits, the PR link and a
link to the job log.

When a run fails or times out, Baton replies with the reason and the last 40 log lines (redacted) in a
collapsed block, and the job fails.

## Inputs

| Input | Default | |
|---|---|---|
| `github-token` | (required) | `secrets.GITHUB_TOKEN` |
| `timeout-minutes` | `45` | Wall-clock budget for the Baton run. Set the job's `timeout-minutes` above it. |
| `max-cost-usd` | `5` | `budget.run_usd`: Baton stops giving out new work at the cap. |
| `max-agents` | `4` | Most agents at once (`budget.max_agents`); workers never need approval to spawn. |
| `autonomy` | `auto` | Agents edit and run commands on their own. Anything that still asks (destructive commands) is denied. |
| `agent` | project config | The lead's adapter (`claude`, `codex`, `baton`, …). |
| `follow-reviews` | `false` | Change requests on `baton/*` branches start a follow-up. |
| `trigger` | `/baton` | The comment command. |
| `branch-prefix` | `baton/` | Prefix for issue branches. |
| `draft` | `false` | Open PRs as drafts. |
| `trust-project` | `true` | Apply the repository's `.baton/config.toml` (house rules, acceptance checks, plugins) without a separate `baton trust`. |
| `baton-version` | latest | Release to install. |

Outputs: `pull-request` (URL, for issue runs) and `cost-usd`.

Your project's `.baton/config.toml` applies as usual. [House rules](configuration.md) (formatter,
checks, `forbid_paths`, `max_diff_lines`) and acceptance checks are enforced on every worker result.
Keep agent settings for CI there, or in `BATON_*` environment variables on the step.

## Security model

- **Only people with write access.** The commenter's permission is checked with
  `GET /repos/{owner}/{repo}/collaborators/{user}/permission`. Only `write`, `maintain` and `admin`
  can start a run. The payload's `author_association` isn't trusted on its own. Comments from anyone
  else are ignored without a reply, so outsiders can't use replies to spam the thread.
- **Bots are ignored**, including Baton itself. Pushes made with `GITHUB_TOKEN` don't trigger other
  workflows, and Baton's own comments break any line that starts with `/baton`, so a run can't
  trigger another run.
- **No fork code with secrets.** A pull request whose head branch lives in a fork is refused with a
  short reply. Its code is untrusted and the job holds your API keys. The action exits immediately on
  `pull_request_target`, `pull_request` and `workflow_run`. Don't add those triggers.
- **Redaction.** Every comment, PR body and log line Baton writes goes through Baton's secret
  redaction (API keys, GitHub tokens, private keys, credentials in URLs, `key=value` secrets). GitHub
  also masks the values of `secrets.*` in logs.
- **Bounded runs.** Each run has a time budget (`timeout-minutes`), a spend cap (`max-cost-usd`) and
  an agent cap (`max-agents`). Approvals are answered "no" in CI, so nothing waits on a human.
- **Least privilege.** The workflow asks for `contents`, `pull-requests` and `issues` write and nothing
  else. Baton pushes only to `baton/issue-<n>` or to the same-repository PR branch that was
  commented on.

## Examples

```text
/baton fix this and add a regression test
```

```text
Looks right, but
/baton split the parser out of main.ts and keep the public API unchanged
```

On a line in a Baton PR's diff:

```text
/baton this should use the existing retry helper in src/net.ts
```

## Running it elsewhere

`baton github action` is the entry point the action runs. It reads `GITHUB_EVENT_NAME`,
`GITHUB_EVENT_PATH` and `INPUT_*` like any action, so a self-hosted runner works the same way.
Use `runs-on: [self-hosted]` with Baton already installed.
