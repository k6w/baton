# Skill review checklist

## Discovery

- [ ] The name is the job, lowercase, dashes only.
- [ ] The description says what it does and when to use it, in words a task would contain.
- [ ] Keywords add synonyms the description lacks (not the same words again).
- [ ] It would not be suggested for unrelated work (test with one task it should not match).

## Content

- [ ] The first paragraph states the most important rule.
- [ ] Steps are in the order the work happens; each is actionable.
- [ ] Every rule that isn't obvious carries its reason in a clause.
- [ ] Commands and paths are real and were run at least once.
- [ ] It tells the worker what to report back to the lead, and in what shape.
- [ ] Uses Baton's tools where they fit: claim_files, send_message, submit_review, acceptance commands,
      $PORT for servers, worktrees (no pushing or merging unless told).
- [ ] No vendor-specific tool syntax; any agent CLI could follow it.
- [ ] No overlap with another skill; cross-references by skill name instead.

## Size

- [ ] SKILL.md fits on a few screens (~150 lines). Long tables, templates and examples live in
      references/ and are named from the body with the exact load_skill call.
- [ ] Each reference file covers one topic and makes sense on its own.

## Behaviour (run, don't assume)

- [ ] A fresh worker given a matching task loaded it unprompted.
- [ ] A worker that loaded it followed the steps; where it didn't, the wording was fixed.
- [ ] Re-ran after the fix and the behaviour changed.

## Common failures

| Problem | Fix |
| --- | --- |
| Never loaded | Description too abstract; use the task's own words |
| Loaded for everything | Description too broad; say when *not* to use it |
| Followed literally into absurdity | Rules lack their reasons; add the why |
| Ignored halfway | Too long; move material to references/ |
| Contradicts another skill | Give the topic to one skill, point to it from the other |
