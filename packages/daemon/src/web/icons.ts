/**
 * The web view's icons: one inline sprite, drawn with `<svg class="i"><use href="#i-name"/></svg>`.
 *
 * One grid for all of them: a 20×20 box, a 1.5 stroke (set in the stylesheet), round caps and
 * joins, the live area kept inside 2.5–17.5 so every glyph has the same optical weight. Each one
 * is drawn for what it means in Baton rather than borrowed from a generic set:
 * - lead: a conductor's baton (grip, shaft, the trace of its sweep), the run's one conductor;
 * - agents: three workers wired to one hub, because Baton's agents work as a coordinated team;
 * - inbox: a tray with something arriving, things that wait for you;
 * - activity: a timeline rail, the plan and the messages between agents in order;
 * - changes: a page with a plus over a minus, a diff waiting in a worktree;
 * - run: two sliders, the run's controls (autonomy, view, devices) in one sheet;
 * - steer / wait: a path bending into the current turn / an hourglass for "after this turn";
 * - merge: a branch bending into the main line, which carries on down.
 *
 * One family trait ties the utility glyphs to those: where a line ends, it ends in a small open
 * node (the baton's grip, the agents' hub). A lens's handle, a bin's hook, the dot of an i, a
 * terminal's cursor, the knob on the autonomy dial; thinking is three nodes rising.
 */
export const ICON_PATHS: Record<string, string> = {
  // ── places ──
  inbox:
    '<path d="M10 3v6.5"/><path d="M7.25 6.75 10 9.5l2.75-2.75"/><path d="M3 11.5h3.5l1.25 2h4.5l1.25-2H17"/><path d="M3 11.5V15a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3.5"/>',
  lead: '<rect x="2.9" y="13.4" width="5" height="3.2" rx="1.6" transform="rotate(-45 5.4 15)"/><path d="M7.2 13.2 13 7.4"/><path d="M11.95 2.65a14 14 0 0 1 5.8 5.8"/>',
  agents:
    '<circle cx="10" cy="4.5" r="2"/><circle cx="4.5" cy="14.75" r="2"/><circle cx="15.5" cy="14.75" r="2"/><circle cx="10" cy="11" r="1.25"/><path d="M10 6.5v3.25"/><path d="M8.95 11.67 6.2 13.4"/><path d="M11.05 11.67 13.8 13.4"/>',
  activity:
    '<circle cx="5.5" cy="5" r="1.25"/><circle cx="5.5" cy="10" r="1.25"/><circle cx="5.5" cy="15" r="1.25"/><path d="M5.5 6.25v2.5M5.5 11.25v2.5"/><path d="M9 5h7.5M9 10h5M9 15h6.5"/>',
  changes:
    '<path d="M11.5 2.75H6a2 2 0 0 0-2 2v10.5a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7.25z"/><path d="M11.5 2.75v4.5H16"/><path d="M10 8.5V12M8.25 10.25h3.5M8.25 14.25h3.5"/>',
  run: '<path d="M3.5 6.5H10M14.5 6.5h2"/><circle cx="12.25" cy="6.5" r="2.25"/><path d="M3.5 13.5h2M10 13.5h6.5"/><circle cx="7.75" cy="13.5" r="2.25"/>',
  live: '<rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="11" y="3" width="6" height="6" rx="1.5"/><rect x="3" y="11" width="6" height="6" rx="1.5"/><rect x="11" y="11" width="6" height="6" rx="1.5"/>',
  usage: '<path d="M3 17h14"/><path d="M5.5 13.5v-3M10 13.5v-9M14.5 13.5V8"/>',
  // ── talking to agents ──
  send: '<path d="M10 16.25V4.25"/><path d="M5.25 9 10 4.25 14.75 9"/>',
  steer: '<path d="M4 16.25v-3a6 6 0 0 1 6-6h6.25"/><path d="M13 3.75 16.25 7.25 13 10.75"/>',
  wait: '<path d="M5.5 3h9M5.5 17h9"/><path d="M6.75 3v1.75c0 2 3.25 3.25 3.25 5.25s-3.25 3.25-3.25 5.25V17M13.25 3v1.75c0 2-3.25 3.25-3.25 5.25s3.25 3.25 3.25 5.25V17"/>',
  ask: '<path d="M4.75 3.75h10.5A1.75 1.75 0 0 1 17 5.5v6.75A1.75 1.75 0 0 1 15.25 14H9l-4 3v-3h-.25A1.75 1.75 0 0 1 3 12.25V5.5a1.75 1.75 0 0 1 1.75-1.75z"/><path d="M8.5 7.4a1.6 1.6 0 1 1 2.2 1.5c-.45.2-.7.55-.7 1v.25"/><path d="M10 12v.05"/>',
  msg: '<path d="M4.75 3.75h10.5A1.75 1.75 0 0 1 17 5.5v6.75A1.75 1.75 0 0 1 15.25 14H9l-4 3v-3h-.25A1.75 1.75 0 0 1 3 12.25V5.5a1.75 1.75 0 0 1 1.75-1.75z"/>',
  // ── decisions ──
  ok: '<path d="M4.5 10.5 8 14l7.5-8"/>',
  x: '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>',
  merge: '<path d="M6 3v13.25"/><path d="M14.5 3v2c0 4.25-8.5 4-8.5 8.5"/><path d="M3.5 13.75 6 16.25l2.5-2.5"/>',
  stop: '<rect x="5.25" y="5.25" width="9.5" height="9.5" rx="2"/>',
  bolt: '<path d="M5.4 15.1A6.75 6.75 0 1 1 14.6 15.1"/><path d="M10 10.5l2.75-2.75"/><circle cx="13.9" cy="6.6" r="1.5"/><circle cx="10" cy="10.5" r=".9"/>',
  // ── what agents do (tool calls) ──
  term: '<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2.5"/><path d="M6 8l2.5 2L6 12"/><path d="M10.5 12.5h1.75"/><circle cx="14.25" cy="12.5" r=".9"/>',
  read: '<path d="M11.5 2.75H6a2 2 0 0 0-2 2v10.5a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7.25z"/><path d="M11.5 2.75v4.5H16"/><path d="M7.5 11h5M7.5 14h3.5"/>',
  edit: '<path d="M3.5 16.5h3.25L16 7.25a2.3 2.3 0 0 0-3.25-3.25L3.5 13.25z"/><path d="M11.5 5.25l3.25 3.25"/>',
  write: '<path d="M11.5 2.75H6a2 2 0 0 0-2 2v10.5a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7.25z"/><path d="M11.5 2.75v4.5H16"/><path d="M10 9.75v5M7.5 12.25h5"/>',
  delete:
    '<circle cx="10" cy="3.4" r="1.25"/><path d="M3.75 6h12.5"/><path d="M5.5 6l.7 9.6a1.6 1.6 0 0 0 1.6 1.4h4.4a1.6 1.6 0 0 0 1.6-1.4l.7-9.6"/><path d="M10 9.25v4.5"/>',
  search: '<circle cx="8.5" cy="8.5" r="5"/><path d="M12.1 12.1l2.6 2.6"/><circle cx="15.9" cy="15.9" r="1.6"/>',
  web: '<circle cx="10" cy="10" r="7"/><path d="M3 10h14"/><path d="M10 3c1.4 2 2.1 4.35 2.1 7s-.7 5-2.1 7c-1.4-2-2.1-4.35-2.1-7S8.6 5 10 3z"/><circle cx="16.25" cy="4.75" r="1.4"/>',
  fetch: '<circle cx="10" cy="3.75" r="1.4"/><path d="M10 5.15V13"/><path d="M6.5 9.75 10 13.25l3.5-3.5"/><path d="M4 16.5h12"/>',
  think: '<circle cx="5.5" cy="14.5" r="1.5"/><circle cx="9.75" cy="9.75" r="2.1"/><circle cx="14.5" cy="5" r="2.75"/>',
  check: '<path d="M16.6 7.5A7 7 0 1 1 12.5 3.45"/><circle cx="15.1" cy="4.6" r="1.4"/><path d="M7 10.25l2.1 2.1L13.25 8"/>',
  tool: '<path d="M6.75 5 3 10l3.75 5"/><path d="M13.25 5 17 10l-3.75 5"/><circle cx="10" cy="10" r="1.6"/>',
  // ── signs ──
  alert:
    '<path d="M8.6 3.9a1.6 1.6 0 0 1 2.8 0l6 10.6a1.6 1.6 0 0 1-1.4 2.4H4a1.6 1.6 0 0 1-1.4-2.4z"/><path d="M10 7.75v3.75"/><circle cx="10" cy="14" r=".9"/>',
  info: '<circle cx="10" cy="4.5" r="1.6"/><path d="M7.75 8.75H10v7.5"/><path d="M7.25 16.25h5.5"/>',
  eye: '<path d="M2.75 10.25C4.75 6.6 7.1 4.75 10 4.75s5.25 1.85 7.25 5.5"/><path d="M4.75 13C6.3 14.6 8 15.25 10 15.25s3.7-.65 5.25-2.25"/><circle cx="10" cy="10.5" r="2.1"/>',
  plan: '<path d="M8.75 5.5h7.75M8.75 10h7.75M8.75 14.5h7.75"/><path d="M3.5 5.5l1 1 2-2M3.5 10l1 1 2-2"/><circle cx="5" cy="14.5" r="1"/>',
  device: '<rect x="5.75" y="2.75" width="8.5" height="14.5" rx="2"/><path d="M9 14.25h2"/>',
  model: '<rect x="5.5" y="5.5" width="9" height="9" rx="2"/><path d="M8 3v2.5M12 3v2.5M8 14.5V17M12 14.5V17M3 8h2.5M3 12h2.5M14.5 8H17M14.5 12H17"/>',
  mic: '<rect x="7.25" y="2.75" width="5.5" height="9.5" rx="2.75"/><path d="M4.75 9.5a5.25 5.25 0 0 0 10.5 0"/><path d="M10 14.75V17M7.5 17h5"/>',
  clip: '<path d="M15.75 9.25 10 15a3.4 3.4 0 0 1-4.8-4.8l6-6a2.3 2.3 0 0 1 3.25 3.25l-5.9 5.9a1.15 1.15 0 0 1-1.65-1.65l5.1-5.1"/>',
  // ── chrome ──
  chev: '<path d="M8 5.5l4.5 4.5L8 14.5"/>',
  undo: '<path d="M7.5 4.5 4 8l3.5 3.5"/><path d="M4 8h8a4 4 0 0 1 0 8H8.5"/>',
  back: '<path d="M12 5.5 7.5 10l4.5 4.5"/>',
  down: '<path d="M5.5 8l4.5 4.5L14.5 8"/>',
  copy: '<rect x="7.25" y="7.25" width="9.5" height="9.5" rx="2"/><path d="M12.75 7.25V5.25a1.5 1.5 0 0 0-1.5-1.5H5.25a1.5 1.5 0 0 0-1.5 1.5v4.5"/><circle cx="3.75" cy="12.25" r="1.25"/>',
  menu: '<path d="M3.5 5.5h13M3.5 10h9M3.5 14.5h13"/><circle cx="15.25" cy="10" r="1.25"/>',
  cmd: '<path d="M11.9 5.4 8.1 14.6"/><circle cx="12.6" cy="3.75" r="1.4"/><circle cx="7.4" cy="16.25" r="1.4"/>',
  plus: '<path d="M10 4.5v11M4.5 10h11"/>',
  pin: '<path d="M7 3h6M8 3v5l-2.5 3h9L12 8V3"/><path d="M10 11v4.5"/><circle cx="10" cy="16.4" r=".9"/>',
  branch:
    '<circle cx="6" cy="4.75" r="1.75"/><circle cx="6" cy="15.25" r="1.75"/><circle cx="14" cy="6.75" r="1.75"/><path d="M6 6.5v7"/><path d="M14 8.5c0 3.25-8 2.25-8 5"/>',
}

/** Baton's mark: the carrot of docs/assets/logo.svg, without its tile. */
export const MARK_SVG =
  '<svg viewBox="6.3 3.87 22.47 22.47" aria-hidden="true"><path d="M20.51 4.17C20.02 4.23 19.19 4.65 18.39 5.24C17.27 6.06 16.97 6.77 17.3 7.87C17.34 8.01 17.44 8.29 17.64 8.83C17.72 9.05 17.82 9.3 17.85 9.39C17.88 9.48 17.99 9.79 18.1 10.07C18.5 11.17 18.51 11.28 18.24 11.1C18.09 11 18.05 11 18.05 11.07C18.05 11.12 18.09 11.24 18.12 11.31C18.15 11.37 18.46 11.67 18.56 11.74C18.68 11.82 18.81 11.91 18.94 12.03C19.01 12.09 19.12 12.18 19.19 12.24C19.38 12.39 19.54 12.53 19.68 12.68C20.21 13.23 20.2 13.22 20.36 13.25C20.58 13.29 20.59 13.26 20.43 13.04C20.26 12.82 20.47 12.83 21.41 13.1C21.9 13.24 22.2 13.35 22.91 13.67C23.06 13.73 23.46 13.94 23.65 14.05C24.22 14.37 24.42 14.43 24.69 14.36C25.33 14.2 25.51 13.19 25.11 11.98C24.78 10.95 24.05 10.56 22.87 10.77C22.5 10.84 22.3 10.89 21.83 11.05C21.48 11.16 21.45 11.17 21.42 11.12C21.38 11.07 21.42 11.02 21.61 10.9C22.07 10.59 22.61 10.36 23.22 10.22C23.61 10.12 23.57 10.13 24.09 10.05C24.15 10.05 24.25 10.04 24.32 10.03C24.39 10.02 24.47 10.01 24.51 10.01C24.54 10 24.66 10 24.76 9.99C24.86 9.98 24.99 9.98 25.04 9.97C25.1 9.96 25.27 9.96 25.42 9.95C25.56 9.94 25.69 9.94 25.69 9.93C25.7 9.93 25.83 9.92 25.99 9.92C26.15 9.91 26.29 9.9 26.3 9.9C26.31 9.89 26.39 9.88 26.47 9.88C27.63 9.76 28.07 9.12 27.49 8.38C27 7.74 26.23 7.05 25.73 6.81C25.16 6.53 24.72 6.55 23.87 6.89C22.64 7.38 21.61 8.26 20.59 9.69C20.36 10.01 20.33 10.04 20.28 9.99C20.23 9.95 20.28 9.76 20.48 9.22C20.51 9.13 20.58 8.94 20.63 8.8C20.68 8.66 20.75 8.47 20.78 8.39C20.84 8.22 21 7.82 21.11 7.56C21.78 5.97 21.96 5.43 21.92 5.1C21.85 4.47 21.24 4.07 20.51 4.17" fill="#4fb61e"/><path d="M15.48 10.2C13.89 10.36 12.81 11.23 11.33 13.55C11.13 13.86 10.86 14.3 10.76 14.48C10.73 14.54 10.64 14.72 10.54 14.88C9.9 16.04 9.35 17.22 8.78 18.59C8.73 18.71 8.67 18.86 8.65 18.93C8.55 19.15 8.38 19.62 8.18 20.15C7.82 21.15 7.47 22.31 7.27 23.21C6.99 24.49 7.05 25.25 7.47 25.69C7.89 26.14 8.48 26.09 9.79 25.5C10.39 25.22 11.08 24.85 11.84 24.39C11.98 24.3 12.16 24.19 12.24 24.14C12.5 23.99 12.9 23.72 13.3 23.45C13.52 23.31 13.77 23.14 13.86 23.08C14.39 22.73 15.56 21.9 16.34 21.33C17.05 20.81 17.22 20.68 17.44 20.51C17.55 20.42 17.73 20.29 17.83 20.22C19.05 19.28 19.99 18.45 20.43 17.9C21.68 16.34 21.62 14.53 20.29 12.96C20.26 12.91 20.21 12.85 20.19 12.82C20.12 12.69 19.88 12.44 19.61 12.2C19.55 12.15 19.45 12.07 19.4 12.02C19.35 11.97 19.25 11.89 19.18 11.83C19.11 11.78 19 11.69 18.94 11.63C18.73 11.46 18.62 11.38 18.54 11.35C18.51 11.34 18.45 11.31 18.42 11.29C17.44 10.6 16.89 10.35 16.09 10.22C15.94 10.2 15.6 10.18 15.48 10.2" fill="#ff7400"/><path d="M14.06 12.9C13.1 13.01 13.13 13.98 14.1 14.18C14.56 14.27 14.68 14.31 15.02 14.42C16.03 14.76 16.87 15.26 17.78 16.07C18.34 16.57 18.97 16.02 18.53 15.41C18.17 14.9 17.43 14.24 16.77 13.82C15.83 13.24 14.65 12.84 14.06 12.9M11.34 16.28C10.59 16.39 10.39 17.15 11.02 17.45C11.13 17.5 11.22 17.52 11.43 17.55C11.5 17.56 11.57 17.57 11.58 17.57C11.59 17.57 11.66 17.58 11.73 17.59C12.75 17.74 13.74 18.18 14.81 18.94C15.18 19.2 15.49 19.18 15.64 18.87C15.79 18.56 15.62 18.27 14.97 17.71C13.99 16.87 12.19 16.16 11.34 16.28M9.92 19.88C9.63 19.93 9.47 20.05 9.4 20.26C9.28 20.61 9.53 20.89 10.01 20.94C10.79 21 11.75 21.33 12.45 21.77C12.94 22.08 13.36 21.93 13.3 21.46C13.25 21.1 12.43 20.49 11.6 20.19C11.5 20.16 11.4 20.12 11.38 20.11C10.94 19.95 10.19 19.82 9.92 19.88" fill="#fff"/></svg>'

export const ICON_SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${Object.entries(ICON_PATHS)
  .map(([id, d]) => `<symbol id="i-${id}" viewBox="0 0 20 20">${d}</symbol>`)
  .join("")}</svg>`
