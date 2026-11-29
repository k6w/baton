/** Who is watching a shared run, for the status bar and the web view's header. */

export interface Watcher {
  name: string
  via?: string
  /** Watching through a read-only share link. */
  readOnly?: boolean
}

/**
 * The other people watching (not `me`), one entry per name; a name counts as read-only only when
 * every connection under it is.
 */
export function watchers(viewers: readonly Watcher[], me?: string): { name: string; readOnly: boolean }[] {
  const by = new Map<string, boolean>()
  for (const v of viewers) {
    if (!v.name || v.name === me) continue
    by.set(v.name, (by.get(v.name) ?? true) && !!v.readOnly)
  }
  return [...by].map(([name, readOnly]) => ({ name, readOnly }))
}

/** "2 watching: Sam (read-only), iPhone" — at most `max` names, then "+N"; "" when nobody is. */
export function presenceText(viewers: readonly Watcher[], me?: string, max = 3): string {
  const w = watchers(viewers, me)
  if (!w.length) return ""
  const names = w.slice(0, max).map((x) => (x.readOnly ? `${x.name} (read-only)` : x.name))
  return `${w.length} watching: ${names.join(", ")}${w.length > max ? ` +${w.length - max}` : ""}`
}
