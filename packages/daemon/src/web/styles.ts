/**
 * The web view's look: near-black and quiet, Baton's orange kept for the brand and for what is
 * live. Surfaces step up in small, even increments (app → panel → card → raised → overlay) and
 * get their edges from a hairline ring plus a soft drop, not borders. Inputs and code sit in
 * recessed wells. Status dots always travel with words.
 *
 * Tokens come in layers: primitives, semantic names (what a colour is for), a type scale, a
 * spacing rhythm, radii, and one motion system (durations + easings). Every rule below uses the
 * semantic layer.
 *
 * Motion rules: interactions use CSS transitions (interruptible), keyframes only for one-shot or
 * looping status (spinner, pulse, badge bump). Entrances use @starting-style, exits are shorter
 * and subtler than entrances, hover is instant-ish, and everything that moves sits under
 * (prefers-reduced-motion: no-preference). Hover styles live only under (hover: hover); touch
 * screens get 44px targets.
 */
export const STYLES = `
:root {
  color-scheme: dark;
  /* primitives: a neutral ramp with a hint of warmth, the brand orange, status hues */
  --n-0: #09090a; --n-1: #0d0d0f; --n-2: #111113; --n-3: #151517; --n-4: #1a1a1d; --n-5: #202024; --n-6: #28282d;
  --n-7: #35353b; --n-8: #5f5f68; --n-9: #8b8b94; --n-10: #b8b8bf; --n-11: #dededf; --n-12: #f4f4f5;
  --orange-9: #ff7b3a; --orange-10: #ff8f55; --orange-11: #ffb892; --orange-ink: #1d0b02;
  --green-9: #3ccf85; --green-11: #a6f0c8; --amber-9: #f5b04a; --amber-11: #ffdba1; --red-9: #ff5f5b; --red-11: #ffbdbb;
  --blue-9: #6cb4ff; --violet-9: #b39dff;

  /* semantic: surfaces (each step does one job) */
  --bg-app: var(--n-0); --bg-panel: var(--n-1); --bg-card: var(--n-3); --bg-raised: var(--n-3); --bg-raised-hi: var(--n-4);
  --bg-hover: rgba(255,255,255,.045); --bg-selected: rgba(255,255,255,.075); --bg-sunken: #0b0b0d; --bg-overlay: var(--n-4); --bg-control: var(--n-5);
  /* semantic: text */
  --fg: var(--n-12); --fg-2: var(--n-10); --fg-muted: var(--n-9); --fg-faint: #6c6c75; --fg-code: #dadade; --fg-inline-code: var(--orange-11);
  /* semantic: lines */
  --border: rgba(255,255,255,.06); --border-2: rgba(255,255,255,.09); --border-3: rgba(255,255,255,.15);
  /* semantic: brand and status */
  --accent: var(--orange-9); --accent-hi: var(--orange-10); --accent-text: var(--orange-11); --accent-ink: var(--orange-ink);
  --accent-soft: rgba(255,123,58,.12); --accent-line: rgba(255,123,58,.32); --accent-ring: rgba(255,123,58,.55);
  --positive: var(--green-9); --positive-text: var(--green-11); --positive-soft: rgba(60,207,133,.1); --positive-line: rgba(60,207,133,.24);
  --caution: var(--amber-9); --caution-text: var(--amber-11); --caution-soft: rgba(245,176,74,.1); --caution-line: rgba(245,176,74,.24);
  --negative: var(--red-9); --negative-text: var(--red-11); --negative-soft: rgba(255,95,91,.1); --negative-line: rgba(255,95,91,.26);
  --info: var(--blue-9); --info-soft: rgba(108,180,255,.1); --info-line: rgba(108,180,255,.24); --plan: var(--violet-9);

  /* type scale (px): label · small · body-s · body · title · heading */
  --t-xs: 11.5px; --t-sm: 12.5px; --t-md: 13.5px; --t-base: 14px; --t-lg: 15px; --t-xl: 17px; --t-2xl: 20px;
  /* spacing rhythm: 4-based; gaps between groups are at least twice the gaps inside them */
  --s-1: 4px; --s-2: 8px; --s-3: 12px; --s-4: 16px; --s-5: 20px; --s-6: 24px; --s-8: 32px;
  /* radii: nested corners are concentric (outer = inner + gap) */
  --r-xs: 6px; --r-sm: 8px; --r: 10px; --r-lg: 14px; --r-xl: 18px; --r-full: 999px;
  /* depth: a hairline ring, a lit top edge, a soft drop */
  --edge: inset 0 1px 0 rgba(255,255,255,.04);
  --ring: 0 0 0 1px var(--border);
  --shadow-1: var(--edge), 0 0 0 1px rgba(255,255,255,.065), 0 1px 2px rgba(0,0,0,.45);
  --shadow-2: var(--edge), 0 0 0 1px rgba(255,255,255,.075), 0 2px 4px rgba(0,0,0,.4), 0 8px 20px rgba(0,0,0,.35);
  --shadow-float: var(--edge), 0 0 0 1px rgba(255,255,255,.085), 0 4px 10px rgba(0,0,0,.45), 0 18px 44px rgba(0,0,0,.55);
  --well: inset 0 1px 2px rgba(0,0,0,.7), inset 0 0 0 1px rgba(255,255,255,.045);

  /* motion: one set of durations and curves for the whole page */
  --dur-press: 140ms;   /* button press scale */
  --dur-hover: 120ms;   /* colour fades */
  --dur-fast: 160ms;    /* popovers in, toggles */
  --dur-exit: 130ms;    /* anything leaving: shorter than it came in */
  --dur-base: 220ms;    /* cards, toasts, dialogs in */
  --dur-sheet: 360ms;   /* sheets and the sliding indicators */
  --ease-out: cubic-bezier(.23, 1, .32, 1);      /* most entrances */
  --ease-in-out: cubic-bezier(.65, 0, .35, 1);   /* things that move while staying on screen */
  --ease-drawer: cubic-bezier(.32, .72, 0, 1);   /* sheets and sliding indicators */
  --ease-pop: cubic-bezier(.34, 1.4, .64, 1);    /* badges: a small overshoot */
  --stagger: 32ms;

  --sans: "Inter", "InterVariable", ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  --mono: "JetBrains Mono", "Cascadia Code", "SF Mono", ui-monospace, Menlo, Consolas, "Liberation Mono", monospace;
  --side: 264px; --insp: 320px; --bar: 56px; --tabbar: 58px; --hit: 32px; --nav-step: 36px;
}
@media (pointer: coarse) { :root { --hit: 44px; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; height: 100%; background: var(--bg-app); color: var(--fg); }
body { font: var(--t-base)/1.55 var(--sans); -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; text-rendering: optimizeLegibility;
  font-feature-settings: "cv11", "ss01", "ss03"; overflow: hidden; -webkit-text-size-adjust: 100%; }
button, input, textarea, select { font: inherit; color: inherit; }
button { cursor: pointer; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
a { color: var(--accent-text); text-decoration: none; text-underline-position: from-font; text-underline-offset: 2px; }
::selection { background: rgba(255,123,58,.3); }
h1, h2, h3, h4 { text-wrap: balance; }
p, .msg, .empty p { text-wrap: pretty; }
.num, time, [data-since], .count, .dot, .kv dd, .ac-stats, .runline, .chip, .tl-sum, .file .num { font-variant-numeric: tabular-nums; }
.mono { font-family: var(--mono); font-size: 12.5px; }
.dim { color: var(--fg-muted); } .faint { color: var(--fg-faint); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; }
svg.i { width: 16px; height: 16px; flex: none; stroke: currentColor; fill: none; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
svg.i.sm { width: 15px; height: 15px; stroke-width: 1.6; } svg.i.xs { width: 13px; height: 13px; stroke-width: 1.75; }
svg.i.lg { width: 20px; height: 20px; }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--accent-ring); outline-offset: 2px; }
.cbox textarea:focus-visible, .pal input:focus-visible { outline: none; }
::-webkit-scrollbar { width: 10px; height: 10px; } ::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--n-5); border-radius: 10px; border: 3px solid var(--bg-app); }
.mob-only { display: none !important; }

/* ── layout ── */
.app { display: grid; grid-template-columns: var(--side) minmax(0, 1fr) var(--insp); height: 100dvh; }
.app.no-insp { grid-template-columns: var(--side) minmax(0, 1fr); }
.app.no-insp .insp { display: none; }
.side { background: var(--bg-panel); box-shadow: 1px 0 0 var(--border); display: flex; flex-direction: column; min-height: 0; position: relative; z-index: 1; }
.main { display: flex; flex-direction: column; min-width: 0; min-height: 0; position: relative; }
.insp { background: var(--bg-panel); box-shadow: -1px 0 0 var(--border); overflow-y: auto; min-height: 0; }
.scroll { flex: 1; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scroll-behavior: auto; }
.content { max-width: 840px; margin: 0 auto; padding: var(--s-5) 28px 28px; }
.content > * { scroll-margin-top: 12px; }
.tabbar { display: none; }
.grab { display: none; }

/* ── sidebar ── */
.brand { display: flex; align-items: center; gap: 10px; padding: 14px 14px 12px 16px; min-height: 56px; }
/* the mark on its own: the baton, drawn in the brand orange (no app-icon tile) */
.mark { width: 24px; height: 24px; display: grid; place-items: center; color: var(--accent); flex: none; }
.mark svg { width: 24px; height: 24px; }
.wordmark { font-weight: 680; letter-spacing: -.02em; font-size: var(--t-lg); }
.conn { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-xs); color: var(--fg-faint); white-space: nowrap; }
.project { margin: 0 12px 10px; padding: 9px 12px; border-radius: var(--r); background: var(--bg-card); box-shadow: var(--shadow-1); }
.project .pn { font-weight: 600; font-size: var(--t-md); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.project .pb { display: flex; align-items: center; gap: 6px; color: var(--fg-muted); font-size: 12px; margin-top: 1px; min-width: 0; }
.bar h1 .htitle { font-weight: 400; color: var(--fg-muted); font-size: var(--t-md); letter-spacing: 0; }
.project .pt { color: var(--fg-muted); font-size: 12px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.project .pb span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.side-label { padding: 0 18px 6px; color: var(--fg-faint); font-size: var(--t-xs); font-weight: 550; }
/* the views: one highlight that slides to the current one (a pseudo-element of the list, so it survives redraws) */
.nav { padding: 0 8px; display: grid; gap: 2px; position: relative; --nav-i: 0; }
.nav::before { content: ""; position: absolute; left: 8px; right: 8px; top: 0; height: calc(var(--nav-step) - 2px); border-radius: var(--r-sm);
  background: var(--bg-selected); box-shadow: var(--edge); translate: 0 calc(var(--nav-i) * var(--nav-step)); pointer-events: none; }
.nav[data-none]::before { opacity: 0; }
.nav button, .agent-link { position: relative; display: flex; align-items: center; gap: 10px; width: 100%; border: 0; background: transparent; color: var(--fg-2); min-height: calc(var(--nav-step) - 2px); padding: 6px 10px;
  border-radius: var(--r-sm); text-align: left; font-size: var(--t-md); transition: background-color var(--dur-hover), color var(--dur-hover); }
.nav button.on { color: var(--fg); font-weight: 550; }
.nav button svg { color: var(--fg-muted); transition: color var(--dur-hover); }
.nav button.on svg { color: var(--accent); }
.agent-link.on { background: var(--bg-selected); color: var(--fg); box-shadow: var(--edge); }
.nav .count { margin-left: auto; font-size: var(--t-xs); color: var(--fg-muted); display: inline-flex; align-items: center; gap: 6px; font-weight: 450; }
.nav .count.hot, .tabbar .dot { color: var(--accent-ink); background: var(--accent); border-radius: var(--r-full); font-weight: 700; display: inline-grid; place-items: center; }
.nav .count.hot { padding: 0 6px; min-width: 19px; height: 19px; }
.side-h { display: flex; align-items: center; justify-content: space-between; padding: 18px 10px 4px 18px; color: var(--fg-faint); font-size: var(--t-xs); font-weight: 550; }
.side-h button { border: 0; background: none; color: var(--fg-muted); width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--r-sm); position: relative; }
.agents-nav { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 0 8px 8px; display: flex; flex-direction: column; gap: 2px; }
.agents-nav > * { flex: none; }
.agent-link { align-items: flex-start; padding: 7px 10px; }
.agent-link .led { margin-top: 6px; }
.agent-link .al { min-width: 0; flex: 1; }
.agent-link .an { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.agent-link .an b { font-weight: 600; font-size: 13px; color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-link .an small { color: var(--fg-faint); font-size: var(--t-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-link .ad { display: block; color: var(--fg-muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-link .tick { margin-left: auto; font-size: 11px; color: var(--fg-faint); padding-top: 2px; }
.side-foot { box-shadow: 0 -1px 0 var(--border); padding: 12px 14px calc(12px + env(safe-area-inset-bottom)); display: grid; gap: 10px; flex: none; }
.runline { display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; font-size: 12px; margin: 0; }
.runline dt { color: var(--fg-faint); } .runline dd { margin: 0; text-align: right; color: var(--fg-2); font-weight: 550; }
.viewers { display: flex; align-items: center; gap: 6px; color: var(--fg-muted); font-size: 12px; min-width: 0; }
.viewers > span:not(.avatar) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.avatar { width: 20px; height: 20px; border-radius: 50%; display: inline-grid; place-items: center; font-size: 10px; font-weight: 700; background: var(--n-6); color: var(--fg-2); flex: none;
  box-shadow: 0 0 0 2px var(--bg-panel); }
.avatar + .avatar { margin-left: -8px; }

/* ── status dots: flat, with a soft halo when something is live (always next to words) ── */
.led { width: 8px; height: 8px; border-radius: 50%; flex: none; display: inline-block; position: relative; background: var(--n-8); }
.led.ok, .led.ready { background: var(--positive); box-shadow: 0 0 0 3px rgba(60,207,133,.16); }
.led.busy, .led.starting, .led.q { background: var(--accent); box-shadow: 0 0 0 3px rgba(255,123,58,.18); }
.led.awaiting_approval, .led.warn { background: var(--caution); box-shadow: 0 0 0 3px rgba(245,176,74,.18); }
.led.error, .led.err { background: var(--negative); box-shadow: 0 0 0 3px rgba(255,95,91,.18); }
.led.sleeping { background: var(--info); opacity: .8; }
/* stopped is hollow, not just grey */
.led.exited { background: transparent; box-shadow: inset 0 0 0 1.5px var(--n-8); }
.led.lg { width: 10px; height: 10px; }
@media (prefers-reduced-motion: no-preference) {
  .led.busy::after, .led.starting::after, .led.awaiting_approval::after, .led.warn::after, .led.q::after {
    content: ""; position: absolute; inset: 0; border-radius: 50%; background: inherit; animation: halo 1.8s var(--ease-out) infinite; }
  .led.awaiting_approval::after, .led.warn::after, .led.q::after { animation-duration: 1.3s; }
}
@keyframes halo { from { opacity: .55; scale: 1; } to { opacity: 0; scale: 2.6; } }

/* ── controls ── */
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: var(--hit); min-height: 32px; padding: 0 12px; border-radius: var(--r-sm); font-weight: 550; font-size: 13px;
  color: var(--fg); border: 0; background: var(--n-5); box-shadow: var(--shadow-1); white-space: nowrap; position: relative;
  transition: background-color var(--dur-hover) var(--ease-out), box-shadow var(--dur-hover) var(--ease-out), color var(--dur-hover) var(--ease-out), scale var(--dur-press) var(--ease-out), opacity var(--dur-hover); }
/* icon side gets a little less padding than the text side */
.btn > svg:first-child:not(:last-child) { margin-left: -2px; }
.btn:disabled { opacity: .42; cursor: default; }
/* a primary action that can't run yet is grey, not a muddy orange */
.btn.pri:disabled { opacity: 1; background: var(--n-5); color: var(--fg-faint); box-shadow: var(--shadow-1); }
.btn.pri { color: var(--accent-ink); background: var(--accent);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.28), 0 0 0 1px rgba(255,123,58,.7), 0 1px 2px rgba(0,0,0,.5); }
/* approve: a quiet button with the approve colour as its accent (text + a faint ring) */
.btn.go { color: var(--positive-text); background: rgba(60,207,133,.08); box-shadow: inset 0 0 0 1px var(--positive-line); }
.btn.bad { color: var(--negative); }
.btn.ghost { background: transparent; box-shadow: none; color: var(--fg-2); }
.btn.sm { height: 28px; min-height: 28px; padding: 0 10px; font-size: var(--t-sm); border-radius: 7px; gap: 6px; }
.btn.icon { width: var(--hit); padding: 0; } .btn.sm.icon { width: 28px; }
/* small buttons keep a 44px hit area on touch screens without growing */
@media (pointer: coarse) { .btn.sm::after, .side-h button::after { content: ""; position: absolute; inset: -8px -4px; } }
kbd { font: 500 11px/1 var(--mono); color: var(--fg-muted); padding: 3px 5px; border-radius: 5px; background: var(--bg-control); box-shadow: inset 0 -1px 0 rgba(0,0,0,.55), 0 0 0 1px var(--border-2); }

/* the autonomy switch: a recessed track with one raised thumb that slides to the level */
.switch { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0; padding: 3px; margin: 0 12px 12px; border-radius: var(--r); background: var(--bg-sunken); box-shadow: var(--well);
  position: relative; --auto-i: 0; }
.switch::before { content: ""; position: absolute; top: 3px; bottom: 3px; left: 3px; width: calc((100% - 6px) / 4); border-radius: 7px; translate: calc(var(--auto-i) * 100%) 0;
  background: var(--n-6); box-shadow: inset 0 1px 0 rgba(255,255,255,.07), 0 0 0 1px rgba(0,0,0,.5), 0 1px 2px rgba(0,0,0,.7); pointer-events: none; }
.switch[data-level="yolo"]::before { background: #c93633; box-shadow: inset 0 1px 0 rgba(255,255,255,.18), 0 0 0 1px rgba(0,0,0,.5); }
.switch button { position: relative; border: 0; background: transparent; color: var(--fg-muted); font-size: 12px; font-weight: 550; min-height: 28px; padding: 4px 0; border-radius: 7px;
  transition: color var(--dur-hover); display: inline-flex; align-items: center; justify-content: center; gap: 5px; }
.switch button.on { color: var(--fg); }
.switch button.on.yolo { color: #fff; }
.switch button.on.auto { color: var(--caution); }
.switch button.on.ask { color: var(--info); }

/* ── top bar of the main column ── */
.bar { height: var(--bar); flex: none; display: flex; align-items: center; gap: 12px; padding: 0 20px; box-shadow: 0 1px 0 var(--border); background: var(--bg-app);
  position: relative; z-index: 3; min-width: 0; }
.bar h1 { font-size: var(--t-lg); font-weight: 650; margin: 0; letter-spacing: -.012em; display: flex; align-items: center; gap: 9px; min-width: 0; }
.bar h1 > span:not(.led) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bar .titles { display: flex; align-items: baseline; gap: 10px; min-width: 0; flex: 0 1 auto; }
.bar .sub { color: var(--fg-muted); font-size: var(--t-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.bar .sub .led { vertical-align: 1px; }
.bar .acts { margin-left: auto; display: flex; gap: 6px; align-items: center; flex: none; }
.bar .back { display: none; }
.chip { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: var(--r-full); font-size: var(--t-xs); font-weight: 500; color: var(--fg-2); background: var(--bg-raised-hi);
  box-shadow: var(--ring); white-space: nowrap; border: 0; }
.chip.ok { color: var(--positive); background: var(--positive-soft); box-shadow: 0 0 0 1px var(--positive-line); }
.chip.warn { color: var(--caution); background: var(--caution-soft); box-shadow: 0 0 0 1px var(--caution-line); }
.chip.err { color: var(--negative); background: var(--negative-soft); box-shadow: 0 0 0 1px var(--negative-line); }
.chip.info { color: var(--info); background: var(--info-soft); box-shadow: 0 0 0 1px var(--info-line); }
.chip.acc { color: var(--accent-text); background: var(--accent-soft); box-shadow: 0 0 0 1px rgba(255,123,58,.24); }
.chip.yolo { color: #fff; background: #c93633; box-shadow: none; font-weight: 650; }

.away { margin: 10px 20px 0; padding: 10px 12px 10px 14px; border-radius: var(--r-lg); background: var(--bg-raised-hi); box-shadow: var(--shadow-2); font-size: 13px; }
.away-h { display: flex; align-items: center; gap: 10px; min-width: 0; }
.away-h .faint { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.away-h .grow { flex: 1; }
.away ul { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 4px; }
.away li { display: flex; align-items: center; gap: 8px; color: var(--fg-2); }
.away li.ok .i { color: var(--positive); } .away li.bad .i { color: var(--negative); } .away li.wait .i { color: var(--caution); }
.banner .spacer { flex: 1; }
.banner { display: flex; align-items: center; gap: 10px; padding: 8px 20px; font-size: var(--t-sm); color: var(--caution-text); background: var(--caution-soft); box-shadow: 0 1px 0 var(--caution-line); flex-wrap: wrap; }

/* ── conversation ── */
.conv > * { min-width: 0; }
.blk { padding: 6px 0; min-width: 0; }
.who { display: flex; align-items: center; gap: 8px; margin: 14px 0 6px; font-size: var(--t-sm); color: var(--fg-muted); min-width: 0; }
.who b { color: var(--fg); font-weight: 650; font-size: 13px; white-space: nowrap; }
.who > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.who time { margin-left: auto; font-size: var(--t-xs); color: var(--fg-faint); flex: none; }
.am { --c: var(--n-9); position: relative; width: 24px; height: 24px; border-radius: 50%; flex: none; display: grid; place-items: center;
  font: 650 10px/1 var(--sans); letter-spacing: .02em; color: var(--c); background: color-mix(in oklab, var(--c) 14%, var(--n-2));
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--c) 38%, transparent); }
.am.lead { background: color-mix(in oklab, var(--accent) 12%, var(--n-2)); }
.am.lead svg { width: 15px; height: 15px; }
.am.sys { color: var(--fg-muted); background: var(--n-4); box-shadow: inset 0 0 0 1px var(--border-2); }
.am > .led { position: absolute; right: -2px; bottom: -2px; width: 9px; height: 9px; box-shadow: 0 0 0 2px var(--am-ring, var(--bg-app)); }
.am.lg { width: 32px; height: 32px; font-size: 12px; }
.am.lg.lead svg { width: 19px; height: 19px; }
.am.lg > .led { width: 10px; height: 10px; }
.msg { color: var(--fg); font-size: 14.5px; line-height: 1.62; overflow-wrap: break-word; max-width: 72ch; }
.msg.clamp { max-height: 420px; overflow: hidden; position: relative; }
.msg.clamp::after { content: ""; position: absolute; inset: auto 0 0 0; height: 90px; background: linear-gradient(transparent, var(--bg-app)); pointer-events: none; }

.more { margin-top: 6px; }
/* what you sent: a bubble on the right, like your side of a conversation */
.prompt { margin: 18px 0 8px auto; padding: 10px 14px 11px; border-radius: var(--r-lg) var(--r-lg) var(--r-xs) var(--r-lg); background: var(--n-5); box-shadow: var(--shadow-1);
  width: fit-content; max-width: min(88%, 62ch); min-width: min(240px, 100%); }
.prompt .ph { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--fg-muted); margin-bottom: 3px; min-width: 0; }
.prompt .ph b { color: var(--accent-text); font-weight: 650; }
.prompt .ph time { margin-left: auto; color: var(--fg-faint); }
.prompt .pt { white-space: pre-wrap; overflow-wrap: break-word; font-size: 14.5px; }
/* not delivered yet: quieter than a sent prompt (no fill, dashed hairline), the marker says what happens next */
.prompt.pending { margin: 10px 0 6px auto; background: transparent; box-shadow: inset 0 0 0 1px var(--border-2); outline: 1px dashed var(--border-3); outline-offset: -1px; }
.prompt.pending .pt { color: var(--fg-2); }
.prompt.pending .to { color: var(--fg-muted); white-space: nowrap; background: none; box-shadow: none; height: auto; padding: 0; }
.prompt.pending .pstate { margin-left: auto; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; font-weight: 600; font-size: var(--t-xs);
  padding: 2px 8px 2px 7px; border-radius: var(--r-full); }
.prompt.pending .pstate .num { font-variant-numeric: tabular-nums; font-weight: 500; opacity: .85; }
.prompt.pending[data-mode="queue"] .pstate { color: var(--caution-text); background: var(--caution-soft); box-shadow: inset 0 0 0 1px var(--caution-line); }
.prompt.pending[data-mode="steer"] .pstate { color: var(--info); background: var(--info-soft); box-shadow: inset 0 0 0 1px var(--info-line); }
.prompt.pending .pa { display: flex; align-items: center; gap: 4px; margin: 8px -6px -4px 0; min-width: 0; }
.prompt.pending .pa .hint { flex: 1; min-width: 0; font-size: 12px; color: var(--fg-faint); text-wrap: pretty; }
.prompt.pending .pa .btn { flex: none; }
@media (pointer: coarse) { .prompt.pending .pa .btn { height: 40px; min-height: 40px; padding: 0 14px; } }
.thought { margin: 4px 0; min-width: 0; }
.thought > button { display: flex; align-items: center; gap: 6px; border: 0; background: none; color: var(--fg-muted); font-size: var(--t-sm); padding: 3px 0; min-height: var(--hit);
  width: 100%; max-width: 100%; min-width: 0; text-align: left; border-radius: var(--r-xs); transition: color var(--dur-hover); }
.thought > button > span:first-of-type { flex: none; }
.thought .tb { margin: 4px 0 6px 2px; padding-left: 12px; box-shadow: inset 2px 0 0 var(--n-6); color: var(--fg-muted); font-size: var(--t-md); font-style: italic; }
.thought .pv { color: var(--fg-faint); font-style: italic; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1 1 auto; min-width: 0; }
/* what it does right now: a slow light passes along the row while it works */
.live { display: flex; align-items: center; gap: 10px; margin: 14px 0 4px; padding: 9px 12px; border-radius: var(--r); font-size: 13px; color: var(--fg-2); min-width: 0;
  background: var(--bg-panel); box-shadow: 0 0 0 1px rgba(255,123,58,.16); position: relative; overflow: hidden; }
.live > span:nth-child(2) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (prefers-reduced-motion: no-preference) {
  .live::before { content: ""; position: absolute; inset: 0; background: linear-gradient(90deg in oklab, transparent, rgba(255,123,58,.08), transparent); translate: -100% 0;
    animation: sweep 2.6s var(--ease-in-out) infinite; pointer-events: none; }
}
@keyframes sweep { to { translate: 100% 0; } }
.note { display: flex; align-items: center; gap: 8px; color: var(--fg-muted); font-size: var(--t-sm); margin: 6px 0; }
.note::before, .note::after { content: ""; flex: 1; height: 1px; background: var(--border); min-width: 12px; }
.note span { max-width: 80%; text-align: center; overflow-wrap: anywhere; }
.alert { display: flex; gap: 10px; align-items: flex-start; margin: 8px 0; padding: 10px 12px; border-radius: var(--r); font-size: var(--t-md); overflow-wrap: anywhere; }
.alert.err { background: var(--negative-soft); box-shadow: 0 0 0 1px var(--negative-line); color: var(--negative-text); }
.alert.warn { background: var(--caution-soft); box-shadow: 0 0 0 1px var(--caution-line); color: var(--caution-text); }
.alert svg { margin-top: 2px; }
.sep { display: flex; align-items: center; gap: 10px; margin: 22px 0 8px; color: var(--fg-faint); font-size: var(--t-xs); }
.sep::after { content: ""; flex: 1; height: 1px; background: var(--border); }

/* handoffs: what agents send each other. No card: a rail on the left, a header line, the text.
   Results carry a status chip and the diff stat; chat and Baton's notes stay in the background. */
.ho { --rail: var(--border-3); margin: 18px 0; padding: 2px 0 2px 16px; box-shadow: inset 2px 0 0 var(--rail); }
.ho.result.ok { --rail: rgba(60,207,133,.55); } .ho.result.failed { --rail: rgba(255,95,91,.6); } .ho.request { --rail: var(--accent-line); }
.ho-h { display: flex; align-items: center; gap: 6px 8px; padding: 0 0 6px; font-size: var(--t-sm); color: var(--fg-muted); flex-wrap: wrap; min-width: 0; }
.ho-h > svg { color: var(--fg-faint); }
.ho-h b { color: var(--fg); font-weight: 650; overflow-wrap: anywhere; }
.ho-h .arrow { color: var(--fg-faint); }
.ho-h .chips { margin-left: auto; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.ho-h time { color: var(--fg-faint); font-size: var(--t-xs); }
.ho-b { padding: 0; font-size: var(--t-base); }
.ho-b .msg { font-size: var(--t-base); }
.ho.result.ok .ho-h > svg { color: var(--positive); }
.ho.result.failed .ho-h > svg { color: var(--negative); }
.ho.quiet { --rail: var(--border); margin: 10px 0; }
.ho.quiet .ho-h { padding-bottom: 2px; font-size: var(--t-xs); }
.ho.quiet .ho-h b { font-weight: 550; color: var(--fg-2); }
.ho.quiet .ho-b .msg { font-size: var(--t-md); color: var(--fg-muted); line-height: 1.5; }
.ho.quiet .ho-b .msg strong { color: var(--fg-2); }
.checks { display: grid; gap: 4px; padding: 8px 0 0; }
.check { display: flex; align-items: center; gap: 8px; font-size: var(--t-sm); padding: 6px 9px; border-radius: var(--r-xs); background: var(--bg-sunken); box-shadow: var(--well); min-width: 0; }
.check code { font-family: var(--mono); font-size: 12px; color: var(--fg-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.check.ok svg { color: var(--positive); } .check.bad svg { color: var(--negative); }

/* tool calls */
.tools { margin: 6px 0; border-radius: var(--r); background: var(--bg-panel); box-shadow: 0 0 0 1px var(--border); overflow: hidden; }
.tools-h { display: flex; align-items: center; gap: 8px; width: 100%; border: 0; background: transparent; min-height: var(--hit); padding: 6px 10px; color: var(--fg-muted); font-size: var(--t-sm); text-align: left;
  transition: background-color var(--dur-hover), color var(--dur-hover); }
.tools-h > span:not(.tsum):not(.spin) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chev { transition: rotate var(--dur-fast) var(--ease-out); }
.tools.open > .tools-h .chev, [aria-expanded="true"] > .chev { rotate: 90deg; }
.tools-h .tsum { display: flex; gap: 6px; margin-left: auto; flex: none; }
.tools-b { box-shadow: inset 0 1px 0 var(--border); }
.tl { box-shadow: inset 0 1px 0 var(--border); } .tl:first-child { box-shadow: none; }
.tl-h { display: flex; align-items: center; gap: 9px; width: 100%; border: 0; background: transparent; padding: 6px 10px; text-align: left; min-height: var(--hit); color: var(--fg-2); min-width: 0;
  transition: background-color var(--dur-hover); }
.tl-h .ico { color: var(--fg-muted); display: grid; }
.tl-verb { font-size: 13px; font-weight: 550; color: var(--fg); white-space: nowrap; }
.tl-tgt { font-family: var(--mono); font-size: 12px; color: var(--fg-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1 1 auto; }
.tl-sum { font-size: 12px; color: var(--fg-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 38%; flex: 0 1 auto; }
.tl-st { flex: none; display: grid; place-items: center; width: 16px; }
.tl-st.completed { color: var(--positive); } .tl-st.failed { color: var(--negative); }
.tl.coord .tl-verb { color: var(--fg-muted); font-weight: 500; } .tl.coord .ico { color: var(--fg-faint); }
.tl.failed .tl-verb { color: var(--negative-text); }
.tl-b { padding: 2px 10px 10px 35px; min-width: 0; }
.spin { width: 12px; height: 12px; border-radius: 50%; flex: none; border: 1.6px solid rgba(255,123,58,.22); border-top-color: var(--accent); display: inline-block; }
@media (prefers-reduced-motion: no-preference) { .spin { animation: spin .8s linear infinite; } }
@keyframes spin { to { rotate: 360deg; } }
.term { position: relative; margin: 4px 0 0; border-radius: var(--r-sm); background: var(--bg-sunken); box-shadow: var(--well); }
.term pre { margin: 0; padding: 9px 11px; font: 12px/1.5 var(--mono); color: var(--fg-code); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 360px; overflow: auto; }
.term .tf { display: flex; align-items: center; gap: 8px; padding: 5px 8px 5px 11px; box-shadow: inset 0 1px 0 var(--border); font-size: var(--t-xs); color: var(--fg-faint); }
.term .tf .btn { margin-left: auto; }
.diff { margin: 6px 0 0; border-radius: var(--r-sm); overflow: hidden; background: var(--bg-sunken); box-shadow: var(--well); }
.diff-h { display: flex; align-items: center; gap: 8px; padding: 7px 10px; font: 12px var(--mono); color: var(--fg-2); box-shadow: inset 0 -1px 0 var(--border); min-width: 0; }
.diff-h .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
.plus { color: var(--positive); } .minus { color: var(--negative); }
.diff-l { font: 12px/1.5 var(--mono); max-height: 380px; overflow: auto; }
.diff-l div { display: flex; white-space: pre-wrap; overflow-wrap: anywhere; padding: 0 10px 0 0; }
.diff-l div::before { content: attr(data-s); flex: none; width: 22px; text-align: center; color: var(--fg-faint); user-select: none; }
.diff-l .a { background: rgba(60,207,133,.08); color: #c9f5dd; } .diff-l .a::before { color: var(--positive); }
.diff-l .d { background: rgba(255,95,91,.08); color: #ffcfcd; } .diff-l .d::before { color: var(--negative); }
.diff-l .c { color: var(--fg-muted); }
.diff-more { padding: 5px 10px; font-size: var(--t-xs); color: var(--fg-faint); box-shadow: inset 0 1px 0 var(--border); }

/* diff review: tap lines, comment, send to the worker */
.rv-bar { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 0; background: var(--bg-app); min-width: 0; box-shadow: 0 1px 0 var(--border); margin-bottom: 12px; }
.rv-bar b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-bar .btn.pri { margin-left: auto; }
.rv-file { padding: 0; overflow: hidden; }
.rv-file .diff-h { padding: 10px 12px; background: var(--bg-raised-hi); }
.rv-lines { font: 12px/1.6 var(--mono); padding: 4px 0; }
.rv-l { display: flex; min-width: 0; cursor: pointer; -webkit-tap-highlight-color: transparent; transition: background-color var(--dur-hover), box-shadow var(--dur-hover); }
.rv-l .n { flex: none; width: 38px; padding-right: 6px; text-align: right; color: var(--fg-faint); user-select: none; }
.rv-l .s { flex: none; width: 16px; text-align: center; color: var(--fg-faint); user-select: none; }
.rv-l .t { flex: 1; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; padding-right: 8px; }
.rv-l.a { background: rgba(60,207,133,.075); color: #c9f5dd; } .rv-l.a .s { color: var(--positive); }
.rv-l.d { background: rgba(255,95,91,.075); color: #ffcfcd; } .rv-l.d .s { color: var(--negative); }
.rv-l.c { color: var(--fg-muted); }
.rv-l.sel { background: var(--accent-soft); box-shadow: inset 3px 0 0 var(--accent); }
.rv-act { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 8px 8px 8px 38px; font: 12px var(--sans); box-shadow: inset 3px 0 0 var(--accent); background: rgba(255,123,58,.05); }
.rv-c { margin: 4px 10px 8px 38px; padding: 9px 11px; border-radius: var(--r-sm); font: 13px/1.45 var(--sans); background: var(--bg-raised-hi); box-shadow: inset 3px 0 0 var(--accent), var(--ring); }
.rv-c.sent { box-shadow: inset 3px 0 0 var(--info), var(--ring); }
.rv-c .rv-t { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--fg); }
.rv-c .rv-s { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; font-size: 12px; }
.rv-c .rv-s .btn { margin-left: auto; }
.rv-to { color: var(--info); }
.rv-at { padding: 6px 10px 0 38px; font: var(--t-xs) var(--mono); color: var(--fg-faint); overflow-wrap: anywhere; }
.rv-q { max-height: 160px; overflow: auto; margin: 0; padding: 8px; border-radius: var(--r-sm); font: 12px/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; background: var(--bg-sunken); box-shadow: var(--well); }
@media (max-width: 420px) { .rv-l .n { width: 30px; } .rv-c, .rv-act { margin-left: 8px; padding-left: 10px; } .rv-at { padding-left: 10px; } }

/* markdown */
.md > :first-child { margin-top: 0; } .md > :last-child { margin-bottom: 0; }
.md p { margin: 0 0 10px; }
.md h3, .md h4, .md h5, .md h6 { margin: 18px 0 8px; font-weight: 650; letter-spacing: -.01em; line-height: 1.3; }
.md h3 { font-size: 18px; } .md h4 { font-size: 16px; } .md h5 { font-size: 14.5px; } .md h6 { font-size: 13px; color: var(--fg-2); }
.md ul, .md ol { margin: 0 0 10px; padding-left: 22px; } .md li { margin: 3px 0; } .md li > ul, .md li > ol { margin: 4px 0; }
.md li::marker { color: var(--fg-faint); }
.md li.task { list-style: none; margin-left: -20px; display: flex; gap: 8px; align-items: baseline; }
.md .box { width: 14px; height: 14px; border-radius: 4px; flex: none; display: inline-grid; place-items: center; font-size: 10px; transform: translateY(2px);
  background: var(--bg-sunken); box-shadow: var(--well); color: var(--positive); }
.md li.task.done { color: var(--fg-muted); }
.md code { font: 12.5px var(--mono); padding: 1px 5px; border-radius: 5px; background: var(--bg-selected); box-shadow: var(--ring); color: var(--fg-inline-code); overflow-wrap: anywhere; }
.md .code { margin: 8px 0 14px; border-radius: var(--r); background: var(--bg-sunken); box-shadow: inset 0 0 0 1px var(--border); overflow: hidden; }
.md .code-h { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 4px 0 12px; box-shadow: inset 0 -1px 0 var(--border); background: rgba(255,255,255,.02); }
.md .code-h > span { font: 500 11px var(--mono); color: var(--fg-faint); text-transform: lowercase; letter-spacing: .02em; }
.md .code-h .copy { margin-left: auto; height: 24px; min-height: 24px; padding: 0 8px; font-size: var(--t-xs); color: var(--fg-muted); }
.md pre { position: relative; margin: 0; padding: 12px 14px; overflow: auto; }
.md pre code { padding: 0; box-shadow: none; background: none; color: var(--fg-code); font-size: 12.5px; line-height: 1.55; white-space: pre; overflow-wrap: normal; }

.md blockquote { margin: 6px 0 10px; padding: 2px 0 2px 12px; box-shadow: inset 2px 0 0 var(--accent); color: var(--fg-2); }
.md hr { border: 0; height: 1px; background: var(--border-2); margin: 14px 0; }
.md strong { font-weight: 650; color: #fff; } .md em { color: var(--fg-2); } .md del { color: var(--fg-faint); }
.md a { text-decoration: underline; text-decoration-color: rgba(255,184,146,.35); overflow-wrap: anywhere; }
.md .tbl { overflow-x: auto; margin: 6px 0 12px; border-radius: var(--r); box-shadow: 0 0 0 1px var(--border-2); }
.md table { border-collapse: collapse; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums; }
.md th { text-align: left; font-weight: 600; color: var(--fg-2); background: var(--bg-raised-hi); padding: 7px 10px; box-shadow: inset 0 -1px 0 var(--border-2); white-space: nowrap; }
.md td { padding: 6px 10px; box-shadow: inset 0 1px 0 var(--border); vertical-align: top; }

/* ── cards (inbox, agents, changes): r 14, padding 16 ── */
.h2 { display: flex; align-items: center; gap: 8px; margin: 4px 0 14px; flex-wrap: wrap; min-width: 0; }
.h2 h2 { font-size: var(--t-sm); font-weight: 600; margin: 0; color: var(--fg-muted); }
.h2 .line { flex: 1; height: 1px; background: var(--border); min-width: 16px; }
.filters { display: flex; gap: 4px; flex-wrap: wrap; margin: 4px 0 14px; }
.filters .btn { gap: 6px; }
.filters .btn[aria-pressed="true"] { background: var(--bg-selected); box-shadow: var(--edge), 0 0 0 1px var(--border-2); }
.cards { display: grid; gap: 10px; }
.card { border-radius: var(--r-lg); background: var(--bg-card); box-shadow: var(--shadow-1); padding: 16px; position: relative; min-width: 0;
  transition: box-shadow var(--dur-hover) var(--ease-out), background-color var(--dur-hover), scale var(--dur-press) var(--ease-out); }
.cards > * + *, .content > .card + .card, .content > .card + .h2 { margin-top: 12px; }
/* the one to act on first: a warm ring and a lit edge on the left */
.card.sel { box-shadow: var(--edge), 0 0 0 1px var(--accent-line), 0 0 0 4px rgba(255,123,58,.06), 0 2px 8px rgba(0,0,0,.35); }
.card.click { cursor: pointer; }
.card.click:focus-visible { outline-offset: 3px; }
.card-k { display: flex; align-items: center; gap: 8px; font-size: var(--t-sm); font-weight: 600; color: var(--fg-2); min-width: 0; flex-wrap: wrap; }
.card-k .ago { margin-left: auto; font-weight: 450; color: var(--fg-faint); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.card h3 { margin: 8px 0 2px; font-size: var(--t-lg); font-weight: 600; letter-spacing: -.008em; line-height: 1.4; overflow-wrap: anywhere; }
.card .well { margin: 12px 0 0; padding: 10px 12px; border-radius: var(--r-sm); background: var(--bg-sunken); box-shadow: var(--well); font: 12.5px/1.55 var(--mono); color: var(--fg-2);
  white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto; }
.card .acts { display: flex; gap: 8px; margin-top: 16px; flex-wrap: wrap; align-items: center; }
.card.spec .spec-red { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.card.spec .spec-red .well { flex-basis: 100%; }
.card.spec .spec-cmd { margin-top: 10px; color: var(--fg-2); }
.card.spec .spec-md { margin-top: 10px; max-height: 420px; overflow: auto; padding: 10px 12px; border-radius: var(--r-sm); background: var(--bg-sunken); box-shadow: inset 0 0 0 1px var(--border); }
.card.spec .spec-tests { margin-top: 12px; }
.card.spec .spec-tests h4 { margin: 0 0 6px; font-size: 13px; }
.card.spec .spec-test .tools-h { display: flex; gap: 8px; align-items: center; width: 100%; }
.card.spec .spec-test.open .chev { rotate: 90deg; }
.card.spec .spec-test pre { margin: 6px 0 8px; max-height: 360px; overflow: auto; }
.card .acts .spacer { flex: 1; }
.keys { display: flex; gap: 6px; align-items: center; justify-content: flex-end; margin-top: 10px; color: var(--fg-faint); font-size: var(--t-xs); }
@media (pointer: coarse) { .keys { display: none; } }
.k-approval, .k-question { color: var(--caution); } .k-question { color: var(--accent-text); } .k-plan { color: var(--plan); } .k-failed, .k-merge, .k-conflict, .k-budget { color: var(--negative); }
.k-ready { color: var(--positive); } .k-stalled, .k-looping, .k-scope { color: var(--caution); }
.empty { text-align: center; color: var(--fg-muted); padding: 72px 20px; max-width: 42ch; margin: 0 auto; }
.empty .ei { width: 48px; height: 48px; margin: 0 auto 18px; border-radius: 14px; display: grid; place-items: center; color: var(--fg-2);
  background: var(--n-4); box-shadow: var(--shadow-2); }
.empty .ei svg.i { width: 22px; height: 22px; stroke-width: 1.4; }
.empty b { display: block; color: var(--fg); font-weight: 600; font-size: var(--t-lg); margin-bottom: 4px; text-wrap: balance; }
.empty p { margin: 0; font-size: var(--t-md); }
.empty .acts { display: flex; gap: 8px; justify-content: center; margin-top: 20px; flex-wrap: wrap; }

/* loading: skeleton shapes where the content will be, a slow shimmer across them */
.skel { display: grid; gap: 12px; }
.skel .sk { border-radius: var(--r-lg); background: var(--bg-card); box-shadow: var(--shadow-1); padding: 16px; display: grid; gap: 10px; }
.skel i { display: block; height: 10px; border-radius: 5px; background: var(--n-5); position: relative; overflow: hidden; }
.skel i.w1 { width: 34%; } .skel i.w2 { width: 78%; height: 14px; } .skel i.w3 { width: 58%; } .skel i.w4 { width: 92%; } .skel i.w5 { width: 46%; }
.skel.lines { gap: 7px; } .skel.lines i { height: 12px; border-radius: 3px; }
@media (prefers-reduced-motion: no-preference) {
  .skel i::after { content: ""; position: absolute; inset: 0; background: linear-gradient(90deg in oklab, transparent, rgba(255,255,255,.06), transparent); translate: -100% 0;
    animation: sweep 1.4s var(--ease-in-out) infinite; }
}

.agrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
.ac-top { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ac-top b { font-weight: 650; font-size: var(--t-base); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.ac-top .st { margin-left: auto; font-size: 12px; color: var(--fg-muted); white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; flex: none; }
.ac-meta { color: var(--fg-muted); font-size: 12px; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 5px; min-width: 0; }
.ac-meta > span { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.ac-now { margin-top: 12px; font-size: var(--t-sm); color: var(--fg-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 7px 9px; border-radius: var(--r-xs); background: var(--bg-sunken); box-shadow: var(--well); }
.ac-stats { display: flex; gap: 6px 14px; margin-top: 12px; font-size: 12px; color: var(--fg-muted); flex-wrap: wrap; }
.meter { height: 4px; border-radius: 4px; background: var(--bg-sunken); box-shadow: var(--well); margin-top: 12px; overflow: hidden; }
.meter i { display: block; height: 100%; border-radius: 4px; background: var(--accent); transition: width var(--dur-sheet) var(--ease-out); }
.meter.done i { background: var(--positive); }

.files { display: grid; grid-template-columns: minmax(0, 1fr); margin-top: 12px; border-radius: var(--r-sm); background: var(--bg-sunken); box-shadow: var(--well); overflow: hidden; }
.file { display: flex; align-items: baseline; gap: 10px; padding: 7px 10px; font: 12px/1.45 var(--mono); box-shadow: inset 0 1px 0 var(--border); min-width: 0; }
.file:first-child { box-shadow: none; }
.file .p { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg); }
.file .p i { font-style: normal; color: var(--fg-faint); }
.file .num { flex: none; }

/* ── inspector ── */
.insp-s { padding: 16px; box-shadow: inset 0 -1px 0 var(--border); }
.insp-s h4 { margin: 0 0 12px; font-size: 12px; font-weight: 600; color: var(--fg-muted); display: flex; align-items: center; gap: 8px; }
.mem-a { margin-top: 10px; font-size: var(--t-sm); }
.mem-h { display: flex; align-items: center; gap: 8px; }
.mem-h b { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mem-sp { color: var(--fg-muted); letter-spacing: -1px; font-size: 11px; }
.mem-a small { display: block; margin: 3px 0 0 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kv dd.warn { color: var(--caution); } .kv dd.minus { color: var(--negative); }
.kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 7px 14px; font-size: var(--t-sm); margin: 0; }
.kv dt { color: var(--fg-muted); } .kv dd { margin: 0; text-align: right; color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.insp .acts { display: flex; gap: 6px; margin-top: 14px; flex-wrap: wrap; }
.tasks { display: grid; gap: 2px; }
.task { display: flex; gap: 9px; align-items: flex-start; font-size: 13px; padding: 6px 8px; border-radius: var(--r-sm); min-width: 0; transition: background-color var(--dur-hover); }
button.task { width: 100%; border: 0; background: transparent; text-align: left; color: inherit; }
.task .tb2 { flex: 1; min-width: 0; overflow-wrap: anywhere; } .task small { display: block; color: var(--fg-faint); font-size: var(--t-xs); }
.task .tick2 { margin-top: 3px; width: 14px; height: 14px; border-radius: 4px; flex: none; background: var(--bg-sunken); box-shadow: inset 0 0 0 1.5px var(--n-7); display: grid; place-items: center; }
.task.done .tick2 { color: var(--positive); } .task.done .tb2 { color: var(--fg-muted); }
.task.running .tick2::after { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.task.failed .tick2 { color: var(--negative); }

/* ── composer: box r 18, send button inset 6 → r 12 ── */
.composer { flex: none; padding: 8px 20px 16px; background: linear-gradient(transparent, var(--bg-app) 24%); position: relative; z-index: 2; }
.cbox { max-width: 840px; margin: 0 auto; border-radius: var(--r-xl); background: var(--n-2); box-shadow: inset 0 1px 0 rgba(255,255,255,.04), 0 0 0 1px var(--border-2), 0 10px 30px rgba(0,0,0,.55);
  transition: box-shadow var(--dur-fast) var(--ease-out); }
.cbox:focus-within { box-shadow: inset 0 1px 0 rgba(255,255,255,.04), 0 0 0 1px var(--accent-line), 0 0 0 4px rgba(255,123,58,.07), 0 10px 30px rgba(0,0,0,.55); }
.cbox textarea { display: block; width: 100%; border: 0; outline: 0; resize: none; background: transparent; padding: 13px 16px 4px; font-size: 14.5px; line-height: 1.5; max-height: 220px; min-height: 48px; }
.cbox textarea::placeholder { color: var(--fg-faint); }
/* nothing to send yet: the send button waits, quietly */
.cbox:has(textarea:placeholder-shown) .send { background: var(--n-6); color: var(--fg-muted); box-shadow: var(--edge), 0 0 0 1px var(--border-2); }
.crow { display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 10px; min-width: 0; }
.to { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 9px; border-radius: var(--r-full); font-size: 12px; color: var(--fg-2); background: var(--bg-raised-hi); box-shadow: var(--ring);
  white-space: nowrap; min-width: 0; max-width: 60%; overflow: hidden; }
.to b { color: var(--fg); font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
/* steer / queue: three equal segments and one thumb that slides between them */
.dlv { display: inline-grid; grid-template-columns: repeat(3, 1fr); height: 26px; padding: 2px; border-radius: var(--r-full); background: var(--bg-sunken); box-shadow: inset 0 1px 2px rgba(0,0,0,.5), 0 0 0 1px var(--border-2); position: relative; --dlv-i: 0; }
.dlv[hidden] { display: none; }
.dlv::before { content: ""; position: absolute; top: 2px; bottom: 2px; left: 2px; width: calc((100% - 4px) / 3); border-radius: var(--r-full); background: var(--n-6);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.08), 0 1px 2px rgba(0,0,0,.5); translate: calc(var(--dlv-i) * 100%) 0; pointer-events: none; }
.dlv button { position: relative; border: 0; background: transparent; color: var(--fg-muted); font: inherit; font-size: var(--t-xs); padding: 0 10px; border-radius: var(--r-full); cursor: pointer;
  transition: color var(--dur-hover); display: inline-flex; align-items: center; justify-content: center; gap: 4px; }
.dlv button.on { color: var(--fg); }
.dlv button svg.i { width: 12px; height: 12px; stroke-width: 1.8; }
.crow .grow { flex: 1; } .crow .hint { color: var(--fg-faint); font-size: var(--t-xs); display: flex; gap: 4px; align-items: center; white-space: nowrap; }
.send { width: 34px; height: 34px; border-radius: 12px; flex: none; }
.send svg.i { stroke-width: 2; }
.suggest { z-index: 6; position: absolute; left: 50%; translate: -50% 0; bottom: calc(100% - 6px); width: min(840px, calc(100% - 40px)); max-height: 260px; overflow-y: auto; padding: 6px;
  border-radius: var(--r-lg); background: var(--bg-overlay); box-shadow: var(--shadow-float); transform-origin: bottom center; }
.sg { display: flex; align-items: center; gap: 10px; min-height: var(--hit); padding: 6px 10px; border-radius: var(--r-sm); font-size: 13px; cursor: pointer; min-width: 0; }
.sg.on { background: var(--bg-selected); }
.sg b { font-family: var(--mono); font-size: 12.5px; font-weight: 500; white-space: nowrap; } .sg span { color: var(--fg-muted); font-size: var(--t-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }

.jump { position: absolute; left: 50%; bottom: 124px; translate: -50% 0; z-index: 4; box-shadow: var(--shadow-float); border-radius: var(--r-full); padding: 0 14px 0 11px; }

/* ── palette, dialogs, toasts ── */
.scrim { position: fixed; inset: 0; background: rgba(0,0,0,.6); z-index: 20; display: flex; justify-content: center; align-items: flex-start; padding: 14vh 16px 16px; }
.pal { width: min(620px, 100%); border-radius: var(--r-xl); background: var(--bg-overlay); box-shadow: var(--shadow-float); overflow: hidden; transform-origin: top center; }
.pal input { width: 100%; border: 0; outline: 0; background: transparent; padding: 15px 18px; font-size: var(--t-lg); box-shadow: inset 0 -1px 0 var(--border); }
.pal-l { max-height: 52vh; overflow-y: auto; padding: 6px; }
.pal-g { padding: 10px 10px 4px; font-size: var(--t-xs); font-weight: 550; color: var(--fg-faint); }
.pal-i { display: flex; align-items: center; gap: 10px; min-height: var(--hit); padding: 6px 10px; border-radius: 10px; font-size: var(--t-md); color: var(--fg-2); cursor: pointer; min-width: 0; }
.pal-i > svg { color: var(--fg-muted); }
.pal-i > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.pal-i.on { background: var(--bg-selected); color: var(--fg); box-shadow: var(--edge); }
.pal-i.on > svg { color: var(--accent); }
.pal-i small { margin-left: auto; color: var(--fg-faint); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 45%; }
.dlg { width: min(440px, 100%); border-radius: var(--r-xl); background: var(--bg-overlay); box-shadow: var(--shadow-float); padding: 22px; }
.dlg h3 { margin: 0 0 6px; font-size: var(--t-xl); letter-spacing: -.012em; } .dlg p { margin: 0 0 16px; color: var(--fg-muted); font-size: var(--t-md); }
.dlg label { display: block; font-size: var(--t-sm); color: var(--fg-2); margin-bottom: 6px; font-weight: 550; }
.field { width: 100%; height: 44px; padding: 0 12px; border-radius: var(--r); border: 0; background: var(--bg-sunken); box-shadow: var(--well), 0 0 0 1px var(--border-2); outline: 0; font-size: 16px;
  transition: box-shadow var(--dur-fast) var(--ease-out); }
.field:focus { box-shadow: var(--well), 0 0 0 1px var(--accent-line), 0 0 0 4px rgba(255,123,58,.08); }
.dlg .acts { display: flex; gap: 8px; justify-content: flex-end; margin-top: 18px; flex-wrap: wrap; }
.dlg.full { width: min(920px, 100%); max-height: 88vh; display: flex; flex-direction: column; }
.dlg.full .full-b { overflow: auto; flex: 1; min-height: 0; padding-right: 4px; }
.ho-full { display: flex; align-items: center; gap: 10px; padding: 6px 0 0; font-size: var(--t-sm); }
.toasts { position: fixed; right: 18px; bottom: 18px; display: grid; gap: 8px; z-index: 30; pointer-events: none; justify-items: end; }
.toast { pointer-events: auto; display: flex; align-items: center; gap: 10px; max-width: min(440px, calc(100vw - 36px)); padding: 10px 14px 10px 12px; border-radius: var(--r); font-size: 13px;
  background: var(--n-5); box-shadow: var(--shadow-float); overflow-wrap: anywhere; }
.toast svg { color: var(--positive); }
.toast.err { color: var(--fg); }
.toast.err svg { color: var(--negative); }
.devs { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 8px; }
.dev { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.dev > span:last-child { display: flex; gap: 4px; flex-shrink: 0; }
.gate { min-height: 100dvh; display: grid; place-items: center; padding: 24px; }
.gate .card { max-width: 420px; text-align: center; padding: 28px; }
.gate .mark { margin: 0 auto 16px; width: 48px; height: 48px; }
.gate .mark svg { width: 48px; height: 48px; }

/* ── motion ──
   Presence: things that arrive get @starting-style (so the browser transitions from it, and a
   second change mid-way simply retargets); things that leave get a class that sets where they go,
   and are removed once there. Lists stagger new rows in small groups via --i. */
@media (prefers-reduced-motion: no-preference) {
  /* press feedback: a quick, small scale from the pointer */
  .btn:active:not(:disabled), .chip[data-menu]:active { scale: .97; }
  .card.click:active { scale: .992; }
  .nav button:active, .agent-link:active, .pal-i:active, .sg:active, .task:active { scale: .985; }
  .nav button, .agent-link, .pal-i, .sg, .task, .chip { transition: background-color var(--dur-hover), color var(--dur-hover), scale var(--dur-press) var(--ease-out); }
  /* sliding indicators: the nav highlight, the autonomy thumb, the steer/queue thumb */
  .nav::before, .switch::before, .dlv::before { transition: translate var(--dur-sheet) var(--ease-drawer), opacity var(--dur-fast), background-color var(--dur-fast); }
  /* new rows in a list (an approval, a message): rise 6px and fade, a beat after the one above */
  .enter { transition: opacity var(--dur-base) var(--ease-out), translate var(--dur-base) var(--ease-out); transition-delay: calc(var(--i, 0) * var(--stagger)); }
  @starting-style { .enter { opacity: 0; translate: 0 6px; } }
  /* rows that go away (an answered approval): they fade and give their space back at the same time */
  .leaving { opacity: 0; scale: .985; filter: blur(2px); overflow: hidden; pointer-events: none;
    transition: opacity var(--dur-exit) ease-out, scale var(--dur-exit) ease-out, filter var(--dur-exit) ease-out,
      height var(--dur-base) var(--ease-in-out), margin var(--dur-base) var(--ease-in-out), padding var(--dur-base) var(--ease-in-out); }
  /* switching views is instant (you do it many times an hour); only the highlight travels */
  /* overlays: the scrim fades, the panel scales up a touch from where it opens */
  .scrim { transition: opacity var(--dur-fast) var(--ease-out); }
  /* dialogs (now and then) scale up a touch from the centre; the command menu (many times an hour,
     often from the keyboard) opens at once and only fades on its way out */
  .dlg { transition: opacity var(--dur-fast) var(--ease-out), scale var(--dur-base) var(--ease-out), translate var(--dur-base) var(--ease-out); }
  .pal { transition: opacity var(--dur-exit) var(--ease-out); }
  @starting-style { .scrim:has(.dlg) { opacity: 0; } .dlg { opacity: 0; scale: .97; } }
  .scrim.out { opacity: 0; transition-duration: var(--dur-exit); }
  .scrim.out .pal, .scrim.out .dlg { opacity: 0; scale: .985; transition-duration: var(--dur-exit); }
  /* toasts: rise in, leave smaller, blurred and faster */
  .toast { transition: opacity var(--dur-base) var(--ease-out), translate var(--dur-base) var(--ease-out), scale var(--dur-base) var(--ease-out), filter var(--dur-exit); }
  @starting-style { .toast { opacity: 0; translate: 0 8px; scale: .98; } }
  .toast.out { opacity: 0; translate: 0 4px; scale: .98; filter: blur(3px); transition-duration: var(--dur-exit); }
  /* a question or an approval coming in: its card arrives with a short ring pulse */
  .jump { transition: opacity var(--dur-fast) var(--ease-out), translate var(--dur-base) var(--ease-out); }
  @starting-style { .jump { opacity: 0; translate: -50% 6px; } }
  .away, .banner > *, .prompt.pending { transition: opacity var(--dur-base) var(--ease-out), translate var(--dur-base) var(--ease-out); }
  @starting-style { .away, .prompt.pending { opacity: 0; translate: 0 6px; } }
  .vswitch .track { transition: background-color var(--dur-fast); }
  .vswitch .track i { transition: translate var(--dur-fast) var(--ease-out), background-color var(--dur-fast); }
  /* a count that goes up: the badge bumps once */
  .bump { animation: bump 360ms var(--ease-pop); }
}
@keyframes bump { 0% { scale: .6; } 60% { scale: 1.12; } 100% { scale: 1; } }
/* switching themes or resizing never animates the whole page */
.no-motion, .no-motion *, .no-motion *::before, .no-motion *::after { transition: none !important; }

/* ── hover: only where there is a real pointer ── */
@media (hover: hover) and (pointer: fine) {
  a:hover { text-decoration: underline; }
  ::-webkit-scrollbar-thumb:hover { background: var(--n-7); }
  .nav button:hover:not(.on), .agent-link:hover:not(.on) { background: var(--bg-hover); color: var(--fg); }
  .nav button:hover svg { color: var(--fg-2); } .nav button.on:hover svg { color: var(--accent); }
  .side-h button:hover { color: var(--fg); background: var(--bg-hover); }
  .btn:hover:not(:disabled) { background: var(--n-6); }
  .btn.pri:hover:not(:disabled) { background: var(--accent-hi); }
  .btn.go:hover:not(:disabled) { background: rgba(60,207,133,.14); }
  .btn.bad:hover:not(:disabled) { background: rgba(255,95,91,.1); }
  .btn.ghost:hover:not(:disabled) { background: var(--bg-hover); color: var(--fg); }
  .switch button:hover:not(.on) { color: var(--fg); }
  .dlv button:hover:not(.on) { color: var(--fg-2); }
  .thought > button:hover { color: var(--fg-2); }
  .tools-h:hover { background: var(--bg-hover); color: var(--fg-2); }
  .tl-h:hover { background: var(--bg-hover); }
  .rv-l:hover:not(.sel) { box-shadow: inset 2px 0 0 var(--border-3); }
  .card.click:hover { box-shadow: var(--edge), 0 0 0 1px var(--border-3), 0 2px 10px rgba(0,0,0,.4); }
  .task:hover { background: var(--bg-hover); }
  .sg:hover { background: var(--bg-selected); }
  .pal-i:hover:not(.on) { background: var(--bg-hover); }
  .md .code-h .copy:hover { color: var(--fg); }
  .md tr:hover td { background: rgba(255,255,255,.015); }
}

/* ── medium: no inspector ── */
@media (max-width: 1180px) { .app { grid-template-columns: var(--side) minmax(0, 1fr); } .insp { display: none; } }

/* ── phones and narrow windows: one column, a tab bar at the bottom, the run's controls in a sheet ── */
@media (max-width: 820px) {
  :root { --nav-step: 46px; }
  body { font-size: 15px; }
  .mob-only { display: inline-flex !important; }
  .desk-only { display: none !important; }
  .app, .app.no-insp { grid-template-columns: minmax(0, 1fr); height: calc(100dvh - var(--tabbar) - env(safe-area-inset-bottom)); }
  body.kb .app { height: 100dvh; }
  /* the run sheet: the sidebar, lifted from the bottom over a dimmed page; drag it down to close */
  .side { position: fixed; left: 0; right: 0; bottom: 0; z-index: 25; width: 100%; max-height: min(88dvh, 760px); overflow-y: auto; overscroll-behavior: contain;
    padding: 0 env(safe-area-inset-right) 0 env(safe-area-inset-left); border-radius: 20px 20px 0 0; background: var(--n-2);
    box-shadow: 0 0 0 1px var(--border-2), 0 -12px 40px rgba(0,0,0,.6); translate: 0 calc(100% + 24px); visibility: hidden; }
  .app.menu .side { translate: 0 0; visibility: visible; }
  .app::after { content: ""; position: fixed; inset: 0; z-index: 24; background: rgba(0,0,0,.55); opacity: 0; pointer-events: none; }
  .app.menu::after { opacity: 1; pointer-events: auto; }
  .grab { display: block; width: 36px; height: 5px; border-radius: 3px; background: var(--n-7); margin: 8px auto 0; flex: none; }
  .grab, .side .brand { touch-action: none; }
  .side .agents-nav { flex: none; overflow: visible; }
  .side .side-foot { margin-top: auto; }
  .brand { padding-top: 8px; min-height: 52px; }
  .brand .close { margin-left: 4px; }
  .switch { margin: 0 12px 14px; } .switch button { min-height: 40px; font-size: 13px; }
  .nav button, .agent-link { min-height: 44px; font-size: var(--t-lg); }
  .bar { padding: env(safe-area-inset-top) max(12px, env(safe-area-inset-right)) 0 max(16px, env(safe-area-inset-left)); height: calc(var(--bar) + env(safe-area-inset-top)); gap: 8px; }
  .bar:has(.back) { padding-left: max(6px, env(safe-area-inset-left)); }
  .bar .back { display: inline-flex; width: 44px; height: 44px; flex: none; margin-right: -4px; }
  .bar h1 { flex: 0 1 auto; font-size: var(--t-xl); }
  .bar .titles { flex: 1 1 auto; flex-direction: column; align-items: flex-start; gap: 0; }
  .bar .sub { font-size: 12px; line-height: 1.3; }
  .bar .acts { gap: 4px; }
  .bar .acts .btn.sm { height: 36px; padding: 0 10px; }
  .bar .acts .btn.sm.icon { width: 40px; }
  .bar kbd, .bar [data-palette] { display: none; }
  .content { padding: 14px max(14px, env(safe-area-inset-right)) 20px max(14px, env(safe-area-inset-left)); }
  .card { padding: 14px; }
  .card h3 { font-size: 16px; }
  /* approvals: allow-type answers side by side, deny alone on its own row, all 48px */
  .card .acts { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .card .acts .btn { height: 48px; font-size: var(--t-lg); width: 100%; border-radius: 12px; }
  .card .acts .btn.wide, .card .acts > .btn:only-child { grid-column: 1 / -1; }
  .card .acts .spacer { display: none; }
  .card .acts .btn.deny { grid-column: 1 / -1; }
  .card .acts > .btn:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .filters { flex-wrap: nowrap; overflow-x: auto; margin: 0 -14px 12px; padding: 2px 14px; scrollbar-width: none; }
  .filters::-webkit-scrollbar { display: none; }
  .filters .btn { height: 36px; flex: none; }
  .file { flex-wrap: wrap; row-gap: 2px; padding: 8px 10px; }
  .file .p { white-space: normal; overflow-wrap: anywhere; flex-basis: 100%; }
  .prompt { max-width: 92%; }
  .composer { padding: 6px max(10px, env(safe-area-inset-right)) 10px max(10px, env(safe-area-inset-left)); }
  body.kb .composer { padding-bottom: max(10px, env(safe-area-inset-bottom)); }
  /* one row: text and send; the "to" chip shows while typing */
  .cbox { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; border-radius: 24px; }
  .crow { display: contents; }
  .crow .grow, .crow .hint { display: none; }
  .to { grid-column: 1 / -1; grid-row: 1; justify-self: start; margin: 8px 0 0 10px; max-width: calc(100% - 20px); }
  .dlv { grid-column: 1 / -1; grid-row: 1; justify-self: end; margin: 8px 10px 0 0; }
  .cbox:not(:focus-within) .to, .cbox:not(:focus-within) .dlv { display: none; }
  .cbox textarea { grid-column: 1; grid-row: 2; font-size: 16px; padding: 12px 6px 12px 16px; min-height: 48px; max-height: 32dvh; }
  .send { grid-column: 2; grid-row: 2; width: 40px; height: 40px; margin: 4px; border-radius: 20px; }
  .suggest { width: calc(100% - 20px); }
  /* the tab bar: five places in thumb reach, the current one lit by a capsule that slides */
  .tabbar { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); position: fixed; left: 0; right: 0; bottom: 0; height: calc(var(--tabbar) + env(safe-area-inset-bottom));
    padding: 0 max(6px, env(safe-area-inset-right)) env(safe-area-inset-bottom) max(6px, env(safe-area-inset-left)); z-index: 16; --tab-i: 0;
    background: rgba(13,13,15,.86); -webkit-backdrop-filter: saturate(1.4) blur(18px); backdrop-filter: saturate(1.4) blur(18px); box-shadow: 0 -1px 0 var(--border); }
  .tabbar::before { content: ""; position: absolute; top: 6px; height: 30px; left: max(6px, env(safe-area-inset-left));
    width: calc((100% - max(6px, env(safe-area-inset-left)) - max(6px, env(safe-area-inset-right))) / 5); background: var(--accent-soft);
    clip-path: inset(0 calc(50% - 27px) round 15px); translate: calc(var(--tab-i) * 100%) 0; pointer-events: none; }
  .tabbar[data-none]::before { opacity: 0; }
  .tabbar button { position: relative; border: 0; background: none; color: var(--fg-muted); display: grid; justify-items: center; align-content: start; gap: 3px; padding: 9px 0 0;
    font-size: 11px; font-weight: 550; min-width: 0; letter-spacing: .005em; transition: color var(--dur-hover); }
  .tabbar button > span:not(.dot) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .tabbar button svg.i { width: 22px; height: 22px; stroke-width: 1.5; transition: scale var(--dur-press) var(--ease-out), color var(--dur-hover); }
  .tabbar button.on { color: var(--fg); }
  .tabbar button.on svg { color: var(--accent); stroke-width: 1.7; }
  .tabbar .dot { position: absolute; top: 3px; left: calc(50% + 6px); min-width: 18px; height: 18px; padding: 0 5px; font-size: 10.5px; box-shadow: 0 0 0 2px var(--n-1); }
  .tabbar .dot.quiet { background: var(--n-6); color: var(--fg); }
  .tabbar .dot[data-n="0"] { display: none; }
  body.kb .tabbar { translate: 0 110%; pointer-events: none; }
  /* the top bar has the way back already */
  .rv-bar > [data-go="changes"] { display: none; }
  .tl-sum { display: none; }
  .tl-b { padding-left: 10px; }
  .agrid { grid-template-columns: minmax(0, 1fr); }
  .toasts { left: 12px; right: 12px; bottom: calc(var(--tabbar) + 12px + env(safe-area-inset-bottom)); justify-items: stretch; }
  .toast { max-width: none; }
  .jump { bottom: 92px; }
  /* dialogs become sheets from the bottom edge, where your thumb is */
  .scrim:has(.dlg) { align-items: flex-end; padding: 0; }
  .dlg { width: 100%; border-radius: 20px 20px 0 0; padding: 20px max(18px, env(safe-area-inset-right)) calc(18px + env(safe-area-inset-bottom)) max(18px, env(safe-area-inset-left)); max-height: 90dvh; overflow-y: auto; }
  .dlg.full { max-height: 92dvh; }
  .scrim:has(.pal) { padding-top: max(10vh, env(safe-area-inset-top)); }
  .dlg .acts .btn { height: 48px; flex: 1; border-radius: 12px; }
  .pastes { grid-column: 1 / -1; grid-row: 1; }
  .cbox:has(.pastes:not([hidden])) .to { display: none; }
  .vswitch { min-height: 44px; }
}
@media (max-width: 820px) and (prefers-reduced-motion: no-preference) {
  .side { transition: translate var(--dur-sheet) var(--ease-drawer), visibility 0s linear var(--dur-sheet); }
  .app.menu .side { transition: translate var(--dur-sheet) var(--ease-drawer), visibility 0s; }
  .side.dragging { transition: none; }
  .app::after { transition: opacity var(--dur-sheet) var(--ease-drawer); }
  .tabbar { transition: translate var(--dur-base) var(--ease-out); }
  .tabbar::before { transition: translate var(--dur-sheet) var(--ease-drawer), opacity var(--dur-fast); }
  .tabbar button:active svg { scale: .88; }
  .dlg { transition: opacity var(--dur-fast) var(--ease-out), translate var(--dur-sheet) var(--ease-drawer); }
  @starting-style { .dlg { opacity: 1; scale: 1; translate: 0 100%; } }
  .scrim.out .dlg { translate: 0 40%; opacity: 0; scale: 1; }
}
@media (max-width: 820px) and (prefers-reduced-motion: reduce) {
  .app:not(.menu) .side { display: none; }
}

/* questions an agent asks you: big rows you tap, the pick lit in the accent */
.qhead { display: flex; align-items: center; gap: 8px; margin: 16px 0 8px; color: var(--accent-text); }
.qcard { margin-top: 12px; display: grid; gap: 18px; min-width: 0; }
.qcard .acts { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.qcard .acts .btn { min-height: 40px; }
.qq { border: 0; margin: 0; padding: 0; min-width: 0; display: grid; gap: 8px; }
.qq legend { padding: 0; margin-bottom: 2px; display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; }
.qq legend .chip { white-space: nowrap; }
.qq .qt { font-weight: 600; font-size: 14.5px; line-height: 1.4; text-wrap: pretty; overflow-wrap: break-word; min-width: 0; }
.qhint { font-size: 12px; color: var(--fg-muted); }
.qq[aria-invalid="true"] .qhint { color: var(--negative); }
.qopt { display: flex; gap: 12px; align-items: flex-start; min-height: 44px; padding: 11px 12px; border-radius: var(--r); cursor: pointer;
  background: rgba(255,255,255,.022); box-shadow: inset 0 0 0 1px var(--border); transition: box-shadow var(--dur-hover), background-color var(--dur-hover), scale var(--dur-press) var(--ease-out); min-width: 0; }
/* our own radio and checkbox: a ring that fills with the accent; the mark scales in */
.qopt > input[type=radio], .qopt > input[type=checkbox] { appearance: none; -webkit-appearance: none; flex: none; width: 18px; height: 18px; margin: 1px 0 0; border-radius: 50%;
  background: var(--bg-sunken); box-shadow: inset 0 0 0 1.5px var(--n-7); display: grid; place-items: center; cursor: pointer;
  transition: background-color var(--dur-hover), box-shadow var(--dur-hover); }
.qopt > input[type=checkbox] { border-radius: 5px; }
.qopt > input::after { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--accent-ink); scale: 0; transition: scale var(--dur-fast) var(--ease-pop); }
.qopt > input[type=checkbox]::after { width: 10px; height: 6px; border-radius: 0; background: none; border: solid var(--accent-ink); border-width: 0 0 2px 2px; rotate: -45deg; translate: 0 -1px; }
.qopt > input:checked { background: var(--accent); box-shadow: none; }
.qopt > input:checked::after { scale: 1; }
.qopt:has(> input:checked) { background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent-line); }
.qopt:has(> input:focus-visible) { outline: 2px solid var(--accent-ring); outline-offset: 2px; }
@media (prefers-reduced-motion: no-preference) { .qopt:active { scale: .992; } }
.qbody { display: grid; gap: 3px; min-width: 0; flex: 1; }
.qbody b { font-weight: 600; overflow-wrap: break-word; }
.qd { color: var(--fg-2); font-size: 13px; line-height: 1.45; text-wrap: pretty; overflow-wrap: break-word; }
.qpre { margin: 6px 0 0; padding: 8px 10px; border-radius: var(--r-sm); background: rgba(255,255,255,.03); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto; }
.qtext { width: 100%; min-width: 0; min-height: 36px; margin-top: 4px; padding: 6px 10px; border: 0; border-radius: var(--r-sm); background: var(--bg-control); box-shadow: inset 0 0 0 1px var(--border-2); font-size: 14px; }
.qtext::placeholder { color: var(--fg-faint); }
.qtext:focus-visible { outline: 2px solid var(--accent-ring); outline-offset: 1px; }
.qcard.done { gap: 8px; padding: 12px 14px; border-radius: var(--r-lg); background: var(--bg-card); box-shadow: var(--shadow-1); }
.qstate { display: flex; align-items: center; gap: 6px; color: var(--fg-muted); font-size: var(--t-sm); }
.qa { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; min-width: 0; }
.qa .qt { color: var(--fg-2); font-size: 13px; overflow-wrap: break-word; min-width: 0; }
.qa b { color: var(--fg); font-weight: 600; overflow-wrap: break-word; min-width: 0; }
@media (hover: hover) and (pointer: fine) { .qopt:hover { background: var(--bg-hover); } .qopt:has(> input:checked):hover { background: var(--accent-soft); } }
@media (pointer: coarse) { .qtext { font-size: 16px; min-height: 44px; } .qcard .acts .btn { height: 48px; flex: 1; } .qcard .acts .spacer { display: none; } }
/* ── code: a quiet highlighter, one hue per job ── */
:root { --code-keyword: #c4b0ff; --code-string: var(--green-11); --code-number: var(--amber-11); --code-comment: var(--n-8); --code-fn: #9fd6ff; --code-prop: var(--blue-9); }
.hl-k { color: var(--code-keyword); } .hl-s { color: var(--code-string); } .hl-n, .hl-l, .hl-v { color: var(--code-number); }
.hl-c { color: var(--code-comment); font-style: italic; } .hl-f { color: var(--code-fn); } .hl-p { color: var(--code-prop); }
.md pre code, .term pre, .diff-l { font-variant-ligatures: none; }
.hl-da { color: var(--positive-text); } .hl-dd { color: var(--negative-text); } .hl-dh { color: var(--info); } .hl-dm { color: var(--fg-faint); }

/* ── tool groups: one line while folded, saying what runs now ── */
.tools-h .tnow { color: var(--fg-2); flex: 1 1 auto; }
.tools-h .tnow code { font: 12px var(--mono); color: var(--fg-muted); }

/* ── to-do list ── */
.todos { border-radius: var(--r); background: var(--bg-panel); box-shadow: 0 0 0 1px var(--border); overflow: hidden; margin: 6px 0; }
.insp-s .todos { margin: 0; background: transparent; box-shadow: none; }
.todos-h { display: flex; align-items: center; gap: 8px; width: 100%; border: 0; background: transparent; min-height: var(--hit); padding: 6px 10px; color: var(--fg-2); font-size: var(--t-sm); text-align: left;
  transition: background-color var(--dur-hover); }
.insp-s .todos-h { padding: 0 0 6px; }
.todos-h b { font-weight: 600; color: var(--fg); }
.todos-h .meter { margin: 0 0 0 auto; width: 64px; flex: none; }
.todo-l { list-style: none; margin: 0; padding: 0 10px 8px; display: grid; gap: 2px; }
.insp-s .todo-l { padding: 0; }
.todo { display: flex; gap: 9px; align-items: flex-start; font-size: 13px; padding: 3px 0; min-width: 0; }
.todo .tt { flex: 1; min-width: 0; overflow-wrap: break-word; text-wrap: pretty; }
.todo .tick { margin-top: 3px; width: 14px; height: 14px; border-radius: 4px; flex: none; background: var(--bg-sunken); box-shadow: inset 0 0 0 1.5px var(--n-7); display: grid; place-items: center; }
.todo.done .tick { color: var(--positive); } .todo.done .tt { color: var(--fg-muted); text-decoration: line-through; text-decoration-color: var(--n-7); }
.todo.now .tick::after { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.todo.now .tt { color: var(--fg); font-weight: 550; }

/* ── context window gauge ── */
.ctx { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.gauge { width: 36px; height: 4px; border-radius: 4px; background: var(--bg-sunken); box-shadow: var(--well); overflow: hidden; display: inline-block; }
.gauge i { display: block; height: 100%; border-radius: 4px; background: var(--fg-muted); }
.ctx.warn { color: var(--caution); } .ctx.warn .gauge i { background: var(--caution); }
.ctx.err { color: var(--negative); } .ctx.err .gauge i { background: var(--negative); }
.ac-stats > span { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }

/* ── verbose switch (sidebar, so it's in the phone sheet too) ── */
.vswitch { display: flex; align-items: center; gap: 10px; border: 0; background: transparent; color: var(--fg-2); font-size: var(--t-sm); padding: 4px 0; min-height: var(--hit); text-align: left; width: 100%; }
.vswitch .track { width: 28px; height: 16px; border-radius: 8px; flex: none; background: var(--bg-control); box-shadow: var(--well), inset 0 0 0 1px var(--border-2); position: relative; }
.vswitch .track i { position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--n-9); }
.vswitch[aria-checked="true"] .track { background: var(--accent); }
.vswitch[aria-checked="true"] .track i { translate: 12px 0; background: var(--accent-ink); }

/* ── composer: matched letters, long pastes as chips ── */
.sg mark { background: none; color: var(--accent-text); font-weight: 650; }
.sg.file b { overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; } .sg.file span { flex: none; }
.pastes { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 12px 0; }
.pchip { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 2px 0 9px; border-radius: var(--r-full); font-size: 12px; color: var(--fg-2); background: var(--bg-raised-hi); box-shadow: var(--ring); white-space: nowrap; max-width: 100%; }
.pchip > span { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.pchip .x { position: relative; display: grid; place-items: center; width: 22px; height: 22px; border: 0; border-radius: 50%; background: transparent; color: var(--fg-muted); flex: none; }
.pchip .x::after { content: ""; position: absolute; inset: -6px; }
@media (hover: hover) and (pointer: fine) { .pchip .x:hover { background: var(--bg-selected); color: var(--fg); } .vswitch:hover { color: var(--fg); } .todos-h:hover { background: var(--bg-hover); } .insp-s .todos-h:hover { background: transparent; } }
@media (max-width: 1280px) { .crow .hint .h-hist { display: none; } }
/* ══ wide screens: a run header over every view, the page in one measured column ══ */
.runhead { display: none; }
@media (min-width: 821px) {
  /* row 1, the run: project, branch, what the lead is doing; autonomy as a labelled control */
  .runhead { display: flex; align-items: center; gap: 14px; height: 48px; flex: none; padding: 0 16px 0 24px; box-shadow: 0 1px 0 var(--border); background: var(--bg-panel); min-width: 0; position: relative; z-index: 4; }
  .rh-run { display: flex; align-items: center; gap: 14px; min-width: 0; flex: 1; }
  .rh-p { display: flex; align-items: baseline; gap: 10px; min-width: 0; white-space: nowrap; }
  .rh-p b { font-size: var(--t-md); font-weight: 650; letter-spacing: -.01em; }
  /* the run's title gives way first when the header is tight; branch and lead keep their room */
  .rh-p { flex: 0 1 auto; overflow: hidden; }
  .rh-p b, .rh-b, .rh-lead { flex: none; }
  .rh-t { flex: 0 1 auto; min-width: 0; color: var(--fg-2); font-size: var(--t-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 36ch; }
  .rh-b { display: inline-flex; align-items: center; gap: 5px; color: var(--fg-muted); font: 12px var(--mono); overflow: hidden; text-overflow: ellipsis; }
  .rh-b svg { align-self: center; }
  .rh-lead { --am-ring: var(--bg-panel); display: inline-flex; align-items: center; gap: 8px; height: 30px; padding: 0 12px 0 4px; border: 0; border-radius: var(--r-full); min-width: 0;
    background: var(--n-3); box-shadow: inset 0 0 0 1px var(--border); color: var(--fg-muted); font-size: var(--t-sm); }
  .rh-lead .am { width: 22px; height: 22px; }
  .rh-lead .am.lead svg { width: 14px; height: 14px; }
  .rh-lead > span:not(.am) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; max-width: 34ch; }
  .rh-lead b { color: var(--fg); font-weight: 600; margin-right: 2px; }
  .rh-lead.live { box-shadow: inset 0 0 0 1px rgba(255,123,58,.22); }
  .rh-ctl { display: flex; align-items: center; gap: 10px; flex: none; }
  .rh-lab { font-size: var(--t-xs); color: var(--fg-faint); }
  .rh-ctl .switch { margin: 0; width: 248px; }
  .rh-ctl .switch button { min-height: 26px; }
  /* in the sidebar, the run's name and the switch live in the header now */
  .side .project { display: none; }
  /* row 2, the page: a real title, set in the same column as the content under it */
  .main { --col: 860px; }
  .app[data-view="conv"] .main { --col: 760px; }
  .bar { height: 72px; box-shadow: none; padding: 0 max(28px, calc((100% - var(--col)) / 2 + 28px)); background: transparent; }
  .bar h1 { font-size: var(--t-2xl); font-weight: 650; letter-spacing: -.02em; }
  .bar .titles { flex-direction: column; align-items: flex-start; gap: 1px; }
  .bar .sub { font-size: var(--t-sm); }
  .bar .am.lg { margin-right: 2px; }
  .content { max-width: var(--col); padding: 4px 28px 40px; }
  /* a conversation: one column, turns spaced so each reads on its own */
  .conv .blk { padding: 4px 0; }
  .conv .who { margin: 26px 0 8px; }
  .conv .prompt { margin-top: 28px; }
  .conv .msg { font-size: 15px; line-height: 1.68; }
  .composer .cbox, .suggest { max-width: calc(var(--col) - 40px); }
}

/* ── the agents in the sidebar: mark with live status, what each is doing now ── */
.agent-link { --am-ring: var(--bg-panel); align-items: center; gap: 10px; padding: 7px 10px; }
.agent-link.on { --am-ring: var(--n-3); }
.agent-link .al { display: grid; gap: 1px; }
.agent-link .an .tick { margin-left: auto; padding: 0; }
.agent-link .ad { display: flex; align-items: center; gap: 6px; }
.agent-link.live .ad { color: var(--fg-2); }
.agent-link.live .ad::before { content: ""; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); flex: none; }
.agent-link.wants .ad { color: var(--caution-text); }
.agent-link .ap { display: block; height: 2px; margin-top: 5px; border-radius: 2px; background: var(--n-5); overflow: hidden; }
.agent-link .ap i { display: block; height: 100%; background: var(--accent); border-radius: 2px; }
@media (prefers-reduced-motion: no-preference) {
  .agent-link.live .ad::before { animation: breathe 1.6s var(--ease-in-out) infinite alternate; }
}
@keyframes breathe { from { opacity: 1; } to { opacity: .25; } }

/* ── the spend block (sidebar foot and inspector): the figure, its pace, the rest in a row ── */
.spend { display: grid; gap: 8px; }
.sp-h { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.sp-h span { font-size: var(--t-xs); color: var(--fg-faint); }
.sp-h b { font-size: var(--t-2xl); font-weight: 650; letter-spacing: -.02em; }
.sp-s { margin-top: -6px; font-size: 12px; color: var(--fg-muted); text-align: right; }
.sp-s.over { color: var(--negative-text); }
.spend-s .sp-h span { display: none; }
.spend-s .sp-h { justify-content: flex-start; }
.spend-s .sp-s { text-align: left; margin-top: -4px; }
.spend .meter { margin-top: 0; }
.spend .meter.over i { background: var(--negative); }
.stat3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1px; border-radius: var(--r-sm); overflow: hidden; background: var(--border); box-shadow: 0 0 0 1px var(--border); }
.stat3 > div { display: grid; gap: 1px; padding: 8px 10px; background: var(--bg-panel); min-width: 0; }
.stat3 b { font-size: var(--t-md); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stat3 span { font-size: 11px; color: var(--fg-faint); white-space: nowrap; }
.side-foot .runline { display: none; }

/* ── the inspector: a summary, not a list of keys ── */
.insp-s h4 { gap: 6px; }
.big { display: flex; align-items: baseline; gap: 10px; }
.big b { font-size: 26px; font-weight: 650; letter-spacing: -.02em; }
.big b small { font-size: var(--t-lg); color: var(--fg-faint); font-weight: 500; }
.big span { color: var(--fg-muted); font-size: var(--t-sm); }
.states { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 12px 0 0; font-size: var(--t-sm); color: var(--fg-muted); }
.states b { color: var(--fg); font-weight: 600; }
.insp-s .tasks { margin-top: 12px; }
.arows { display: grid; gap: 2px; margin: 0 -8px; }
.arow { --am-ring: var(--bg-panel); display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 8px; border: 0; border-radius: var(--r-sm); background: transparent; color: inherit; text-align: left; min-width: 0;
  transition: background-color var(--dur-hover); }
.insp-s > .arow { margin: 0 -8px; width: calc(100% + 16px); }
.ar-t { display: grid; min-width: 0; flex: 1; }
.ar-t b { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ar-t small { font-size: 12px; color: var(--fg-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.arow .ctx { font-size: 11.5px; color: var(--fg-muted); }
.who-s .ah { --am-ring: var(--bg-panel); display: flex; align-items: center; gap: 12px; }
.who-s .ah > div { display: grid; min-width: 0; }
.who-s .ah b { font-size: var(--t-lg); font-weight: 650; }
.who-s .ah small { font-size: 12px; color: var(--fg-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.who-s .now { display: flex; align-items: center; gap: 8px; margin: 14px 0 0; font-size: var(--t-md); color: var(--fg-2); }
.who-s .now > span:nth-child(2) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.who-s .det { margin: 6px 0 0; font-size: 12.5px; overflow-wrap: anywhere; }
.who-s .stat3 { margin-top: 14px; }
.ctxbar { margin-top: 14px; }
.ctxbar .cb-h { display: flex; justify-content: space-between; font-size: 12px; color: var(--fg-muted); }
.ctxbar .cb-h b { color: var(--fg); font-weight: 600; }
.ctxbar .meter { margin-top: 6px; height: 6px; }
.ctxbar .meter i { background: var(--fg-muted); }
.ctxbar.warn .meter i { background: var(--caution); } .ctxbar.err .meter i { background: var(--negative); }
.ctxbar.warn .cb-h b { color: var(--caution); } .ctxbar.err .cb-h b { color: var(--negative); }
.insp .card-k { font-size: 12px; }
/* the team's PLAN: the doc, its recent changes, a note for the Log */
.plan-doc > .md { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); font-size: var(--t-md); }
.plan-note-row { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
.plan-note-row .qtext { flex: 1; margin-top: 0; }
@media (pointer: coarse) { .plan-note-row .btn { height: 44px; } }
@media (hover: hover) and (pointer: fine) { .arow:hover { background: var(--bg-hover); } }

/* ── inbox cards: who wants what, then the thing itself ── */
.tools-row { margin: -8px 0 8px; justify-content: flex-end; gap: 4px; }
.tools-row .btn { color: var(--fg-muted); }
.ih { --am-ring: var(--bg-card); display: flex; align-items: center; gap: 10px; min-width: 0; }
.ih .iw { min-width: 0; flex: 1; font-size: var(--t-md); color: var(--fg-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ih .iw b { color: var(--fg); font-weight: 600; }
.ih .ik { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: var(--r-full); font-size: var(--t-xs); font-weight: 550; white-space: nowrap;
  background: color-mix(in oklab, currentColor 12%, transparent); box-shadow: inset 0 0 0 1px color-mix(in oklab, currentColor 26%, transparent); }
.ih time { font-size: 12px; color: var(--fg-faint); flex: none; }
.card .ih + h3 { margin-top: 12px; }
.card.q .qcard { margin-top: 16px; }
/* the card to act on first: its kind's colour along the top edge */
.card.sel { box-shadow: var(--edge), 0 0 0 1px var(--border-2), 0 2px 10px rgba(0,0,0,.35), inset 0 2px 0 var(--accent); }
.card.sel[data-kind="approval"], .card.sel[data-kind="stalled"], .card.sel[data-kind="looping"], .card.sel[data-kind="scope"] { box-shadow: var(--edge), 0 0 0 1px var(--border-2), 0 2px 10px rgba(0,0,0,.35), inset 0 2px 0 var(--caution); }
.card.sel[data-kind="ready"] { box-shadow: var(--edge), 0 0 0 1px var(--border-2), 0 2px 10px rgba(0,0,0,.35), inset 0 2px 0 var(--positive); }
.card.sel[data-kind="plan"] { box-shadow: var(--edge), 0 0 0 1px var(--border-2), 0 2px 10px rgba(0,0,0,.35), inset 0 2px 0 var(--plan); }
@media (max-width: 520px) {
  .ih { flex-wrap: wrap; row-gap: 6px; }
  .ih .iw { flex-basis: calc(100% - 40px); }
  .ih .ik { margin-left: 34px; }
  .ih time { margin-left: auto; }
}
.ac-top { --am-ring: var(--bg-card); }
.who { --am-ring: var(--bg-app); }
html.ro .rh-lab { display: none; }
/* medium widths: the run header keeps the branch, the lead and the switch; the title and the label give way */
@media (min-width: 821px) and (max-width: 1180px) {
  .rh-t, .rh-lab { display: none; }
  .rh-ctl .switch { width: 208px; }
  .runhead { gap: 10px; padding-left: 20px; }
}
/* chat and Baton's notes, folded: one muted line that opens in place */
.ho.quiet.line { margin: 2px 0; padding: 0; box-shadow: none; }
.ho-line { display: flex; align-items: center; gap: 7px; width: 100%; min-width: 0; min-height: 30px; padding: 4px 8px; margin: 0 -8px; border: 0; border-radius: var(--r-sm);
  background: transparent; color: var(--fg-faint); font-size: var(--t-sm); text-align: left; transition: background-color var(--dur-hover), color var(--dur-hover); }
.ho-line b { color: var(--fg-muted); font-weight: 550; white-space: nowrap; }
.ho-line .arrow { color: var(--fg-faint); }
.ho-line .pv { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--fg-faint); }
.ho-line time { flex: none; font-size: var(--t-xs); }
.ho .fold { width: 24px; height: 24px; min-height: 24px; }
@media (hover: hover) and (pointer: fine) { .ho-line:hover { background: var(--bg-hover); color: var(--fg-muted); } .ho-line:hover .pv { color: var(--fg-muted); } }
/* the View menu (wide screens); on phones its switch stays in the run sheet */
.vm-wrap { position: relative; }
.vmenu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 12; width: 300px; padding: 6px; display: grid; gap: 2px; border-radius: var(--r-lg);
  background: var(--bg-overlay); box-shadow: var(--shadow-float); transform-origin: top right; }
.vmenu .vswitch { align-items: flex-start; padding: 8px 10px; border-radius: var(--r-sm); }
.vmenu .vswitch .track { margin-top: 2px; }
.vmenu .vswitch > span:last-child { display: grid; gap: 1px; }
.vmenu .vswitch b { font-weight: 550; color: var(--fg); font-size: 13px; }
.vmenu .vswitch small { color: var(--fg-muted); font-size: 12px; }
.vmenu [data-foldall] .track { display: none; }
.vmenu [data-foldall] { padding-left: 48px; }
@media (hover: hover) and (pointer: fine) { .vmenu .vswitch:hover { background: var(--bg-hover); } }
@media (prefers-reduced-motion: no-preference) { .vmenu { transition: opacity var(--dur-exit) var(--ease-out); } }
@media (min-width: 821px) { .side-foot > .vswitch { display: none; } }
/* with the run summary open beside a page, the sidebar needn't repeat the spend */
@media (min-width: 1181px) { .app[data-view="page"] .side-foot .spend { display: none; } }

/* ── read-only (a share link): watching, not acting ──
   The share link's own sheet hides every control that acts; this gives the badge the page's look,
   hides the review screen's comment and send controls, and lets the page breathe without a composer.
   (html-qualified so it wins over the share sheet's fallback look.) */
html .ro-badge { display: inline-block; height: 24px; line-height: 24px; padding: 0 10px 0 8px; border: 0; border-radius: var(--r-full); font-size: var(--t-xs);
  color: var(--fg-2); background: var(--info-soft); box-shadow: inset 0 0 0 1px var(--info-line); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; max-width: 46ch; }
html .ro-badge::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 6px; border-radius: 50%; background: var(--info); vertical-align: 1px; }
html .ro-badge b { color: var(--info); font-weight: 600; }
html.ro .bar .acts { min-width: 0; flex: 0 1 auto; }
html.ro [data-rvsend], html.ro [data-rvc], html.ro .rv-act, html.ro [data-rvr], html.ro [data-rvopen] { display: none !important; }
html.ro .rv-l { cursor: default; }
html.ro .rv-l.sel { background: inherit; box-shadow: none; }
html.ro .content { padding-bottom: 40px; }
html.ro .jump { bottom: 24px; }
@media (max-width: 820px) {
  html .ro-badge { max-width: 42vw; height: 28px; line-height: 28px; }
  html.ro .jump { bottom: 20px; }
}
`
