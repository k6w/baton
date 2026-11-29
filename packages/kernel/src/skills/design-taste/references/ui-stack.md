# Choosing the stack and component libraries

## Order of preference

1. **What the project already uses.** Read `package.json` (or the lockfile, `pyproject.toml`, etc.)
   and the existing components first. Reuse the design system, the component library and the styling
   approach in place. If it uses a reasonable alternative to what you'd pick, keep it; churn is a cost.
2. **The platform.** Native `<dialog>`, `popover` attribute, `<details>`, form validation, CSS
   container queries, `:has()`, scroll-snap and view transitions cover a lot without a dependency.
3. **One well-maintained library per job** when the platform isn't enough.
4. **Hand-rolled** only for things that are genuinely unique to the product.

Adding a new dependency or a second styling system is a decision to state in your report (or raise
with the lead), with the reason.

## Jobs that deserve a library

| Job | What to look for | Why not hand-roll |
|---|---|---|
| Dialogs, menus, popovers, selects, comboboxes, tabs, tooltips | Headless/unstyled, accessible primitives that expose state as data attributes and the anchor origin as a CSS variable | Focus management, keyboard support, dismissal, positioning and screen-reader semantics take weeks to get right |
| Toasts | Stacking, swipe to dismiss, pause on hover and hidden tab, accessible live region | Many invisible edge cases |
| Drawers / bottom sheets | Velocity-aware drag, snap points, scroll locking, focus trap | Gesture physics (see `motion`) |
| Command palette | Fuzzy filtering, keyboard navigation, grouping | Keyboard and a11y details |
| One-time code input | Paste handling, autofill (`autocomplete="one-time-code"`), mobile keyboards | Autofill and paste quirks |
| Animated numbers | Digit transitions without layout jitter | Measuring and masking digits |
| Charts | Accessible, themeable, handles empty/huge data; streaming support if needed | Axes, scales, responsiveness |
| Long lists and tables | Virtualisation with variable row heights | Scroll position, measuring, a11y |
| Drag and drop | Pointer + keyboard + touch sensors, accessible announcements | Keyboard DnD and screen readers |
| Springs, layout and exit animations, gesture-driven values | An animation library with interruptible springs | Only when CSS transitions can't express it |
| Conditional class names / component variants | A tiny class-joining helper; a typed variant helper for components with real variants | Readability |
| Theme switching without a flash | Script that sets the theme before first paint | Flash of the wrong theme on load |

## Questions before adding one

- Does it solve the whole job, including keyboard, screen reader, touch, RTL and SSR?
- Is it maintained (recent releases, issues answered), and is the licence compatible?
- What does it add to the bundle, and can it be imported per component?
- Can it be styled to the project's tokens without fighting its defaults?
- Does it bring its own styling system that would conflict with the project's?

## Common mismatches to fix

- Toasts built from a modal component, or dropdowns built from `<div>`s with manual focus handling.
- Rendering thousands of rows directly instead of virtualising.
- An animation library pulled in for a hover fade (CSS does it).
- Two component libraries side by side with different radii, focus rings and motion.
- Template-string class names three ternaries deep instead of a variants helper.
