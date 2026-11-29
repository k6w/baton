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
  // ── chrome ──
  chev: '<path d="M8 5.5l4.5 4.5L8 14.5"/>',
  back: '<path d="M12 5.5 7.5 10l4.5 4.5"/>',
  down: '<path d="M5.5 8l4.5 4.5L14.5 8"/>',
  copy: '<rect x="7.25" y="7.25" width="9.5" height="9.5" rx="2"/><path d="M12.75 7.25V5.25a1.5 1.5 0 0 0-1.5-1.5H5.25a1.5 1.5 0 0 0-1.5 1.5v4.5"/><circle cx="3.75" cy="12.25" r="1.25"/>',
  menu: '<path d="M3.5 5.5h13M3.5 10h9M3.5 14.5h13"/><circle cx="15.25" cy="10" r="1.25"/>',
  cmd: '<path d="M11.9 5.4 8.1 14.6"/><circle cx="12.6" cy="3.75" r="1.4"/><circle cx="7.4" cy="16.25" r="1.4"/>',
  plus: '<path d="M10 4.5v11M4.5 10h11"/>',
  branch:
    '<circle cx="6" cy="4.75" r="1.75"/><circle cx="6" cy="15.25" r="1.75"/><circle cx="14" cy="6.75" r="1.75"/><path d="M6 6.5v7"/><path d="M14 8.5c0 3.25-8 2.25-8 5"/>',
}

/** Baton's mark: the lead's baton, light on the brand orange (sidebar, gate, favicon). */
export const MARK_SVG =
  '<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="13.1" width="5" height="3.2" rx="1.6" transform="rotate(-45 5.7 14.7)" fill="currentColor"/><path d="M7.5 12.9 13.1 7.3"/><path d="M12.1 3a13.5 13.5 0 0 1 5.4 5.4"/></svg>'

export const ICON_SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${Object.entries(ICON_PATHS)
  .map(([id, d]) => `<symbol id="i-${id}" viewBox="0 0 20 20">${d}</symbol>`)
  .join("")}</svg>`
