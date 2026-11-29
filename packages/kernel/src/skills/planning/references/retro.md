# Retro after a plan

Short and concrete: the goal is a better environment for the next run, not a report card.

## Look at

- **Briefs**: which worker asked questions, went out of scope or redid work? What was missing from its
  task text?
- **Files and conflicts**: any merge conflicts or file-claim clashes? Which split would have avoided
  them?
- **Acceptance**: did any command pass while the work was wrong, or fail for reasons unrelated to the
  task? Fix the check, not just the result.
- **Reviews**: did a review catch something a check could catch automatically (a lint rule, a type, a
  test)? Did a reviewer miss something that later broke?
- **Finding things**: where did workers spend a long time searching? A short pointer in the README or a
  team note would save it next time.
- **Cost and size**: were tiers right? Too many parallel workers for coupled work?

## Act

- Durable project facts (commands, gotchas, conventions): `note` them.
- A recurring mistake that a tool could catch: propose the check (lint rule, test, CI step) to the user.
- A recurring kind of work: propose a project skill (`writing-skills`) or a role in `.baton/roles/`.
- Tell the user, in a few bullets, what you'd change and what needs their decision. Don't edit their
  global configuration on your own.
