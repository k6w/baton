/**
 * Which agents are installed here, asked once from the daemon (`agents.detect`) and kept for the
 * session. Reactive like `modelsFor`: a picker that reads `detectedAgents` redraws when it arrives.
 */
import type { BatonClient } from "@batonsh/sdk"
import { createStore } from "solid-js/store"

export interface Detected {
  id: string
  installed: boolean
  auth: "ok" | "missing" | "unknown"
}
export interface AgentOption {
  id: string
  /** "signed out", "not installed", "auto" — shown next to the name. */
  note?: string
}

type Cache = { list: Detected[]; asked: boolean }
// per client: each daemon answers for its own machine and config (tests run several in one process)
const caches = new WeakMap<BatonClient, ReturnType<typeof createStore<Cache>>>()

export function detectedAgents(client: BatonClient | undefined): Detected[] {
  if (!client) return []
  let entry = caches.get(client)
  if (!entry) {
    entry = createStore<Cache>({ list: [], asked: false })
    caches.set(client, entry)
  }
  const [cache, setCache] = entry
  if (!cache.asked) {
    setCache("asked", true)
    client
      .call("agents.detect", undefined)
      .then((r) =>
        setCache(
          "list",
          r.adapters.map((a) => ({ id: a.id, installed: a.installed, auth: a.auth })),
        ),
      )
      .catch(() => setCache("asked", false))
  }
  return cache.list
}

/**
 * How a picker draws an agent's state. Not installed is neutral, not an error: the theme's muted text
 * (works on every theme, terminal-palette ones included) and a hollow glyph. Signed out is the
 * warning tone at most; red stays for real failures.
 */
export function agentNoteTone(note: string | undefined): "muted" | "warning" | undefined {
  return note === "not installed" ? "muted" : note === "signed out" ? "warning" : note ? "muted" : undefined
}

/** What an adapter picker cycles through: installed agents (signed-out marked), plus the current value, plus "auto" if allowed. */
export function agentOptions(found: readonly Detected[], current: string, opts: { auto?: boolean } = {}): AgentOption[] {
  const out: AgentOption[] = opts.auto ? [{ id: "", note: "auto" }] : []
  for (const a of found) {
    if (a.id === "mock" && current !== "mock") continue
    if (a.installed) out.push(a.auth === "missing" ? { id: a.id, note: "signed out" } : { id: a.id })
    else if (a.id === current) out.push({ id: a.id, note: "not installed" })
  }
  if (current && !out.some((o) => o.id === current)) out.push({ id: current, note: "not installed" })
  return out
}
