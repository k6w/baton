/**
 * The models Claude Code offers, read live from the CLI (the SDK's supportedModels()) with the
 * effort levels each supports. Read once per session and kept for the process; before any session
 * has run, a short probe (the CLI started without a prompt: no tokens) asks, and if that fails too
 * the built-in aliases stand in.
 */
import { type ModelInfo, type Options, type Query, query } from "@anthropic-ai/claude-agent-sdk"
import { EFFORT_LEVELS, type EffortLevel, type ModelDetail } from "@batonsh/protocol"
import { buildEnv } from "./options.ts"
import { treeSpawner } from "./spawn.ts"

export const FALLBACK_MODELS = ["sonnet", "opus", "haiku"]
/** A live list older than this is asked for again. */
const FRESH_MS = 60 * 60_000
const ASK_TIMEOUT_MS = 15_000

let cache: { details: ModelDetail[]; at: number } | undefined
let probing: Promise<ModelDetail[] | undefined> | undefined

/** ModelInfo rows → details (ids deduplicated, unknown effort names dropped). */
export function toDetails(infos: ModelInfo[]): ModelDetail[] {
  const seen = new Set<string>()
  const out: ModelDetail[] = []
  for (const m of infos) {
    if (!m?.value || seen.has(m.value)) continue
    seen.add(m.value)
    const efforts = m.supportsEffort === false ? [] : (m.supportedEffortLevels ?? []).filter((e): e is EffortLevel => EFFORT_LEVELS.includes(e as EffortLevel))
    out.push({
      id: m.value,
      ...(m.displayName ? { displayName: m.displayName } : {}),
      ...(m.description ? { description: m.description } : {}),
      ...(efforts.length ? { efforts } : {}),
    })
  }
  return out
}

/** The live list, if one was read recently. */
export function cachedModels(): ModelDetail[] | undefined {
  return cache && Date.now() - cache.at < FRESH_MS ? cache.details : undefined
}

/** Tests: forget what was read. */
export function resetModelCache(): void {
  cache = undefined
  probing = undefined
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(undefined)
      },
    )
  })

/** Ask a running session's CLI for its models (once per session); remembers a non-empty answer. */
export async function readModels(q: Pick<Query, "supportedModels">, timeoutMs = ASK_TIMEOUT_MS): Promise<ModelDetail[] | undefined> {
  const infos = await withTimeout(q.supportedModels(), timeoutMs)
  const details = infos ? toDetails(infos) : []
  if (!details.length) return undefined
  cache = { details, at: Date.now() }
  return details
}

type QueryFn = (args: { prompt: AsyncIterable<never>; options: Options }) => Pick<Query, "supportedModels" | "close">

/** Start the CLI without a prompt just to ask for its models. Concurrent callers share one probe. */
export function probeModels(binary: string, opts: { query?: QueryFn; timeoutMs?: number } = {}): Promise<ModelDetail[] | undefined> {
  const hit = cachedModels()
  if (hit) return Promise.resolve(hit)
  probing ??= (async () => {
    const abort = new AbortController()
    // never yields: the CLI starts and answers control requests, but no turn ever runs
    const prompt: AsyncIterable<never> = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<never>>(() => {}) }) }
    let q: Pick<Query, "supportedModels" | "close"> | undefined
    try {
      q = (opts.query ?? (query as unknown as QueryFn))({
        prompt,
        options: {
          pathToClaudeCodeExecutable: binary,
          env: buildEnv({}),
          abortController: abort,
          settingSources: ["user"],
          spawnClaudeCodeProcess: treeSpawner(),
        },
      })
      return await readModels(q, opts.timeoutMs ?? ASK_TIMEOUT_MS)
    } catch {
      return undefined
    } finally {
      try {
        q?.close()
      } catch {}
      abort.abort()
      probing = undefined
    }
  })()
  return probing
}
