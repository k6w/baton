/**
 * The user's messages the agents have not received yet, as the orchestrator pane shows them.
 * Derived from daemon state (`input.pending` … `input.delivered`, folded by the RunState), not
 * tracked by this client: they survive a reconnect and show the same in every TUI and web view.
 * Once delivered a message is an ordinary user line in the agent's feed, at the point it arrived.
 */
import type { FeedItem, PendingInput, RunState } from "@batonsh/kernel"
import type { ResolvedTheme as Theme } from "@batonsh/themes"
import { type Line, width as sw, wrap } from "./lines.ts"

/** Leading @mentions of a line ("@a @b text" → ["a", "b"]), or undefined for a plain message. */
export function mentionsOf(text: string): string[] | undefined {
  const out: string[] = []
  let rest = text
  for (let m = /^@([\w.:*-]+)[,\s]*/.exec(rest); m; m = /^@([\w.:*-]+)[,\s]*/.exec(rest)) {
    out.push(m[1]!)
    rest = rest.slice(m[0].length)
  }
  return out.length ? out : undefined
}

/**
 * The agents a composer line would reach that are working right now (where steer vs queue
 * matters): its leading @mentions, else the lead. Commands, `!` and `#` lines reach nobody.
 */
export function busyTargets(text: string, run: Pick<RunState, "agents" | "orchestratorId">): string[] {
  const t = text.trimStart()
  if (!t || t[0] === "/" || t[0] === "!" || t[0] === "#") return []
  const agents = [...run.agents.values()]
  const busy = (a: { status: string }) => a.status === "busy" || a.status === "awaiting_approval"
  const names = mentionsOf(t)
  if (!names) {
    const lead = run.orchestratorId ? run.agents.get(run.orchestratorId) : undefined
    return lead && busy(lead) ? [lead.name] : []
  }
  const hit = (n: string, a: { name: string }) => n === "all" || n === "*" || a.name === n || (n.endsWith("*") && a.name.startsWith(n.slice(0, -1)))
  return agents.filter((a) => busy(a) && names.some((n) => hit(n, a))).map((a) => a.name)
}

export interface SendView {
  input: PendingInput
  /** The agent's name when it isn't the lead (a direct @message). */
  to?: string
  marker: "queued" | "steering"
  /** Queued only: 1-based place in that agent's queue. */
  order?: number
  /** Queued only: the daemon still holds it, so it can be cancelled or edited. */
  cancellable: boolean
}

/** Every pending input of the run, oldest first, with its marker and queue position. */
export function pendingSends(run: Pick<RunState, "pending" | "agents" | "orchestratorId">): SendView[] {
  const seen = new Map<string, number>()
  return run.pending().map((input) => {
    const queued = input.mode === "queue"
    const n = queued ? (seen.get(input.agentId) ?? 0) + 1 : undefined
    if (n) seen.set(input.agentId, n)
    const to = input.agentId === run.orchestratorId ? undefined : (run.agents.get(input.agentId)?.name ?? input.agentId)
    return { input, ...(to ? { to } : {}), marker: queued ? "queued" : "steering", ...(n ? { order: n } : {}), cancellable: queued }
  })
}

/** The one ↑ / ctrl+x act on: the newest message still held (queued). */
export const lastQueued = (views: SendView[]): SendView | undefined => views.filter((v) => v.cancellable).at(-1)

/**
 * The user's messages other agents received (direct @messages), as user lines for the lead's
 * thread, marked with who they went to.
 */
export function directMessages(run: Pick<RunState, "feeds" | "agents" | "orchestratorId">): FeedItem[] {
  const out: FeedItem[] = []
  for (const [id, f] of run.feeds) {
    if (id === run.orchestratorId) continue
    const to = run.agents.get(id)?.name ?? id
    for (const it of f.items) if (it.kind === "user" && it.inputId) out.push({ ...it, id: `dm_${it.id}`, to })
  }
  return out
}

/** A pending message: dimmed text and its marker underneath (what happens to it, and the keys for it). */
export function sentLines(v: SendView, width: number, t: Theme, opts: { last?: boolean; me?: string } = {}): Line[] {
  const to = v.to ? `→ @${v.to} ` : ""
  const author = v.input.author && v.input.author !== opts.me ? `${v.input.author}: ` : ""
  const lines = wrap(v.input.text, Math.max(4, width - 2 - sw(to) - sw(author)))
  const out: Line[] = lines.slice(0, 8).map((l, i) => ({
    segs: [
      { text: i === 0 ? "> " : "  ", fg: t.textSubtle },
      ...(i === 0 && to ? [{ text: to, fg: t.accent }] : []),
      ...(i === 0 && author ? [{ text: author, fg: t.accent }] : []),
      { text: l, fg: t.textMuted },
    ],
  }))
  if (lines.length > 8) out.push({ segs: [{ text: `  … ${lines.length - 8} more lines`, fg: t.textSubtle }] })
  if (v.marker === "queued")
    out.push({
      segs: [
        { text: `  ◌ queued${v.order && v.order > 1 ? ` #${v.order}` : ""}`, fg: t.warning },
        { text: " · sent when the turn ends", fg: t.textSubtle },
        ...(opts.last ? [{ text: " · ↑ edit · ctrl+x cancel", fg: t.textSubtle }] : []),
      ],
    })
  else
    out.push({
      segs: [
        { text: "  ↳ steering", fg: t.info },
        { text: " · read at the agent's next step", fg: t.textSubtle },
      ],
    })
  return out
}
