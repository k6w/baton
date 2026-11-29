# Break the UI: worst-case catalogue

Method: list every value a screen renders (field, source, type, max length in the schema, optional
or not). For each, pick the realistic worst case from below. Build one "worst" fixture that combines
them, plus "empty", "one" and "huge" fixtures. Render each behind a switch and look at 390, 768 and
1440 wide. Report what broke, decisions that need a human (truncate or wrap?), and what held up.

Rule: realistic or it doesn't count. A 5,000-character name nobody can type proves nothing; a
hyphenated surname with diacritics happens every day.

## People and names

| Value | What it tests |
|---|---|
| `Maximiliane Oberstrass-Vandenberghe` | long, hyphenated: wrapping, hyphen as a break point |
| `Frederick Augustin Hollingsworth IV` | suffix: naive first+last initials give `FI` |
| `Bo` / `Q` | very short: empty-looking columns, tiny click targets when the name is the link |
| `Ōtsuka Ōta` / `Ísold Ægisdóttir` | leading accented capitals: initials, sorting, case conversion |
| `Nguyễn Thị Thủy Tiên` | stacked diacritics: clipped by tight `line-height` with `overflow: hidden` |
| `李明华` | CJK, no spaces: "split on space" logic, breaks anywhere |
| `محمد بن عبد الله` / `שרה לוי` | RTL: punctuation and icons on the wrong side without `dir="auto"` |
| `Siobhán Ní Bhriain-O'Dwyer` | apostrophe: escaping, search, initials |
| `Juan Carlos de los Santos y Ortega` | lowercase particles: initials, "last name" sort |
| `lee` | all lowercase: initials should still be upper case |
| `🐙 Octavia` | emoji first: `charAt(0)` returns half a surrogate pair |
| `🧑🏾‍🚀 Ade` | ZWJ + skin tone: `.length` 7+, slicing cuts the emoji into pieces |
| `  Kai   Moreno ` | stray whitespace: empty "words", odd gaps (trim and collapse) |
| (missing) | only an email or ID: a fallback must exist |

Initials and truncation must work on grapheme clusters (`Intl.Segmenter`), not code units.

## Emails, URLs, identifiers

| Value | What it tests |
|---|---|
| `constantine.papadopoulos@regional-logistics-holdings.example.org` | unbreakable: pushes siblings off the row without `overflow-wrap: anywhere` |
| `x@y.io` | shortest: layouts sized for long values look empty |
| `sam+invoices-2026@example.com` | plus-addressing: validation that rejects `+`, display that hides the meaningful part |
| `https://example.com/org/team/projects/launch/docs/4c1d9e7a?view=comments&sort=newest` | long URL: end-truncation hides the part that differs |
| `3f2b8c1e-9a4d-4e6f-b2a7-5d0c8e1f9a3b` | UUID: middle-truncate candidate |
| `Budget 2027 — FINAL (v14, approved) [legal].xlsx` | filename: end-truncation hides version and extension; middle-truncate |
| `DSC_20260412_093355_PANORAMA_edit_edit.JPG` | camera filename: no break points, upper-case extension |

## Labels and text from data

| Value | What it tests |
|---|---|
| `Principal Site Reliability Engineer, Payments Infrastructure` | long title in a secondary slot |
| `Invitation expired 14 days ago` | long badge squeezing the name column |
| `Datenschutzeinstellungen` / `Geschwindigkeitsbegrenzung` | long compound words, no spaces |
| French/German/Finnish translations of short labels | 30–40% longer: fixed-width buttons overflow |
| a dozen tags on one item | tag rows need a `+N` overflow |
| one 50-character tag | a single tag wider than its container |
| empty string, `"   "`, `Untitled` | collapsed headings, zero-height rows |
| `<img src=x onerror=alert(1)>`, `&lt;`, `**bold**`, `{{name}}` | escaping and template leaks: must show literally |
| text with a newline in a single-line field | doubled row height or silently dropped content |
| a 3,000-character pasted description | clamping, "show more", textarea growth |

## Numbers, money, time

| Value | What it tests |
|---|---|
| `0` | zero states, empty bars, division by zero in percentages |
| `1` | plurals ("1 items") |
| `1284`, `1000000`, `12345678.9` | separators, compact form, totals column width |
| `-42.5` | sign, colour logic, accounting parentheses |
| `0.1 + 0.2` | floating noise rendered raw |
| `140%`, `-3%` | bars and meters past their bounds |
| `null`, `undefined`, `NaN` | rendered literally |
| `de-DE` vs `en-US` | `1.284,50` vs `1,284.50`; hardcoded separators |
| live value `99 → 100` | width jump without `tabular-nums` |
| now / 13 days ago / future / `1970-01-01` | relative-time thresholds, negative "ago", zero timestamps |
| 23:30 at UTC−8 on 31 Dec | different day in UTC; timezone handling |
| a 1,500-hour duration | never rolls up into days |

## Collections

| Case | What it tests |
|---|---|
| 0 items | an empty state exists and offers an action |
| 1 item | lonely grids, "1 of 1" |
| page size and page size + 1 | off-by-one, an empty page 2 |
| 1,000+ items | render time, scroll jank, memory; virtualize or paginate |
| one item 10× larger | grid rows stretching |
| duplicate names | can the user tell them apart? |
| every enum value at once | badge widths, missing colours for rare statuses |

## Media

| Case | What it tests |
|---|---|
| image URL that 404s | broken-image icon instead of a fallback |
| no image | the fallback itself (initials, size parity) |
| 4000×300 and 300×4000 images | distortion without `object-fit`, blown-out card heights |
| transparent dark logo on dark mode | invisible |
| slow image | layout shift without dimensions / `aspect-ratio` |

## States and network

| Case | What it tests |
|---|---|
| loading | skeleton matches the final layout; nothing jumps when data arrives |
| 500 from the API | an error state exists, says what to do, offers retry; no raw `TypeError` text |
| request times out / offline | spinner forever? retry? data kept? |
| slow network (400ms+ latency) | buttons give feedback; double submit prevented; no flash of empty state |
| partial data | rows still align when some optional fields are missing |
| no permission | disabled actions explain why; layout unchanged |
| the current user in a list | "you" label; actions that don't apply to yourself |
| session expired mid-flow | the user's input survives re-login |

## Environment

| Condition | What it tests |
|---|---|
| 320px wide, or the component in a 280px sidebar | every overflow at once |
| 2560px wide | over-long lines, content stranded on one side |
| browser zoom 200% / 200% root font size | fixed heights clipping text, overlapping fixed headers (WCAG reflow) |
| dark mode | hardcoded colours, invisible borders and icons |
| `dir="rtl"` | chevrons, icon sides, padding, order of trailing actions (use logical properties) |
| touch only | hover-only actions unreachable |
| reduced motion | content still appears; nothing depends on an animation finishing |
| keyboard only | every action reachable; focus visible; no traps |

## Failure signatures and fixes

| What you see | Cause | Fix |
|---|---|---|
| avatar or icon squashed into an oval | flex child shrinking | `flex-shrink: 0` on fixed-size items |
| text spills past its box | flex/grid child `min-width: auto` | `min-width: 0` (grid: `minmax(0, 1fr)`) |
| email/URL runs off the edge | no break opportunities | `overflow-wrap: anywhere` on that element |
| trailing action pushed off-screen | middle content took the space | `min-width: 0` on middle, `flex-shrink: 0` on the action |
| badge wraps to two lines | badge allowed to shrink | `white-space: nowrap; flex-shrink: 0`; decide what yields instead |
| avatar adrift next to a three-line name | `align-items: center` with variable height | top-align once text can wrap |
| heading breaks mid-word | `word-break: break-all` | `overflow-wrap: anywhere` (breaks only when needed) |
| wrong initials, `�` | code-unit slicing, naive split | grapheme-aware initials with a fallback |
| stray `—` where a field was | placeholder for missing optional data | omit the line, or reserve space on purpose |
| "1 members" | hardcoded plural | `Intl.PluralRules` / per-count strings |
| numbers jitter | proportional figures | `font-variant-numeric: tabular-nums` |
| raw `1284.000001`, `NaN` | unformatted numbers | `Intl.NumberFormat` in the user's locale; guard nulls |
| translated button overflows | fixed `width` | width from content with a `min-width` |
| diacritics clipped | tight line-height + overflow hidden | looser line-height; don't clip text boxes |
| truncated text unreadable | ellipsis only | `title`/tooltip and the full value in a detail view |
| 1,000 rows stutter | everything rendered | virtualize or paginate |
| literal `<b>` or `&amp;` shown, or markup executed | wrong escaping layer | escape exactly once at render; never inject user data as HTML |

## Truncate, wrap or clamp

- **Wrap** what identifies the thing (names, titles in a detail view); two lines is fine.
- **End-truncate** secondary metadata where the start carries meaning, with the full value available.
- **Middle-truncate** values that differ at the end: filenames, paths, hashes, shared-domain emails.
- **Clamp** multi-line previews in cards (`line-clamp: 2`) so cards stay even.
- **Never truncate** amounts, dates, or anything the user compares.
