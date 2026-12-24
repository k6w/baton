/**
 * The web view's look: thin panes of glass on black. Greys carry everything; white is what you do next;
 * orange means one thing only, that somebody waits for you; green and red say how something went.
 * Spacing is in steps of 4 px, radii are 8 (controls), 12 (menus, wells), 16 (rows, cards) and 24 (panes),
 * type is 14 px with 13 px beside it. Embedded in the page, so it must stay free of external URLs.
 */
export const STYLES = `
@font-face { font-family: "Plex"; src: url(/assets/fonts/plex-sans.woff2) format("woff2"); font-weight: 100 700; font-display: swap; }
@font-face { font-family: "Plex"; src: url(/assets/fonts/plex-sans-italic.woff2) format("woff2"); font-weight: 100 700; font-style: italic; font-display: swap; }
@font-face { font-family: "JB"; src: url(/assets/fonts/jetbrains-mono.woff2) format("woff2"); font-weight: 100 800; font-display: swap; }

:root {
  --ink: #ededed; --muted: #b0b0b0; --faint: #8c8c8c; --on-ink: #0a0a0a;
  --ok: #5ec98f; --err: #f47f7f; --wait: #ff7a1a; --wait-ink: #ffa25e;
  --bg: #000; --glass: rgba(255,255,255,.05); --float: #161616;
  --well: rgba(0,0,0,.42); --lift: rgba(255,255,255,.05); --lift-2: rgba(255,255,255,.09); --lift-3: rgba(255,255,255,.14);
  --edge: rgba(255,255,255,.13); --hair: rgba(255,255,255,.08);
  --shadow: 0 16px 48px rgba(0,0,0,.7), 0 2px 8px rgba(0,0,0,.5);
  --r-pane: 24px; --r-row: 16px; --r-in: 12px; --r-ctl: 8px; --r-tag: 4px;
  --sans: "Plex", "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: "JB", "JetBrains Mono", ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace;
  --dur-press: 120ms; --dur-fast: 140ms; --dur-exit: 170ms; --dur-base: 220ms; --dur-sheet: 380ms; --stagger: 40ms;
  --ease-out: cubic-bezier(.22,1,.36,1); --ease-drawer: cubic-bezier(.32,.72,0,1); --ease-pop: cubic-bezier(.34,1.3,.64,1);
  --gap: 12px; --pad: 8px;
  color-scheme: dark;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; margin: 0; }
body {
  font: 400 14px/20px var(--sans); color: var(--ink); background: var(--bg); overflow: hidden;
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility; -webkit-tap-highlight-color: transparent; overscroll-behavior: none;
}
h1, h2, h3, h4, h5, h6, p, ul, ol, dl, dd, fieldset, legend { margin: 0; padding: 0; border: 0; min-width: 0; }
ul, ol { list-style: none; }
button { font: inherit; color: inherit; background: none; border: 0; padding: 0; text-align: left; cursor: pointer; touch-action: manipulation; }
button:disabled { cursor: default; }
input, textarea { font: inherit; color: inherit; }
code, pre, kbd { font-family: var(--mono); font-size: 13px; }
pre { margin: 0; }
a { color: inherit; text-underline-offset: 3px; text-decoration-color: var(--faint); }
b, strong { font-weight: 600; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
::selection { background: rgba(255,255,255,.26); }
::placeholder { color: var(--faint); opacity: 1; }
* { scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.18) transparent; }
.i { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.logo { width: 20px; height: 20px; flex: none; color: var(--ink); }
[data-since] { white-space: nowrap; flex: none; }
.num, time, [data-since] { font-variant-numeric: tabular-nums; }
.plus { color: var(--ok); } .minus { color: var(--err); } .faint { color: var(--faint); } .wait-t { color: var(--wait-ink); }
.delta { white-space: nowrap; font-size: 13px; }
.grow { flex: 1; }
.pad { padding: 8px 12px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.pv { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.phone-only { display: none !important; }

/* ── glass: a faint light fill and a hairline, brighter where light would catch the top edge ── */
.pane, .composer, .ask { background: var(--glass); border: 1px solid var(--edge); box-shadow: inset 0 1px 0 rgba(255,255,255,.05); }
.pane { border-radius: var(--r-pane); }

/* ── controls: 32 px, or 36 where they stand alone ── */
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 36px; padding: 0 12px; border-radius: var(--r-ctl);
  background: var(--lift-2); box-shadow: inset 0 0 0 1px var(--hair); font-weight: 500; font-size: 14px; white-space: nowrap; transition: background-color var(--dur-fast), color var(--dur-fast);
}
.btn .i { margin-left: -2px; }
.btn.pri { background: var(--ink); color: var(--on-ink); box-shadow: none; }
.btn.pri .plus { color: #14693c; } .btn.pri .minus { color: #a32626; } .btn.pri .delta { font-size: inherit; }
.btn.pri kbd { border-color: rgba(0,0,0,.25); color: #4a4a4a; }
.btn.quiet { background: none; box-shadow: none; color: var(--muted); }
.btn.danger { background: var(--err); color: #240606; box-shadow: none; }
.btn.bad, .do.bad { color: var(--err); }
.btn.sm { min-height: 32px; font-size: 13px; }
.btn.wide { width: 100%; }
.btn:disabled, .send:disabled, .ib:disabled, .chip:disabled { background: var(--lift); color: #6f6f6f; box-shadow: none; }
.ib { display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: var(--r-ctl); color: var(--muted); flex: none; transition: background-color var(--dur-fast), color var(--dur-fast); }
.ib.lit { color: var(--ink); background: var(--lift-2); }
/* waiting for an answer: the control stays as wide as it was, a turning ring in place of its words */
[aria-busy="true"].btn, [aria-busy="true"].ib, [aria-busy="true"].send, [aria-busy="true"].do, [aria-busy="true"].chip { position: relative; color: transparent; pointer-events: none; }
[aria-busy="true"].btn > *, [aria-busy="true"].ib > *, [aria-busy="true"].send > *, [aria-busy="true"].do > *, [aria-busy="true"].chip > * { visibility: hidden; }
[aria-busy="true"]:is(.btn, .ib, .send, .do, .chip)::after { content: ""; position: absolute; inset: 0; margin: auto; width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(128,128,128,.4); border-top-color: var(--ink); animation: spin .9s linear infinite; }
[aria-busy="true"]:is(.pri, .send)::after { border-top-color: var(--on-ink); }
.lk, .more { color: var(--muted); font-size: 13px; text-decoration: underline; text-underline-offset: 3px; text-decoration-color: rgba(255,255,255,.28); white-space: nowrap; } .lk:disabled, .lk[aria-busy="true"] { opacity: .5; }
.more { padding: 8px 0; }
kbd { display: inline-block; min-width: 20px; padding: 0 4px; border: 1px solid var(--edge); border-radius: var(--r-tag); font-size: 12px; line-height: 18px; text-align: center; color: var(--muted); }
.field { width: 100%; min-height: 36px; padding: 7px 12px; border-radius: var(--r-ctl); border: 1px solid var(--edge); background: var(--lift); transition: border-color var(--dur-fast); }
textarea.field { resize: vertical; display: block; }
.field:focus { outline: 2px solid var(--ink); outline-offset: -1px; }
.acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 16px; }
.meter { display: block; height: 4px; border-radius: 2px; background: var(--lift-3); overflow: hidden; }
.meter i { display: block; height: 100%; border-radius: 2px; background: var(--ink); transition: width var(--dur-base) var(--ease-out); }
.meter.err i, .err > .meter i { background: var(--err); } .meter.warn i, .warn > .meter i { background: var(--muted); }
.spin { display: inline-block; width: 14px; height: 14px; flex: none; border-radius: 50%; border: 2px solid var(--lift-3); border-top-color: var(--ink); animation: spin .9s linear infinite; }
.chev { transition: rotate var(--dur-fast) var(--ease-out); }
[aria-expanded="true"] > .chev { rotate: 90deg; }
.path { display: flex; min-width: 0; font: 13px/20px var(--mono); }
.path i { flex: 0 1 auto; min-width: 0; font-style: normal; color: var(--faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.path b { flex: 0 1 auto; min-width: 40%; max-width: max-content; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.path b:only-child { min-width: 0; }

/* ── frame ── */
.app { display: grid; grid-template-columns: 296px minmax(0,1fr) 312px; gap: var(--gap); height: 100dvh; padding: var(--gap); }
.side, .insp { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.main { display: flex; flex-direction: column; min-width: 0; min-height: 0; gap: 12px; position: relative; }
.stage { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; position: relative; }

/* left: Baton, the project, the team */
.brand { display: flex; align-items: center; gap: 12px; padding: 16px 16px 12px; }
.tile { width: 32px; height: 32px; border-radius: 8px; flex: none; background: #000; }
.tile svg { display: block; width: 100%; height: 100%; }
#proj { min-width: 0; flex: 1; line-height: 18px; }
#proj b, #proj span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proj-b { position: relative; width: calc(100% + 16px); margin: -4px -8px; padding: 4px 28px 4px 8px; border-radius: var(--r-ctl); } .proj-b .chev { position: absolute; right: 8px; top: 14px; rotate: 90deg; margin: 0 !important; color: var(--faint); }
#proj span { color: var(--faint); font-size: 13px; }
#proj .i { width: 13px; height: 13px; vertical-align: -2px; margin-right: 4px; }
.team-acts { display: grid; grid-template-columns: 1.3fr 1fr 1fr; gap: 4px; padding: 0 12px 12px; }
.team-acts .btn { padding: 0 8px; font-size: 13px; min-height: 32px; } .team-acts [aria-current] { background: var(--lift-3); }
.tree { flex: 1; min-height: 0; overflow-y: auto; padding: 4px var(--pad) 8px; }
.foot { display: flex; justify-content: space-between; gap: 12px; padding: 12px 16px; border-top: 1px solid var(--hair); font-size: 13px; color: var(--muted); }
.foot b { color: var(--ink); } .foot > span:first-child { flex: none; white-space: nowrap; }
.who-w { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--faint); }
[data-conn] { display: none; }
[data-conn].off { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); white-space: nowrap; }
.conn { position: absolute; z-index: 6; top: 64px; left: 50%; translate: -50% 0; padding: 6px 12px; border-radius: var(--r-ctl); background: var(--float); border: 1px solid var(--edge); box-shadow: var(--shadow); }

.ag { display: flex; gap: 12px; width: 100%; padding: 8px; border-radius: var(--r-row); min-width: 0; transition: background-color var(--dur-fast); }
.ag.on { background: var(--lift-2); }
.ab { position: relative; display: grid; place-items: center; width: 32px; height: 32px; flex: none; }
.ab .logo { width: 24px; height: 24px; }
.ab > i { position: absolute; right: -3px; bottom: -3px; display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; font: 700 11px/1 var(--sans); background: var(--ok); color: var(--on-ink); box-shadow: 0 0 0 2px #0d0d0d; }
.ab > i .i { width: 12px; height: 12px; stroke-width: 2.6; }
.ab.wait > i { background: var(--wait); } .ab.fail > i { background: var(--err); }
.ab.work::after { content: ""; position: absolute; inset: -2px; border-radius: 50%; border: 2px solid var(--lift-2); border-top-color: var(--ink); animation: spin 1.1s linear infinite; }
.ab.off .logo { opacity: .45; }
.ab.lg { width: 40px; height: 40px; } .ab.lg .logo { width: 28px; height: 28px; }
.ag-t { flex: 1; min-width: 0; display: block; }
.ag-t > span { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ag-1 b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ag-1 [data-since] { color: var(--faint); font-size: 13px; }
.ag-1 .cost { margin-left: auto; font-size: 13px; color: var(--muted); }
.ag-t > .ag-2 { display: block; font-size: 13px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ag.wait .ag-2 { color: var(--wait-ink); } .ag.fail .ag-2 { color: var(--err); } .ag.done .ag-2 { color: var(--ok); }
.ag-3 { font-size: 13px; color: var(--faint); } .ag-3 .hi { color: var(--ink); }
.ag-3 .meter { flex: 1; } .ag-3 .task { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* the baton is passed down: a trunk from the lead's logo, a branch to each agent, lit by what it's doing */
.kids { position: relative; margin-left: 24px; }
.kid { position: relative; padding-left: 12px; --line: rgba(255,255,255,.2); }
.kid::before { content: ""; position: absolute; z-index: 1; left: 0; top: 4px; width: 16px; height: 20px; border-left: 1px solid var(--line); border-bottom: 1px solid var(--line); border-bottom-left-radius: 12px; }
.kid::after { content: ""; position: absolute; left: 0; top: 0; bottom: 0; border-left: 1px solid rgba(255,255,255,.2); }
.kid:first-child::after { top: -8px; } .kid:last-child::after { bottom: auto; height: 8px; } .kid:only-child::after { height: 16px; }
.kid.work { --line: rgba(255,255,255,.7); } .kid.wait { --line: var(--wait); } .kid.done { --line: var(--ok); } .kid.fail { --line: var(--err); }
.kids.alone { margin-left: 0; } .kids.alone .kid { padding-left: 0; } .kids.alone .kid::before, .kids.alone .kid::after { display: none; }

/* centre: where you are, and the views */
.top { display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 8px 12px 8px 16px; border-bottom: 1px solid var(--hair); }
.bar { display: flex; align-items: center; gap: 12px; flex: 1 1 140px; min-width: 0; }
.back { margin-left: -8px; display: none; }
.titles { min-width: 0; line-height: 18px; }
.titles h1 { font-size: 14px; font-weight: 600; } .titles p { font-size: 13px; color: var(--faint); }
.titles h1, .titles p { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav, .seg { display: flex; gap: 2px; padding: 2px; border-radius: var(--r-ctl); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); }
.nav { flex: none; }
.nav button, .seg button { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 28px; padding: 0 10px; border-radius: 6px; font-size: 13px; font-weight: 500; color: var(--muted); white-space: nowrap; transition: background-color var(--dur-fast), color var(--dur-fast); }
.nav button.on, .seg .on { background: var(--lift-3); color: var(--ink); }
.n { font: 600 12px/16px var(--sans); font-variant-numeric: tabular-nums; min-width: 16px; padding: 0 4px; border-radius: var(--r-tag); text-align: center; background: var(--lift-3); color: var(--ink); }
.n.hot { background: var(--wait); color: var(--on-ink); }
.more-b { display: none; }
.ro-badge { display: inline-flex; gap: 4px; padding: 6px 8px; font-size: 13px; color: var(--muted); }
#roBadge:empty, #banner:empty { display: none; }
#roBadge { border-bottom: 1px solid var(--hair); padding: 0 8px; }
#banner { padding: 12px 16px 0; }
.notice { padding: 12px 16px; border-radius: var(--r-row); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); margin-bottom: 8px; }
.notice header { display: flex; align-items: center; gap: 8px; } .notice header .ib { margin-left: auto; }
.notice li { display: flex; gap: 8px; align-items: center; color: var(--ink); overflow-wrap: anywhere; }
.notice li.plus .i { color: var(--ok); } .notice li.minus .i { color: var(--err); } .notice li.wait-t .i { color: var(--wait); }

.scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overflow-anchor: none; overscroll-behavior: contain; }
.content { max-width: 800px; margin: 0 auto; padding: 24px; min-width: 0; }
.content > * { min-width: 0; }
.app[data-view="diff"] .content { max-width: 1100px; }
.jump { position: absolute; bottom: 12px; left: 50%; translate: -50% 0; background: var(--float); border: 1px solid var(--edge); box-shadow: var(--shadow); }

/* ── a conversation ── */
.blk { margin-bottom: 16px; min-width: 0; } .blk:has(> .tools, > .thought, > .say) { margin-bottom: 4px; } .blk:has(> .tools, > .thought) + .blk:has(> .msg), .blk:has(> .say) + .blk:has(> .ho) { margin-top: 12px; }
.who { display: flex; align-items: center; gap: 8px; margin: 8px 0 4px; }
.hl { display: inline-grid; place-items: center; flex: none; width: 20px; height: 20px; vertical-align: -5px; }
.hl svg { width: 16px; height: 16px; }
.who time, header time, .ph time, .say time { color: var(--faint); font-size: 13px; font-weight: 400; white-space: nowrap; }
.sep { display: flex; align-items: center; gap: 12px; color: var(--faint); font-size: 13px; } .sep::before, .sep::after { content: ""; flex: 1; height: 1px; background: var(--hair); }
.earlier { text-align: center; }
.prompt { display: flex; flex-direction: column; align-items: flex-end; margin-top: 24px; }
.bubble { max-width: min(86%, 620px); padding: 10px 16px; border-radius: var(--r-row); border-bottom-right-radius: 4px; background: var(--lift-2); }
.pt { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 22px; }
.ph { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 4px 12px; margin-top: 4px; font-size: 13px; color: var(--faint); }
.ph .i { width: 14px; height: 14px; margin-right: -4px; } .ph .chev { margin: 0; }
/* a message nobody has read yet: how it gets there is a choice you can still change */
.prompt.pending .bubble { background: none; box-shadow: inset 0 0 0 1px var(--edge); color: var(--muted); }
.ph .dlv-b { display: inline-flex; align-items: center; gap: 6px; min-height: 24px; padding: 0 6px 0 8px; border-radius: var(--r-ctl); box-shadow: inset 0 0 0 1px var(--edge); color: var(--ink); font-weight: 500; } .dlv-b .i { margin: 0; color: var(--faint); }
.md { min-width: 0; overflow-wrap: anywhere; line-height: 22px; }
.md > * + *, .clamp > * + * { margin-top: 12px; }
.md h3, .md h4, .md h5, .md h6 { font-size: 14px; font-weight: 600; margin-top: 20px; text-wrap: balance; } .md h3 { font-size: 16px; } .md > :first-child, .clamp > :first-child { margin-top: 0; }
.md ul, .md ol { padding-left: 20px; } .md ul { list-style: disc; } .md ol { list-style: decimal; } .md li + li { margin-top: 4px; } .md li::marker { color: var(--faint); }
.md li.task { list-style: none; margin-left: -20px; } .md li .box { display: inline-grid; place-items: center; width: 16px; height: 16px; border: 1px solid var(--faint); border-radius: var(--r-tag); font-size: 11px; vertical-align: -3px; } .md li.done .box { background: var(--ok); color: var(--on-ink); border-color: transparent; }
.md code { padding: 1px 5px; border-radius: var(--r-tag); background: var(--lift-2); overflow-wrap: anywhere; }
.md pre code { padding: 0; background: none; }
.md blockquote { margin: 12px 0 0; padding-left: 12px; border-left: 2px solid var(--edge); color: var(--muted); }
.md hr { border: 0; height: 1px; background: var(--hair); margin: 16px 0; }
/* a wide table scrolls inside its own box */
.tbl { overflow-x: auto; border-radius: var(--r-in); background: var(--well); box-shadow: inset 0 0 0 1px var(--hair); max-width: 100%; }
.tbl table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
.tbl th, .tbl td { text-align: left; vertical-align: top; padding: 8px 12px; min-width: 84px; max-width: 380px; } .tbl th { font-weight: 500; font-size: 13px; color: var(--faint); white-space: nowrap; } .tbl tr + tr td, .tbl tbody td { border-top: 1px solid var(--hair); }
/* code and output: a darker well; code scrolls sideways inside its block, output and commands wrap */
.code, .diff, .well { border-radius: var(--r-in); background: var(--well); box-shadow: inset 0 0 0 1px var(--hair); overflow: hidden; min-width: 0; max-width: 100%; }
.code + .code, .diff + .diff, .code + .diff { margin-top: 8px; }
.code-h { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 36px; padding: 0 4px 0 12px; font-size: 13px; color: var(--faint); border-bottom: 1px solid var(--hair); }
.code-h .delta { padding-right: 8px; } .code-h .ib { width: 28px; height: 28px; }
.code pre { padding: 12px; overflow: auto; max-height: 460px; line-height: 20px; tab-size: 2; }
.code pre code { font-size: inherit; }
.code pre.wrap, .well pre { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
.well pre { padding: 12px; line-height: 20px; } .well .more { padding: 0 12px 8px; }
.clamp:not(.open) { max-height: 340px; overflow: hidden; -webkit-mask-image: linear-gradient(#000 70%, transparent); mask-image: linear-gradient(#000 70%, transparent); }
.well .clamp:not(.open) { max-height: 124px; }
.hl-c { color: #8f8f8f; } .hl-s { color: #9ad8b4; } .hl-n, .hl-l { color: #e8c39a; } .hl-k { color: #9dbdf0; } .hl-f { color: #ededed; } .hl-p, .hl-v { color: #c9bfe8; }
.hl-da { color: var(--ok); } .hl-dd { color: var(--err); } .hl-dh, .hl-dm { color: var(--faint); }
.diff-l { font: 13px/20px var(--mono); padding: 8px 0; max-height: 460px; overflow-y: auto; }
.diff-l > div { display: flex; padding: 0 12px 0 0; } .diff-l span:last-child { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 0; }
.s { flex: none; width: 28px; text-align: center; color: var(--faint); }
.diff-l .a, .rv-l.a { background: rgba(94,201,143,.1); } .diff-l .d, .rv-l.d { background: rgba(244,127,127,.1); }
.a > .s { color: var(--ok); } .d > .s { color: var(--err); }

/* tool calls: one quiet line that opens */
.tools { color: var(--muted); }
.tools-h, .tl-h { display: flex; align-items: center; gap: 8px; width: calc(100% + 16px); min-height: 32px; min-width: 0; padding: 0 8px; margin: 0 -8px; border-radius: var(--r-ctl); }
.tools-h .i, .tl-h .i { color: var(--faint); } .tl.failed .tl-h > .i { color: var(--err); }
.tools-h .spin, .tl-h .spin { margin: 0 1px; }
.tools .v { flex: none; } .tools-h .v { flex: 0 1 auto; }
.tools code { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--faint); }
.tl-h > code { flex: 0 1 auto; }
.sum { margin-left: auto; padding-left: 8px; color: var(--faint); font-size: 13px; flex: none; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .tl-h > .delta { margin-left: auto; }
.tools-b { margin-left: 8px; padding-left: 16px; border-left: 1px solid var(--hair); }
.tl-b { padding: 4px 0 8px 16px; } .tl-b code { white-space: inherit; color: inherit; overflow: visible; } .tl-b > * + * { margin-top: 8px; }
.thought button { display: flex; gap: 8px; align-items: center; max-width: 100%; min-height: 32px; color: var(--faint); } .thought .md { color: var(--muted); padding-left: 24px; }
.line { display: flex; gap: 8px; color: var(--muted); overflow-wrap: anywhere; } .line > span, .line > div { min-width: 0; white-space: pre-line; } .line > .i { margin-top: 2px; }
.line.err { padding: 12px; border-radius: var(--r-in); background: rgba(244,127,127,.1); box-shadow: inset 0 0 0 1px rgba(244,127,127,.25); color: #f8d0d0; } .line.err .i { color: var(--err); }
.line.wait .i { color: var(--wait); } .line.note { color: var(--faint); }
.answered { padding: 12px 16px; border-radius: var(--r-row); background: var(--lift); } .answered div + div { margin-top: 8px; } .answered span { display: block; font-size: 13px; color: var(--faint); }
.live { display: flex; align-items: center; gap: 8px; color: var(--muted); min-height: 28px; } .live .num { margin-left: auto; color: var(--faint); font-size: 13px; }

/* what agents hand each other */
.ho header, .need > header, .cmd header, .ask > header { display: flex; align-items: center; gap: 8px; min-width: 0; }
.did { flex: 0 1 auto; min-width: 0; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
header > b { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } header time, header .delta { margin-left: auto; } header .delta + time { margin-left: 0; }
.ho { padding: 12px 16px 16px; border-radius: var(--r-row); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); min-width: 0; } .ho .md { margin-top: 8px; }
.ho.failed header .did { color: var(--err); } .ho.ok header .did { color: var(--ok); }
.checks { margin-top: 12px; font-size: 13px; } .checks li { display: flex; align-items: center; gap: 8px; min-width: 0; } .checks .ok .i { color: var(--ok); } .checks .bad .i { color: var(--err); }
.checks code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.say-h { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; min-height: 32px; color: var(--muted); } .say-h b { font-weight: 500; flex: none; } .say-h time { margin-left: auto; } .say .md { padding: 4px 0 4px 28px; }
.cmd { padding: 4px 4px 16px 16px; border-radius: var(--r-row); background: var(--well); box-shadow: inset 0 0 0 1px var(--edge); min-width: 0; }
.cmd header { min-height: 36px; } .cmd header code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .cmd header > .i { color: var(--faint); }
.cmd .ib + .ib { margin-left: -8px; } .cmd > .md, .cmd > p { padding-right: 12px; margin-top: 4px; overflow-wrap: anywhere; } .cmd.failed header > .i { color: var(--err); }

/* a welcome, an empty view */
.hello { padding: 8vh 0 0; text-align: center; } .hello h2 { font-size: 24px; line-height: 32px; font-weight: 600; letter-spacing: -.01em; text-wrap: balance; } .hello > p { max-width: 440px; margin: 8px auto 0; color: var(--muted); text-wrap: pretty; }
.crew { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px; margin-top: 32px; } .crew button { display: grid; justify-items: center; gap: 8px; width: 96px; padding: 16px 4px 12px; border-radius: var(--r-row); font-size: 13px; color: var(--muted); text-align: center; } .crew .logo { width: 32px; height: 32px; }
.hello h3 { margin: 40px 0 8px; font-size: 13px; font-weight: 500; color: var(--faint); text-align: left; } .hello .runs { text-align: left; }
.empty { padding: 12vh 0 40px; text-align: center; } .empty h2 { font-size: 16px; line-height: 24px; font-weight: 600; text-wrap: balance; overflow-wrap: anywhere; } .empty p { max-width: 400px; margin: 4px auto 0; color: var(--muted); text-wrap: pretty; } .empty .acts { justify-content: center; }
.skel i { display: block; height: 12px; border-radius: var(--r-tag); margin: 12px 0; background: var(--lift-2); animation: breathe 1.6s ease-in-out infinite; } .skel i:nth-child(2) { width: 72%; } .skel i:nth-child(3) { width: 48%; }

/* ── what needs you ── */
.need { padding: 16px; border-radius: var(--r-row); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); margin-bottom: 12px; min-width: 0; overflow: hidden; } .need > header { margin-bottom: 12px; } .need > p { overflow-wrap: anywhere; } .need > .meter { margin: 0 0 12px; }
.need .well { margin-top: 8px; } .row-end { display: flex; justify-content: flex-end; flex-wrap: wrap; } .row-end.mid { justify-content: center; }
.ask { border-radius: var(--r-pane); padding: 12px 16px 16px; max-height: min(62%, 560px); display: flex; flex-direction: column; min-height: 0; flex: none; border-color: rgba(255,122,26,.55); }
.ask.folded { padding: 7px 8px 7px 16px; border-radius: var(--r-row); } .ask > header { flex: none; } .ask > header .ib { margin-right: -8px; } .ask > header .did { flex: 1; } .ask > header .chev { rotate: 90deg; }
.ask-b { display: flex; flex-direction: column; overflow-y: auto; min-height: 0; margin: 8px -16px 0; padding: 0 16px; }
/* what you read scrolls; the buttons under it always show */
.ask-b .acts { flex: none; } .ask-b .qcard { display: flex; flex-direction: column; min-height: 0; } .ask-b fieldset, .ask-b > .md, .ask-b > .well { flex: 0 1 auto; min-height: 42px; overflow-y: auto; } .ask-b .opt { min-height: 44px; }
.qcard legend, .big-t { font-size: 16px; font-weight: 600; line-height: 24px; text-wrap: pretty; overflow-wrap: anywhere; }
.opts { margin-top: 12px; border-radius: var(--r-in); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); overflow: hidden; }
.opt { display: flex; align-items: center; gap: 12px; padding: 8px 12px 8px 8px; position: relative; cursor: pointer; } .opt + .opt { box-shadow: inset 0 1px 0 var(--hair); }
.opt > input[data-oi] { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.key { display: grid; place-items: center; width: 28px; height: 28px; flex: none; border-radius: var(--r-ctl); background: var(--lift-2); font: 600 13px/1 var(--sans); color: var(--muted); }
.opt-t { flex: 1; min-width: 0; overflow-wrap: anywhere; display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; } .opt-t b { font-weight: 500; } .opt-t small { font-size: 13px; color: var(--faint); } .opt-t pre { width: 100%; margin-top: 4px; white-space: pre-wrap; color: var(--muted); }
.tick { display: grid; place-items: center; width: 20px; height: 20px; flex: none; border-radius: 50%; } .tick .i { width: 14px; height: 14px; stroke-width: 2.4; opacity: 0; }
.opt:has(> input:checked) { background: var(--lift-2); } .opt:has(> input:checked) .key, .opt:has(> input:checked) .tick { background: var(--ink); color: var(--on-ink); } .opt:has(> input:checked) .tick .i { opacity: 1; }
.opt:has(> input:focus-visible) { outline: 2px solid var(--ink); outline-offset: -2px; border-radius: var(--r-in); }
.own > [data-qtext] { flex: 1; min-width: 0; min-height: 28px; position: relative; background: none; border: 0; outline: 0; }
fieldset[aria-invalid] .opts { box-shadow: 0 0 0 1px var(--err); }
.steps { margin-top: 12px; padding-left: 20px; list-style: decimal; } .steps li { margin: 4px 0; overflow-wrap: anywhere; }
.states { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 13px; margin-bottom: 8px; }
.proc { display: flex; flex-wrap: wrap; gap: 4px 20px; padding: 8px 0; } .proc label { display: flex; gap: 8px; align-items: center; min-height: 28px; } input[type=checkbox] { width: 16px; height: 16px; accent-color: var(--ink); }
.fold { margin-top: 8px; } .fold-h { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; min-width: 0; } .fold-h .chev { margin-left: auto; color: var(--faint); }
.files li { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 28px; min-width: 0; }
.ticks li { display: flex; gap: 8px; padding: 6px 0; min-width: 0; overflow-wrap: anywhere; } .ticks li > span:nth-child(2) { min-width: 0; } .ticks small { display: block; color: var(--faint); font-size: 13px; } .ticks .tick { width: 16px; height: 16px; margin-top: 2px; box-shadow: inset 0 0 0 1.5px rgba(255,255,255,.3); } .ticks .tick .i { width: 12px; height: 12px; opacity: 1; }
.ticks .done .tick { background: var(--ok); color: var(--on-ink); box-shadow: none; } .ticks .now .tick { box-shadow: inset 0 0 0 1.5px var(--ink), inset 0 0 0 4px #161616; background: var(--ink); } .ticks .bad .tick { background: var(--err); color: var(--on-ink); box-shadow: none; } .ticks .done > span:nth-child(2) { color: var(--muted); } .ticks .hl { width: 14px; height: 14px; margin-right: 4px; vertical-align: -2px; } .ticks .hl svg { width: 13px; height: 13px; }
.inline-form { margin-top: 20px; } .inline-form label, .dlg label:not(.pills label), .dlg legend { display: block; margin: 16px 0 8px; font-size: 13px; font-weight: 500; color: var(--muted); } .inline-form > div, .find { display: flex; gap: 8px; }

/* diff review */
.rv-bar { position: sticky; top: -24px; z-index: 2; display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: -12px -8px 12px; padding: 8px; background: #0d0d0d; font-size: 13px; }
.rv-do { display: flex; flex: none; gap: 8px; }
.rv-file { border-radius: var(--r-in); background: var(--well); box-shadow: inset 0 0 0 1px var(--hair); overflow: hidden; margin-bottom: 16px; content-visibility: auto; contain-intrinsic-size: auto 400px; }
.rv-lines { font: 13px/20px var(--mono); padding: 8px 0; }
.rv-l { display: flex; cursor: pointer; } .rv-l .n { flex: none; width: 48px; padding: 0 8px 0 0; background: none; border-radius: 0; font: inherit; text-align: right; color: var(--faint); }
.rv-l .t { flex: 1; min-width: 0; padding-right: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
.rv-l.sel { background: rgba(255,255,255,.18); } .rv-l:focus-visible { outline-offset: -2px; }
.rv-act, .rv-c { margin: 8px 12px 8px 48px; font: 14px/20px var(--sans); } .rv-act { display: flex; gap: 8px; } .rv-c { padding: 12px; border-radius: var(--r-ctl); background: var(--lift-2); } .rv-t { white-space: pre-wrap; overflow-wrap: anywhere; } .rv-s { display: flex; justify-content: space-between; gap: 12px; margin-top: 4px; color: var(--faint); font-size: 13px; }

/* ── everyone at once: a pane each, as high as the page allows, never under 300 px ── */
.app[data-view="live"] .content { max-width: none; height: 100%; padding: 12px 16px 0; } .lv { display: flex; flex-direction: column; height: 100%; }
.lv-h { flex: none; display: flex; margin-bottom: 12px; } .lv-h .seg button { padding: 0 12px; }
.lv-g { flex: 1; display: grid; grid-template-columns: repeat(var(--n, 1), minmax(0,1fr)); grid-auto-rows: minmax(300px,auto); gap: 12px; padding-bottom: 16px; } .lv-g > .empty { grid-column: 1 / -1; }
.lp { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-radius: var(--r-row); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); overflow: hidden; }
.lp[data-s="wait"], .lp:has(> .lp-ask:not([hidden])) { box-shadow: inset 0 0 0 1px rgba(255,122,26,.55); }
.lp-top { flex: none; border-bottom: 1px solid var(--hair); position: relative; } .lp-top .meter { position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; border-radius: 0; }
.lp-h { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 56px; padding: 8px 12px; min-width: 0; transition: background-color var(--dur-fast); } .lp-h:focus-visible { outline-offset: -2px; border-radius: var(--r-row); } .lp-h > .i { color: var(--faint); } .lp-h > [data-since] { color: var(--faint); font-size: 13px; }
.lp-t { flex: 1; min-width: 0; line-height: 18px; } .lp-t b, .lp-t span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .lp-t span { font-size: 13px; color: var(--faint); } .lp[data-s="wait"] .lp-t span { color: var(--wait-ink); } .lp[data-s="fail"] .lp-t span { color: var(--err); } .lp[data-s="done"] .lp-t span { color: var(--ok); }
.lp-b { flex: 1 1 0; min-height: 0; overflow: hidden auto; padding: 12px; font-size: 13px; line-height: 20px; color: var(--muted); overscroll-behavior: contain; } .lp-b:focus-visible { outline-offset: -2px; } .lp-b > * + * { margin-top: 8px; }
.lp-b .md { font-size: 13px; line-height: 20px; color: var(--ink); } .lp-b .md > * + * { margin-top: 8px; } .lp-b .bubble { max-width: 100%; width: fit-content; margin-left: auto; padding: 8px 12px; color: var(--ink); } .lp-b .pt { font-size: 13px; line-height: 20px; }
.ll { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 20px; } .ll > .i { width: 14px; color: var(--faint); } .ll.bad > .i { color: var(--err); } .ll > span:not(.pv, .spin, .hl, .delta) { flex: none; } .ll code { flex: 0 1 auto; min-width: 0; font-size: 12px; color: var(--faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .ll .delta { margin-left: auto; } .ll .pv { flex: 1; color: var(--faint); }
.lo { margin-top: 8px; padding: 8px 12px; max-height: 176px; overflow: hidden; border-radius: var(--r-ctl); background: var(--well); box-shadow: inset 0 0 0 1px var(--hair); font-size: 12px; line-height: 18px; white-space: pre-wrap; overflow-wrap: anywhere; } .lt { color: var(--faint); overflow-wrap: anywhere; }
.lp-ask { flex: 0 1 auto; min-height: 0; overflow-y: auto; padding: 12px; } .lp-b:not([hidden]) + .lp-ask { border-top: 1px solid var(--hair); } .lp-ask .acts { margin-top: 12px; } .lp-ask .btn { min-height: 32px; font-size: 13px; padding: 0 10px; } .lp-ask legend { font-size: 14px; line-height: 20px; } .lp-ask .opt { min-height: 40px; padding-block: 4px; } .lp-ask > .faint { margin-top: 8px; font-size: 13px; }
.lp-f { flex: none; display: flex; align-items: center; gap: 4px; padding: 8px; border-top: 1px solid var(--hair); } .lp-f .field { min-height: 32px; padding: 4px 8px; border-color: transparent; background: none; font-size: 13px; } .lp-f .field:focus { border-color: var(--edge); }
.to-live { margin-bottom: 12px; }

/* ── what it used: one grey for every bar, the numbers beside it ── */
.uh { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 32px; } .uh dl { display: flex; flex-wrap: wrap; gap: 8px 32px; } .uh dt { font-size: 13px; color: var(--faint); } .uh dd { font-size: 20px; line-height: 28px; font-weight: 600; } .uh .seg button, .uc-h .seg button { padding: 0 12px; }
.ug { margin-bottom: 40px; min-width: 0; } .ug h2, .ut caption, .fh { font-size: 14px; line-height: 20px; font-weight: 600; text-align: left; }
.ut { width: 100%; border-collapse: collapse; } .ut caption { padding-bottom: 8px; } .ut th { font-weight: 400; text-align: left; } .ut thead th { padding: 4px 0; font-size: 13px; color: var(--faint); } .ut tbody :is(th, td) { height: 44px; border-top: 1px solid var(--hair); } .ut .num { width: 72px; text-align: right; color: var(--faint); white-space: nowrap; } .ut tbody .num.by { color: var(--ink); font-weight: 600; } .ut thead .num.by { color: var(--ink); }
.ut tbody th { width: 34%; max-width: 0; } .un { display: flex; align-items: center; gap: 12px; min-width: 0; } .un > span { min-width: 0; } .un :is(b, small) { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .un b { font-weight: 500; line-height: 18px; } .un small { font-size: 13px; line-height: 16px; color: var(--faint); }
.ub { padding-left: 16px; } .ub i { display: block; height: 8px; border-radius: 0 4px 4px 0; background: #9a9a9a; }
.uc-h, .uc-s { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; } .uc-s { margin: 12px 0 8px; font-size: 13px; color: var(--faint); } .uc-s p { display: flex; gap: 8px; } .uc-s b { color: var(--ink); }
.uc { position: relative; touch-action: pan-y; border-radius: var(--r-tag); } .uc-top { position: absolute; top: 0; left: 0; font-size: 12px; line-height: 16px; color: var(--faint); }
.uc-b { display: flex; height: 160px; padding-top: 20px; border-bottom: 1px solid var(--edge); background: linear-gradient(var(--hair), var(--hair)) 0 20px / 100% 1px no-repeat; } .uc-b > span { flex: 1 1 0; min-width: 0; display: flex; align-items: flex-end; justify-content: center; padding: 0 1px; cursor: pointer; } .uc-b i { display: block; width: 100%; max-width: 24px; min-height: 2px; border-radius: 4px 4px 0 0; background: #7d7d7d; } .uc-b i.z { min-height: 0; } .uc-b .on { background: var(--lift); } .uc-b .on i { background: var(--ink); }
.uc-x { display: flex; justify-content: space-between; margin-top: 4px; font-size: 12px; line-height: 16px; color: var(--faint); }
/* found in what was said */
.fh { display: flex; align-items: center; gap: 8px; margin: 32px 0 8px; } .fr { padding: 12px 0; border-top: 1px solid var(--hair); } .fr header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 4px; } .fr header b { flex: 1; min-width: 0; font-weight: 500; } .fr header span { font-size: 13px; } .fr > p { font-size: 13px; }
.fr button { display: grid; grid-template-columns: 96px minmax(0,1fr); gap: 0 12px; width: calc(100% + 24px); margin: 0 -12px; padding: 6px 12px; border-radius: var(--r-ctl); font-size: 13px; } .fr button > :first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .fr button > :last-child { color: var(--muted); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }

/* past chats */
.find { margin-bottom: 16px; } .runs { display: grid; } .run { display: flex; align-items: center; gap: 12px; padding: 0 8px 0 12px; border-radius: var(--r-in); min-width: 0; margin: 0 -12px; } .run.on { background: var(--lift); }
.run-b { flex: 1; min-width: 0; padding: 8px 0; } .run-b b, .run-b span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .run-b b { font-weight: 500; } .run-b span { font-size: 13px; color: var(--faint); font-variant-numeric: tabular-nums; } .crew-s { display: flex; gap: 6px; } .crew-s svg { width: 16px; height: 16px; } .run .ib + .ib { margin-left: -8px; } .run .delta { min-width: 88px; text-align: right; }

/* ── the box you write in ── */
.composer { position: relative; flex: none; border-radius: var(--r-pane); padding: 12px; transition: border-color var(--dur-fast), background-color var(--dur-fast); } .composer:has(#text:focus) { border-color: rgba(255,255,255,.34); }
.composer textarea { display: block; width: 100%; min-height: 48px; max-height: 240px; padding: 4px 4px 0; border: 0; outline: 0; background: none; resize: none; font-size: 14px; line-height: 22px; overflow-y: auto; overflow-wrap: anywhere; }
.cbar { display: flex; align-items: center; gap: 4px; margin-top: 8px; min-width: 0; }
.slash { font: 500 15px/1 var(--mono); }
.chip { display: inline-flex; align-items: center; gap: 6px; min-width: 0; min-height: 32px; padding: 0 6px 0 8px; border-radius: var(--r-ctl); font-size: 13px; font-weight: 500; color: var(--muted); transition: background-color var(--dur-fast), color var(--dur-fast); }
.chip > span:not(.hl) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .chip .chev, .send .chev { width: 14px; height: 14px; rotate: 90deg; } .chip .chev { color: var(--faint); }
.chip.to { color: var(--ink); max-width: 200px; } .chip.model { max-width: 200px; flex: 0 1 auto; }
/* one button when the agent is free; while it works, the same button says how the message gets there and opens the other ways */
.sendbox { display: flex; gap: 1px; flex: none; }
.send { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; padding: 0 12px; border-radius: var(--r-ctl); background: var(--ink); color: var(--on-ink); font-size: 13px; font-weight: 600; white-space: nowrap; transition: background-color var(--dur-fast); }
.send .i { stroke-width: 1.9; margin-left: -2px; }
.sendbox.split .send:first-child { border-radius: var(--r-ctl) 0 0 var(--r-ctl); } .sendbox .send + .send { width: 28px; padding: 0; border-radius: 0 var(--r-ctl) var(--r-ctl) 0; } .sendbox .send + .send .i { margin: 0; }
.sendbox:has(#send:disabled) #dlv { background: var(--lift-2); color: var(--muted); }
.pastes { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 0 8px; } .pastes > span { min-width: 0; max-width: 100%; display: inline-flex; align-items: center; gap: 8px; padding: 0 0 0 8px; border-radius: var(--r-ctl); background: var(--lift-2); font-size: 13px; } .pastes b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .pastes .ib { width: 28px; height: 28px; flex: none; } .pastes .i { width: 14px; }
.suggest { position: absolute; left: 0; right: 0; bottom: calc(100% + 8px); max-height: min(380px, 50dvh); overflow-y: auto; padding: 4px; border-radius: var(--r-in); background: var(--float); border: 1px solid var(--edge); box-shadow: var(--shadow); z-index: 8; }
.sg, .pal-i { display: flex; align-items: center; gap: 12px; min-height: 36px; padding: 0 12px; border-radius: var(--r-ctl); min-width: 0; cursor: pointer; } .sg.on, .pal-i.on { background: var(--lift-2); } .sg.no, .pal-i.no { opacity: .5; } .sg .logo, .pal-i .logo { width: 16px; height: 16px; } .sg .i:not(.logo), .pal-i .i:not(.logo) { color: var(--faint); }
.sg b, .pal-i b { font-weight: 500; flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .sg span, .pal-i small { flex: 1 1 0; min-width: 0; color: var(--faint); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .sg span:empty { display: none; } mark { background: none; color: #fff; font-weight: 700; text-decoration: underline; text-underline-offset: 3px; }

/* ── right: actions for what's selected ── */
.insp-b { overflow-y: auto; padding: 16px; display: grid; gap: 24px; align-content: start; } .insp-b > *, .insp-b section { min-width: 0; }
.insp h2 { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; font-weight: 500; color: var(--faint); margin-bottom: 8px; } .insp h2 .num, .insp h2 .lk { font-weight: 400; }
.lks { display: flex; gap: 12px; } .why-not { padding: 0 0 8px; font-size: 13px; }
.sheet-h, .sheet-t { display: none; }
.me { display: flex; align-items: center; gap: 12px; } .me > div { min-width: 0; } .me b, .me div span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .me div span { color: var(--faint); font-size: 13px; }
.at { margin-top: -12px; min-height: 20px; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; } .at.wait { color: var(--wait-ink); } .at.done { color: var(--ok); } .at.fail { color: var(--err); } .at + .meter { margin-top: -12px; }
.dos { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; } .doing > * + .dos { margin-top: 4px; }
.dos .do:last-child:nth-child(odd) { grid-column: 1 / -1; }
.do { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 0 12px; border-radius: var(--r-ctl); font-weight: 500; transition: background-color var(--dur-fast); } .do .i { color: var(--faint); } .do.bad .i { color: inherit; } .do span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dos .do { background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); }
.sets { margin-top: 12px; } .set, .sw { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: calc(100% + 16px); min-height: 36px; margin: 0 -8px; padding: 0 8px; border-radius: var(--r-ctl); transition: background-color var(--dur-fast); } .set span { color: var(--faint); } .set b { margin-left: auto; min-width: 0; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .set .i { width: 14px; margin-left: -8px; color: var(--faint); }
.seg { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; } .seg + p { font-size: 13px; margin-top: 8px; }
.spend { display: grid; gap: 8px; font-size: 13px; } .spend p b { font-size: 20px; line-height: 24px; } .spend p:first-child span { color: var(--muted); }
.kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; } .kv dt { color: var(--faint); } .kv dd { text-align: right; overflow-wrap: anywhere; } .gauge { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; margin-top: 4px; } .gauge > span:first-child { color: var(--faint); } .gauge .meter { grid-column: 1 / -1; }
.insp .fold-h .num { font-size: 13px; margin-left: auto; } .insp .fold-h b { font-size: 13px; font-weight: 500; color: var(--faint); } .insp .fold-h .chev { margin-left: 0; }
.mem li { display: flex; align-items: center; gap: 8px; min-height: 32px; } .mem b { font-weight: 500; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sw i { width: 32px; height: 20px; flex: none; border-radius: 10px; background: var(--lift-3); position: relative; transition: background-color var(--dur-fast); } .sw i::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--ink); transition: translate var(--dur-fast) var(--ease-out); } .sw[aria-checked="true"] i { background: var(--ink); } .sw[aria-checked="true"] i::after { translate: 12px 0; background: var(--on-ink); } :is(.sw, .why-not, .do) + .do { width: calc(100% + 16px); margin: 0 -8px; padding: 0 8px; font-weight: 400; } .dos .do + .do { width: 100%; margin: 0; padding: 0 12px; font-weight: 500; }

/* ── over the page ── */
.scrim { position: fixed; inset: 0; z-index: 40; display: grid; place-items: center; padding: 20px; background: rgba(0,0,0,.66); transition: opacity var(--dur-exit); } .scrim.out { opacity: 0; pointer-events: none; }
.dlg, .pal, .mp, .pop { border-radius: var(--r-row); background: var(--float); border: 1px solid var(--edge); box-shadow: var(--shadow); }
.dlg { width: min(480px, 100%); max-height: 100%; overflow-y: auto; padding: 24px; }
.dlg h2, .mp h2 { font-size: 16px; line-height: 24px; font-weight: 600; text-wrap: balance; overflow-wrap: anywhere; } .dlg > p { margin-top: 4px; color: var(--muted); overflow-wrap: anywhere; } .dlg .acts { margin-top: 24px; } .dlg > .well, .dlg > .md { margin-top: 16px; } .dlg > .btn { margin-top: 12px; }
.dlg fieldset { margin-top: 20px; } .dlg legend { margin: 0 0 8px !important; }
.dlg-h { display: flex; align-items: center; gap: 4px; } .dlg-h h2 { flex: 1; min-width: 0; } .dlg.full { width: min(820px, 100%); } .dlg.spawn { width: min(620px, 100%); scroll-padding-bottom: 96px; }
.pills { display: flex; flex-wrap: wrap; gap: 4px; } .pills label { position: relative; display: block; margin: 0; min-width: 0; max-width: 100%; } .pills input { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; }
.pills label > span { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 12px; border-radius: var(--r-ctl); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); color: var(--muted); transition: background-color var(--dur-fast); } .pills b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .pills .logo { width: 16px; height: 16px; } .pills + .field { margin-top: 8px; }
.pills input:checked + span { background: var(--lift-3); color: var(--ink); box-shadow: inset 0 0 0 1px rgba(255,255,255,.5); } .pills input:focus-visible + span { outline: 2px solid var(--ink); outline-offset: 2px; } .pills input:disabled + span { opacity: .45; }
.pills.logos { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 8px; } .pills.logos label > span { flex-direction: column; justify-content: center; gap: 8px; min-height: 88px; padding: 12px 4px; border-radius: var(--r-in); text-align: center; line-height: 18px; } .pills.logos .logo { width: 28px; height: 28px; } .pills.logos b { max-width: 100%; white-space: normal; text-wrap: balance; overflow-wrap: anywhere; } .pills.few label:has(:disabled) { display: none; } .pills small { font-size: 12px; line-height: 14px; } .pills.logos label:has(:disabled) > span { gap: 4px; }
.stepper { display: flex; align-items: center; border-radius: var(--r-ctl); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); } .stepper button { width: 36px; height: 36px; text-align: center; font-size: 16px; border-radius: var(--r-ctl); } .stepper output { min-width: 20px; text-align: center; font-weight: 600; } .spawn .acts { justify-content: flex-end; position: sticky; bottom: -24px; margin: 16px -24px -24px; padding: 12px 24px; background: var(--float); border-top: 1px solid var(--hair); }
.pal { align-self: start; margin-top: 9vh; width: min(640px, 100%); display: flex; flex-direction: column; max-height: 74dvh; overflow: hidden; } .pal-x { display: none; } .pal > .field { border: 0; border-radius: 0; background: none; min-height: 48px; padding: 0 20px; outline: 0; flex: none; } #pal-l { overflow-y: auto; border-top: 1px solid var(--hair); padding: 4px 8px 8px; } .pal h3, .mp h3 { font-size: 13px; font-weight: 500; color: var(--faint); padding: 12px 12px 4px; } .pal-i small { text-align: right; }
.rows li { display: flex; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--hair); } .rows li > span { flex: 1; min-width: 0; overflow-wrap: anywhere; } .rows small { display: block; color: var(--faint); font-size: 13px; }
.keys { width: min(720px, 100%) !important; } .keys-g { columns: 2; column-gap: 40px; margin-top: 8px; } .keys section { break-inside: avoid; padding-bottom: 20px; } .keys h3 { font-size: 13px; font-weight: 500; color: var(--faint); margin-bottom: 4px; } .keys dl > div { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; } .keys dd { display: flex; align-items: center; gap: 4px; flex: none; color: var(--faint); }
/* a menu that opens at the button it belongs to; a sheet on a phone */
.scrim.at-btn { background: none; padding: 0; display: block; }
.pop { position: absolute; width: 320px; max-width: calc(100vw - 24px); max-height: min(420px, 70dvh); display: flex; flex-direction: column; overflow: hidden; border-radius: var(--r-in); }
.pop h2 { display: none; } .pop > .field { border: 0; border-bottom: 1px solid var(--hair); border-radius: 0; background: none; min-height: 40px; outline: 0; flex: none; }
.pop-l { overflow-y: auto; padding: 4px; }
.pop-i { display: grid; grid-template-columns: 20px minmax(0,1fr) 16px; align-items: center; gap: 0 12px; width: 100%; min-height: 36px; padding: 6px 12px; border-radius: var(--r-ctl); cursor: pointer; } .pop-i .logo { width: 16px; height: 16px; } .pop-i > :first-child { justify-self: center; } .pop-i > .i:first-child:not(.logo) { color: var(--faint); }
.pop-i.on { background: var(--lift-2); } .pop-l:focus-visible, .mp-m:focus-visible, .pop .field:focus-visible, .mp > .field:focus-visible { outline: 0; } :is(.pop-l, .mp-m):focus-visible .on { outline: 2px solid var(--ink); outline-offset: -2px; } .pop-i b { display: block; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .pop-i small { display: block; overflow: hidden; text-overflow: ellipsis; font-size: 13px; line-height: 18px; color: var(--faint); } .pop-i .cur { width: 14px; stroke-width: 2.2; } .pop-i + .pop-hr { margin: 4px 0; border-top: 1px solid var(--hair); }
/* the model picker: agent CLIs on the left, their models on the right, effort underneath */
.mp { width: min(720px, 100%); height: min(560px, 100%); display: grid; grid-template: auto auto minmax(0,1fr) auto / 224px minmax(0,1fr); overflow: hidden; }
.mp > * { min-width: 0; } .mp-h { grid-column: 1 / -1; display: flex; align-items: center; gap: 12px; padding: 12px 12px 12px 20px; } .mp-h h2 { flex: 1; min-width: 0; } .mp > .field { grid-column: 1 / -1; border: solid var(--hair); border-width: 1px 0; border-radius: 0; background: none; min-height: 44px; padding: 0 20px; outline: 0; }
.mp-a { overflow-y: auto; padding: 8px; border-right: 1px solid var(--hair); } .mp-m { overflow-y: auto; padding: 8px; }
.mp-c, .mp-i { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 36px; padding: 0 12px; border-radius: var(--r-ctl); cursor: pointer; } .mp-c .logo { width: 20px; height: 20px; } .mp-c b, .mp-i b { font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .mp-c b { flex: 1; } .mp-i b { flex: none; max-width: 72%; } .mp-c small { color: var(--faint); font-size: 13px; font-variant-numeric: tabular-nums; }
.mp-c.off { color: var(--faint); min-height: 44px; } .mp-c.off .logo { opacity: .4; } .mp-c.off span { flex: 1; min-width: 0; } .mp-c.off small { display: block; line-height: 16px; } .mp-c.none { opacity: .4; }
.mp-c[aria-pressed="true"] { background: var(--lift-2); } .mp-i.on { background: var(--lift-2); } .mp-i .logo { width: 16px; height: 16px; } .mp-i small { color: var(--faint); font: 13px/20px var(--mono); margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .mp-i .cur { flex: none; width: 16px; visibility: hidden; } .mp-i[aria-selected="true"] .cur { visibility: visible; } .mp-i .spin { flex: none; }
.mp-f { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 12px 12px 20px; border-top: 1px solid var(--hair); min-height: 60px; } .mp-f > span { color: var(--faint); font-size: 13px; } .mp-f .seg button { padding: 0 12px; } .mp-f p { flex: 1 1 200px; color: var(--faint); font-size: 13px; } .mp-f .btn { margin-left: auto; }
.toasts { position: fixed; z-index: 60; top: 20px; left: 50%; translate: -50% 0; display: grid; justify-items: center; gap: 8px; width: max-content; max-width: calc(100vw - 24px); pointer-events: none; } .toast { display: flex; align-items: center; gap: 8px; max-width: 100%; padding: 10px 16px 10px 12px; border-radius: var(--r-in); background: var(--float); border: 1px solid var(--edge); box-shadow: var(--shadow); overflow-wrap: anywhere; } .toast > span { min-width: 0; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; } .toast > .i { color: var(--ok); } .toast.err > .i { color: var(--err); } .toast.acting { padding: 6px 6px 6px 12px; pointer-events: auto; } .toast .btn { flex: none; margin-left: 8px; } .toast .ib { flex: none; margin-left: -4px; } .toast.out { opacity: 0; transition: opacity var(--dur-exit); }
.gate { height: 100dvh; display: grid; place-items: center; padding: 20px; } .gate .pane { max-width: 400px; padding: 32px; text-align: center; } .gate .tile { width: 56px; height: 56px; border-radius: 12px; margin: 0 auto 16px; } .gate h1 { font-size: 16px; line-height: 24px; font-weight: 600; text-wrap: balance; } .gate p { margin-top: 4px; color: var(--muted); }
#scrim { position: fixed; inset: 0; z-index: 20; background: rgba(0,0,0,.6); opacity: 0; pointer-events: none; transition: opacity var(--dur-base); }
.tabbar { display: none; }

/* the live view has the right side's room too */
@media (min-width: 1240px) { .app[data-view="live"] { grid-template-columns: 296px minmax(0,1fr); } .app[data-view="live"] .insp { display: none; } }
/* ── narrower: the right side becomes a drawer ── */
@media (max-width: 1239px) {
  .app { grid-template-columns: 280px minmax(0,1fr); }
  .more-b { display: inline-grid; }
  .insp { position: fixed; z-index: 21; top: 12px; right: 12px; bottom: 12px; width: 336px; background: var(--float); translate: calc(100% + 24px) 0; visibility: hidden; transition: translate var(--dur-base) var(--ease-drawer), visibility 0s var(--dur-base); }
  .menu .insp { translate: 0 0; visibility: visible; transition: translate var(--dur-sheet) var(--ease-drawer), visibility 0s; }
  .menu #scrim { opacity: 1; pointer-events: auto; }
  .sheet-t { display: block; font-size: 16px; line-height: 32px; font-weight: 600; }
  .sheet-h { display: flex; justify-content: flex-end; padding: 12px 12px 0; margin-bottom: -44px; position: relative; z-index: 1; }
  .titles p { display: none; }
}
@media (max-width: 1399px) { .lv-g { grid-template-columns: repeat(min(var(--n, 1), 2), minmax(0,1fr)); } }
@media (max-width: 1099px) and (min-width: 900px) { .nav button { padding: 0 8px; } .top { gap: 8px; } .bar .ab { display: none; } }
/* ── phones and small tablets: one column, places in thumb reach ── */
@media (max-width: 899px) {
  :root { --pad: 4px; }
  .phone-only { display: grid !important; }
  .app { display: flex; flex-direction: column; gap: 0; padding: 0; height: 100dvh; padding-bottom: calc(64px + env(safe-area-inset-bottom)); }
  .side, .nav { display: none; }
  .main { flex: 1; gap: 8px; }
  .stage { border-radius: 0; border-width: 0; box-shadow: none; background: none; }
  .top { padding: max(8px, env(safe-area-inset-top)) 8px 8px 16px; } .back { display: inline-grid; } .titles p { display: block; }
  .content { padding: 16px 16px 20px; max-width: 720px; }
  .md, .pt { font-size: 15px; }
  .ask, .composer { margin: 0 8px 8px; } .ask { max-height: 58%; }
  .composer { padding: 8px; border-radius: 20px; } .composer textarea { font-size: 16px; min-height: 44px; padding: 4px 8px 0; } .field, .own > [data-qtext] { font-size: 16px; }
  .cbar { gap: 0; margin-top: 4px; } .cbar .grow { min-width: 4px; } .chip, .send { min-height: 44px; } .chip.model > :not(.i:first-child) { display: none; } .chip.model { padding: 0 14px; flex: none; } .chip.to { max-width: none; } .sendbox .send + .send { width: 40px; }
  .btn, .field, .do { min-height: 44px; } .btn.sm { min-height: 40px; } .toast .btn { min-height: 44px; } .ib { width: 44px; height: 44px; } .sw, .set { min-height: 48px; } .seg button { min-height: 40px; } .tools-h, .tl-h, .say-h, .thought button { min-height: 40px; } .lk, .more { min-height: 40px; } .sg, .pal-i, .pop-i, .mp-i { min-height: 48px; } .ph .dlv-b { min-height: 36px; } .pills label > span { min-height: 44px; } .stepper button { width: 44px; height: 44px; }
  .tree { padding: 0; overflow: visible; } .team-acts { padding: 0 0 12px; gap: 8px; } .team-acts .btn { min-height: 44px; font-size: 14px; }
  .tabbar { display: grid; grid-template-columns: repeat(5, 1fr); position: fixed; z-index: 10; left: 0; right: 0; bottom: 0; background: #0d0d0d; border-top: 1px solid var(--edge); padding: 4px 4px calc(4px + env(safe-area-inset-bottom)); transition: translate var(--dur-base) var(--ease-out); }
  .tabbar button { position: relative; display: grid; justify-items: center; align-content: center; gap: 4px; min-height: 55px; font-size: 12px; line-height: 16px; font-weight: 500; color: var(--faint); border-radius: var(--r-in); text-align: center; } .tabbar .on { color: var(--ink); } .tabbar .i { width: 20px; height: 20px; } .tabbar .n { position: absolute; top: 4px; left: calc(50% + 6px); background: #3a3a3a; } .tabbar .n.hot { background: var(--wait); } .tabbar .n[data-n="0"] { display: none; }
  /* the keyboard is up: the tab bar and the question make room for what you write */
  body.kb .tabbar { translate: 0 100%; } body.kb .app { padding-bottom: 0; } body.kb .ask { display: none; }
  .insp { top: auto; left: 0; right: 0; bottom: 0; width: auto; max-height: 86dvh; border-radius: var(--r-row) var(--r-row) 0 0; border-width: 1px 0 0; translate: 0 100%; padding-bottom: env(safe-area-inset-bottom); } .menu .insp { translate: 0 0; } .insp.dragging { transition: none !important; }
  .grab { position: absolute; top: 8px; left: 50%; width: 36px; height: 4px; margin-left: -18px; border-radius: 2px; background: rgba(255,255,255,.28); } .insp-b { padding-top: 28px; }
  .sheet-h { padding: 16px 8px 0; margin-bottom: -60px; }
  .scrim { padding: 0; align-items: end; } .dlg { width: 100%; max-height: 92dvh; border-radius: var(--r-row) var(--r-row) 0 0; padding: 20px 16px calc(16px + env(safe-area-inset-bottom)); border-width: 1px 0 0; } .pal { position: relative; width: 100%; margin: 0; align-self: stretch; max-height: 100dvh; border-radius: 0; border: 0; } .dlg.spawn { width: 100%; } .spawn .acts { bottom: calc(-16px - env(safe-area-inset-bottom)); margin-inline: -16px; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); } .spawn .acts .pri { flex: 1; }
  .pal-x { display: inline-grid; position: absolute; top: 4px; right: 4px; } .pal > .field { min-height: 52px; padding-right: 52px; }
  .scrim.at-btn { background: rgba(0,0,0,.6); } .pop { inset: auto 0 0 !important; width: 100%; max-width: none; max-height: 76dvh; border-radius: var(--r-row) var(--r-row) 0 0; border-width: 1px 0 0; padding-bottom: env(safe-area-inset-bottom); } .pop h2 { display: block; padding: 16px 16px 4px; font-size: 13px; font-weight: 500; color: var(--faint); } .pop > .field { min-height: 48px; padding: 0 16px; } .pop-i { padding: 8px 12px; }
  .mp { width: 100%; height: 92dvh; grid-template: auto auto auto minmax(0,1fr) auto / minmax(0,1fr); border-radius: var(--r-row) var(--r-row) 0 0; border-width: 1px 0 0; padding-bottom: env(safe-area-inset-bottom); } .mp-h { padding: 8px 4px 8px 16px; } .mp > .field { min-height: 48px; padding: 0 16px; }
  .mp-a { display: flex; gap: 4px; overflow: auto hidden; border-right: 0; border-bottom: 1px solid var(--hair); scrollbar-width: none; } .mp-c { flex: none; width: 92px; min-height: 76px !important; padding: 8px 4px; flex-direction: column; justify-content: center; gap: 4px; text-align: center; } .mp-a h3 { display: none; } .mp-c .logo { width: 24px; height: 24px; } .mp-c b { flex: none; max-width: 100%; font-size: 13px; } .mp-c > small { display: none; } .mp-c.off span { flex: none; max-width: 100%; } .mp-c.off small { font-size: 12px; }
  .mp-f { padding: 12px 16px; } .mp-f .btn { width: 100%; } .mp-f .seg { flex: 1; } .mp-f .seg button { padding: 0 4px; } .mp-f p { flex-basis: 100%; }
  .lv-g { grid-template-columns: minmax(0,1fr); grid-auto-rows: minmax(320px,auto); } .lp-f .field { min-height: 44px; font-size: 16px; } .lp-ask .btn { min-height: 44px; } .lp-ask .opt { min-height: 44px; }
  .ut tbody th { width: 40%; } .ut .num:not(.by) { display: none; } .ut tbody :is(th, td) { height: 48px; } .uh .seg, .uc-h .seg { width: 100%; } .rv-bar { flex-wrap: wrap; } .rv-do { width: 100%; } .rv-do .btn { flex: 1; } .fr button { grid-template-columns: minmax(0,1fr); padding: 10px 12px; } .keys-g { columns: 1; } [data-shortcuts] { display: none; }
  .ask.folded > header time, .ask kbd { display: none; }
  .toasts { top: max(12px, env(safe-area-inset-top)); } .rv-l .n { width: 36px; } .rv-act, .rv-c { margin-left: 12px; } .rv-bar { top: -16px; background: var(--bg); } .bubble { max-width: 90%; } .ph .why { display: none; } .hello { padding-top: 4vh; } .conn { top: 64px; } .run { gap: 8px; padding-right: 0; } .run .delta { display: none; }
}
@media (max-width: 899px) { .pastes .ib { width: 44px; height: 44px; } }
@media (max-width: 599px) {
  .sendbox.split #send .i { display: none; } .sendbox.split #send { padding: 0 12px; }
  .acts.yn { display: grid; grid-template-columns: 1fr 1fr; } .acts.yn .grow { display: none; } .acts.yn .pri:has(+ .grow) { grid-column: 1 / -1; }
}
@media (max-width: 899px) and (min-width: 600px) { .main { width: 100%; } .ask, .composer { width: calc(100% - 32px); max-width: 720px; margin: 0 auto 8px; } .insp { left: 50%; right: auto; width: min(560px, 100%); margin-left: max(-280px, -50vw); border-width: 1px 1px 0; } .dlg, .mp, .pop { max-width: 560px; border-width: 1px 1px 0; } .pop { left: calc(50% - 280px) !important; } .tabbar { justify-content: center; grid-template-columns: repeat(5, minmax(0, 120px)); } .run .delta { display: inline; } }

/* ── hover (fine pointers), press, motion ── */
@media (hover: hover) and (pointer: fine) {
  .btn:not(:disabled):hover, .dos .do:hover, .pills label:not(:has(:disabled)):hover input:not(:checked) + span, .stepper button:hover { background: var(--lift-3); } .btn.pri:not(:disabled):hover, .send:not(:disabled):hover { background: #fff; } .btn.quiet:hover { background: var(--lift-2); color: var(--ink); } .btn.danger:hover { background: #f99b9b; }
  .ib:not(:disabled):hover, .chip:hover, .proj-b:hover, .ag:not(.on):hover, .nav button:not(.on):hover, .seg button:not(.on):hover, .do:hover, .set:hover, .sw:hover, .tools-h:hover, .tl-h[data-toggle]:hover, .lp-h:hover, .fr button:hover, .crew button:hover, .run:hover, .opt:hover, .mp-c:hover, .mp-i:hover, .dlv-b:hover { background: var(--lift-2); }
  .ib:not(:disabled):hover, .chip:hover, .nav button:hover, .seg button:hover, .crew button:hover, .lk:hover, .more:hover, .say-h:hover, .thought button:hover, .fold-h:hover .chev { color: var(--ink); } .field:not(:focus):hover { border-color: rgba(255,255,255,.24); } .rv-l:not(.sel):hover { background: var(--lift-2); }
}
.btn:not(:disabled):active, .do:active, .chip:active, .ib:active, .ag:active, .set:active { background: rgba(255,255,255,.18); } .btn.pri:active, .send:not(:disabled):active { background: #cfcfcf !important; }
@keyframes spin { to { rotate: 360deg; } }
@keyframes breathe { 50% { opacity: .45; } }
@keyframes bump { 40% { scale: 1.3; } }
.bump { animation: bump 300ms var(--ease-pop); }
.leaving { overflow: hidden; opacity: 0; transition: opacity var(--dur-exit), height var(--dur-base) var(--ease-out), margin var(--dur-base) var(--ease-out), padding var(--dur-base) var(--ease-out); }
@media (prefers-reduced-motion: no-preference) {
  .btn:active, .ib:active { scale: .97; } .btn, .ib { transition: background-color var(--dur-fast), color var(--dur-fast), scale var(--dur-press) var(--ease-out); }
  .enter { transition: opacity var(--dur-base) var(--ease-out), translate var(--dur-base) var(--ease-out); transition-delay: calc(var(--i, 0) * var(--stagger)); }
  .dlg, .mp { transition: opacity var(--dur-base) var(--ease-out), translate var(--dur-base) var(--ease-out); } .toast { transition: opacity var(--dur-base) var(--ease-out), translate var(--dur-base) var(--ease-out); }
  @starting-style { .enter { opacity: 0; translate: 0 8px; } .dlg, .mp { opacity: 0; translate: 0 12px; } .toast { opacity: 0; translate: 0 -10px; } }
}
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; transition-duration: 1ms !important; } .spin, .ab.work::after { border-color: var(--ink) var(--ink) var(--lift-3) var(--lift-3); } }
.no-motion *, .no-motion *::before, .no-motion *::after { transition: none !important; animation: none !important; }

/* ── dictation: the strip above what you write, and the first-time dialog ── */
.ib.mic.on-air { background: var(--ink); color: var(--on-ink); } .mic.on-air .i { fill: currentColor; }
.dict { display: flex; align-items: center; gap: 8px; min-height: 36px; margin-bottom: 8px; padding: 0 4px 0 12px; border-radius: var(--r-ctl); background: var(--lift-2); font-size: 13px; }
.dict > p { flex: 1; min-width: 0; padding: 6px 0; overflow-wrap: anywhere; } .dict > b { font-weight: 500; } .dict > .i, .dict > .spin, .dict > .btn { flex: none; } .dict > .ib { width: 28px; height: 28px; flex: none; }
.dict-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--ink); }
.dict-meter, .dl-bar { height: 4px; border-radius: 2px; background: var(--lift-3); overflow: hidden; } .dict-meter { flex: 1; min-width: 24px; }
.dict-meter i, .dl-bar i { display: block; height: 100%; background: var(--ink); transform: scaleX(0); transform-origin: left; }
.dl-bar { margin-top: 16px; } .dl-bar + p { margin-top: 8px; font-size: 13px; }
.dlg.dl p { margin-top: 8px; color: var(--muted); overflow-wrap: anywhere; } .dlg.dl .dl-fine { margin-top: 12px; font-size: 13px; color: var(--faint); } .dlg.dl .dl-err { color: var(--err); }
.dlg.dl label.dl-m.dl-m { display: flex; gap: 12px; margin: 0 0 4px; padding: 12px; border-radius: var(--r-in); background: var(--lift); box-shadow: inset 0 0 0 1px var(--hair); cursor: pointer; font-weight: 400; color: var(--ink); }
.dlg.dl label.dl-m:has(:checked) { background: var(--lift-2); box-shadow: inset 0 0 0 1px rgba(255,255,255,.5); }
.dl-m input { margin: 3px 0 0; accent-color: var(--ink); flex: none; } .dl-m > span { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; min-width: 0; } .dl-m b { font-weight: 500; } .dl-m .num { font-size: 13px; color: var(--muted); } .dl-m small { width: 100%; font-size: 13px; line-height: 18px; color: var(--faint); }
/* narrow phones have no room for both: typing "/" opens the same commands */
@media (max-width: 439px) { .cbar .ib.slash { display: none; } }
@media (max-width: 899px) { .dict > .ib { width: 44px; height: 44px; } .dict > .btn { min-height: 44px; } }
@media (prefers-reduced-motion: no-preference) { .dict-dot { animation: breathe 1.4s ease-in-out infinite; } .dict-meter i { transition: transform 80ms linear; } .dl-bar i { transition: transform 400ms linear; } }
`
