/**
 * Waiting is not news. A lead blocked on `wait_for_results` (or `read_inbox` with `wait_s`) calls it
 * again and again, each call held ~2 minutes and most of them returning "(no results yet)". Drawn
 * as they are, every call is a row. The views fold them: a call that returned nothing is dropped, a
 * call still running is ONE live row for the whole series (the clock counts from the series' first
 * call), a call that returned results stays as a row naming who reported. Failed calls and verbose
 * mode keep everything. Feeds themselves are untouched (exports and replays see the real stream).
 */
import type { FeedItem } from "@batonsh/kernel"
import { formatDuration } from "@batonsh/kernel"

type Tool = Extract<FeedItem, { kind: "tool" }>

/** `name` of the synthetic row standing for a series of waits that is still running. */
export const WAIT_SERIES = "baton.wait_series"

const BATON = /^(mcp__baton__|baton[._ -])/

/** Is this a blocking baton call: `wait_for_results`, or `read_inbox` with `wait_s`? */
export function isWaitCall(it: FeedItem): it is Tool {
  if (it.kind !== "tool" || it.name === WAIT_SERIES) return false
  if (!BATON.test(it.name) && !/^baton[ .]/.test(it.title)) return false
  const what = `${it.name} ${it.title}`
  if (/wait_for_results/.test(what)) return true
  if (!/read_inbox/.test(what)) return false
  const s = (it.input as { wait_s?: unknown } | undefined)?.wait_s
  return typeof s === "number" && s > 0
}

const isRunning = (it: Tool) => it.status === "pending" || it.status === "in_progress"

const FROM = /^from (\S+) \[(\w+)\]/gm
const FROM_USER = /^\[baton\] The user sent you/m

/** Who a finished wait heard from: agents (and their message kinds) and whether the user wrote. */
function heardFrom(it: Tool): { names: string[]; kinds: Set<string>; user: boolean } {
  const out = it.output ?? ""
  const names: string[] = []
  const kinds = new Set<string>()
  for (const m of out.matchAll(FROM)) {
    if (!names.includes(m[1] as string)) names.push(m[1] as string)
    kinds.add(m[2] as string)
  }
  return { names, kinds, user: FROM_USER.test(out) }
}

/** A finished wait that brought something (an agent's message, or the user), as opposed to a timeout. */
function hasNews(it: Tool): boolean {
  const h = heardFrom(it)
  return h.names.length > 0 || h.user
}

/** The agents a wait is for: its `agents` input, or none (= everyone it dispatched to). */
function waitedFor(it: Tool): string[] {
  const a = (it.input as { agents?: unknown } | undefined)?.agents
  return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : []
}

/**
 * The items with waits folded (see the file comment). `verbose` returns them as they are. Pure: same
 * items in, equal rows out (the live row's ids are stable, so a line cache keeps hitting).
 */
export function foldWaits(items: readonly FeedItem[], verbose = false, busy = true): FeedItem[] {
  if (verbose) return items as FeedItem[]
  // a running wait is only live while its agent works and nothing came after it: otherwise the call
  // never got its result (Esc, a dead adapter) and it is stale, dropped like an empty one
  const last = (() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const x = items[i] as FeedItem
      if (x.kind === "tool" || x.kind === "user" || (x.kind === "message" && x.role === "assistant")) return x
    }
    return undefined
  })()
  const out: FeedItem[] = []
  /** First call of the current run of empty waits (no result-bearing or failed wait since). */
  let series: Tool | undefined
  /** Where the live row is in `out`, so a later wait call replaces it instead of piling up. */
  let live: number | undefined
  for (const it of items) {
    if (!isWaitCall(it)) {
      out.push(it)
      continue
    }
    if (live !== undefined) {
      out.splice(live, 1)
      live = undefined
    }
    if (isRunning(it) && !(busy && it === last)) {
      series ??= it
    } else if (isRunning(it)) {
      series ??= it
      live = out.length
      out.push({
        ...it,
        id: `${series.id}~waiting`,
        name: WAIT_SERIES,
        title: "Waiting",
        input: { since: series.ts, agents: waitedFor(it) },
        output: undefined,
        summary: undefined,
        diffs: [],
      })
    } else if (it.status === "completed" && !hasNews(it)) {
      series ??= it
    } else {
      series = undefined
      out.push(it)
    }
  }
  return out
}

/** Is the feed showing a live wait row (so its clock needs a tick)? */
export const hasLiveWait = (items: readonly FeedItem[]): boolean => items.some((it) => it.kind === "tool" && it.name === WAIT_SERIES)

/** The live wait row goes last: it is what the agent is doing now, so it doesn't hop over a message that arrives during the wait. */
export function liveWaitLast(items: FeedItem[]): FeedItem[] {
  const i = items.findIndex((it) => it.kind === "tool" && it.name === WAIT_SERIES)
  if (i < 0 || i === items.length - 1) return items
  const [row] = items.splice(i, 1)
  items.push(row as FeedItem)
  return items
}

/** The wording of a folded wait row: `Waiting for claude-2 · 6m 12s`, `Results from claude-2`. Undefined: draw the call as any tool. */
export function waitRow(it: Tool, now: number): { label: string; detail: string; done: boolean } | undefined {
  if (it.name === WAIT_SERIES) {
    const input = it.input as { since: number; agents: string[] }
    const who = input.agents.length ? input.agents.join(", ") : "results"
    return { label: "Waiting for", detail: `${who} · ${formatDuration(now - input.since)}`, done: false }
  }
  if (!isWaitCall(it) || it.status !== "completed") return undefined
  const h = heardFrom(it)
  if (h.names.length) return { label: [...h.kinds].every((k) => k === "result") ? "Results from" : "Messages from", detail: h.names.join(", "), done: true }
  if (h.user) return { label: "Message from", detail: "the user", done: true }
  return undefined
}
