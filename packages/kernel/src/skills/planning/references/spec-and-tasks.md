# Spec and task templates

## Spec (for yourself and the plan the user sees)

```
Goal: <one sentence: who gets what>
In scope: <bullets>
Out of scope: <bullets: what you deliberately won't do>
Done when: <observable behaviour, and the commands that prove it>
Assumptions: <decisions you made without asking; the user can veto them>
Risks: <migrations, public API changes, slow or flaky areas>
Interfaces: <shared types / signatures / routes that several tasks depend on>
```

Keep it under a screen. If it grows past that, the request is probably several plans.

## Task (one plan_tasks entry + its spawn_agent brief)

```
id: auth-login
title: Login route with session cookie
deps: [auth-types]
files: [src/auth/login.ts, src/auth/login.test.ts]
acceptance: bun test src/auth/login.test.ts && bunx tsc --noEmit
```

Brief for the worker:

```
Goal: POST /login checks the password and sets a session cookie.
Context: sessions use src/auth/session.ts (createSession(userId) -> token); the user type is in
  src/auth/types.ts from task auth-types. Passwords are argon2 hashes.
You own: src/auth/login.ts and its test. Don't edit session.ts; message the lead if it must change.
Done: the acceptance command passes; wrong password gives 401 without saying which field was wrong.
Report: what changed, the test you added, the command results, anything not done.
```

## Checks before you dispatch

- [ ] every task has files, and parallel tasks share none
- [ ] every acceptance command would fail today and can pass after the task
- [ ] deps form a DAG with as many tasks ready at once as are truly independent
- [ ] shared interfaces are written down once and referenced by every task that uses them
- [ ] each brief makes sense to a worker that has never seen this conversation
- [ ] the role and tier match the work (reviewers and researchers are read-only)

## Splitting heuristics

- Split by behaviour a user could observe, not by layer.
- Put prep work that makes the rest easy first ("make the change easy, then make the easy change").
- Tests belong to the task that writes the code, not a separate "write tests" task, unless the work
  is purely adding coverage.
- A task you can't write an acceptance command for is not understood yet; research it first (a
  read-only researcher, or a `prototyping` spike).
