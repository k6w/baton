# Making a web app feel native on a phone

Each item is usually one declaration. Apply it where its reason applies, and gate by capability
(media queries), never by user-agent sniffing. Touch and mouse coexist (tablets with trackpads,
laptops with touchscreens), so write for both at once.

| Symptom | Fix | Why |
|---|---|---|
| Hover style stays after a tap | Put `:hover` rules in `@media (hover: hover) and (pointer: fine)` | Touch browsers emulate hover on tap and leave it applied |
| Grey/blue flash when tapping | `html { -webkit-tap-highlight-color: transparent }` plus a real `:active` style | The default highlight is the loudest "this is a web page" tell |
| Press feels late | Style `:active` (feedback on touch-down); `touch-action: manipulation` on buttons/links | Click fires on release; double-tap-zoom can still delay taps |
| Full-height layout overflows under the URL bar | `100dvh` for app shells, `100svh` (min-height) for heroes | `100vh` is the largest viewport, with the browser bars hidden |
| Page zooms in when an input is focused | Inputs at least 16px font size on coarse pointers | iOS zooms into smaller text and doesn't zoom back |
| Wrong keyboard | `type="email"`/`tel`/`url`, `inputmode="numeric"`/`decimal`, `autocomplete`, `enterkeyhint`, `autocapitalize="none"` on codes and usernames | The right keyboard saves every user a step |
| Pull-to-refresh or page bounce fights an app view | `overscroll-behavior: none` on `html, body` (apps only); `contain` on inner scrollers | Stops scroll chaining without blocking scroll |
| Content hidden under the notch or home bar | `viewport-fit=cover` in the viewport meta, then pad with `env(safe-area-inset-*)` | Without the meta tag the env values are 0 |
| Long-press selects button labels | `user-select: none; -webkit-touch-callout: none` on controls only | Controls aren't text; content must stay selectable |
| Carousel drags the page vertically too | `touch-action: pan-y` on a horizontal swipe surface; or native `scroll-snap` | Tells the browser which axis it still owns |
| Status bar colour mismatched | `<meta name="theme-color" media="(prefers-color-scheme: …)">` per scheme, matching the top of the page | One value is wrong in one of the two themes |
| Keyboard covers the focused input / bottom bar | `interactive-widget=resizes-content` in the viewport meta; size with `dvh`; `scrollIntoView({ block: "center" })` on focus if needed | The visual viewport shrinks, the layout doesn't by default |
| Fixed bottom bar jumps while scrolling | Use `position: sticky` inside a `dvh` shell instead of `fixed` where possible | Fixed elements track the changing visual viewport |
| Text grows in landscape | `-webkit-text-size-adjust: 100%` | Mobile Safari inflates fonts on rotation |

## Baseline for a mobile-facing app

```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff" />
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#101010" />
<meta name="color-scheme" content="light dark" />
```

```css
html { -webkit-tap-highlight-color: transparent; -webkit-text-size-adjust: 100%; }
button, a, [role="button"] { touch-action: manipulation; }
button, [role="button"], .chip, .tab { user-select: none; -webkit-user-select: none; }
@media (pointer: coarse) { input, select, textarea { font-size: max(16px, 1em); } }
@media (hover: hover) and (pointer: fine) { /* every :hover rule lives here */ }
```

Add `html, body { overscroll-behavior: none }` only for app-like UIs, not scrolling documents.

## Never

- `user-scalable=no` or `maximum-scale=1` (blocks zoom, an accessibility failure; fix the 16px input instead).
- `user-select: none` on `body`.
- `touchmove` + `preventDefault()` to stop scrolling (blocks the compositor; use `overscroll-behavior` / `touch-action`).
- `env(safe-area-inset-*)` without `viewport-fit=cover`.
- Calling it fixed from desktop device emulation: sticky hover, input zoom, safe areas, URL-bar
  resizing and the software keyboard only show on hardware. Test on a real (ideally older) phone via
  LAN IP and remote devtools, in both orientations and with the keyboard open, and say which fixes
  were verified there.
