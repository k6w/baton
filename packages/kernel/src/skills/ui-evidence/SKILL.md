---
name: ui-evidence
description: What a worker that changed UI must hand back — before/after screenshot paths per viewport, the commands it ran with their results, and what it did not verify.
---
# UI evidence

"Looks good" isn't evidence. If your change touches anything a user sees (markup, styles,
components, copy, assets), your final report includes the three sections below. The lead and the
reviewer should be able to check your work from the report alone, without re-running anything.

## Before you change anything

Capture the **before** state at 1440, 1024, 768 and 390 wide (the `visual-qa` skill shows how).
For a brand-new page, say "new page, no before". Keep the files: `.baton/shots/<label>/<page>-<width>-before.png`.

Take screenshots with Baton's screen tools (`browser_screenshot`, `term_screenshot`) or a headless
script, never by driving a real window: no SendKeys, xdotool, AppleScript keystrokes or clipboard
automation. Those land in the user's own windows.

## The report

### 1. Screenshots

One line per page (or state) and width, with real paths that exist on disk:

```
| page / state        | width | before                                 | after                                 |
|---------------------|-------|----------------------------------------|---------------------------------------|
| home                | 1440  | .baton/shots/hero/home-1440-before.png | .baton/shots/hero/home-1440-after.png |
| home                | 390   | .baton/shots/hero/home-390-before.png  | .baton/shots/hero/home-390-after.png  |
| signup, error state | 390   | new state                              | .baton/shots/hero/signup-err-390.png  |
```

Under the table, one or two sentences on what changed visibly, and anything in the shots that is
still wrong.

### 2. Commands and results

Every check you ran, with the exact command and the outcome (pass/fail, counts, the relevant line
of output). For example:

```
bun run build            → ok, 0 warnings
bun test src/components  → 41 pass, 0 fail
bunx biome check src     → ok
bun .baton/shots/shoot.ts http://localhost:4312/ .baton/shots/hero → no horizontal overflow at any width
```

A failing command is reported as failing, with its output. Don't leave it out.

### 3. Not verified

Be explicit about the gaps, e.g.:

- states you didn't capture (logged-in view, dark mode, an open dialog);
- widths or browsers you skipped (only Chromium checked; no Safari);
- screenshots that were cropped (headless capture, not full page);
- placeholder assets still in place, and where;
- keyboard and screen-reader behaviour, if you didn't test them.

"Nothing" is a valid answer only if it is true.

## Rules

- Paths are relative to the project root of your workspace, and the files must exist when you finish.
- Don't commit screenshots unless the task asks; `.baton/` is the place for them.
- If you couldn't take screenshots at all (no browser, the app wouldn't start), say why in
  section 3 and include the error. Don't describe what the page "should" look like instead.
