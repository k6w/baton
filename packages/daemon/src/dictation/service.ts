/**
 * Dictation: speech in, text out. The clients record (the terminal app from the microphone, the page in the
 * browser) and send one WAV; the text goes back to whoever asked, for their message box. Nothing here sends a
 * message, and neither audio nor text goes into the event log.
 *
 * Three ways to transcribe, by `[dictation]` in the config: the local engine (default), your own command, or
 * an OpenAI-compatible endpoint. The local engine is downloaded only by `setup()`, which clients call once the
 * user has seen what comes from where and said yes.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { cpus } from "node:os"
import { join } from "node:path"
import { type BatonConfig, resolveSecret, stateDir } from "@batonsh/kernel"
import { type DictationStatus, runCapture, SPEECH_RATE, SPEECH_SILENCE, shellCommand } from "@batonsh/protocol"
import type { Runtime } from "../runtime.ts"
import { AudioError, loudness, maxWavBytes, readWav, splitSpeech } from "./audio.ts"
import { ENGINE_INFO, ENGINES, type EngineBuild, MODELS, type ModelId, type SpeechModel } from "./catalog.ts"
import { type SpeechEngine, startEngine } from "./engine.ts"
import { type Fetch, install, installedEngine, installedModel, missingBytes, sweep, uninstall } from "./install.ts"
import { LiveSpeech, type LiveText } from "./live.ts"

export type DictationConfig = BatonConfig["dictation"]

/** Not possible right now: not set up, busy, switched off. */
export class DictationUnavailable extends Error {
  constructor(
    message: string,
    readonly reason: "setup" | "busy" | "off",
  ) {
    super(message)
  }
}

export interface DictationDeps {
  config: () => DictationConfig
  /** Default: `dictation/` in Baton's state folder, shared by every project. */
  dir?: string
  platform?: string
  engines?: Record<string, EngineBuild>
  models?: Record<ModelId, SpeechModel>
  start?: typeof startEngine
  fetch?: Fetch
  retryMs?: number
}

/** Clips waiting or being transcribed at once, over all clients. */
const MAX_WAITING = 4
/** One live request's sound (a minute): more than a slow start or a short loss of connection leaves waiting. */
export const MAX_LIVE_BYTES = 60 * SPEECH_RATE * 2
/** A live recording nobody went on with for this long is dropped. */
const FORGET_MS = 60_000
const SILENT = "only silence was recorded: check that the microphone is on and that this app may use it"

export class Dictation {
  private readonly dir: string
  private readonly build: EngineBuild | undefined
  private readonly models: Record<ModelId, SpeechModel>
  private engine: { key: string; run: SpeechEngine } | undefined
  private idle: ReturnType<typeof setTimeout> | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private waiting = 0
  private installing: { abort: AbortController; done: number; total: number; finished: Promise<void> } | undefined
  private lastError: string | undefined
  /** Recordings being written down while they are spoken, by the id their client chose. */
  private speaking = new Map<string, { speech?: LiveSpeech; ended?: LiveText; timer: ReturnType<typeof setTimeout> | undefined }>()
  /** The model a download is (or was last) for; it becomes the picked one once it is there. */
  private wanted: ModelId | undefined

  constructor(private readonly deps: DictationDeps) {
    this.dir = deps.dir ?? join(stateDir(), "dictation")
    // the engine needs glibc: the Alpine build has none
    const platform = deps.platform ?? `${process.platform}-${process.arch}${process.env.BATON_TARGET?.endsWith("-musl") ? "-musl" : ""}`
    this.build = (deps.engines ?? ENGINES)[platform]
    this.models = deps.models ?? MODELS
    sweep(this.dir)
  }

  private get mode(): DictationStatus["engine"] {
    const c = this.deps.config()
    return c.command ? "command" : c.endpoint ? "endpoint" : "local"
  }

  /** The config's model, else the one picked at setup, else the default. */
  private get model(): SpeechModel {
    const id = this.deps.config().model ?? this.picked() ?? "parakeet"
    return this.models[id]
  }
  private picked(): ModelId | undefined {
    try {
      const id = readFileSync(join(this.dir, "model"), "utf8").trim()
      return id in this.models ? (id as ModelId) : undefined
    } catch {
      return undefined
    }
  }
  /** There when the user said no to dictation (the installer's question, `baton dictation skip`), for every project. */
  private get declinedFile(): string {
    return join(this.dir, "declined")
  }
  /** There once somebody was told that dictation exists, whatever they answered. */
  private get seenFile(): string {
    return join(this.dir, "seen")
  }
  seen(): void {
    if (existsSync(this.seenFile)) return
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    writeFileSync(this.seenFile, "")
  }
  private installed(m = this.model): { libs: [string, string]; files: string[] } | undefined {
    const libs = this.build && installedEngine(this.dir, this.build)
    const files = installedModel(this.dir, m)
    return libs && files ? { libs, files } : undefined
  }

  status(): DictationStatus {
    const c = this.deps.config()
    const engine = this.mode
    const base = { engine, maxSeconds: c.max_seconds, ...(engine === "local" ? { live: true as const } : {}), ...(c.device ? { device: c.device } : {}) }
    if (!c.enabled) return { ...base, state: "off", where: "" }
    if (engine === "command") return { ...base, state: "ready", where: "your own command" }
    if (engine === "endpoint") return { ...base, state: "ready", where: new URL(c.endpoint as string).host }
    const where = "this machine"
    const build = this.build
    if (!build)
      return {
        ...base,
        state: "unsupported",
        where,
        error: `no local speech engine for ${process.platform}-${process.arch}: set dictation.command or dictation.endpoint`,
      }
    const ready = !!this.installed()
    const m = ready || !this.wanted || c.model ? this.model : this.models[this.wanted]
    const more = {
      where,
      model: { id: m.id, title: m.title, blurb: m.blurb },
      // the model in use keeps working while another one is downloaded
      ...(this.installing ? { progress: { done: this.installing.done, total: this.installing.total } } : {}),
      ...(this.lastError ? { error: this.lastError } : {}),
    }
    if (this.installing) return { ...base, ...more, state: ready ? "ready" : "installing" }
    // the config names the model: there is nothing to choose
    if (ready && c.model) return { ...base, ...more, state: "ready" }
    return {
      ...base,
      ...more,
      state: ready ? "ready" : "setup",
      ...(ready ? {} : existsSync(this.declinedFile) ? { declined: true as const } : existsSync(this.seenFile) ? {} : { news: true as const }),
      offer: {
        dir: this.dir,
        engine: { name: `${ENGINE_INFO.name} ${ENGINE_INFO.version}`, license: ENGINE_INFO.license, source: ENGINE_INFO.home },
        models: (c.model ? [m] : Object.values(this.models)).map((x) => ({
          id: x.id,
          title: x.title,
          blurb: x.blurb,
          license: x.license,
          source: x.source,
          bytes: missingBytes(this.dir, build, x),
          hosts: [
            ...new Set([...(installedEngine(this.dir, build) ? [] : [build]), ...(installedModel(this.dir, x) ? [] : x.files)].map((f) => new URL(f.url).host)),
          ],
        })),
      },
    }
  }

  /** The user doesn't want it: no client offers the download by itself until `setup()`. What is installed stays. */
  decline(): DictationStatus {
    if (this.status().state !== "ready") {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      writeFileSync(this.declinedFile, "")
      this.seen()
    }
    return this.status()
  }

  private pick(id: ModelId): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(this.dir, "model"), id)
    this.wanted = undefined
  }

  /** Download and unpack, in the background; a model that is already there is just switched to. `consent` must be the user's own yes to what `status().offer` lists. */
  setup(p: { consent: boolean; model?: string }): DictationStatus {
    if (p.consent !== true) throw new DictationUnavailable("dictation downloads nothing without your consent", "setup")
    const s = this.status()
    if (s.state === "off") throw new DictationUnavailable("dictation is switched off (dictation.enabled)", "off")
    if (s.engine !== "local" || !this.build || this.installing) return s
    if (p.model !== undefined) {
      if (!Object.hasOwn(this.models, p.model)) throw new Error(`unknown model "${p.model}": ${Object.keys(this.models).join(", ")}`)
      const fixed = this.deps.config().model
      if (fixed && fixed !== p.model) throw new Error(`your config sets dictation.model = "${fixed}": change it there`)
    }
    const chosen = p.model as ModelId | undefined
    const model = chosen ? this.models[chosen] : this.model
    this.lastError = undefined
    rmSync(this.declinedFile, { force: true })
    this.seen()
    if (this.installed(model)) {
      if (chosen) this.pick(chosen)
      return this.status()
    }
    this.wanted = chosen
    const abort = new AbortController()
    const job = { abort, done: 0, total: missingBytes(this.dir, this.build, model), finished: Promise.resolve() }
    this.installing = job
    job.finished = install({
      dir: this.dir,
      engine: this.build,
      model,
      signal: abort.signal,
      onProgress: (done, total) => Object.assign(job, { done, total }),
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
      ...(this.deps.retryMs === undefined ? {} : { retryMs: this.deps.retryMs }),
    })
      .then(() => {
        if (chosen) this.pick(chosen)
      })
      .catch((e: unknown) => {
        this.lastError = abort.signal.aborted ? "download cancelled" : e instanceof Error ? e.message : String(e)
      })
      .finally(() => {
        this.installing = undefined
      })
    return this.status()
  }

  cancelSetup(): boolean {
    this.installing?.abort.abort()
    return !!this.installing
  }

  /** The running download, for callers that wait for it. */
  settled(): Promise<void> {
    return this.installing?.finished ?? Promise.resolve()
  }

  /** Delete the engine and the models. */
  async remove(): Promise<{ freed: number }> {
    this.cancelSetup()
    await this.settled()
    const run = this.engine?.run
    this.stopEngine()
    // Windows can't delete a library a process still has open
    await run?.gone
    return { freed: uninstall(this.dir) }
  }

  /** Someone started to speak: load the model meanwhile. */
  warm(): void {
    // a clip being transcribed has the engine; after a change of model, warming would stop it
    if (this.waiting) return
    if (this.deps.config().enabled && this.mode === "local" && this.installed()) {
      this.local()
      this.rest()
    }
  }

  get maxBytes(): number {
    return maxWavBytes(this.deps.config().max_seconds)
  }

  /** One recording to text ("" when nothing was said). */
  async transcribe(wav: Uint8Array): Promise<string> {
    const c = this.deps.config()
    if (!c.enabled) throw new DictationUnavailable("dictation is switched off (dictation.enabled)", "off")
    const pcm = readWav(wav, c.max_seconds)
    if (loudness(pcm) < SPEECH_SILENCE) throw new AudioError(SILENT)
    if (this.mode === "local" && !this.installed()) throw new DictationUnavailable("dictation isn't set up yet: it needs a one-time download", "setup")
    if (this.waiting >= MAX_WAITING) throw new DictationUnavailable("dictation is busy: try again in a moment", "busy")
    return tidy(
      await this.turn(() => {
        if (this.mode === "command") return this.byCommand(wav, c)
        if (this.mode === "endpoint") return this.byEndpoint(wav, c)
        return this.byEngine(pcm)
      }),
    )
  }

  /** One thing at a time, in order. */
  private async turn<T>(work: () => Promise<T>): Promise<T> {
    this.waiting++
    const run = this.queue.then(work)
    this.queue = run.catch(() => {})
    try {
      return await run
    } finally {
      this.waiting--
    }
  }

  /**
   * Words while they are spoken: `pcm` is what was recorded since the last call with this `id` (`at`: where it
   * begins, in samples), the answer is the text so far. `done` ends it, `cancel` drops it. Local engine only.
   */
  async live(p: { id: string; at: number; pcm: Uint8Array; done?: boolean; cancel?: boolean }): Promise<LiveText> {
    if (p.cancel) {
      this.forget(p.id)
      return { settled: "", tail: "" }
    }
    if (!this.deps.config().enabled) throw new DictationUnavailable("dictation is switched off (dictation.enabled)", "off")
    if (this.mode !== "local") throw new DictationUnavailable("live dictation needs the local speech engine", "off")
    if (!this.installed()) throw new DictationUnavailable("dictation isn't set up yet: it needs a one-time download", "setup")
    if (p.pcm.byteLength > MAX_LIVE_BYTES) throw new AudioError("too much sound in one request")
    let s = this.speaking.get(p.id)
    if (!s) {
      if (p.at !== 0) throw new AudioError("Baton no longer has the beginning of this recording")
      if ([...this.speaking.values()].filter((x) => x.speech).length >= MAX_WAITING)
        throw new DictationUnavailable("dictation is busy: try again in a moment", "busy")
      s = { speech: new LiveSpeech(async (pcm) => tidy(await this.byEngine(pcm))), timer: undefined }
      this.speaking.set(p.id, s)
    }
    const { speech } = s
    // the last answer got lost on its way: here it is again
    if (!speech) return s.ended ?? { settled: "", tail: "" }
    const n = p.pcm.byteLength >> 1
    const v = new DataView(p.pcm.buffer, p.pcm.byteOffset, n * 2)
    if (
      !speech.add(
        p.at,
        Int16Array.from({ length: n }, (_, i) => v.getInt16(i * 2, true)),
      )
    ) {
      this.forget(p.id)
      throw new AudioError("a part of the recording is missing")
    }
    clearTimeout(s.timer)
    try {
      const text = await this.turn(async () => (this.speaking.has(p.id) ? speech.step(p.done) : speech.text))
      // only its text is kept, for a client that asks again; it takes no place from other recordings
      if (p.done) Object.assign(s, { ended: text, speech: undefined })
      return text
    } catch (e) {
      this.forget(p.id)
      throw e
    } finally {
      // nobody comes back for it: the sound doesn't stay in memory
      clearTimeout(s.timer)
      s.timer = setTimeout(() => this.forget(p.id), FORGET_MS)
      s.timer.unref?.()
    }
  }
  private forget(id: string): void {
    clearTimeout(this.speaking.get(id)?.timer)
    this.speaking.delete(id)
  }

  private local(): SpeechEngine {
    const at = this.installed()
    if (!at) throw new DictationUnavailable("dictation isn't set up yet: it needs a one-time download", "setup")
    const m = this.model
    const language = m.takesLanguage ? this.language() : ""
    const key = `${m.id}|${language}|${at.libs[1]}`
    if (this.engine && (this.engine.key !== key || this.engine.run.dead)) this.stopEngine()
    this.engine ??= {
      key,
      run: (this.deps.start ?? startEngine)({ ...at, kind: m.kind, language, threads: Math.max(1, Math.min(4, Math.floor(cpus().length / 2))) }),
    }
    return this.engine.run
  }

  /** "pt-BR" → "pt"; "" = detect. */
  private language(): string {
    const l = this.deps.config().language
    return l === "auto" ? "" : (l.split("-")[0] as string).toLowerCase()
  }

  private async byEngine(pcm: Int16Array): Promise<string> {
    clearTimeout(this.idle)
    const run = this.local()
    // a hung native call: far beyond the slowest model on a slow, busy machine
    const limit = 90_000 + (pcm.length / SPEECH_RATE) * 15_000
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.stopEngine()
        reject(new Error("the speech engine took too long and was stopped"))
      }, limit)
    })
    const work = (async () => {
      await run.ready
      const out: string[] = []
      for (const part of splitSpeech(pcm)) if (loudness(part) >= SPEECH_SILENCE) out.push(await run.transcribe(part))
      return out.join(" ")
    })()
    work.catch(() => {})
    try {
      return await Promise.race([work, late])
    } finally {
      clearTimeout(timer)
      this.rest()
    }
  }

  /** Give the model's memory back once nobody has dictated for a while. */
  private rest(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => {
      if (this.waiting) this.rest()
      else this.stopEngine()
    }, this.deps.config().keep_warm_s * 1000)
    this.idle.unref?.()
  }

  private async byCommand(wav: Uint8Array, c: DictationConfig): Promise<string> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const tmp = mkdtempSync(join(this.dir, "clip-"))
    try {
      const file = join(tmp, "speech.wav")
      writeFileSync(file, wav, { mode: 0o600 })
      const quoted = `"${file.replaceAll("\\", "/")}"`
      const command = c.command as string
      const line = (command.includes("{file}") ? command : `${command} {file}`)
        .replace(/"\{file\}"|'\{file\}'|\{file\}/g, () => quoted)
        .replaceAll("{language}", c.language)
      const r = await runCapture(shellCommand(line), { cwd: tmp, timeoutMs: 300_000, maxBytes: 1_000_000 })
      if (r.timedOut) throw new Error("dictation.command took longer than 5 minutes")
      if (r.code !== 0) throw new Error(`dictation.command failed (exit code ${r.code}): ${r.stderr.trim().split("\n").at(-1)?.slice(0, 300) ?? ""}`)
      return r.stdout
    } finally {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }

  private async byEndpoint(wav: Uint8Array, c: DictationConfig): Promise<string> {
    const url = `${(c.endpoint as string).replace(/\/+$/, "")}/audio/transcriptions`
    const key = await resolveSecret(c.api_key, { timeoutMs: 15_000 })
    const form = new FormData()
    form.set("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "speech.wav")
    form.set("model", c.endpoint_model)
    form.set("response_format", "json")
    const language = this.language()
    if (language) form.set("language", language)
    const host = new URL(url).host
    const r = await (this.deps.fetch ?? fetch)(url, {
      method: "POST",
      body: form,
      // a redirect would carry the recording to another host
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
      ...(key ? { headers: { Authorization: `Bearer ${key}` } } : {}),
    })
    const body = (await r.json().catch(() => undefined)) as { text?: unknown; error?: { message?: unknown } } | undefined
    if (!r.ok) throw new Error(`${host} answered HTTP ${r.status}${body?.error?.message ? `: ${String(body.error.message).slice(0, 200)}` : ""}`)
    if (typeof body?.text !== "string") throw new Error(`${host} sent no text back`)
    return body.text
  }

  private stopEngine(): void {
    clearTimeout(this.idle)
    this.engine?.run.stop()
    this.engine = undefined
  }

  stop(): void {
    this.cancelSetup()
    for (const id of [...this.speaking.keys()]) this.forget(id)
    this.stopEngine()
  }
}

/** One line of plain text: no control characters, and none of the "[BLANK_AUDIO]" / "(music)" notes models write for noise. */
export function tidy(text: string): string {
  const t = text
    .replace(/[\p{Cc}\p{Cf}]+/gu, (c) => (/\s/.test(c) ? " " : ""))
    .replace(/\s+/g, " ")
    .trim()
  return /^(\[[^\]]*\]|\([^)]*\)|\s)+$/.test(t) ? "" : t
}

const services = new WeakMap<Runtime, Dictation>()

export function dictationOf(rt: Runtime): Dictation {
  let d = services.get(rt)
  if (!d) {
    d = new Dictation({ config: () => rt.config.dictation })
    services.set(rt, d)
  }
  return d
}

/** Tests: a service with a fake engine. */
export function setDictation(rt: Runtime, d: Dictation): void {
  services.set(rt, d)
}

export function stopDictation(rt: Runtime): void {
  services.get(rt)?.stop()
}
