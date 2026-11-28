---
name: design-taste
description: Anti-generic design checklist for websites and app UIs — concept, references, copy, the tells that make a page look machine-made, and interface craft rules. Load before designing or restyling any UI.
---
# Design taste

The goal is a UI a good designer would sign: it looks like it was made *for this subject*, not
assembled from the average of every landing page. Work through this before you write markup, and
again before you hand back.

## 1. Start from the subject, not from a template

- **Pick one concept from the subject itself.** A tide-table app can borrow from nautical charts;
  a bakery from flour sacks and receipt printers; a CI dashboard from a train departure board.
  Write the concept in one sentence and let it decide type, colour, layout rhythm and imagery.
  If the concept would fit any product, it isn't one.
- **One anchor reference for the brand language.** Choose a single real product or brand whose
  type, palette, corner radius and component style you will follow closely, and name it in your
  notes. Mixing three brand languages is how pages end up looking like nobody's.
- **Other references are for layout only.** You may take a grid, a section order or a navigation
  pattern from elsewhere, never its colours, fonts or buttons.
- **If the project already has a design system, it is the anchor.** Use its tokens and components;
  extend them, don't fork them.

## 2. Copy: plain and specific

- Say what the thing does, for whom, with a concrete detail: a number, a name, a real example.
  "Sends your invoice the moment the job is marked done" beats any adjective.
- **Banned words:** seamless, effortless, cutting-edge, unlock, elevate, supercharge,
  next-generation, game-changing, robust. Also avoid "empower", "revolutionize", "world-class",
  "all-in-one", "at your fingertips". If a sentence still works with the brand name swapped for a
  competitor's, rewrite it.
- **No "Learn more" buttons.** A button starts with a verb and names its result:
  "Book a tasting", "Download the price list", "Compare plans".
- Sentence case everywhere. Address the reader as "you". Smart punctuation: curly quotes,
  en dash for ranges (9–5), real ellipsis (…).
- Empty states say what belongs here and offer one action. Error messages say what happened and
  what to do next.

## 3. The tells that make a UI look machine-made

Each of these is fine once, on purpose. Together they read as "generated". Avoid them by default:

| Tell | Do instead |
|---|---|
| Dark page with blurred radial glow blobs behind the hero | A real surface: a photo, a texture from the concept, a flat confident colour, or plain paper-white |
| Gradient-filled headline text | Solid ink in the brand colour or near-black; get emphasis from size, weight or one underlined word |
| Purple-to-blue (or teal-to-violet) gradients | A palette taken from the anchor reference or the subject's own materials |
| Small tracked-out uppercase eyebrow above every heading | Use an eyebrow at most once, where it carries information (a date, a step number) |
| Hero = giant headline + one paragraph + two buttons + a row of pills | Lead with the product or the subject: a real screenshot, a photo, a live widget, a table of actual data |
| Glassy, rounded cards with a 1px light border everywhere | Fewer containers. Group with spacing and alignment; when you need depth use a soft layered shadow, not a border on everything |
| Six identical cards, icon + title + two lines, in a 3×2 grid | Vary the weight: one feature told in depth with an image, the rest as a compact list or table |
| KPI cards with an icon in a tinted circle | Numbers in a table or a single strong figure with its context ("412 orders, 38 more than last Tuesday") |
| "+12.5%" trend chip on every card | Show change only where it matters, with the period it compares to |
| Emoji as icons or bullet decoration | A consistent icon set at one stroke weight, or no icon |
| Stock 3D blobs, abstract mesh gradients, fake dashboards with lorem numbers | Real assets (below) |

## 4. Real assets over filler

- Use the project's own screenshots, product photos, logos and data. Ask for them or look in the repo
  (`public/`, `assets/`, docs) before inventing anything.
- If you must use placeholders, make them honest and obviously temporary (a labelled grey box with
  the intended image described), and list them in your report. Never ship lorem ipsum, "John Doe",
  "Acme Inc" or round fake metrics as if they were content.
- Illustrations and icons come from one family. Images keep their aspect ratio (`object-fit`,
  `aspect-ratio`); never stretch.
- Fonts: at most two families (often one is enough), loaded as woff2, with a fallback stack that
  has similar metrics.

## 5. Interface craft

**Shape and depth**
- Nested corners are concentric: outer radius = inner radius + padding between them.
- Pick one radius scale and use it everywhere; a 4px input inside a 24px card looks accidental.
- Align optically, not just geometrically: icons and play triangles often need a nudge.
- On icon + text buttons, the icon side gets slightly less padding. Icon stroke weight matches the
  text weight next to it.
- Depth from layered, soft shadows rather than borders. Images get a faint 1px inset outline
  (about 8% black on light, 8% white on dark) so they don't bleed into the background.

**Type**
- Body text runs 60–75 characters per line. `text-wrap: balance` on headings, `pretty` on paragraphs.
- `font-variant-numeric: tabular-nums` for anything that updates or lines up: prices, timers,
  counters, table columns.
- Long words, URLs and IDs: `overflow-wrap: break-word`. Labels and badges: `white-space: nowrap`.
  Truncated text has its full value available (title, tooltip or expand).
- Antialiased font smoothing on the root.

**Colour**
- Tokens are named by purpose (`--surface`, `--text-muted`, `--accent`, `--danger`), and
  components use only tokens. Every step in the palette has a job.
- The accent is for the brand and the primary action. If the accent appears only in tiny labels,
  the page has no accent.
- Check contrast against the real background it sits on (4.5:1 body text, 3:1 large text and
  UI parts). Dark mode is its own palette, not an inversion.
- Gradients, if any: interpolate `in oklab` for even brightness, `in oklch` for vivid ones.

**Layout**
- Space between groups is at least twice the space inside a group (e.g. 8 inside, 16+ between).
- A fixed header needs `scroll-margin-top` on anchor targets.
- Design 390px wide as a first-class layout, not a squashed desktop.

**Motion**
- Never `transition: all`; list the properties. Interactions use CSS transitions (interruptible);
  keyframes only for one-shot sequences.
- Hover and frequent interactions respond instantly. Menus opened often don't animate in; the
  close can fade. Exits are subtler than entrances.
- Press feedback: a small scale (0.96–0.98). Transform origin sits at the trigger.
- Wrap animation in `@media (prefers-reduced-motion: no-preference)` and hover styles in
  `@media (hover: hover)`. No page-load choreography unless it is the point.

**Accessibility**
- Native `<button>` and `<a>`. A visible `:focus-visible` style on everything interactive.
  `tabindex` only 0 or -1.
- Every input has a visible label and the right `type` / `inputmode`; never block paste.
  Invalid fields get `aria-invalid` and `aria-describedby`; focus moves to the first one.
- Icon-only buttons have an `aria-label`. Hit areas at least 24px, aim for 44px on touch.
- Status is never colour alone. `role="status"` for routine updates, `role="alert"` only for urgent errors.
- Style native controls (select, checkbox, range, date) to match, or replace them with accessible
  components; never leave raw browser defaults next to a styled UI.

## 6. Before you hand back

- [ ] The concept sentence is written down and visible in the result.
- [ ] One anchor reference named; type, palette, radius and components follow it.
- [ ] No banned words, no "Learn more", no lorem, no emoji.
- [ ] At most one of the tells in section 3, and only on purpose.
- [ ] Real assets, or honest placeholders listed in the report.
- [ ] Checked at 1440, 1024, 768 and 390 wide (load `visual-qa` for how), with evidence as in `ui-evidence`.
