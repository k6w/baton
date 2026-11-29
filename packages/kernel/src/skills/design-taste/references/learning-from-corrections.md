# Turning the user's corrections into project rules

Goal: the next agent, who wasn't here, gets it right the first time. Only the user's taste goes in;
never add a rule because it seems like good practice.

## 1. Collect

Read the session from the start. Corrections come in five forms:

| Signal | Example | What it gives you |
|---|---|---|
| Explicit | "No, a soft shadow, not a border" | the rule, often with the reason |
| Silent edit | the user changed `duration: 400` to `180` in your file | your default was wrong; their value is the rule |
| Repeated nudge | "smaller" → "still too big" → "ok" | the final value, not the steps |
| Rejection | "undo that", choosing option B over A | what not to do; reason usually missing |
| Confirmed odd choice | "yes, keep the icon outside the button" | a decision a fresh agent wouldn't repeat |

For each: the user's words (or the diff), what you did, what they wanted, and any reason given.
Skip functional bugs, one-off content ("the headline says Pricing") and misunderstandings of the task.

## 2. Filter

- Would a fresh agent building a *different* component in this repo make the same mistake? If not, skip it.
- Is there already a rule? If it says the same thing, it failed: make it stricter (a number, a
  token, "never") instead of adding a duplicate. If it contradicts, show both and let the user pick.
- Can a code check find violations (banned value, raw hex instead of a token, forbidden property)?
  Then propose a lint rule or test too, and keep a one-line rule for the reason.
- Did the user say it applies to all their projects? Ask where their global rules live; otherwise
  it's a project rule.

## 3. Generalise to the right level

| Level | Example | Verdict |
|---|---|---|
| Instance | "The pricing card gets a shadow" | too narrow |
| Class | "Raised surfaces (cards, popovers, menus) use `--shadow-raised`, never a solid border" | write this |
| Universal | "Never use borders" | too broad: breaks inputs, tables, dividers |

Use the project's real token names and values. Write "always"/"never" unless the user framed it as
a preference. Reason: the user's words if given; otherwise your best guess marked *inferred*, to confirm.

Self-test: read only the rule and its reason, picture the original task. Would an agent produce what
the user wanted? If it could still get it wrong, the rule is too vague.

## 4. Where it goes

- Default: `DESIGN.md` at the project root (or the project's existing design-rules file), under a
  section: Surfaces · Colour · Typography · Spacing & layout · Motion · Interaction · Copy.
- A section that grows past ~40 lines and matters only for some tasks (e.g. motion) can move into a
  project skill (`.baton/skills/<name>/SKILL.md`) with a one-line pointer left in `DESIGN.md`.
- Make sure it gets read: if the project's agent instructions (`AGENTS.md`, `CLAUDE.md` or
  equivalent) don't mention it, propose the line "Before building or changing UI, read DESIGN.md."
- In a Baton session, also save a one-sentence team `note` so other workers pick it up now.

Entry format:

```md
## Surfaces
- **Raised surfaces (cards, popovers, menus) use `--shadow-raised`, never a solid border.**
  Why: a border makes raised surfaces look flat and heavy; the shadow works in both themes.
  <!-- 2026-03-04: "no, a soft shadow, not a border" -->
```

The comment keeps the date and the user's words, so later conflicts can be settled.

## 5. Propose, then write

Present a table, then stop and wait:

| # | You said | Rule | Why | Where |
|---|---|---|---|---|
| 1 | "no, a soft shadow, not a border" | Raised surfaces use `--shadow-raised`, never a solid border | flat and heavy otherwise | DESIGN.md › Surfaces |
| 2 | changed 400 → 180 in `Menu.tsx` | Menus open in 180ms or less | *inferred:* opened many times a day | DESIGN.md › Motion |

Follow with: questions (each inferred reason, unclear level), conflicts with existing rules, check
candidates with their implementation, and skipped corrections with one-line reasons. Write only
what the user approves; show the diff. For a check, run it across the codebase and report how many
existing places it flags before deciding whether it's an error or a warning.

No corrections in the session? Say so in one line; that's a fine result.
