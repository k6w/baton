/**
 * What the web app's Usage page and its search in past chats read. Both walk the event logs of many runs, so they
 * give the daemon its turn between runs, stop at a limit, and keep what can't change any more.
 */
import { redactSecrets } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { conversationParts, listRunSummaries } from "./history.ts"
import type { Runtime } from "./runtime.ts"
import { maskShown } from "./streamer.ts"

/** Let agents, streams and the terminal go on between two runs. */
const breathe = () => new Promise<void>((r) => setImmediate(r))

// ───────────────────────────── usage ─────────────────────────────

export interface Spent {
  cost: number
  tokens: number
  /** Time spent in turns. */
  ms: number
}
export interface AgentUsage extends Spent {
  id: string
  name: string
  adapter: string
  /** The models it ran on, the latest last. */
  models: string[]
  lead?: true
}
export interface ModelUsage extends Spent {
  model: string
  adapter: string
}
interface RunUsage {
  agents: AgentUsage[]
  models: ModelUsage[]
  /** By local day ("2026-12-24"). */
  days: Record<string, Spent>
}

const USAGE_TYPES = [
  "agent.spawned",
  "agent.updated",
  "agent.status",
  "agent.exited",
  "usage.updated",
  "turn.started",
  "turn.completed",
  "turn.interrupted",
  "btw.answered",
]

export function dayOf(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}
const add = (to: Spent, x: Partial<Spent>) => {
  to.cost += x.cost ?? 0
  to.tokens += x.tokens ?? 0
  to.ms += x.ms ?? 0
}

/**
 * Cost, tokens and time in turns, by agent, by model and by day. Counts the way the run's own totals do
 * (RunState): an agent that is resumed starts at zero, and what it used before stays counted. `now`: turns still
 * open run until then. A turn that nothing ended (a crash) lasted until the agent's last event of any kind, which
 * `lastOf` looks up (before event `seq`, or the last there is); without it, until the last event in `events`.
 */
export function usageOf(events: BatonEvent[], now?: number, lastOf?: (agentId: string, seq?: number) => number | undefined): RunUsage {
  const agents = new Map<string, AgentUsage & { model: string; last: { cost: number; tokens: number }; turn?: number }>()
  const models = new Map<string, ModelUsage>()
  const days: Record<string, Spent> = {}
  const count = (id: string | undefined, ts: number, x: Partial<Spent>) => {
    const a = id ? agents.get(id) : undefined
    if (!a) return
    add(a, x)
    const key = `${a.adapter}|${a.model}`
    const m = models.get(key) ?? { model: a.model, adapter: a.adapter, cost: 0, tokens: 0, ms: 0 }
    models.set(key, m)
    add(m, x)
    const day = dayOf(ts)
    const d = days[day] ?? { cost: 0, tokens: 0, ms: 0 }
    days[day] = d
    add(d, x)
  }
  const use = (a: { model: string; models: string[] }, model: string | undefined) => {
    if (!model || model === a.model) return
    a.model = model
    a.models = [...a.models.filter((m) => m !== model), model]
  }
  let before = 0
  /** `end` unset: nothing said when it ended; `seq` is the event that shows it was over. */
  const endTurn = (id: string | undefined, end?: number, seq?: number) => {
    const a = id ? agents.get(id) : undefined
    if (!id || !a?.turn) return
    const from = a.turn
    a.turn = undefined
    count(id, from, { ms: Math.max(0, (end ?? lastOf?.(id, seq) ?? before) - from) })
  }
  for (const e of events) {
    const id = e.agentId
    switch (e.type) {
      case "agent.spawned": {
        const d = e.data
        // a turn left open by a crash
        endTurn(d.agentId, undefined, e.seq)
        const a = agents.get(d.agentId) ?? {
          id: d.agentId,
          name: d.name,
          adapter: d.adapter,
          models: [],
          ...(d.isOrchestrator ? { lead: true as const } : {}),
          cost: 0,
          tokens: 0,
          ms: 0,
          model: "",
          last: { cost: 0, tokens: 0 },
        }
        a.name = d.name
        a.last = { cost: 0, tokens: 0 }
        use(a, d.model)
        agents.set(d.agentId, a)
        break
      }
      case "agent.updated": {
        const a = id ? agents.get(id) : undefined
        if (!a) break
        if (e.data.name) a.name = e.data.name
        use(a, e.data.model)
        break
      }
      case "agent.status":
        if (e.data.status !== "busy" && e.data.status !== "awaiting_approval") endTurn(id, e.ts)
        break
      case "turn.started": {
        endTurn(id, e.ts)
        const a = id ? agents.get(id) : undefined
        if (a) a.turn = e.ts
        break
      }
      case "turn.completed":
      case "turn.interrupted":
        endTurn(id, e.ts)
        break
      case "agent.exited":
        // Baton can note an exit long after it happened (the next start, after a crash)
        endTurn(id, undefined, e.seq)
        break
      case "usage.updated": {
        const a = id ? agents.get(id) : undefined
        if (!a) break
        const delta = e.data.mode === "delta"
        const tokens = e.data.input + e.data.output + (delta ? a.last.tokens : 0)
        const cost = delta ? a.last.cost + (e.data.costUsd ?? 0) : (e.data.costUsd ?? a.last.cost)
        count(id, e.ts, { cost: cost - a.last.cost, tokens: tokens - a.last.tokens })
        a.last = { cost, tokens }
        break
      }
      case "btw.answered":
        count(e.data.agentId, e.ts, { cost: e.data.costUsd ?? 0 })
        break
    }
    before = e.ts
  }
  for (const id of agents.keys()) endTurn(id, now)
  return {
    agents: [...agents.values()].map(({ model: _m, last: _l, turn: _t, ...a }) => a),
    models: [...models.values()].filter((m) => m.cost || m.tokens || m.ms),
    days,
  }
}

export interface UsageReport {
  /** This chat: its agents (the lead first, then by cost) and models. */
  agents: AgentUsage[]
  models: ModelUsage[]
  /** Every day of the range, the oldest first, over all of this project's chats. */
  days: (Spent & { day: string; chats: number })[]
}

export const USAGE_MAX_DAYS = 90
/** How many chats a report reads at most, the latest first. */
const USAGE_MAX_RUNS = 500
const bySpent = (a: Spent, b: Spent) => b.cost - a.cost || b.tokens - a.tokens || b.ms - a.ms

export async function webUsage(rt: Runtime, days: number, now = Date.now()): Promise<UsageReport> {
  const n = Math.min(USAGE_MAX_DAYS, Math.max(1, Math.floor(days) || 30))
  const range: UsageReport["days"] = []
  for (let i = n - 1; i >= 0; i--) {
    // noon, stepped by date: a day the clocks change on is still one day
    const d = new Date(now)
    d.setHours(12, 0, 0, 0)
    d.setDate(d.getDate() - i)
    range.push({ day: dayOf(d.getTime()), cost: 0, tokens: 0, ms: 0, chats: 0 })
  }
  const byDay = new Map(range.map((d) => [d.day, d]))
  const from = new Date(now)
  from.setHours(0, 0, 0, 0)
  from.setDate(from.getDate() - (n - 1))
  const parts = new Set(conversationParts(rt.store, rt.runId))
  const read = (runId: string, at?: number) =>
    usageOf(
      rt.store.query({ runId, types: USAGE_TYPES }),
      at,
      (agentId, seq) => rt.store.query({ runId, agentId, last: 1, ...(seq ? { toSeq: seq - 1 } : {}) })[0]?.ts,
    )
  const current = read(rt.runId, now)
  const chats: RunUsage[] = [current]
  const mine: RunUsage[] = [current]
  for (const r of rt.store.listRuns(USAGE_MAX_RUNS)) {
    if (r.runId === rt.runId || !r.lastSeq) continue
    const part = parts.has(r.runId)
    const last = rt.store.query({ runId: r.runId, last: 1 })[0]
    if (!part && (!last || last.ts < from.getTime())) continue
    const key = `usage2:${r.runId}`
    let u: RunUsage | undefined
    try {
      const kept = JSON.parse(rt.store.getKV(key) ?? "null") as { lastSeq: number; usage: RunUsage } | null
      if (kept?.lastSeq === r.lastSeq) u = kept.usage
    } catch {}
    if (!u) {
      await breathe()
      u = read(r.runId)
      rt.store.setKV(key, JSON.stringify({ lastSeq: r.lastSeq, usage: u }))
    }
    if (part) mine.push(u)
    chats.push(u)
  }
  for (const c of chats)
    for (const [day, x] of Object.entries(c.days)) {
      const d = byDay.get(day)
      if (!d) continue
      add(d, x)
      // the parts of this chat are one
      if (!mine.includes(c)) d.chats++
    }
  for (const day of new Set(mine.flatMap((c) => Object.keys(c.days)))) {
    const d = byDay.get(day)
    if (d) d.chats++
  }
  const agents = new Map<string, AgentUsage>()
  const models = new Map<string, ModelUsage>()
  // the earliest part first: the latest name and model win
  for (const c of mine.reverse()) {
    for (const a of c.agents) {
      const was = agents.get(a.id)
      agents.set(a.id, was ? { ...a, ...sum(was, a), models: [...was.models.filter((m) => !a.models.includes(m)), ...a.models] } : { ...a })
    }
    for (const m of c.models) {
      const key = `${m.adapter}|${m.model}`
      const was = models.get(key)
      models.set(key, was ? { ...m, ...sum(was, m) } : { ...m })
    }
  }
  return {
    agents: [...agents.values()].sort((a, b) => Number(!!b.lead) - Number(!!a.lead) || bySpent(a, b)),
    models: [...models.values()].sort(bySpent),
    days: range,
  }
}
const sum = (a: Spent, b: Spent): Spent => ({ cost: a.cost + b.cost, tokens: a.tokens + b.tokens, ms: a.ms + b.ms })

// ───────────────────────────── search ─────────────────────────────

export interface SearchMatch {
  agentId?: string
  agent: string
  lead?: true
  /** Something said to the agent, not by it. */
  to?: true
  ts: number
  /** The words around the first hit, on one line. */
  text: string
}
export interface SearchHit {
  runId: string
  title: string
  startedAt: number
  current?: true
  /** The latest matches first, at most SEARCH_MATCHES. */
  matches: SearchMatch[]
  /** More messages matched than are listed. */
  more?: true
}

export const SEARCH_CHATS = 20
export const SEARCH_MATCHES = 3
/** After this long it answers with what it has. */
const SEARCH_MS = 2500
const AROUND = 90

const TEXT_TYPES = ["message.completed", "turn.started", "input.pending", "input.updated"]

/** What was said, by an agent or to it; undefined for thoughts, relays between agents and everything else. */
function textOf(e: BatonEvent): { text: string; to?: true } | undefined {
  if (e.type === "message.completed") return e.data.role === "assistant" ? { text: e.data.text } : undefined
  if (e.type === "turn.started") return e.data.prompt && !e.data.prompt.startsWith("[baton]") ? { text: e.data.prompt, to: true } : undefined
  if (e.type === "input.pending") return e.data.text.startsWith("[baton]") ? undefined : { text: e.data.text, to: true }
  if (e.type === "input.updated") return e.data.text && !e.data.text.startsWith("[baton]") ? { text: e.data.text, to: true } : undefined
  return undefined
}

/** Queued messages as they ended up: the event that has each one's last words; none for one that was withdrawn. */
function inputsOf(rt: Runtime, runId: string): Map<string, number | undefined> {
  const out = new Map<string, number | undefined>()
  for (const e of rt.store.query({ runId, types: ["input.updated", "input.cancelled"] })) {
    if (e.type === "input.cancelled") out.set(e.data.inputId, undefined)
    else if (e.type === "input.updated" && e.data.text !== undefined) out.set(e.data.inputId, e.seq)
  }
  return out
}

/** One line of `text` around `at`, cut at spaces where there are some near. */
export function snippet(text: string, at: number): string {
  let a = Math.max(0, at - AROUND)
  let b = Math.min(text.length, at + AROUND * 2)
  if (a > 0) {
    const s = text.indexOf(" ", a)
    if (s >= 0 && s < Math.min(at, a + 24)) a = s + 1
  }
  if (b < text.length) {
    const s = text.lastIndexOf(" ", b)
    if (s > at && s > b - 24) b = s
  }
  return `${a > 0 ? "…" : ""}${text.slice(a, b).replace(/\s+/g, " ").trim()}${b < text.length ? "…" : ""}`
}

/**
 * Search what was said in this project's chats: every word of `q` in one message, any case, the latest chats first.
 * Secrets are masked in a whole message before anything is matched or cut: a search can't confirm a secret either.
 */
export async function searchChats(rt: Runtime, q: string, streamer: boolean): Promise<{ results: SearchHit[]; partial?: true }> {
  const words = q.toLowerCase().slice(0, 200).split(/\s+/).filter(Boolean).slice(0, 8)
  if (words.join("").length < 2) return { results: [] }
  const results: SearchHit[] = []
  const runs = listRunSummaries(rt, 500)
  // from here: listing many chats for the first time must not use up the time to look into them
  const until = Date.now() + SEARCH_MS
  for (const run of runs) {
    if (results.length >= SEARCH_CHATS || Date.now() > until) return { results, partial: true }
    await breathe()
    const matches: SearchMatch[] = []
    const seen = new Set<string>()
    let more = false
    for (const runId of [run.runId, ...(run.earlier ?? [])]) {
      const events = rt.store.query({ runId, types: TEXT_TYPES, contains: words })
      const inputs = events.some((e) => e.type === "input.pending" || e.type === "input.updated") ? inputsOf(rt, runId) : undefined
      for (const e of events.reverse()) {
        // changed or withdrawn before the agent read it: only its last words count
        if ((e.type === "input.pending" || e.type === "input.updated") && inputs?.has(e.data.inputId) && inputs.get(e.data.inputId) !== e.seq) continue
        const said = textOf(e)
        // a queued message is logged when it is written and again when its turn starts
        if (!said || seen.has(said.text)) continue
        let text = redactSecrets(said.text).text
        if (streamer) text = maskShown(text)
        const low = text.toLowerCase()
        if (!words.every((w) => low.includes(w))) continue
        seen.add(said.text)
        if (matches.length >= SEARCH_MATCHES) {
          more = true
          break
        }
        const info = e.agentId ? agentOf(rt, runId, e.agentId) : undefined
        matches.push({
          agentId: e.agentId,
          agent: info?.name ?? "agent",
          ...(info?.lead ? { lead: true } : {}),
          ...(said.to ? { to: true } : {}),
          ts: e.ts,
          text: snippet(text, Math.min(...words.map((w) => low.indexOf(w)))),
        })
      }
    }
    if (matches.length)
      results.push({
        runId: run.runId,
        title: redactSecrets(run.name ?? run.title).text,
        startedAt: run.startedAt,
        ...(run.current ? { current: true } : {}),
        matches,
        ...(more ? { more: true } : {}),
      })
  }
  return { results }
}

function agentOf(rt: Runtime, runId: string, agentId: string): { name: string; lead: boolean } | undefined {
  let out: { name: string; lead: boolean } | undefined
  for (const e of rt.store.query({ runId, agentId, types: ["agent.spawned", "agent.updated"] })) {
    if (e.type === "agent.spawned") out = { name: e.data.name, lead: !!e.data.isOrchestrator }
    else if (e.type === "agent.updated" && out && e.data.name) out.name = e.data.name
  }
  return out
}
