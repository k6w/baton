---
name: shipping
description: "Finish a task so the lead can merge it without guessing. Focused commits with clear messages, a PR description, a changelog line when users would notice, and the final hand-off report (what changed, how it was verified, what was not done). Use when wrapping up any task."
keywords: [commit, commits, git, pr, pull request, changelog, release notes, ship, hand off, handoff, report, done, finish, wrap up, summary]
---
# Shipping

The last five minutes decide whether your work is merged in one step or bounced back. The lead sees
your report and your diff, not your reasoning.

## 1. Before you call it done

- Run the task's acceptance command and the relevant test suite, linter and type checker. Read the
  output; "it compiled" is not "it works".
- Look at your own diff (`git diff`, or `my_changes`): remove debug prints, scratch files, commented-out
  code, unrelated formatting, and edits outside the files you owned.
- Release file claims you no longer need (`release_files`).
- Don't push or merge unless the lead told you to; Baton merges worktrees.

## 2. Commits

- One logical change per commit. A refactor, a behaviour change and a formatting sweep are three
  commits, not one.
- Stage files by name; never sweep in everything (`git add -A`) because worktrees collect stray
  files.
- Message: a short imperative subject (about 50-70 characters: "Reject expired tokens in session
  check"), a blank line, then why the change was needed and anything surprising, wrapped at ~72.
  Mention the root cause for bug fixes.
- Follow the project's conventions (conventional-commit prefixes, ticket ids) if it has them, and any
  rules about trailers the user or project set.
- Never commit secrets, `.env` files, credentials or large generated artefacts.

## 3. PR description (when a PR is wanted)

```
## What
<one or two sentences: the behaviour that changed, for whom>

## Why
<the problem or request; link the issue if there is one>

## How
<the approach in a few bullets; any interface or data change; anything a reviewer should look at first>

## Verified
<commands run and their result; screenshots for UI>

## Not done / risks
<follow-ups, known limits, anything you could not check>
```

## 4. Changelog line

Add one when a user of the project would notice the change (a feature, a fix they'd hit, a breaking
change, a new flag). Match the file's existing format and section. Write it for users, not
developers: "Login no longer fails for emails with a plus sign", not "fix regex in validateEmail".
Breaking changes say what to do instead. Skip it for internal refactors and test-only work.

## 5. The hand-off report

Your final message goes to the lead. Keep it short and in this order:

```
Done: <one sentence>
Changed: <files or areas, one line each, with what changed>
Verified: <exact commands> -> <result>; <the test that covers the change>
Commits: <hash subject>
Not done: <anything skipped, failing or out of scope, and why>
Notes for the lead: <decisions you made, interface changes others depend on, follow-ups>
```

Rules for the report:

- Say plainly what failed. A partial result clearly labelled is more useful than a success that isn't.
- Separate what you ran and saw from what you believe.
- No essay about your process; the diff shows the what, the report says whether to trust it.
- Role-specific reports extend this one (UI work adds the evidence from `ui-evidence`; bug fixes add
  the cause from `debugging`).
