/**
 * A session whose interface is only the web view, with no process behind it (`baton web --app`, the desktop
 * shortcut): its open pages are what keeps a session-bound daemon alive, the way a TUI's connection does. A page can
 * go missing without anyone closing it, so its absence never cuts work short: the wait starts once nothing is going on.
 */
import type { Runtime } from "./runtime.ts"

/** The last page was closed: long enough for a reload or a click through to another project and back. */
const CLOSED_MS = 15_000
/** The last page went without saying so (the browser put the tab to sleep or crashed), or none came yet (a pairing link works this long). */
const LOST_MS = 10 * 60_000

interface Pages {
  /** Marked by `remote.start { session: true }`. */
  session: boolean
  open: number
  /** Pages that said goodbye, by their x-baton-client. */
  left: Set<string>
  /** The last page closed on purpose. */
  closed: boolean
  changed?: () => void
}

const all = new WeakMap<Runtime, Pages>()
function pagesOf(rt: Runtime): Pages {
  let p = all.get(rt)
  if (!p) {
    p = { session: false, open: 0, left: new Set(), closed: false }
    all.set(rt, p)
  }
  return p
}

export const isWebSession = (rt: Runtime): boolean => pagesOf(rt).session

export function markWebSession(rt: Runtime): void {
  const p = pagesOf(rt)
  if (p.session) return
  p.session = true
  p.changed?.()
}

/** A page opened its stream. Returns what to call (once or more) when that ends. */
export function pageOpened(rt: Runtime, tab?: string): () => void {
  const p = pagesOf(rt)
  if (tab) p.left.delete(tab)
  p.open++
  p.changed?.()
  let gone = false
  return () => {
    if (gone) return
    gone = true
    p.open--
    p.closed = !!tab && p.left.delete(tab)
    p.changed?.()
  }
}

/** A page says it is being closed (its stream may already have ended, or end in a moment). */
export function pageLeaves(rt: Runtime, tab: string): void {
  const p = pagesOf(rt)
  if (p.open === 0) p.closed = true
  else {
    if (p.left.size > 100) p.left.clear()
    p.left.add(tab)
  }
  p.changed?.()
}

/** What the team is doing or waiting for (one reason), or undefined when nothing would be lost by stopping. */
export function goingOn(rt: Runtime): string | undefined {
  const s = rt.state
  if (s.approvals.size || s.questions.size) return "a question or approval waits for the user"
  if (s.spec?.status === "proposed" || s.plan?.status === "proposed") return "a plan waits for the user"
  for (const a of rt.agents.values()) {
    if (a.closing) continue
    const { name, agentId } = a.info
    if (a.busy || a.finishing || a.prompting || a.waking || a.blocked > 0 || a.openTools.size > 0) return `${name} is working`
    if (s.agents.get(agentId)?.status === "starting") return `${name} is starting`
    if (a.bg.size > 0) return `${name} has a background job running`
    if (a.inputs.length) return `a message for ${name} is queued`
    // (a budget stop holds these back until it is raised: nothing moves meanwhile)
    if (!rt.runStopped && !a.budgetStopped && a.inbox.some((m) => !m.quiet || m.kind === "result")) return `${name} has unread messages`
    const merge = s.workspaces.get(agentId)?.merge?.status
    if (merge === "queued" || merge === "verifying") return `${name}'s work is being merged`
  }
  return undefined
}

/** The daemon's side: how many pages hold the session, how long to wait once none does, and when that changes. */
export function watchPages(rt: Runtime, changed: () => void): { open(): number; graceMs(): number | undefined } {
  const p = pagesOf(rt)
  p.changed = changed
  return {
    open: () => (p.session ? p.open : 0),
    graceMs: () => (p.session ? (p.closed ? CLOSED_MS : LOST_MS) : undefined),
  }
}
