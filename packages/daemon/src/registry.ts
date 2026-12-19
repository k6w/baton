/**
 * Adapter registry. Built-in adapters are loaded lazily and defensively: a broken or
 * missing adapter must never take the daemon down.
 */

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { mockAdapter } from "@batonsh/adapter-mock"
import { stateDir } from "@batonsh/kernel"
import { type AgentAdapter, type DetectResult, type EffortLevel, type ModelDetail, which } from "@batonsh/protocol"

type Loader = () => Promise<AgentAdapter[]>

const BUILTIN: Loader[] = [
  async () => [(await import("@batonsh/adapter-claude")).claudeAdapter],
  async () => [(await import("@batonsh/adapter-codex")).codexAdapter],
  async () => [(await import("@batonsh/adapter-opencode")).opencodeAdapter],
  async () => (await import("@batonsh/adapter-acp")).acpAdapters,
  async () => (await import("@batonsh/adapter-stream-json")).streamJsonAdapters,
  async () => (await import("@batonsh/adapter-exec")).execAdapters,
  async () => [(await import("@batonsh/adapter-native")).nativeAdapter],
  async () => [(await import("@batonsh/adapter-a2a")).a2aAdapter],
]

/** A detect() that doesn't answer in time: the binary is there, its version and sign-in unknown. */
export const DETECT_TIMED_OUT = "detect timed out"
/** A cached detect result is used as is this long; older, it is used while a refresh runs in the background. */
const DETECT_FRESH_MS = 6 * 60 * 60_000

interface CachedDetect {
  /** The binary it was found for: path, mtime and size. Another binary (updated, moved) → probed again. */
  key: string
  at: number
  result: DetectResult
}

export interface RegistryOptions {
  /** Where detect results persist between daemon starts (undefined = memory only). */
  cachePath?: string
  /** Longest a detect() may take before the binary counts as installed with version/auth unknown. */
  detectTimeoutMs?: number
  /** After a probe that timed out, when to try once more in the background (default 60 s). */
  retryMs?: number
  /** Overridable for tests: the adapter's binary on this machine. */
  resolveBinary?: (a: AgentAdapter) => string | undefined
}

/** The persisted detect cache, under the state dir. */
export function defaultDetectCache(): string {
  return join(stateDir(), "detect-cache.json")
}

export class AdapterRegistry {
  private adapters = new Map<string, AgentAdapter>()
  private detected = new Map<string, DetectResult>()
  /** Probes under way (one per adapter at a time). */
  private probing = new Map<string, Promise<DetectResult>>()
  /** Adapters whose last probe timed out, with a background retry scheduled (once). */
  private retrying = new Set<string>()
  private disk: Record<string, CachedDetect> | undefined
  private readonly opts: RegistryOptions
  /** id → why it can't be used right now, until when (quota exhausted …). */
  private unavailable = new Map<string, { why: string; until: number }>()
  readonly loadErrors: string[] = []

  constructor(opts: RegistryOptions = {}) {
    this.opts = opts
    this.register(mockAdapter)
  }

  register(a: AgentAdapter) {
    this.adapters.set(a.id, a)
  }

  async loadBuiltins(): Promise<void> {
    await Promise.all(
      BUILTIN.map(async (load) => {
        try {
          for (const a of await load()) if (a && !this.adapters.has(a.id)) this.register(a)
        } catch (e) {
          this.loadErrors.push(e instanceof Error ? e.message : String(e))
        }
      }),
    )
  }

  get(id: string): AgentAdapter | undefined {
    return this.adapters.get(id)
  }

  list(): AgentAdapter[] {
    return [...this.adapters.values()]
  }

  private modelCache = new Map<string, { models: string[]; details: ModelDetail[]; at: number }>()

  /** Models an adapter offers (asked from the agent when it can say, cached 10 minutes). */
  async models(id: string): Promise<string[]> {
    return (await this.modelInfo(id)).models
  }

  /**
   * Models plus what the agent says about them (names, effort levels), for the models the agent
   * reported itself. Cached 10 minutes.
   */
  async modelInfo(id: string): Promise<{ models: string[]; details: ModelDetail[] }> {
    const a = this.adapters.get(id)
    if (!a) throw new Error(`unknown adapter "${id}"`)
    const hit = this.modelCache.get(id)
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit
    const detected = await this.detect(id)
    let details: ModelDetail[] = []
    let listed: string[] = []
    if (detected?.installed) {
      if (a.modelDetails) details = await a.modelDetails(detected).catch(() => [])
      if (details.length) listed = details.map((d) => d.id)
      else if (a.listModels) listed = await a.listModels(detected).catch(() => [])
    }
    const models = [...new Set([...listed, ...a.capabilities(detected).models])]
    const out = { models, details }
    this.modelCache.set(id, { ...out, at: Date.now() })
    return out
  }

  /**
   * The effort levels `model` of this agent supports: its own list when the agent reports the model
   * (a reported model with no levels has no effort setting), else the agent's general list. undefined: none.
   */
  async effortsFor(id: string, model?: string): Promise<EffortLevel[] | undefined> {
    const general = this.adapters.get(id)?.capabilities().efforts
    if (!model) return general
    const detail = await this.modelInfo(id).then(
      (r) => r.details.find((d) => d.id === model),
      () => undefined,
    )
    return detail ? (detail.efforts ?? []) : general
  }

  /**
   * What is installed and signed in. Cached: in memory, and on disk keyed by the binary (path,
   * mtime, size), so a daemon start doesn't run every CLI again; a stale entry is served while a
   * refresh runs in the background. A probe that times out or throws never turns an installed
   * agent into a missing one: the last good result stays, or — the binary being on PATH — it is
   * installed with version and sign-in unknown.
   */
  async detect(id: string, refresh = false): Promise<DetectResult | undefined> {
    const a = this.adapters.get(id)
    if (!a) return undefined
    if (!refresh && this.detected.has(id)) return this.detected.get(id)
    const bin = this.binary(a)
    const cached = bin ? this.readDisk()[id] : undefined
    if (!refresh && cached && cached.key === bin?.key) {
      this.detected.set(id, cached.result)
      if (Date.now() - cached.at > DETECT_FRESH_MS) void this.probe(a, bin)
      return cached.result
    }
    return this.probe(a, bin)
  }

  /** The adapter's binary here and its cache key, without spawning anything. */
  private binary(a: AgentAdapter): { path: string; key: string } | undefined {
    const path = this.opts.resolveBinary ? this.opts.resolveBinary(a) : a.binaries.map((b) => which(b)).find(Boolean)
    if (!path) return undefined
    try {
      const st = statSync(path)
      return { path, key: `${path}|${st.mtimeMs}|${st.size}` }
    } catch {
      return undefined
    }
  }

  private probe(a: AgentAdapter, bin: { path: string; key: string } | undefined): Promise<DetectResult> {
    const running = this.probing.get(a.id)
    if (running) return running
    const p = this.runProbe(a, bin).finally(() => this.probing.delete(a.id))
    this.probing.set(a.id, p)
    return p
  }

  private async runProbe(a: AgentAdapter, bin: { path: string; key: string } | undefined): Promise<DetectResult> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let d: DetectResult | undefined
    let failure: string | undefined
    try {
      d = await Promise.race([
        a.detect(),
        new Promise<undefined>((r) => {
          timer = setTimeout(() => r(undefined), this.opts.detectTimeoutMs ?? 20_000)
        }),
      ])
      if (!d) failure = DETECT_TIMED_OUT
    } catch (e) {
      failure = `${DETECT_TIMED_OUT}: ${e instanceof Error ? e.message : String(e)}`
    } finally {
      clearTimeout(timer)
    }
    if (d) {
      this.retrying.delete(a.id)
      this.detected.set(a.id, d)
      if (bin && d.installed) this.writeDisk(a.id, { key: bin.key, at: Date.now(), result: d })
      return d
    }
    // try once more later, in the background (a busy machine usually calms down)
    if (!this.retrying.has(a.id)) {
      this.retrying.add(a.id)
      const t = setTimeout(() => void this.probe(a, this.binary(a)), this.opts.retryMs ?? 60_000)
      t.unref?.()
    }
    // inconclusive: keep what was known (same binary), else what PATH says
    const last = this.detected.get(a.id) ?? (bin && this.readDisk()[a.id]?.key === bin.key ? this.readDisk()[a.id]?.result : undefined)
    const out: DetectResult = last?.installed
      ? last
      : bin
        ? { installed: true, path: bin.path, auth: "unknown", protocols: [], notes: [failure ?? DETECT_TIMED_OUT] }
        : { installed: false, auth: "unknown", protocols: [], notes: [failure ?? DETECT_TIMED_OUT] }
    this.detected.set(a.id, out)
    return out
  }

  private readDisk(): Record<string, CachedDetect> {
    if (this.disk) return this.disk
    this.disk = {}
    const path = this.opts.cachePath
    if (path)
      try {
        const j = JSON.parse(readFileSync(path, "utf8")) as { v?: number; entries?: Record<string, CachedDetect> }
        if (j.v === 1 && j.entries) this.disk = j.entries
      } catch {}
    return this.disk
  }

  private writeDisk(id: string, entry: CachedDetect | undefined) {
    const path = this.opts.cachePath
    if (!path) {
      if (entry) this.readDisk()[id] = entry
      else delete this.readDisk()[id]
      return
    }
    // several daemons share the file: re-read it and change only this entry
    this.disk = undefined
    const all = this.readDisk()
    if (entry) all[id] = entry
    else if (!(id in all)) return
    else delete all[id]
    try {
      mkdirSync(dirname(path), { recursive: true })
      const tmp = `${path}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify({ v: 1, entries: all }))
      renameSync(tmp, path)
    } catch {}
  }

  /** The adapter definitely can't run: not installed, or its CLI says it isn't signed in. Re-checks before saying so. */
  cooling(id: string): boolean {
    return (this.unavailable.get(id)?.until ?? 0) > Date.now()
  }

  markUnavailable(id: string, why: string, forMs: number) {
    this.unavailable.set(id, { why, until: Date.now() + forMs })
  }

  async unusable(id: string): Promise<string | undefined> {
    const u = this.unavailable.get(id)
    if (u && u.until > Date.now()) return `${id} is ${u.why}`
    if (u) this.unavailable.delete(id)
    let d = await this.detect(id)
    if (d && (d.auth === "missing" || !d.installed)) d = await this.detect(id, true)
    if (!d) return undefined
    if (!d.installed && !d.notes?.some((n) => n.startsWith(DETECT_TIMED_OUT))) return `${id} is not installed${d.authHint ? ` — ${d.authHint}` : ""}`
    if (d.auth === "missing") return `${id} is not signed in${d.authHint ? ` — ${d.authHint}` : ""}`
    return undefined
  }

  /** Forget what detect() found (after a login, or when a run reports an auth failure). */
  forget(id: string) {
    this.detected.delete(id)
    this.writeDisk(id, undefined)
  }

  /**
   * Every adapter's detect(), a few at a time: each one starts CLIs (`--version`, auth checks),
   * and thirty of them at once could use up a busy machine's memory.
   */
  async detectAll(refresh = false): Promise<(DetectResult & { id: string; displayName: string })[]> {
    const list = this.list()
    const out: (DetectResult & { id: string; displayName: string })[] = new Array(list.length)
    let next = 0
    const worker = async () => {
      for (let i = next++; i < list.length; i = next++) {
        const a = list[i]!
        out[i] = { id: a.id, displayName: a.displayName, ...((await this.detect(a.id, refresh)) as DetectResult) }
      }
    }
    await Promise.all(Array.from({ length: Math.min(DETECT_CONCURRENCY, list.length) }, worker))
    return out
  }
}

/** Adapters detected at the same time (see detectAll). */
const DETECT_CONCURRENCY = 6
