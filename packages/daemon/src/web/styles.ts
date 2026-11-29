/**
 * The web view's look: black, quiet, dense where it helps. Depth comes from layered shadows
 * (a hairline ring, a soft drop, a lit top edge) rather than borders; inputs and code sit in
 * recessed wells; status lights glow like LEDs but always travel with words.
 *
 * Tokens come in two layers: a small primitive palette, and semantic names (what a colour is
 * for) that every rule below uses. Hover styles live only under (hover: hover); motion only
 * under (prefers-reduced-motion: no-preference); touch screens get 44px targets.
 */
export const STYLES = `
:root {
  color-scheme: dark;
  /* primitives */
  --gray-0: #000; --gray-1: #060607; --gray-2: #0a0a0b; --gray-3: #101012; --gray-4: #151517; --gray-5: #1b1b1e; --gray-6: #232327;
  --gray-7: #2e2e33; --gray-8: #6e6e76; --gray-9: #8d8d95; --gray-10: #b4b4bb; --gray-11: #dcdce0; --gray-12: #f5f5f6;
  --orange-9: #ff7b3a; --orange-10: #ff935c; --orange-11: #ffb892; --orange-ink: #1d0b02;
  --green-9: #3fd98a; --green-11: #a6f0c8; --amber-9: #ffb648; --amber-11: #ffdba1; --red-9: #ff5d5a; --red-11: #ffbdbb;
  --blue-9: #67b7ff; --violet-9: #b49cff;

  /* semantic: surfaces */
  --bg-app: var(--gray-0); --bg-panel: var(--gray-1); --bg-raised: var(--gray-3); --bg-raised-hi: var(--gray-4);
  --bg-hover: var(--gray-4); --bg-selected: var(--gray-5); --bg-sunken: #030303; --bg-overlay: var(--gray-3); --bg-control: var(--gray-5);
  /* semantic: text */
  --fg: var(--gray-12); --fg-2: var(--gray-10); --fg-muted: var(--gray-9); --fg-faint: var(--gray-8); --fg-code: #d8d8dc; --fg-inline-code: var(--orange-11);
  /* semantic: lines */
  --border: rgba(255,255,255,.065); --border-2: rgba(255,255,255,.1); --border-3: rgba(255,255,255,.16);
  /* semantic: brand and status */
  --accent: var(--orange-9); --accent-hi: var(--orange-10); --accent-text: var(--orange-11); --accent-ink: var(--orange-ink);
  --accent-soft: rgba(255,123,58,.12); --accent-ring: rgba(255,123,58,.5);
  --positive: var(--green-9); --positive-text: var(--green-11); --positive-soft: rgba(63,217,138,.1); --positive-line: rgba(63,217,138,.2);
  --caution: var(--amber-9); --caution-text: var(--amber-11); --caution-soft: rgba(255,182,72,.1); --caution-line: rgba(255,182,72,.22);
  --negative: var(--red-9); --negative-text: var(--red-11); --negative-soft: rgba(255,93,90,.1); --negative-line: rgba(255,93,90,.24);
  --info: var(--blue-9); --info-soft: rgba(103,183,255,.1); --info-line: rgba(103,183,255,.22); --plan: var(--violet-9);

  /* radii: nested corners are concentric (outer = inner + gap) */
  --r-xs: 5px; --r-sm: 8px; --r: 10px; --r-lg: 14px; --r-xl: 16px;
  /* layered depth */
  --edge: inset 0 1px 0 rgba(255,255,255,.05);
  --ring: 0 0 0 1px var(--border);
  --shadow-1: var(--edge), 0 0 0 1px rgba(255,255,255,.07), 0 1px 1px rgba(0,0,0,.5), 0 2px 4px rgba(0,0,0,.35);
  --shadow-2: var(--edge), 0 0 0 1px rgba(255,255,255,.075), 0 1px 2px rgba(0,0,0,.6), 0 4px 8px rgba(0,0,0,.4), 0 12px 24px rgba(0,0,0,.35);
  --shadow-float: var(--edge), 0 0 0 1px rgba(255,255,255,.09), 0 2px 4px rgba(0,0,0,.5), 0 8px 16px rgba(0,0,0,.45), 0 24px 48px rgba(0,0,0,.55);
  --well: inset 0 1px 2px rgba(0,0,0,.9), inset 0 0 0 1px rgba(255,255,255,.04);

  --sans: "Inter", "InterVariable", ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  --mono: "JetBrains Mono", "Cascadia Code", "SF Mono", ui-monospace, Menlo, Consolas, "Liberation Mono", monospace;
  --side: 272px; --insp: 340px; --bar: 56px; --tabbar: 60px; --hit: 32px;
  --ease: cubic-bezier(.2,.7,.2,1); --ease-out: cubic-bezier(.23,1,.32,1);
}
@media (pointer: coarse) { :root { --hit: 44px; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; height: 100%; background: var(--bg-app); color: var(--fg); }
body { font: 14px/1.55 var(--sans); -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; text-rendering: optimizeLegibility;
  font-feature-settings: "cv11", "ss01", "ss03"; overflow: hidden; -webkit-text-size-adjust: 100%; }
button, input, textarea, select { font: inherit; color: inherit; }
button { cursor: pointer; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
a { color: var(--accent-text); text-decoration: none; text-underline-position: from-font; text-underline-offset: 2px; }
::selection { background: rgba(255,123,58,.32); }
h1, h2, h3, h4 { text-wrap: balance; }
p, .msg, .empty p { text-wrap: pretty; }
.num, time, [data-since], .count, .dot, .kv dd, .ac-stats, .runline, .chip, .tl-sum, .file .num { font-variant-numeric: tabular-nums; }
.mono { font-family: var(--mono); font-size: 12.5px; }
.dim { color: var(--fg-muted); } .faint { color: var(--fg-faint); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; }
svg.i { width: 16px; height: 16px; flex: none; stroke: currentColor; fill: none; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
svg.i.sm { width: 14px; height: 14px; } svg.i.xs { width: 12px; height: 12px; stroke-width: 1.8; }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--accent-ring); outline-offset: 2px; }
.cbox textarea:focus-visible, .pal input:focus-visible { outline: none; }
::-webkit-scrollbar { width: 10px; height: 10px; } ::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--gray-5); border-radius: 10px; border: 3px solid var(--bg-app); }
.mob-only { display: none !important; }

/* ── layout ── */
.app { display: grid; grid-template-columns: var(--side) minmax(0, 1fr) var(--insp); height: 100dvh; }
.app.no-insp { grid-template-columns: var(--side) minmax(0, 1fr); }
.app.no-insp .insp { display: none; }
.side { background: var(--bg-panel); box-shadow: 1px 0 0 var(--border); display: flex; flex-direction: column; min-height: 0; position: relative; z-index: 1; }
.main { display: flex; flex-direction: column; min-width: 0; min-height: 0; position: relative; }
.insp { background: var(--bg-panel); box-shadow: -1px 0 0 var(--border); overflow-y: auto; min-height: 0; }
.scroll { flex: 1; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scroll-behavior: auto; }
.content { max-width: 860px; margin: 0 auto; padding: 20px 28px 28px; }
.content > * { scroll-margin-top: 12px; }
.tabbar { display: none; }

/* ── sidebar ── */
.brand { display: flex; align-items: center; gap: 10px; padding: 16px 16px 12px; min-height: 58px; }
.mark { width: 26px; height: 26px; border-radius: 8px; display: grid; place-items: center; color: var(--accent-ink); font-weight: 800; font-size: 14px; flex: none;
  background: linear-gradient(180deg in oklab, var(--orange-10), #f56a24); box-shadow: inset 0 1px 0 rgba(255,255,255,.35), inset 0 -1px 0 rgba(0,0,0,.25), 0 0 0 1px rgba(0,0,0,.5), 0 2px 6px rgba(255,111,42,.22); }
.wordmark { font-weight: 700; letter-spacing: -.015em; font-size: 15px; }
.conn { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--fg-faint); white-space: nowrap; }
.project { margin: 0 12px 12px; padding: 10px 12px; border-radius: var(--r); background: var(--bg-raised); box-shadow: var(--shadow-1); }
.project .pn { font-weight: 600; font-size: 13.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.project .pt { color: var(--fg-muted); font-size: 12px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.project .pb { display: flex; align-items: center; gap: 6px; color: var(--fg-muted); font-size: 12px; margin-top: 2px; min-width: 0; }
.project .pb span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.side-label { padding: 0 18px 6px; color: var(--fg-faint); font-size: 11.5px; font-weight: 550; }
.nav { padding: 0 8px; display: grid; gap: 1px; }
.nav button, .agent-link { display: flex; align-items: center; gap: 10px; width: 100%; border: 0; background: transparent; color: var(--fg-2); min-height: var(--hit); padding: 6px 10px;
  border-radius: var(--r-sm); text-align: left; font-size: 13.5px; transition: background-color .12s, color .12s; }
.nav button.on, .agent-link.on { background: var(--bg-selected); color: var(--fg); box-shadow: var(--edge); }
.nav button.on svg { color: var(--accent); }
.nav .count { margin-left: auto; font-size: 11.5px; color: var(--fg-muted); display: inline-flex; align-items: center; gap: 6px; }
.nav .count.hot { color: var(--accent-ink); background: var(--accent); padding: 0 6px; border-radius: 999px; font-weight: 700; min-width: 18px; height: 18px; justify-content: center;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.3); }
.side-h { display: flex; align-items: center; justify-content: space-between; padding: 18px 10px 4px 18px; color: var(--fg-faint); font-size: 11.5px; font-weight: 550; }
.side-h button { border: 0; background: none; color: var(--fg-muted); width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--r-sm); }
.agents-nav { flex: 1; overflow-y: auto; padding: 0 8px 8px; display: grid; gap: 1px; align-content: start; }
.agent-link { align-items: flex-start; padding: 7px 10px; }
.agent-link .led { margin-top: 6px; }
.agent-link .al { min-width: 0; flex: 1; }
.agent-link .an { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.agent-link .an b { font-weight: 600; font-size: 13px; color: var(--fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-link .an small { color: var(--fg-faint); font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-link .ad { display: block; color: var(--fg-muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-link .tick { margin-left: auto; font-size: 11px; color: var(--fg-faint); padding-top: 2px; }
.side-foot { box-shadow: 0 -1px 0 var(--border); padding: 12px 14px calc(12px + env(safe-area-inset-bottom)); display: grid; gap: 10px; }
.runline { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; font-size: 12px; margin: 0; }
.runline dt { color: var(--fg-faint); } .runline dd { margin: 0; text-align: right; color: var(--fg-2); font-weight: 550; }
.viewers { display: flex; align-items: center; gap: 6px; color: var(--fg-muted); font-size: 12px; min-width: 0; }
.viewers > span:not(.avatar) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.avatar { width: 20px; height: 20px; border-radius: 50%; display: inline-grid; place-items: center; font-size: 10px; font-weight: 700; background: var(--bg-selected); color: var(--fg-2); flex: none;
  box-shadow: var(--edge), 0 0 0 2px var(--bg-panel); }
.avatar + .avatar { margin-left: -8px; }

/* ── LEDs: status lights with a touch of glow (always next to words or with a label) ── */
.led { width: 8px; height: 8px; border-radius: 50%; flex: none; display: inline-block; background: radial-gradient(circle at 35% 30%, #6a6a6a, #3a3a3a 60%, #2a2a2a);
  box-shadow: inset 0 0 0 1px rgba(0,0,0,.4); }
.led.ok, .led.ready { background: radial-gradient(circle at 35% 30%, #b8ffd9, var(--positive) 55%, #1f8f55); box-shadow: 0 0 6px rgba(63,217,138,.5); }
.led.busy, .led.starting { background: radial-gradient(circle at 35% 30%, #ffe2bd, var(--accent) 55%, #b4481a); box-shadow: 0 0 7px rgba(255,123,58,.55); }
.led.awaiting_approval, .led.warn { background: radial-gradient(circle at 35% 30%, #fff0cc, var(--caution) 55%, #a86d14); box-shadow: 0 0 7px rgba(255,182,72,.55); }
.led.error, .led.err { background: radial-gradient(circle at 35% 30%, #ffd0cf, var(--negative) 55%, #9e2523); box-shadow: 0 0 7px rgba(255,93,90,.55); }
/* stopped is hollow, not just grey */
.led.exited { background: transparent; box-shadow: inset 0 0 0 1.5px #4a4a4f; }
.led.lg { width: 10px; height: 10px; }
@media (prefers-reduced-motion: no-preference) {
  .led.busy, .led.starting { animation: pulse 1.6s var(--ease) infinite; }
  .led.awaiting_approval, .led.warn { animation: pulse 1.1s var(--ease) infinite; }
}
@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .5; } }

/* ── controls ── */
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: var(--hit); min-height: 32px; padding: 0 12px; border-radius: var(--r-sm); font-weight: 550; font-size: 13px;
  color: var(--fg); border: 0; background: linear-gradient(180deg in oklab, #1d1d20, #151517); box-shadow: var(--shadow-1); white-space: nowrap; position: relative;
  transition: background-color .12s, box-shadow .12s, color .12s, scale .2s var(--ease-out); }
.btn > svg:first-child:not(:last-child) { margin-left: -2px; }
.btn:active:not(:disabled) { scale: .97; }
.btn:disabled { opacity: .45; cursor: default; }
.btn.pri { color: var(--accent-ink); background: linear-gradient(180deg in oklab, #ff955b, #f56a24);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.35), inset 0 -1px 0 rgba(0,0,0,.18), 0 0 0 1px rgba(255,123,58,.6), 0 1px 2px rgba(0,0,0,.6), 0 2px 8px rgba(255,111,42,.18); }
/* approve: the same flat button as the others, the approve colour as its accent (text + a faint ring) */
.btn.go { color: var(--positive-text); box-shadow: var(--shadow-1), inset 0 0 0 1px var(--positive-line); }
.btn.bad { color: var(--negative); }
.btn.ghost { background: transparent; box-shadow: none; color: var(--fg-2); }
.btn.sm { height: 28px; min-height: 28px; padding: 0 10px; font-size: 12.5px; border-radius: 7px; gap: 6px; }
.btn.icon { width: var(--hit); padding: 0; } .btn.sm.icon { width: 28px; }
/* small buttons keep a 44px hit area on touch screens without growing */
@media (pointer: coarse) { .btn.sm::after, .side-h button::after { content: ""; position: absolute; inset: -8px -4px; } .side-h button { position: relative; } }
kbd { font: 500 11px/1 var(--mono); color: var(--fg-muted); padding: 3px 5px; border-radius: 4px; background: var(--bg-control); box-shadow: inset 0 -1px 0 rgba(0,0,0,.6), 0 0 0 1px var(--border-2); }

/* the autonomy switch: a recessed track (r 10, inset 3) with a raised thumb (r 7) */
.switch { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; padding: 3px; margin: 0 12px 12px; border-radius: var(--r); background: var(--bg-sunken); box-shadow: var(--well); }
.switch button { border: 0; background: transparent; color: var(--fg-muted); font-size: 12px; font-weight: 550; min-height: 28px; padding: 4px 0; border-radius: 7px;
  transition: color .12s, background-color .12s; display: inline-flex; align-items: center; justify-content: center; gap: 5px; }
.switch button.on { color: var(--fg); background: linear-gradient(180deg in oklab, #26262a, #1b1b1e); box-shadow: inset 0 1px 0 rgba(255,255,255,.08), 0 0 0 1px rgba(0,0,0,.6), 0 1px 2px rgba(0,0,0,.8); }
.switch button.on.yolo { color: #fff; background: linear-gradient(180deg in oklab, #ff6b67, #d63a37); }
.switch button.on.auto { color: var(--caution); }
.switch button.on.ask { color: var(--info); }

/* ── top bar of the main column ── */
.bar { height: var(--bar); flex: none; display: flex; align-items: center; gap: 12px; padding: 0 20px; box-shadow: 0 1px 0 var(--border); background: var(--bg-app);
  position: relative; z-index: 3; min-width: 0; }
.bar h1 { font-size: 15px; font-weight: 650; margin: 0; letter-spacing: -.01em; display: flex; align-items: center; gap: 9px; min-width: 0; }
.bar h1 > span:not(.led) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bar .titles { display: flex; align-items: baseline; gap: 10px; min-width: 0; flex: 0 1 auto; }
.bar .sub { color: var(--fg-muted); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.bar .acts { margin-left: auto; display: flex; gap: 6px; align-items: center; flex: none; }
.bar .back { display: none; }
.chip { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; font-weight: 500; color: var(--fg-2); background: var(--bg-raised-hi);
  box-shadow: var(--ring); white-space: nowrap; }
.chip.ok { color: var(--positive); background: var(--positive-soft); box-shadow: 0 0 0 1px var(--positive-line); }
.chip.warn { color: var(--caution); background: var(--caution-soft); box-shadow: 0 0 0 1px var(--caution-line); }
.chip.err { color: var(--negative); background: var(--negative-soft); box-shadow: 0 0 0 1px var(--negative-line); }
.chip.info { color: var(--info); background: var(--info-soft); box-shadow: 0 0 0 1px var(--info-line); }
.chip.acc { color: var(--accent-text); background: var(--accent-soft); box-shadow: 0 0 0 1px rgba(255,123,58,.24); }
.chip.yolo { color: #fff; background: #c93633; box-shadow: none; font-weight: 650; }

.away { margin: 10px 20px 0; padding: 10px 12px 10px 14px; border-radius: var(--r-xl); background: var(--bg-raised-hi); box-shadow: var(--ring); font-size: 13px; }
.away-h { display: flex; align-items: center; gap: 10px; min-width: 0; }
.away-h .faint { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.away-h .grow { flex: 1; }
.away ul { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 4px; }
.away li { display: flex; align-items: center; gap: 8px; color: var(--fg-2); }
.away li.ok .i { color: var(--positive); } .away li.bad .i { color: var(--negative); } .away li.wait .i { color: var(--caution); }
.banner .spacer { flex: 1; }
.banner { display: flex; align-items: center; gap: 10px; padding: 8px 20px; font-size: 12.5px; color: var(--caution); background: var(--caution-soft); box-shadow: 0 1px 0 var(--caution-line); }

/* ── conversation ── */
.conv > * { min-width: 0; }
.blk { padding: 6px 0; min-width: 0; }
.who { display: flex; align-items: center; gap: 8px; margin: 14px 0 6px; font-size: 12.5px; color: var(--fg-muted); min-width: 0; }
.who b { color: var(--fg); font-weight: 650; font-size: 13px; white-space: nowrap; }
.who > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.who time { margin-left: auto; font-size: 11.5px; color: var(--fg-faint); flex: none; }
.face { width: 22px; height: 22px; border-radius: 7px; display: grid; place-items: center; font-size: 11px; font-weight: 750; color: #000; flex: none;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.35), inset 0 -1px 0 rgba(0,0,0,.2), 0 0 0 1px rgba(0,0,0,.5); }
.msg { color: var(--fg); font-size: 14.5px; line-height: 1.62; overflow-wrap: break-word; max-width: 72ch; }
.msg.clamp { max-height: 420px; overflow: hidden; position: relative; }
.msg.clamp::after { content: ""; position: absolute; inset: auto 0 0 0; height: 90px; background: linear-gradient(transparent, var(--bg-app)); pointer-events: none; }
.ho .msg.clamp::after { background: linear-gradient(transparent, var(--bg-raised)); }
.more { margin-top: 6px; }
.prompt { margin: 18px 0 8px; padding: 12px 14px; border-radius: var(--r-lg); background: linear-gradient(180deg in oklab, var(--gray-4), var(--gray-3)); box-shadow: var(--shadow-1); }
.prompt .ph { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--fg-muted); margin-bottom: 4px; min-width: 0; }
.prompt .ph b { color: var(--accent-text); font-weight: 650; }
.prompt .ph time { margin-left: auto; color: var(--fg-faint); }
.prompt .pt { white-space: pre-wrap; overflow-wrap: break-word; font-size: 14.5px; }
/* not delivered yet: quieter than a sent prompt (no fill, dashed hairline), the marker says what happens next */
.prompt.pending { margin: 10px 0 6px; background: transparent; box-shadow: inset 0 0 0 1px var(--border-2); outline: 1px dashed var(--border-3); outline-offset: -1px; }
.prompt.pending .pt { color: var(--fg-2); }
.prompt.pending .to { color: var(--fg-muted); white-space: nowrap; }
.prompt.pending .pstate { margin-left: auto; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; font-weight: 600; font-size: 11.5px;
  padding: 2px 8px 2px 7px; border-radius: 999px; }
.prompt.pending .pstate .num { font-variant-numeric: tabular-nums; font-weight: 500; opacity: .85; }
.prompt.pending[data-mode="queue"] .pstate { color: var(--caution-text); background: var(--caution-soft); box-shadow: inset 0 0 0 1px var(--caution-line); }
.prompt.pending[data-mode="steer"] .pstate { color: var(--info); background: var(--info-soft); box-shadow: inset 0 0 0 1px var(--info-line); }
.prompt.pending .pa { display: flex; align-items: center; gap: 4px; margin: 8px -6px -4px 0; min-width: 0; }
.prompt.pending .pa .hint { flex: 1; min-width: 0; font-size: 12px; color: var(--fg-faint); text-wrap: pretty; }
.prompt.pending .pa .btn { flex: none; }
@media (pointer: coarse) { .prompt.pending .pa .btn { height: 40px; min-height: 40px; padding: 0 14px; } }
@media (prefers-reduced-motion: no-preference) { .prompt.pending { animation: fade .18s var(--ease-out); } }
.thought { margin: 4px 0; min-width: 0; }
.thought > button { display: flex; align-items: center; gap: 6px; border: 0; background: none; color: var(--fg-muted); font-size: 12.5px; padding: 3px 0; min-height: var(--hit);
  width: 100%; max-width: 100%; min-width: 0; text-align: left; border-radius: var(--r-xs); }
.thought > button > span:first-of-type { flex: none; }
.thought .tb { margin: 4px 0 6px 2px; padding-left: 12px; box-shadow: inset 2px 0 0 var(--gray-6); color: var(--fg-muted); font-size: 13.5px; font-style: italic; }
.thought .pv { color: var(--fg-faint); font-style: italic; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1 1 auto; min-width: 0; }
.live { display: flex; align-items: center; gap: 10px; margin: 14px 0 4px; padding: 9px 12px; border-radius: var(--r); font-size: 13px; color: var(--fg-2); min-width: 0;
  background: linear-gradient(90deg in oklab, rgba(255,123,58,.07), transparent 70%); box-shadow: 0 0 0 1px rgba(255,123,58,.14); }
.live > span:nth-child(2) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note { display: flex; align-items: center; gap: 8px; color: var(--fg-muted); font-size: 12.5px; margin: 6px 0; }
.note::before, .note::after { content: ""; flex: 1; height: 1px; background: var(--border); min-width: 12px; }
.note span { max-width: 80%; text-align: center; overflow-wrap: anywhere; }
.alert { display: flex; gap: 10px; align-items: flex-start; margin: 8px 0; padding: 10px 12px; border-radius: var(--r); font-size: 13.5px; overflow-wrap: anywhere; }
.alert.err { background: var(--negative-soft); box-shadow: 0 0 0 1px var(--negative-line); color: var(--negative-text); }
.alert.warn { background: var(--caution-soft); box-shadow: 0 0 0 1px var(--caution-line); color: var(--caution-text); }
.alert svg { margin-top: 2px; }
.sep { display: flex; align-items: center; gap: 10px; margin: 22px 0 8px; color: var(--fg-faint); font-size: 11.5px; }
.sep::after { content: ""; flex: 1; height: 1px; background: var(--border); }

/* handoffs: what agents send each other (card r 14, padding 12) */
.ho { margin: 10px 0; border-radius: var(--r-lg); background: var(--bg-raised); box-shadow: var(--shadow-1); overflow: hidden; }
.ho-h { display: flex; align-items: center; gap: 6px 8px; padding: 10px 12px; font-size: 12.5px; color: var(--fg-muted); flex-wrap: wrap; min-width: 0; }
.ho-h b { color: var(--fg); font-weight: 650; overflow-wrap: anywhere; }
.ho-h .arrow { color: var(--fg-faint); }
.ho-h .chips { margin-left: auto; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.ho-h time { color: var(--fg-faint); font-size: 11.5px; }
.ho-b { padding: 0 12px 12px; font-size: 13.5px; }
.ho-b .msg { font-size: 13.5px; }
.ho.result.ok { box-shadow: var(--edge), 0 0 0 1px var(--positive-line), 0 1px 2px rgba(0,0,0,.5); }
.ho.result.failed { box-shadow: var(--edge), 0 0 0 1px var(--negative-line), 0 1px 2px rgba(0,0,0,.5); }
.checks { display: grid; gap: 4px; padding: 0 12px 12px; }
.check { display: flex; align-items: center; gap: 8px; font-size: 12.5px; padding: 6px 9px; border-radius: 4px; background: var(--bg-sunken); box-shadow: var(--well); min-width: 0; }
.check code { font-family: var(--mono); font-size: 12px; color: var(--fg-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.check.ok svg { color: var(--positive); } .check.bad svg { color: var(--negative); }

/* tool calls */
.tools { margin: 6px 0; border-radius: var(--r); background: var(--bg-panel); box-shadow: 0 0 0 1px var(--border); overflow: hidden; }
.tools-h { display: flex; align-items: center; gap: 8px; width: 100%; border: 0; background: transparent; min-height: var(--hit); padding: 6px 10px; color: var(--fg-muted); font-size: 12.5px; text-align: left;
  transition: background-color .12s, color .12s; }
.tools-h > span:not(.tsum):not(.spin) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tools-h .chev { transition: rotate .15s var(--ease); }
.tools.open > .tools-h .chev { rotate: 90deg; }
.tools-h .tsum { display: flex; gap: 6px; margin-left: auto; flex: none; }
.tools-b { box-shadow: inset 0 1px 0 var(--border); }
.tl { box-shadow: inset 0 1px 0 var(--border); } .tl:first-child { box-shadow: none; }
.tl-h { display: flex; align-items: center; gap: 9px; width: 100%; border: 0; background: transparent; padding: 6px 10px; text-align: left; min-height: var(--hit); color: var(--fg-2); min-width: 0;
  transition: background-color .12s; }
.tl-h .ico { color: var(--fg-muted); display: grid; }
.tl-verb { font-size: 13px; font-weight: 550; color: var(--fg); white-space: nowrap; }
.tl-tgt { font-family: var(--mono); font-size: 12px; color: var(--fg-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1 1 auto; }
.tl-sum { font-size: 12px; color: var(--fg-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 38%; flex: 0 1 auto; }
.tl-st { flex: none; display: grid; place-items: center; width: 16px; }
.tl-st.completed { color: var(--positive); } .tl-st.failed { color: var(--negative); }
.tl.coord .tl-verb { color: var(--fg-muted); font-weight: 500; } .tl.coord .ico { color: var(--fg-faint); }
.tl.failed .tl-verb { color: var(--negative-text); }
.tl-b { padding: 2px 10px 10px 35px; min-width: 0; }
.spin { width: 12px; height: 12px; border-radius: 50%; flex: none; border: 1.6px solid rgba(255,123,58,.25); border-top-color: var(--accent); }
@media (prefers-reduced-motion: no-preference) { .spin { animation: spin .8s linear infinite; } }
@keyframes spin { to { rotate: 360deg; } }
.term { position: relative; margin: 4px 0 0; border-radius: var(--r-sm); background: var(--bg-sunken); box-shadow: var(--well); }
.term pre { margin: 0; padding: 9px 11px; font: 12px/1.5 var(--mono); color: var(--fg-code); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 360px; overflow: auto; }
.term .tf { display: flex; align-items: center; gap: 8px; padding: 5px 8px 5px 11px; box-shadow: inset 0 1px 0 var(--border); font-size: 11.5px; color: var(--fg-faint); }
.term .tf .btn { margin-left: auto; }
.diff { margin: 6px 0 0; border-radius: var(--r-sm); overflow: hidden; background: var(--bg-sunken); box-shadow: var(--well); }
.diff-h { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font: 12px var(--mono); color: var(--fg-2); box-shadow: inset 0 -1px 0 var(--border); min-width: 0; }
.diff-h .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
.plus { color: var(--positive); } .minus { color: var(--negative); }
.diff-l { font: 12px/1.5 var(--mono); max-height: 380px; overflow: auto; }
.diff-l div { display: flex; white-space: pre-wrap; overflow-wrap: anywhere; padding: 0 10px 0 0; }
.diff-l div::before { content: attr(data-s); flex: none; width: 22px; text-align: center; color: var(--fg-faint); user-select: none; }
.diff-l .a { background: rgba(63,217,138,.08); color: #c9f5dd; } .diff-l .a::before { color: var(--positive); }
.diff-l .d { background: rgba(255,93,90,.08); color: #ffcfcd; } .diff-l .d::before { color: var(--negative); }
.diff-l .c { color: var(--fg-muted); }
.diff-more { padding: 5px 10px; font-size: 11.5px; color: var(--fg-faint); box-shadow: inset 0 1px 0 var(--border); }

/* diff review: tap lines, comment, send to the worker */
.rv-bar { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 0; background: var(--bg-app); min-width: 0; }
.rv-bar b { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-bar .btn.pri { margin-left: auto; }
.rv-file { padding: 0; overflow: hidden; }
.rv-lines { font: 12px/1.55 var(--mono); }
.rv-l { display: flex; min-width: 0; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.rv-l .n { flex: none; width: 34px; padding-right: 4px; text-align: right; color: var(--fg-faint); user-select: none; }
.rv-l .s { flex: none; width: 16px; text-align: center; color: var(--fg-faint); user-select: none; }
.rv-l .t { flex: 1; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; padding-right: 8px; }
.rv-l.a { background: rgba(63,217,138,.08); color: #c9f5dd; } .rv-l.a .s { color: var(--positive); }
.rv-l.d { background: rgba(255,93,90,.08); color: #ffcfcd; } .rv-l.d .s { color: var(--negative); }
.rv-l.c { color: var(--fg-muted); }
.rv-l:hover { box-shadow: inset 2px 0 0 var(--border-3); }
.rv-l.sel { background: var(--accent-soft); box-shadow: inset 3px 0 0 var(--accent); }
.rv-act { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px 6px 34px; font: 12px var(--sans); box-shadow: inset 3px 0 0 var(--accent); }
.rv-c { margin: 4px 8px 6px 34px; padding: 8px 10px; border-radius: var(--r-sm); font: 13px/1.45 var(--sans); background: var(--bg-raised); box-shadow: inset 3px 0 0 var(--accent), var(--ring); }
.rv-c.sent { box-shadow: inset 3px 0 0 var(--info), var(--ring); }
.rv-c .rv-t { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--fg); }
.rv-c .rv-s { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; font-size: 12px; }
.rv-c .rv-s .btn { margin-left: auto; }
.rv-to { color: var(--info); }
.rv-at { padding: 6px 10px 0 34px; font: 11.5px var(--mono); color: var(--fg-faint); overflow-wrap: anywhere; }
.rv-q { max-height: 160px; overflow: auto; margin: 0; padding: 8px; border-radius: var(--r-sm); font: 12px/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; background: var(--bg-sunken); box-shadow: var(--well); }
@media (max-width: 420px) { .rv-l .n { width: 28px; } .rv-c, .rv-act { margin-left: 8px; padding-left: 10px; } .rv-at { padding-left: 10px; } }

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
.md pre { position: relative; margin: 6px 0 12px; padding: 12px 14px; border-radius: var(--r); background: var(--bg-sunken); box-shadow: var(--well); overflow: auto; }
.md pre code { padding: 0; box-shadow: none; background: none; color: var(--fg-code); font-size: 12.5px; line-height: 1.55; white-space: pre; overflow-wrap: normal; }
.md pre[data-lang]::before { content: attr(data-lang); position: absolute; top: 6px; right: 40px; font: 10.5px var(--mono); color: var(--fg-faint); text-transform: lowercase; }
.md pre .copy { position: absolute; top: 5px; right: 6px; }
.md blockquote { margin: 6px 0 10px; padding: 2px 0 2px 12px; box-shadow: inset 2px 0 0 var(--accent); color: var(--fg-2); }
.md hr { border: 0; height: 1px; background: var(--border-2); margin: 14px 0; }
.md strong { font-weight: 650; color: #fff; } .md em { color: var(--fg-2); } .md del { color: var(--fg-faint); }
.md a { text-decoration: underline; text-decoration-color: rgba(255,184,146,.35); overflow-wrap: anywhere; }
.md .tbl { overflow-x: auto; margin: 6px 0 12px; border-radius: var(--r); box-shadow: 0 0 0 1px var(--border-2); }
.md table { border-collapse: collapse; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums; }
.md th { text-align: left; font-weight: 600; color: var(--fg-2); background: var(--bg-raised-hi); padding: 7px 10px; box-shadow: inset 0 -1px 0 var(--border-2); white-space: nowrap; }
.md td { padding: 6px 10px; box-shadow: inset 0 1px 0 var(--border); vertical-align: top; }

/* ── cards (inbox, agents, changes): r 14, padding 14 ── */
.h2 { display: flex; align-items: center; gap: 8px; margin: 4px 0 14px; flex-wrap: wrap; min-width: 0; }
.h2 h2 { font-size: 13px; font-weight: 600; margin: 0; color: var(--fg-muted); }
.h2 .line { flex: 1; height: 1px; background: var(--border); min-width: 16px; }
.filters { display: flex; gap: 4px; flex-wrap: wrap; margin: 4px 0 14px; }
.filters .btn { gap: 6px; }
.filters .btn[aria-pressed="true"] { background: var(--bg-selected); }
.cards { display: grid; gap: 10px; }
.card { border-radius: var(--r-lg); background: linear-gradient(180deg in oklab, var(--gray-4), var(--gray-3)); box-shadow: var(--shadow-1); padding: 14px; position: relative; min-width: 0;
  transition: box-shadow .15s; }
.cards > * + *, .content > .card + .card { margin-top: 10px; }
.card.sel { box-shadow: var(--edge), 0 0 0 1px rgba(255,123,58,.45), 0 0 0 4px rgba(255,123,58,.08), 0 2px 8px rgba(0,0,0,.4); }
.card.click { cursor: pointer; }
.card.click:focus-visible { outline-offset: 3px; }
.card-k { display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 600; color: var(--fg-2); min-width: 0; flex-wrap: wrap; }
.card-k .ago { margin-left: auto; font-weight: 450; color: var(--fg-faint); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.card h3 { margin: 8px 0 2px; font-size: 15px; font-weight: 600; letter-spacing: -.005em; line-height: 1.4; overflow-wrap: anywhere; }
.card .well { margin: 10px 0 0; padding: 10px 12px; border-radius: var(--r-sm); background: var(--bg-sunken); box-shadow: var(--well); font: 12.5px/1.5 var(--mono); color: var(--fg-2);
  white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto; }
.card.spec .spec-red { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.card.spec .spec-red .well { flex-basis: 100%; }
.card.spec .spec-cmd { margin-top: 10px; color: var(--fg-2); }
.card.spec .spec-md { margin-top: 10px; max-height: 420px; overflow: auto; padding: 10px 12px; border-radius: var(--r-sm); background: var(--bg-sunken); }
.card.spec .spec-tests { margin-top: 12px; }
.card.spec .spec-tests h4 { margin: 0 0 6px; font-size: 13px; }
.card.spec .spec-test .tools-h { display: flex; gap: 8px; align-items: center; width: 100%; }
.card.spec .spec-test .chev { transition: transform .15s; }
.card.spec .spec-test.open .chev { transform: rotate(90deg); }
.card.spec .spec-test pre { margin: 6px 0 8px; max-height: 360px; overflow: auto; }
.card .acts { display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; align-items: center; }
.card .acts .spacer { flex: 1; }
.keys { display: flex; gap: 6px; align-items: center; justify-content: flex-end; margin-top: 10px; color: var(--fg-faint); font-size: 11.5px; }
@media (pointer: coarse) { .keys { display: none; } }
.k-approval { color: var(--caution); } .k-plan { color: var(--plan); } .k-failed, .k-merge, .k-conflict, .k-budget { color: var(--negative); }
.k-ready { color: var(--positive); } .k-stalled, .k-looping, .k-scope { color: var(--caution); }
.empty { text-align: center; color: var(--fg-muted); padding: 64px 20px; max-width: 44ch; margin: 0 auto; }
.empty .ei { width: 44px; height: 44px; margin: 0 auto 16px; border-radius: 12px; display: grid; place-items: center; color: var(--fg-2);
  background: linear-gradient(180deg in oklab, var(--gray-5), var(--gray-3)); box-shadow: var(--shadow-2); }
.empty b { display: block; color: var(--fg); font-weight: 600; font-size: 15px; margin-bottom: 4px; text-wrap: balance; }
.empty p { margin: 0; font-size: 13.5px; }
.empty .acts { display: flex; gap: 8px; justify-content: center; margin-top: 18px; flex-wrap: wrap; }

.agrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.ac-top { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ac-top b { font-weight: 650; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.ac-top .st { margin-left: auto; font-size: 12px; color: var(--fg-muted); white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; flex: none; }
.ac-meta { color: var(--fg-muted); font-size: 12px; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 5px; min-width: 0; }
.ac-meta > span { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.ac-now { margin-top: 10px; font-size: 12.5px; color: var(--fg-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 6px 8px; border-radius: 6px; background: var(--bg-sunken); box-shadow: var(--well); }
.ac-stats { display: flex; gap: 6px 14px; margin-top: 10px; font-size: 12px; color: var(--fg-muted); flex-wrap: wrap; }
.meter { height: 4px; border-radius: 4px; background: var(--bg-sunken); box-shadow: var(--well); margin-top: 10px; overflow: hidden; }
.meter i { display: block; height: 100%; border-radius: 4px; background: linear-gradient(90deg in oklab, #ff6f2a, #ffa86c); }
.meter.done i { background: linear-gradient(90deg in oklab, #2fc477, #6aeeac); }

.files { display: grid; grid-template-columns: minmax(0, 1fr); margin-top: 12px; border-radius: var(--r-sm); background: var(--bg-sunken); box-shadow: var(--well); overflow: hidden; }
.file { display: flex; align-items: baseline; gap: 10px; padding: 6px 10px; font: 12px/1.45 var(--mono); box-shadow: inset 0 1px 0 var(--border); min-width: 0; }
.file:first-child { box-shadow: none; }
.file .p { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg); }
.file .p i { font-style: normal; color: var(--fg-faint); }
.file .num { flex: none; }

/* ── inspector ── */
.insp-s { padding: 16px; box-shadow: inset 0 -1px 0 var(--border); }
.insp-s h4 { margin: 0 0 12px; font-size: 12px; font-weight: 600; color: var(--fg-muted); display: flex; align-items: center; gap: 8px; }
.mem-a { margin-top: 10px; font-size: 12.5px; }
.mem-h { display: flex; align-items: center; gap: 8px; }
.mem-h b { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mem-sp { color: var(--fg-muted); letter-spacing: -1px; font-size: 11px; }
.mem-a small { display: block; margin: 3px 0 0 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kv dd.warn { color: var(--caution); } .kv dd.minus { color: var(--negative); }
.kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 7px 14px; font-size: 12.5px; margin: 0; }
.kv dt { color: var(--fg-muted); } .kv dd { margin: 0; text-align: right; color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.insp .acts { display: flex; gap: 6px; margin-top: 14px; flex-wrap: wrap; }
.tasks { display: grid; gap: 2px; }
.task { display: flex; gap: 9px; align-items: flex-start; font-size: 13px; padding: 6px 8px; border-radius: var(--r-sm); min-width: 0; }
button.task { width: 100%; border: 0; background: transparent; text-align: left; color: inherit; }
.task .tb2 { flex: 1; min-width: 0; overflow-wrap: anywhere; } .task small { display: block; color: var(--fg-faint); font-size: 11.5px; }
.task .tick2 { margin-top: 3px; width: 14px; height: 14px; border-radius: 4px; flex: none; background: var(--bg-sunken); box-shadow: inset 0 0 0 1.5px var(--gray-7); display: grid; place-items: center; }
.task.done .tick2 { color: var(--positive); } .task.done .tb2 { color: var(--fg-muted); }
.task.running .tick2::after { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 6px var(--accent); }
.task.failed .tick2 { color: var(--negative); }

/* ── composer: box r 16, send button inset 8 → r 8 ── */
.composer { flex: none; padding: 10px 20px 16px; background: linear-gradient(transparent, var(--bg-app) 22%); position: relative; z-index: 2; }
.cbox { max-width: 860px; margin: 0 auto; border-radius: var(--r-xl); background: var(--gray-2); box-shadow: var(--well), 0 0 0 1px var(--border-2), 0 10px 30px rgba(0,0,0,.6);
  transition: box-shadow .15s; }
.cbox:focus-within { box-shadow: var(--well), 0 0 0 1px rgba(255,123,58,.45), 0 0 0 4px rgba(255,123,58,.08), 0 10px 30px rgba(0,0,0,.6); }
.cbox textarea { display: block; width: 100%; border: 0; outline: 0; resize: none; background: transparent; padding: 12px 14px 4px; font-size: 14.5px; line-height: 1.5; max-height: 220px; min-height: 46px; }
.cbox textarea::placeholder { color: var(--fg-faint); }
.crow { display: flex; align-items: center; gap: 8px; padding: 6px 8px 8px 10px; min-width: 0; }
.to { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 9px; border-radius: 999px; font-size: 12px; color: var(--fg-2); background: var(--bg-raised-hi); box-shadow: var(--ring);
  white-space: nowrap; min-width: 0; max-width: 60%; overflow: hidden; }
.to b { color: var(--fg); font-weight: 600; overflow: hidden; text-overflow: ellipsis; }
.dlv { display: inline-flex; height: 26px; padding: 2px; border-radius: 999px; background: var(--bg-raised-hi); box-shadow: var(--ring); }
.dlv[hidden] { display: none; }
.dlv button { border: 0; background: transparent; color: var(--fg-muted); font: inherit; font-size: 11.5px; padding: 0 9px; border-radius: 999px; cursor: pointer; }
.dlv button.on { background: var(--gray-2); color: var(--fg); box-shadow: var(--ring); }
.crow .grow { flex: 1; } .crow .hint { color: var(--fg-faint); font-size: 11.5px; display: flex; gap: 4px; align-items: center; white-space: nowrap; }
.send { width: 32px; height: 32px; border-radius: var(--r-sm); flex: none; }
.suggest { z-index: 6; position: absolute; left: 50%; translate: -50% 0; bottom: calc(100% - 6px); width: min(860px, calc(100% - 40px)); max-height: 260px; overflow-y: auto; padding: 6px;
  border-radius: var(--r-lg); background: var(--bg-overlay); box-shadow: var(--shadow-float); }
.sg { display: flex; align-items: center; gap: 10px; min-height: var(--hit); padding: 6px 10px; border-radius: var(--r-sm); font-size: 13px; cursor: pointer; min-width: 0; }
.sg.on { background: var(--bg-selected); }
.sg b { font-family: var(--mono); font-size: 12.5px; font-weight: 500; white-space: nowrap; } .sg span { color: var(--fg-muted); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }

.jump { position: absolute; left: 50%; bottom: 120px; translate: -50% 0; z-index: 4; box-shadow: var(--shadow-float); }

/* ── palette, dialogs, toasts ── */
.scrim { position: fixed; inset: 0; background: rgba(0,0,0,.62); z-index: 20; display: flex; justify-content: center; align-items: flex-start; padding: 14vh 16px 16px; }
.pal { width: min(620px, 100%); border-radius: var(--r-xl); background: var(--bg-overlay); box-shadow: var(--shadow-float); overflow: hidden; }
.pal input { width: 100%; border: 0; outline: 0; background: transparent; padding: 15px 18px; font-size: 15px; box-shadow: inset 0 -1px 0 var(--border); }
.pal-l { max-height: 52vh; overflow-y: auto; padding: 6px; }
.pal-g { padding: 10px 10px 4px; font-size: 11.5px; font-weight: 550; color: var(--fg-faint); }
.pal-i { display: flex; align-items: center; gap: 10px; min-height: var(--hit); padding: 6px 10px; border-radius: 10px; font-size: 13.5px; color: var(--fg-2); cursor: pointer; min-width: 0; }
.pal-i > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.pal-i.on { background: var(--bg-selected); color: var(--fg); box-shadow: var(--edge); }
.pal-i small { margin-left: auto; color: var(--fg-faint); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 45%; }
.dlg { width: min(420px, 100%); border-radius: var(--r-xl); background: var(--bg-overlay); box-shadow: var(--shadow-float); padding: 22px; }
.dlg h3 { margin: 0 0 6px; font-size: 17px; } .dlg p { margin: 0 0 16px; color: var(--fg-muted); font-size: 13.5px; }
.dlg label { display: block; font-size: 12.5px; color: var(--fg-2); margin-bottom: 6px; font-weight: 550; }
.field { width: 100%; height: 44px; padding: 0 12px; border-radius: var(--r); border: 0; background: var(--bg-sunken); box-shadow: var(--well), 0 0 0 1px var(--border-2); outline: 0; font-size: 16px; }
.field:focus { box-shadow: var(--well), 0 0 0 1px rgba(255,123,58,.5), 0 0 0 4px rgba(255,123,58,.08); }
.dlg .acts { display: flex; gap: 8px; justify-content: flex-end; margin-top: 18px; flex-wrap: wrap; }
.dlg.full { width: min(920px, 100%); max-height: 88vh; display: flex; flex-direction: column; }
.dlg.full .full-b { overflow: auto; flex: 1; min-height: 0; padding-right: 4px; }
.ho-full { display: flex; align-items: center; gap: 10px; padding: 6px 12px 10px; font-size: 12.5px; }
.toasts { position: fixed; right: 18px; bottom: 18px; display: grid; gap: 8px; z-index: 30; pointer-events: none; }
.toast { pointer-events: auto; display: flex; align-items: center; gap: 10px; max-width: min(440px, calc(100vw - 36px)); padding: 10px 14px; border-radius: var(--r); font-size: 13px;
  background: var(--bg-overlay); box-shadow: var(--shadow-float); overflow-wrap: anywhere; }
.toast svg { color: var(--positive); }
.toast.err { box-shadow: var(--shadow-float), 0 0 0 1px var(--negative-line); color: var(--negative-text); }
.toast.err svg { color: var(--negative); }
.devs { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 8px; }
.dev { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.dev > span:last-child { display: flex; gap: 4px; flex-shrink: 0; }
.gate { min-height: 100dvh; display: grid; place-items: center; padding: 24px; }
.gate .card { max-width: 420px; text-align: center; padding: 28px; }
.gate .mark { margin: 0 auto 14px; width: 40px; height: 40px; border-radius: 12px; font-size: 20px; }

/* ── motion: entrances only, and only when wanted ── */
@media (prefers-reduced-motion: no-preference) {
  .toast { animation: rise .22s var(--ease-out); }
  .scrim { animation: fade .14s ease-out; }
  .dlg { animation: pop .18s var(--ease-out); }
}
@keyframes rise { from { opacity: 0; translate: 0 6px; } }
@keyframes fade { from { opacity: 0; } }
@keyframes pop { from { opacity: 0; scale: .97; } }

/* ── hover: only where there is a real pointer ── */
@media (hover: hover) {
  a:hover { text-decoration: underline; }
  ::-webkit-scrollbar-thumb:hover { background: var(--gray-7); }
  .nav button:hover:not(.on), .agent-link:hover:not(.on) { background: var(--bg-hover); color: var(--fg); }
  .side-h button:hover { color: var(--fg); background: var(--bg-hover); }
  .btn:hover:not(:disabled) { background: linear-gradient(180deg in oklab, #242428, #1a1a1d); }
  .btn.pri:hover:not(:disabled) { background: linear-gradient(180deg in oklab, #ffa16c, #ff732e); }
  .btn.go:hover:not(:disabled) { background: linear-gradient(180deg in oklab, #12261b, #0c1a12); }
  .btn.bad:hover:not(:disabled) { background: linear-gradient(180deg in oklab, #2a1312, #1c0d0c); }
  .btn.ghost:hover:not(:disabled) { background: var(--bg-hover); color: var(--fg); }
  .switch button:hover:not(.on) { color: var(--fg); }
  .thought > button:hover { color: var(--fg-2); }
  .tools-h:hover { background: var(--bg-raised); color: var(--fg-2); }
  .tl-h:hover { background: var(--bg-raised); }
  .card.click:hover { box-shadow: var(--edge), 0 0 0 1px var(--border-3), 0 2px 8px rgba(0,0,0,.45); }
  .task:hover { background: var(--bg-raised); }
  .sg:hover { background: var(--bg-selected); }
  .pal-i:hover:not(.on) { background: var(--bg-hover); }
  .md pre .copy { opacity: 0; transition: opacity .12s; }
  .md pre:hover .copy, .md pre .copy:focus-visible { opacity: 1; }
  .md tr:hover td { background: rgba(255,255,255,.015); }
}

/* ── medium: no inspector ── */
@media (max-width: 1180px) { .app { grid-template-columns: var(--side) minmax(0, 1fr); } .insp { display: none; } }

/* ── phones and narrow windows: one column, tabs at the bottom, menu as a sheet ── */
@media (max-width: 820px) {
  body { font-size: 15px; }
  .mob-only { display: inline-flex !important; }
  .desk-only { display: none !important; }
  .app, .app.no-insp { grid-template-columns: minmax(0, 1fr); height: calc(100dvh - var(--tabbar) - env(safe-area-inset-bottom)); }
  body.kb .app { height: 100dvh; }
  body.kb .tabbar { display: none; }
  .side { display: none; }
  .app.menu .side { display: flex; position: fixed; inset: 0 0 calc(var(--tabbar) + env(safe-area-inset-bottom)) 0; z-index: 15; width: 100%;
    padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left); overflow-y: auto; }
  .app.menu .side .agents-nav { flex: none; overflow: visible; }
  .app.menu .side .side-foot { margin-top: auto; }
  .brand .close { margin-left: 4px; }
  .switch { margin: 0 12px 14px; } .switch button { min-height: 40px; font-size: 13px; }
  .nav button, .agent-link { min-height: 44px; font-size: 15px; }
  .bar { padding: env(safe-area-inset-top) max(8px, env(safe-area-inset-right)) 0 max(8px, env(safe-area-inset-left)); height: calc(var(--bar) + env(safe-area-inset-top)); gap: 6px; }
  .bar .back { display: inline-flex; width: 44px; height: 44px; flex: none; }
  .bar h1 { flex: 0 1 auto; font-size: 16px; }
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
  .card .acts .btn { height: 48px; font-size: 15px; width: 100%; }
  .card .acts .btn.wide, .card .acts > .btn:only-child { grid-column: 1 / -1; }
  .card .acts .spacer { display: none; }
  .card .acts .btn.deny { grid-column: 1 / -1; margin-top: 6px; }
  .card .acts > .btn:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .filters { flex-wrap: nowrap; overflow-x: auto; margin: 0 -14px 12px; padding: 2px 14px; scrollbar-width: none; }
  .filters::-webkit-scrollbar { display: none; }
  .filters .btn { height: 36px; flex: none; }
  .file { flex-wrap: wrap; row-gap: 2px; padding: 8px 10px; }
  .file .p { white-space: normal; overflow-wrap: anywhere; flex-basis: 100%; }
  .composer { padding: 6px max(10px, env(safe-area-inset-right)) 10px max(10px, env(safe-area-inset-left)); }
  body.kb .composer { padding-bottom: max(10px, env(safe-area-inset-bottom)); }
  /* one row: text and send; the "to" chip shows while typing */
  .cbox { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; border-radius: 22px; }
  .crow { display: contents; }
  .crow .grow, .crow .hint { display: none; }
  .to { grid-column: 1 / -1; grid-row: 1; justify-self: start; margin: 8px 0 0 10px; max-width: calc(100% - 20px); }
  .cbox:not(:focus-within) .to { display: none; }
  .cbox textarea { grid-column: 1; grid-row: 2; font-size: 16px; padding: 12px 6px 12px 16px; min-height: 48px; max-height: 32dvh; }
  .send { grid-column: 2; grid-row: 2; width: 40px; height: 40px; margin: 4px; border-radius: 18px; }
  .suggest { width: calc(100% - 20px); }
  .tabbar { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); position: fixed; left: 0; right: 0; bottom: 0; height: calc(var(--tabbar) + env(safe-area-inset-bottom));
    padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); background: var(--bg-panel); box-shadow: 0 -1px 0 var(--border); z-index: 16; }
  .tabbar button { border: 0; background: none; color: var(--fg-muted); display: grid; place-items: center; align-content: center; gap: 3px; font-size: 11px; font-weight: 550; position: relative; min-width: 0;
    transition: color .12s; }
  .tabbar button > span:not(.dot) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .tabbar button svg { width: 20px; height: 20px; }
  .tabbar button.on { color: var(--fg); }
  .tabbar button.on svg { color: var(--accent); }
  .tabbar button.on::before { content: ""; position: absolute; top: 0; left: 30%; right: 30%; height: 2px; border-radius: 0 0 2px 2px; background: var(--accent); }
  .tabbar button:active { scale: .96; }
  .tabbar .dot { position: absolute; top: 6px; left: calc(50% + 5px); min-width: 17px; height: 17px; border-radius: 9px; padding: 0 4px; font-size: 10.5px; display: grid; place-items: center;
    background: var(--accent); color: var(--accent-ink); font-weight: 750; box-shadow: 0 0 0 2px var(--bg-panel); }
  .tabbar .dot.quiet { background: var(--bg-selected); color: var(--fg-2); }
  .tl-sum { display: none; }
  .tl-b { padding-left: 10px; }
  .agrid { grid-template-columns: minmax(0, 1fr); }
  .toasts { left: 12px; right: 12px; bottom: calc(var(--tabbar) + 12px + env(safe-area-inset-bottom)); }
  .toast { max-width: none; }
  .jump { bottom: 92px; }
  .scrim { padding-top: max(10vh, env(safe-area-inset-top)); }
  .dlg .acts .btn { height: 44px; flex: 1; }
}

/* questions an agent asks you: big rows you tap, the pick lit in the accent */
.led.q { background: radial-gradient(circle at 35% 30%, #ffe2bd, var(--accent) 55%, #b4481a); box-shadow: 0 0 7px rgba(255,123,58,.55); }
.qhead { display: flex; align-items: center; gap: 8px; margin: 16px 0 8px; color: var(--accent-text); }
.qcard { margin-top: 10px; display: grid; gap: 16px; min-width: 0; }
.qcard .acts { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.qcard .acts .btn { min-height: 40px; }
.qq { border: 0; margin: 0; padding: 0; min-width: 0; display: grid; gap: 8px; }
.qq legend { padding: 0; margin-bottom: 2px; display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; }
.qq legend .chip { white-space: nowrap; }
.qq .qt { font-weight: 600; font-size: 14.5px; line-height: 1.4; text-wrap: pretty; overflow-wrap: break-word; min-width: 0; }
.qhint { font-size: 12px; color: var(--fg-muted); }
.qq[aria-invalid="true"] .qhint { color: var(--negative); }
.qopt { display: flex; gap: 12px; align-items: flex-start; min-height: 44px; padding: 11px 12px; border-radius: var(--r); cursor: pointer;
  background: var(--bg-sunken); box-shadow: var(--well); transition: box-shadow .12s, background-color .12s; min-width: 0; }
.qopt > input[type=radio], .qopt > input[type=checkbox] { flex: none; width: 18px; height: 18px; margin: 1px 0 0; accent-color: var(--accent); }
.qopt:has(> input:checked) { background: var(--accent-soft); box-shadow: inset 0 0 0 1px rgba(255,123,58,.45); }
.qopt:has(> input:focus-visible) { outline: 2px solid var(--accent-ring); outline-offset: 2px; }
.qbody { display: grid; gap: 3px; min-width: 0; flex: 1; }
.qbody b { font-weight: 600; overflow-wrap: break-word; }
.qd { color: var(--fg-2); font-size: 13px; line-height: 1.45; text-wrap: pretty; overflow-wrap: break-word; }
.qpre { margin: 6px 0 0; padding: 8px 10px; border-radius: var(--r-sm); background: rgba(255,255,255,.03); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto; }
.qtext { width: 100%; min-width: 0; min-height: 36px; margin-top: 4px; padding: 6px 10px; border: 0; border-radius: var(--r-sm); background: var(--bg-control); box-shadow: inset 0 0 0 1px var(--border-2); font-size: 14px; }
.qtext::placeholder { color: var(--fg-faint); }
.qtext:focus-visible { outline: 2px solid var(--accent-ring); outline-offset: 1px; }
.qcard.done { gap: 8px; padding: 12px 14px; border-radius: var(--r-lg); background: var(--bg-raised); box-shadow: var(--shadow-1); }
.qstate { display: flex; align-items: center; gap: 6px; color: var(--fg-muted); font-size: 12.5px; }
.qa { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; min-width: 0; }
.qa .qt { color: var(--fg-2); font-size: 13px; overflow-wrap: break-word; min-width: 0; }
.qa b { color: var(--fg); font-weight: 600; overflow-wrap: break-word; min-width: 0; }
@media (hover: hover) { .qopt:hover { background: var(--bg-hover); } .qopt:has(> input:checked):hover { background: var(--accent-soft); } }
@media (pointer: coarse) { .qtext { font-size: 16px; min-height: 44px; } .qcard .acts .btn { height: 44px; flex: 1; } .qcard .acts .spacer { display: none; } }
/* ── code: a quiet highlighter, one hue per job ── */
:root { --code-keyword: #c4b0ff; --code-string: var(--green-11); --code-number: var(--amber-11); --code-comment: var(--gray-8); --code-fn: #9fd6ff; --code-prop: var(--blue-9); }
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
.todos-h { display: flex; align-items: center; gap: 8px; width: 100%; border: 0; background: transparent; min-height: var(--hit); padding: 6px 10px; color: var(--fg-2); font-size: 12.5px; text-align: left; }
.insp-s .todos-h { padding: 0 0 6px; }
.todos-h b { font-weight: 600; color: var(--fg); }
.todos-h .meter { margin: 0 0 0 auto; width: 64px; flex: none; }
.todos-h[aria-expanded="true"] .chev { rotate: 90deg; }
.todo-l { list-style: none; margin: 0; padding: 0 10px 8px; display: grid; gap: 2px; }
.insp-s .todo-l { padding: 0; }
.todo { display: flex; gap: 9px; align-items: flex-start; font-size: 13px; padding: 3px 0; min-width: 0; }
.todo .tt { flex: 1; min-width: 0; overflow-wrap: break-word; text-wrap: pretty; }
.todo .tick { margin-top: 3px; width: 14px; height: 14px; border-radius: 4px; flex: none; background: var(--bg-sunken); box-shadow: inset 0 0 0 1.5px var(--gray-7); display: grid; place-items: center; }
.todo.done .tick { color: var(--positive); } .todo.done .tt { color: var(--fg-muted); text-decoration: line-through; text-decoration-color: var(--gray-7); }
.todo.now .tick::after { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 6px var(--accent); }
.todo.now .tt { color: var(--fg); font-weight: 550; }

/* ── context window gauge ── */
.ctx { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.gauge { width: 36px; height: 4px; border-radius: 4px; background: var(--bg-sunken); box-shadow: var(--well); overflow: hidden; display: inline-block; }
.gauge i { display: block; height: 100%; border-radius: 4px; background: var(--fg-muted); }
.ctx.warn { color: var(--caution); } .ctx.warn .gauge i { background: var(--caution); }
.ctx.err { color: var(--negative); } .ctx.err .gauge i { background: var(--negative); }
.ac-stats > span { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.led.sleeping { background: radial-gradient(circle at 35% 30%, #d6ecff, var(--info) 55%, #2c5f8f); box-shadow: none; opacity: .75; }

/* ── verbose switch (sidebar, so it's in the phone menu too) ── */
.vswitch { display: flex; align-items: center; gap: 10px; border: 0; background: transparent; color: var(--fg-2); font-size: 12.5px; padding: 4px 0; min-height: var(--hit); text-align: left; width: 100%; }
.vswitch .track { width: 28px; height: 16px; border-radius: 8px; flex: none; background: var(--bg-control); box-shadow: var(--well), inset 0 0 0 1px var(--border-2); position: relative; }
.vswitch .track i { position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--gray-9); }
.vswitch[aria-checked="true"] .track { background: var(--accent); }
.vswitch[aria-checked="true"] .track i { translate: 12px 0; background: var(--accent-ink); }

/* ── composer: matched letters, long pastes as chips ── */
.sg mark { background: none; color: var(--accent-text); font-weight: 650; }
.sg.file b { overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; } .sg.file span { flex: none; }
.pastes { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 12px 0; }
.pchip { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 2px 0 9px; border-radius: 999px; font-size: 12px; color: var(--fg-2); background: var(--bg-raised-hi); box-shadow: var(--ring); white-space: nowrap; max-width: 100%; }
.pchip > span { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.pchip .x { position: relative; display: grid; place-items: center; width: 22px; height: 22px; border: 0; border-radius: 50%; background: transparent; color: var(--fg-muted); flex: none; }
.pchip .x::after { content: ""; position: absolute; inset: -6px; }
@media (hover: hover) { .pchip .x:hover { background: var(--bg-selected); color: var(--fg); } .vswitch:hover { color: var(--fg); } .todos-h:hover { background: var(--bg-raised); } .insp-s .todos-h:hover { background: transparent; } }
@media (prefers-reduced-motion: no-preference) {
  .vswitch .track { transition: background-color .15s; }
  .vswitch .track i { transition: translate .15s var(--ease-out), background-color .15s; }
  .todos-h .chev { transition: rotate .15s var(--ease); }
}
@media (max-width: 1280px) { .crow .hint .h-hist { display: none; } }
@media (max-width: 820px) {
  .pastes { grid-column: 1 / -1; grid-row: 1; }
  .cbox:has(.pastes:not([hidden])) .to { display: none; }
  .vswitch { min-height: 44px; }
}
`
