# Gestures: drag, swipe, fling, sheets

A gesture is direct manipulation. While the pointer is down the element *is* the pointer; after
release, physics finishes the job. Most gestures that feel wrong mix those two phases up.

## Before building one

Bottom sheets, carousels and swipeable lists are weeks of edge cases (focus trap, Escape, scroll
locking, nested scroll, velocity, reduced motion). If the project already has a library for it, use
it. If not, check whether native scroll with `scroll-snap` does the job: the browser's own momentum
beats a hand-written one.

## Track phase (pointer down)

- Position maps 1:1 to pointer movement. No transition, no easing, no spring on the element during
  the drag; otherwise it trails behind the finger.
- Write `el.style.transform = translate3d(...)` directly (or a library's motion value). No framework
  state update per `pointermove`, no CSS variable on a parent.
- Start the drag only after a few pixels of movement (4–8px) in the owned axis, so taps and
  vertical scrolls still work. If the first movement is mostly in the other axis, give up and let
  the browser scroll.
- `el.setPointerCapture(e.pointerId)` on start, so the drag continues if the pointer leaves the element.
- Track one pointer: ignore `pointerdown` from a second finger while dragging.
- `touch-action` names what the browser may still do: a horizontal swipe card gets `pan-y`, a
  vertical sheet handle gets `pan-x`, a free canvas gets `none`. Never `none` on something people
  need to scroll past.
- Past a limit, apply resistance instead of a wall: `offset = limit + (raw - limit) * 0.2`, or a
  curve that tends to a maximum: `limit + max * (1 - 1 / ((raw - limit) / max + 1))`.
- Interactive children (buttons, inputs inside a sheet) don't start drags; mark them and check
  `e.target.closest("[data-no-drag]")`.

## Release phase (pointer up)

- Velocity from the last ~100ms of samples, not from the whole gesture:
  keep `{t, x}` pairs, and on release compute `(x_last - x_old) / (t_last - t_old)` in px/ms.
- **Decide on distance OR velocity.** Dismiss when moved past ~40–50% of the travel, or when the
  flick is faster than ~0.5 px/ms (≈500 px/s) in the dismiss direction, even if short.
- Finish with a spring that starts at the release velocity, so a fast flick leaves fast and a slow
  drag settles slowly. Without a spring library: a CSS transition on `transform` with the sheet
  curve, duration scaled by remaining distance (`clamp(150ms, remaining / velocity, 400ms)`).
- Not past the threshold: snap back quickly (≈200ms, ease-out). A slow snap-back feels like the UI arguing.
- A little overshoot is right only after a fling (force was applied). The same sheet closed by a
  button has none.
- Projected end point for momentum lists/carousels: `end = x + v * decay / (1 - decay)` (with a
  per-ms decay such as 0.998), then snap to the nearest slot in that direction.

## Linked values

Overlay opacity, background scale and handle shape are derived from the same drag progress
(`progress = offset / travel`), never animated separately. Then they stay in sync mid-gesture and
when the user reverses.

## Interruption

The user must be able to catch a closing sheet and pull it back. That rules out keyframes for the
release; use transitions or springs that start from the current position. On `pointerdown` during
a release animation: read the current transform (`getComputedStyle(el).transform` or the animation's
current value), cancel the animation, and continue tracking from there.

## Spatial consistency

Things dismiss in the direction they came from: a toast from the bottom swipes down, a drawer from
the right swipes right. In RTL layouts, mirror horizontal directions.

## Accessibility

- Every gesture has a non-gesture path: a close button, Escape, arrow keys for carousels, a menu
  entry for swipe actions.
- Reduced motion: tracking still follows the finger (the user is moving it); fling momentum and
  overshoot go, release settles with a short fade or a fast move.
- Hit targets at least 44×44px; enlarge with an invisible `::before` rather than growing the layout.

## Minimal vanilla sheet drag

```js
function draggableSheet(sheet, { onDismiss }) {
  let startY = 0, y = 0, samples = [], dragging = false
  sheet.addEventListener("pointerdown", (e) => {
    if (dragging || e.target.closest("[data-no-drag]")) return
    dragging = true; startY = e.clientY - y; samples = [{ t: e.timeStamp, y }]
    sheet.setPointerCapture(e.pointerId); sheet.style.transition = "none"
  })
  sheet.addEventListener("pointermove", (e) => {
    if (!dragging) return
    const raw = e.clientY - startY
    y = raw < 0 ? raw * 0.2 : raw                      // resist upward past the top
    sheet.style.transform = `translate3d(0, ${y}px, 0)`
    samples.push({ t: e.timeStamp, y }); samples = samples.filter((s) => e.timeStamp - s.t < 100)
  })
  const end = () => {
    if (!dragging) return
    dragging = false
    const a = samples[0], b = samples[samples.length - 1]
    const v = b.t > a.t ? (b.y - a.y) / (b.t - a.t) : 0  // px/ms
    const dismiss = y > sheet.offsetHeight * 0.45 || v > 0.5
    sheet.style.transition = `transform ${dismiss ? 240 : 200}ms cubic-bezier(0.32, 0.72, 0, 1)`
    y = dismiss ? sheet.offsetHeight : 0
    sheet.style.transform = `translate3d(0, ${y}px, 0)`
    if (dismiss) sheet.addEventListener("transitionend", onDismiss, { once: true })
  }
  sheet.addEventListener("pointerup", end)
  sheet.addEventListener("pointercancel", end)
}
```

Pair it with `touch-action: none` on the handle (or `pan-x` on the whole sheet if its content
scrolls vertically and you only drag from the handle) and `overscroll-behavior: contain` on the
sheet's scroll area.

## Testing a gesture

Emulators lie about touch. Open the dev server on a real phone by LAN IP; use remote devtools.
In automated tests, drive pointer events (`page.mouse.down/move/up` with `steps`) and assert the end
state, not intermediate frames (see `ui-testing`).
