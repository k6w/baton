/**
 * The web page in read-only mode (opened from a share link, `#v=…`): what it hides and what it
 * says instead. The server refuses every action for such a link anyway (remote.ts); this keeps the
 * page from offering buttons that could only fail.
 *
 * Like ./compose.ts, each function is embedded in the page with toString(), so each must be
 * self-contained: no imports, no module-level constants.
 */

export interface ViewAccess {
  readOnly: true
  name: string
  sharedBy: string
  expiresAt: number
}

/** Every control that acts on the run (or opens something that does), as CSS selectors. */
export function readOnlySelectors(): string[] {
  return [
    // typing tasks and commands, how they're delivered, the command menu
    "#composer",
    "[data-dlv]",
    "[data-cmd]",
    "[data-palette]",
    // the autonomy dial (sidebar and the phone's chip)
    "#auto",
    "[data-mode]",
    // approvals, plans and merges in the inbox ("open" and "dismiss" only change what you see)
    '[data-a]:not([data-a="open"]):not([data-a="dismiss"])',
    "[data-merge]",
    // questions: the options stay readable, sending and declining go
    "[data-qsend]",
    "[data-qdecline]",
    // agents: interrupt, stop, sleep; queued messages: cancel, edit
    "[data-int]",
    "[data-kill]",
    "[data-sleep]",
    "[data-cancel]",
    "[data-edit]",
    // devices and the wrong-project banner's Move / Ignore
    "[data-dev-revoke]",
    // the PLAN tab: viewers read it, adding a note is the user's
    "[data-plan-note]",
    "[data-dev-rename]",
    "[data-wp]",
  ]
}

/** The stylesheet that hides them under `html.ro`, and freezes the answer inputs. */
export function readOnlyCss(): string {
  const sel = readOnlySelectors()
  return (
    `${sel.map((s) => `html.ro ${s}`).join(",\n")} { display: none !important; }\n` +
    "html.ro .qopt input, html.ro .qtext { pointer-events: none; }\n" +
    ".ro-badge { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px; border-radius: 999px; " +
    "border: 1px solid var(--line, #333); color: var(--fg-muted, #aaa); font-size: 12px; white-space: nowrap; }\n" +
    ".ro-badge b { color: var(--fg, #eee); font-weight: 600; }\n"
  )
}

/** The share token in a page address's fragment (`#v=…`), or "". */
export function shareTokenFromHash(hash: string): string {
  const m = /[#&]v=([^&]+)/.exec(hash || "")
  if (!m) return ""
  try {
    return decodeURIComponent(m[1] as string)
  } catch (_e) {
    return m[1] as string
  }
}

/** "watching (read-only) · shared by Ada · 1h 20m left" as HTML, or "" when the view isn't read-only. */
export function readOnlyBadge(access: ViewAccess | undefined | null, now: number): string {
  if (!access?.readOnly) return ""
  const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string)
  const m = Math.max(0, Math.round((access.expiresAt - now) / 60_000))
  const left = m <= 0 ? "expiring" : m < 60 ? `${m}m left` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""} left`
  return (
    `<span class="ro-badge" role="status" title="This link can watch the run, not act on it">` +
    `<b>watching (read-only)</b> · shared by ${esc(access.sharedBy || "someone")} · ${left}</span>`
  )
}

/** Who else is watching, for the header: "2 watching: Sam (read-only), iPhone"; "Only you" when nobody. */
export function watchersText(watchers: { name: string; readOnly?: boolean }[] | undefined, me: string, max: number): string {
  const others = (watchers || []).filter((w) => w?.name && w.name !== me)
  if (!others.length) return "Only you"
  const names = others.slice(0, max).map((w) => (w.readOnly ? `${w.name} (read-only)` : w.name))
  return `${others.length} watching: ${names.join(", ")}${others.length > max ? ` +${others.length - max}` : ""}`
}
