# Animation performance: finding and fixing jank

Goal: every frame of the animation lands. Budget 16.7ms per frame at 60Hz and 8.3ms at 120Hz, and
the browser needs part of that for itself. Design for a mid-range phone, not the laptop you build on.

## Rules

1. Name the cause before changing code. "Added will-change, feels smoother" is not a diagnosis.
2. Verify with a recording, never by feel on a fast machine. Mark findings "from code" or "measured".
3. Change *what* you animate before tuning *how*.

## The rendering cost of each property

| Tier | Properties | Per-frame cost |
|---|---|---|
| Composite | `transform`, `opacity` (also `filter`, `clip-path` in modern engines, measure) | Cheapest; can run off the main thread |
| Paint | `color`, `background`, `box-shadow`, `border-radius`, `outline`, large `filter: blur()` | Redraws pixels every frame |
| Layout | `width`, `height`, `top/left/right/bottom`, `margin`, `padding`, `border-width`, `font-size`, `inset`, grid/flex sizes | Re-measures (possibly the whole page), then paints |

Cheaper equivalents:

| Instead of animating | Animate |
|---|---|
| `width`/`height` to grow | `transform: scale()` (and counter-scale text if it distorts) |
| `top`/`left`/`margin` to move | `transform: translate()` (percentages are of the element's own size) |
| `box-shadow` | `opacity` of a pseudo-element that already carries the bigger shadow |
| `display`/`visibility` | `opacity`, then `visibility: hidden` / `display: none` at the end |
| a sidebar's `margin-left` pushing content | `translateX` on the sidebar, content laid out once at the end |
| big `blur()` | small blur (≤ 8px), or a pre-blurred image crossfaded in |

## Where it runs

- CSS transitions, CSS animations and the Web Animations API (`el.animate()`) on compositor
  properties can run on the compositor thread and stay smooth while JavaScript is busy.
- Any `requestAnimationFrame` loop, and library features that compute every frame in JS (layout
  animations, per-frame callbacks, physics), run on the main thread and stall when the page is busy.
- So: anything that plays *during* navigation, data loading or hydration should be CSS/WAAPI.
  Keep JS-driven motion for gestures and interruptible springs, when the page is otherwise idle.

## Main-thread traps

- **Layout thrash:** reading layout (`offsetHeight`, `getBoundingClientRect`, `scrollTop`,
  `getComputedStyle`) after writing styles forces a synchronous layout; in a loop it happens per
  element. Batch: read everything, then write everything, ideally inside one `requestAnimationFrame`.
- **Framework re-renders per frame:** `setState` inside `pointermove`, `scroll` or rAF re-renders
  the tree 60–120 times a second. Write to `ref.style` or a motion value instead.
- **Inherited CSS variables:** updating `--progress` on a parent recalculates style for every
  descendant each frame; cost grows with content. Set `transform` on the moving element.
- **Scroll handlers:** passive listeners only (`{ passive: true }`); prefer `IntersectionObserver`
  and CSS scroll-driven animations (`animation-timeline: scroll()` / `view()`) over reading scroll
  position per frame.
- **Too many animating nodes:** 300 list rows each with its own transition. Animate the container,
  or only what's on screen; virtualize long lists.
- **Images decoding mid-animation:** `decoding="async"`, fixed dimensions, and preload the image a
  transition will reveal.

## `will-change`

- Use when you have measured a problem: a 1px shift when the animation starts/ends (layer
  promotion hand-off), or an expensive filtered/blurred element that repaints.
- Put it on the element that animates, not on its ancestors, not in a global `*` rule.
- Each promoted layer costs GPU memory; for big or many elements add it just before the animation
  and remove it after (`transitionend`).
- It fixes neither layout-property animation nor a busy main thread.

## Measuring

1. Chrome DevTools → Performance: enable *Screenshots*, set CPU throttle 4× (6× for low-end), record
   the interaction. Look for red frames in the Frames track, long tasks (> 50ms) on Main, purple
   (Layout) and green (Paint) blocks during the animation.
2. Rendering drawer: *Paint flashing* (what repaints), *Layout shift regions*, *Frame rendering stats*
   (live FPS).
3. Animations panel: slow to 10–25% and scrub; check that properties stay in sync.
4. Automated signal (rough, for CI or a scripted check): count long frames while the interaction runs.

```js
// Run in the page (e.g. page.evaluate) around the interaction; returns frames over budget.
async function longFrames(run, budgetMs = 20) {
  let last = performance.now(), slow = 0, frames = 0, stop = false
  const tick = (t) => { frames++; if (t - last > budgetMs) slow++; last = t; if (!stop) requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  await run()
  stop = true
  return { frames, slow }
}
```

A `PerformanceObserver` on `long-animation-frame` (Chromium) or `longtask` gives the scripts
responsible for each long frame.

5. Real device: phone over USB, remote devtools, same recording. Desktop CPU throttling simulates a
   slow CPU, not a weak GPU or a 120Hz screen.

## Report format

```
[major] Sidebar open · src/Sidebar.tsx:41
  cause: animates margin-left; re-lays-out the dashboard every frame
  before: transition: margin-left 300ms
  after: transform: translateX(-100%) → none, 260ms var(--ease-out); content width set once at end
  verified: measured, 4× throttle, 23 long frames → 0
```

Order findings by cost: layout before paint, busy-main-thread before idle.
