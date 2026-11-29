# Assertions beyond screenshots

Drop-in checks for a Playwright flow. Each returns data you can assert on and quote in the report.

## Console, exceptions and network

See `watch(page)` in `harness.md`. Rules:
- Fail on any `console.error`, uncaught exception, failed request, or ≥ 400 response from your own origin.
- Third-party noise goes in an explicit allowlist with a comment saying why; never filter by "contains 'warning'".
- Record warnings separately; report the count, don't fail on them unless the task is about them.
- React/Vue hydration mismatches log as errors: treat them as real bugs.

## Accessibility with axe

```ts
import AxeBuilder from "@axe-core/playwright"
const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze()
const serious = violations.filter((v) => v.impact === "serious" || v.impact === "critical")
for (const v of serious) console.log(v.impact, v.id, v.nodes.map((n) => n.target.join(" ")).slice(0, 3))
expect(serious).toEqual([])
```

Run it on every distinct state (dialog open, form with errors), not just the first screen.

## Accessibility without axe (basic, in-page)

```ts
const a11y = await page.evaluate(() => {
  const name = (el: Element) =>
    (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") && document.getElementById(el.getAttribute("aria-labelledby")!)?.textContent || el.textContent || el.getAttribute("title") || "").trim()
  const issues: string[] = []
  if (!document.documentElement.lang) issues.push("html has no lang")
  if (document.querySelectorAll("h1").length !== 1) issues.push(`${document.querySelectorAll("h1").length} h1 elements`)
  document.querySelectorAll("img:not([alt])").forEach((el) => issues.push(`img without alt: ${(el as HTMLImageElement).src}`))
  document.querySelectorAll("button, a[href], [role=button]").forEach((el) => { if (!name(el)) issues.push(`unnamed control: ${el.outerHTML.slice(0, 80)}`) })
  document.querySelectorAll("input, select, textarea").forEach((el) => {
    const i = el as HTMLInputElement
    if (i.type === "hidden") return
    const labelled = i.labels?.length || i.getAttribute("aria-label") || i.getAttribute("aria-labelledby")
    if (!labelled) issues.push(`unlabelled field: ${i.name || i.id || i.type}`)
  })
  document.querySelectorAll("[tabindex]").forEach((el) => { if (Number(el.getAttribute("tabindex")) > 0) issues.push(`positive tabindex: ${el.tagName}`) })
  return issues
})
```

## Keyboard

```ts
// Tab through the page; every stop must be visible and have a visible focus style.
const stops: string[] = []
for (let i = 0; i < 40; i++) {
  await page.keyboard.press("Tab")
  const info = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el === document.body) return null
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return { label: (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 40),
             visible: r.width > 0 && r.height > 0, ring: cs.outlineStyle !== "none" || cs.boxShadow !== "none" }
  })
  if (!info) break
  if (!info.visible || !info.ring) console.log("focus problem:", info)
  stops.push(info.label)
}
```

Also: open each dialog/menu and press Escape; assert it closes and `document.activeElement` is the
trigger again. Inside a modal, Tab must not leave it.

## Layout sanity

```ts
const layout = await page.evaluate(() => {
  const vw = document.documentElement.clientWidth
  const wide = [...document.querySelectorAll("body *")].filter((el) => el.getBoundingClientRect().right > vw + 1)
  const spill = [...document.querySelectorAll("body *")].filter((el) => {
    const h = el as HTMLElement
    const cs = getComputedStyle(h)
    return h.scrollWidth > h.clientWidth + 1 && cs.overflowX === "visible" && h.clientWidth > 0 && h.childElementCount === 0
  })
  const tag = (el: Element) => el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + (el.classList[0] ? `.${el.classList[0]}` : "")
  return { pageScrollsSideways: document.documentElement.scrollWidth > vw, wide: wide.slice(0, 10).map(tag), spill: spill.slice(0, 10).map(tag) }
})
```

Small hit targets on touch:

```ts
const tiny = await page.$$eval("button, a[href], input, [role=button]", (els) =>
  els.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.width < 24 || r.height < 24) })
     .map((el) => el.outerHTML.slice(0, 60)))
```

## State and persistence

- After a write, reload and assert the value is still there (catches optimistic UI that never saved).
- Back button after a flow: no resubmission, no broken state.
- Two tabs (two pages in one context) editing the same thing: the second sees the change or a clear conflict.

## Requests the UI sends

```ts
const sent: string[] = []
page.on("request", (r) => { if (r.url().includes("/api/orders") && r.method() === "POST") sent.push(r.postData() ?? "") })
await Promise.all([submit.click(), submit.click()])
await expect.poll(() => sent.length).toBe(1)   // double submit sends one request
```

## Motion-dependent UI

Run one pass with `reducedMotion: "reduce"` in the context: everything must still appear and be
usable. Never assert on mid-animation frames; assert end states (`toBeVisible`, `toHaveCSS` on
the final value) and let Playwright's auto-wait cover the transition.
