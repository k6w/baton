# Motion recipes

Copy-ready patterns. Each uses the tokens from the main skill (`--ease-out`, `--ease-in-out`,
`--ease-sheet`). Adapt durations to the table in the skill; don't invent new curves per component.

## Press feedback

```css
.pressable { transition: transform 140ms var(--ease-out); }
.pressable:active { transform: scale(0.97); }
```

Use 0.95–0.98. Large surfaces (cards) use the high end (0.98–0.99) or no scale at all.

## Popover / menu that grows from its trigger

```css
.popover {
  transform-origin: var(--anchor-origin, top left); /* set from the trigger's side */
  transition: opacity 160ms var(--ease-out), transform 160ms var(--ease-out);
}
.popover[data-state="closed"] { opacity: 0; transform: scale(0.96); pointer-events: none; }
.popover[data-state="open"]   { opacity: 1; transform: none; }
```

Most headless UI libraries expose the computed origin as a CSS variable; use it instead of guessing.
Frequently opened menus: drop the open transition, keep a ~100ms fade on close.

## Enter without JavaScript (`@starting-style`)

```css
.toast {
  transition: opacity 320ms var(--ease-out), transform 320ms var(--ease-out),
              display 320ms allow-discrete, overlay 320ms allow-discrete;
  @starting-style { opacity: 0; transform: translateY(100%); }
}
.toast[hidden] { display: none; opacity: 0; transform: translateY(100%); }
```

Fallback where `@starting-style` isn't supported: render with `data-mounted="false"`, flip it to
`true` in the next frame (`requestAnimationFrame(() => el.dataset.mounted = "true")`) and transition
on the attribute.

## Dialog

```css
dialog { transition: opacity 220ms var(--ease-out), transform 220ms var(--ease-out),
                     display 220ms allow-discrete, overlay 220ms allow-discrete; }
dialog:not([open]) { opacity: 0; transform: scale(0.97); }
@starting-style { dialog[open] { opacity: 0; transform: scale(0.97); } }
dialog::backdrop { background: rgb(0 0 0 / 0.4); transition: opacity 220ms var(--ease-out); }
```

Centred origin. Exit at ~160ms. Focus moves into the dialog on open and back to the trigger on close.

## Height / accordion without animating `height` every frame

Option A, modern CSS (cheap enough for small content):

```css
:root { interpolate-size: allow-keywords; }
.panel { height: 0; overflow: clip; transition: height 240ms var(--ease-in-out); }
.panel[data-open] { height: auto; }
```

Option B, grid trick (works everywhere):

```css
.panel { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 240ms var(--ease-in-out); }
.panel[data-open] { grid-template-rows: 1fr; }
.panel > .inner { overflow: hidden; }
```

Both re-lay-out each frame; fine for one panel, not for fifty. For lists, animate the content's
opacity/translate and let height snap, or measure once and use FLIP (below).

## FLIP: animate a layout change with transforms

```js
function flip(el, change) {
  const first = el.getBoundingClientRect()
  change()                                   // apply the new layout (class, reorder, …)
  const last = el.getBoundingClientRect()
  const dx = first.left - last.left, dy = first.top - last.top
  const sx = first.width / last.width, sy = first.height / last.height
  el.animate(
    [{ transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` }, { transform: "none" }],
    { duration: 260, easing: "cubic-bezier(0.65, 0, 0.35, 1)" },
  )
}
```

Read all positions first, then write; never interleave reads and writes across many elements.
Scaled children distort; counter-scale them or animate only position for text-heavy elements.

## Stagger with shrinking gaps

```css
.list > * {
  animation: rise 320ms var(--ease-out) both;
  animation-delay: calc(var(--i, 0) * 40ms - var(--i, 0) * var(--i, 0) * 2ms);
}
@keyframes rise { from { opacity: 0; transform: translateY(6px); } }
```

Set `style="--i: 0..5"` on the first six items only; later items use `--i: 6` so the list never
trickles. `both` keeps delayed items hidden until their turn. Run once on first view, never on
re-render.

## Crossfade an icon or label in place

```css
.swap > * { grid-area: 1 / 1; transition: opacity 180ms var(--ease-out), transform 180ms var(--ease-out), filter 180ms var(--ease-out); }
.swap { display: inline-grid; }
.swap > [data-hidden] { opacity: 0; transform: scale(0.6); filter: blur(3px); }
```

## Hold to confirm

```css
.hold .fill { clip-path: inset(0 100% 0 0); transition: clip-path 180ms var(--ease-out); }
.hold:active .fill { clip-path: inset(0 0 0 0); transition: clip-path 1500ms linear; }
```

Linear while holding (it shows time passing), fast snap back on release. Fire the action on
`transitionend` of the full fill, and offer a keyboard path (press and hold Space, or a confirm step).

## Reveal on scroll (once)

```js
const io = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.dataset.seen = ""; io.unobserve(e.target) }
}, { rootMargin: "0px 0px -10% 0px" })
document.querySelectorAll("[data-reveal]").forEach((el) => io.observe(el))
```

```css
@media (prefers-reduced-motion: no-preference) {
  [data-reveal]:not([data-seen]) { opacity: 0; transform: translateY(12px); }
  [data-reveal] { transition: opacity 500ms var(--ease-out), transform 500ms var(--ease-out); }
}
```

Content must be visible with JavaScript off (only hide once the observer has been set up, e.g. a
`js` class on `<html>`). Never on every section of a product page.

## Number that changes

`font-variant-numeric: tabular-nums` so width doesn't jitter. Animate the value only if the
change itself matters (a total going up); otherwise update instantly. Briefly highlight the
changed value (background fade 600ms) rather than counting up.

## Theme switch without everything animating

```js
document.documentElement.classList.add("no-transitions")
applyTheme(next)
requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove("no-transitions")))
```

```css
.no-transitions *, .no-transitions *::before, .no-transitions *::after { transition: none !important; }
```

## View transitions between routes

```css
@view-transition { navigation: auto; }
::view-transition-old(root), ::view-transition-new(root) { animation-duration: 200ms; }
```

Give the one shared element (a thumbnail that becomes the hero) a `view-transition-name`; leave the
rest to the default crossfade. Disable under reduced motion.

## Springs (when a library is in use)

Prefer duration/bounce parameters over raw stiffness/damping, they're easier to reason about:
`{ type: "spring", duration: 0.4, bounce: 0 }` for UI, `bounce: 0.15` after a fling. A spring that
wobbles too long needs more damping (or less bounce), not a shorter duration.
