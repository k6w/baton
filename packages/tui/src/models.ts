/**
 * Models each agent offers, asked once from the daemon (`agents.models`) and kept for the session.
 * Reactive: a picker or completion list that reads `modelsFor` redraws when the list arrives.
 */
import type { EffortLevel, ModelDetail } from "@batonsh/protocol"
import type { BatonClient } from "@batonsh/sdk"
import { createStore } from "solid-js/store"

const [cache, setCache] = createStore<Record<string, string[]>>({})
const [details, setDetails] = createStore<Record<string, ModelDetail[]>>({})
const [adapterEfforts, setAdapterEfforts] = createStore<Record<string, EffortLevel[]>>({})
const asked = new Set<string>()

/** "claude-opus · high": a model with the effort it runs at, when one was set (the default shows nothing). */
export function modelWithEffort(model: string | undefined, effort: string | undefined): string | undefined {
  if (!effort) return model
  return model ? `${model} · ${effort}` : `effort ${effort}`
}

/** The models for an adapter (or profile): [] until the daemon answers, or when the agent can't say. */
export function modelsFor(client: BatonClient | undefined, adapter: string | undefined): string[] {
  if (!adapter) return []
  if (!asked.has(adapter) && client) {
    asked.add(adapter)
    client
      .call("agents.models", { adapter })
      .then((r) => {
        setDetails(adapter, r.details ?? [])
        setAdapterEfforts(adapter, r.efforts ?? [])
        setCache(adapter, r.models)
      })
      .catch(() => setCache(adapter, []))
  }
  return cache[adapter] ?? []
}

/** What the agent reports about one of its models (name, effort levels); undefined when it doesn't say. */
export function modelDetailFor(client: BatonClient | undefined, adapter: string | undefined, model: string | undefined): ModelDetail | undefined {
  if (!adapter || !model) return undefined
  modelsFor(client, adapter)
  return details[adapter]?.find((d) => d.id === model)
}

/** Effort levels a model supports ([] when unknown or none). */
export function effortsFor(client: BatonClient | undefined, adapter: string | undefined, model: string | undefined): EffortLevel[] {
  return modelDetailFor(client, adapter, model)?.efforts ?? []
}

/**
 * Effort levels an agent (or profile) can run at: its model's own list when the agent reports one,
 * else the agent's general list. [] when the agent has no effort setting (or hasn't answered yet).
 */
export function effortLevelsFor(client: BatonClient | undefined, adapter: string | undefined, model?: string): EffortLevel[] {
  if (!adapter) return []
  modelsFor(client, adapter)
  const own = model ? effortsFor(client, adapter, model) : []
  return own.length ? own : (adapterEfforts[adapter] ?? [])
}

/** Context window sizes by model family (tokens). Used when an agent doesn't report its own limit. */
const CONTEXT_WINDOWS: [RegExp, number][] = [
  [/\[1m\]|-1m\b/i, 1_000_000],
  [/claude|opus|sonnet|haiku|fable/i, 200_000],
  [/gemini/i, 1_000_000],
  [/gpt-5|codex|o3|o4/i, 400_000],
  [/gpt-4\.1/i, 1_000_000],
  [/gpt-4o|gpt-4/i, 128_000],
  [/qwen|kimi|deepseek|glm/i, 128_000],
]

/** The context window of a model, or undefined when unknown. */
export function contextLimit(model: string | undefined): number | undefined {
  if (!model) return undefined
  return CONTEXT_WINDOWS.find(([re]) => re.test(model))?.[1]
}

/** What `contextPct` reads: the agent's usage (with the optional context fields) and model. */
export interface ContextSource {
  model?: string
  usage: { input: number; cachedInput: number; contextTokens?: number; contextLimit?: number; contextPct?: number }
}

/**
 * How full an agent's context window is (0–100), or undefined when the agent doesn't say. Only
 * reported numbers count (`contextPct`, or `contextTokens` / `contextLimit`, the limit falling back to
 * the model's window): summing input tokens would count the whole session, not the window.
 */
export function contextPct(a: ContextSource | undefined): number | undefined {
  if (!a) return undefined
  const u = a.usage
  if (typeof u.contextPct === "number") return clampPct(u.contextPct)
  if (u.contextTokens === undefined) return undefined
  const limit = u.contextLimit ?? contextLimit(a.model)
  if (!limit) return undefined
  return clampPct((u.contextTokens / limit) * 100)
}

function clampPct(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)))
}
