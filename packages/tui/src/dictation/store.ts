/**
 * Dictation in the message box: one store per UI. The composer shows `line()`, passes on the key
 * (`toggle`) and esc (`cancel`), and gives it an `insert`; the setup overlay (components/Dictation.tsx)
 * asks before anything is downloaded. The text only ever goes into the box: sending stays the user's.
 */
import { type DictationStatus, rms, SPEECH_RATE, SPEECH_SILENCE, speechWav } from "@batonsh/protocol"
import { createSignal } from "solid-js"
import type { Seg } from "../lines.ts"
import type { UiState } from "../state.ts"
import { type Recorder, systemRecorder } from "./recorder.ts"

type Phase =
  | { kind: "idle" }
  | { kind: "opening" }
  | { kind: "recording"; since: number; levels: number[]; heard: boolean }
  | { kind: "transcribing"; since: number }

/** Bars of the level meter, newest right. */
const METER = 12
const BARS = " ▁▂▃▄▅▆▇█"
/** Say "nothing heard" after this long without a sound. */
const QUIET_MS = 2500
const POLL_MS = 1000

export const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1e6))} MB`

/** Loudness (RMS) as a bar: speech is around 0.02–0.2, so a logarithmic scale from -60 dB. */
export function bar(level: number): string {
  const db = 20 * Math.log10(Math.max(level, 1e-6))
  return BARS[Math.max(0, Math.min(8, Math.round(((db + 60) / 50) * 8)))] as string
}

export const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`

/** `text` as it goes in between `before` and `after` the cursor: spaced from the words around it. */
export function spaced(text: string, before: string, after: string): string {
  const lead = before && !/\s$/.test(before) ? " " : ""
  const trail = after && !/^[\s.,;:!?)]/.test(after) ? " " : ""
  return `${lead}${text}${trail}`
}

export class DictationStore {
  recorder: Recorder = systemRecorder()
  /** Puts text at the message box's cursor (set by the composer). */
  insert: ((text: string) => void) | undefined
  private readonly phaseSig = createSignal<Phase>({ kind: "idle" })
  private readonly nowSig = createSignal(Date.now())
  private readonly installSig = createSignal<DictationStatus["progress"]>()
  /** Megabytes to download, while the one-time notice that dictation exists shows. */
  private readonly newsSig = createSignal<string>()
  private ticker: ReturnType<typeof setInterval> | undefined
  private poll: ReturnType<typeof setTimeout> | undefined
  private audio: Int16Array[] = []
  private samples = 0
  private mic: { stop(): Promise<void> } | undefined
  /** Each recording has its own number: what belongs to a cancelled one is dropped. */
  private take = 0

  constructor(private readonly ui: UiState) {}

  get phase(): Phase {
    return this.phaseSig[0]()
  }
  private set phase(p: Phase) {
    this.phaseSig[1](p)
    const live = p.kind === "recording" || p.kind === "transcribing"
    if (live && !this.ticker) this.ticker = setInterval(() => this.nowSig[1](Date.now()), 100)
    else if (!live) {
      clearInterval(this.ticker)
      this.ticker = undefined
    }
  }

  private fail(e: unknown): void {
    this.ui.toast(e instanceof Error ? e.message : String(e), "warn")
  }

  /** After an update, or an install that didn't ask: one line says once that dictation exists. Only a line: nothing to answer by accident. */
  async announce(): Promise<void> {
    const s = await this.ui.client?.call("dictation.status", {}).catch(() => undefined)
    if (s?.news) this.newsSig[1](megabytes(s.offer?.models.find((m) => m.id === s.model?.id)?.bytes ?? 0))
  }

  /** They sent a message below the notice, or pressed the key: it doesn't come back. */
  seen(): void {
    if (!this.newsSig[0]()) return
    this.newsSig[1](undefined)
    void this.ui.client?.call("dictation.seen", {}).catch(() => {})
  }

  /** The key: start, or stop and insert. */
  async toggle(): Promise<void> {
    this.seen()
    if (this.phase.kind === "recording") return this.finish()
    if (this.phase.kind !== "idle" || !this.ui.client || this.ui.replay) return
    const take = ++this.take
    this.phase = { kind: "opening" }
    try {
      const s = await this.ui.client.call("dictation.status", {})
      if (take !== this.take) return
      if (s.state !== "ready") {
        this.phase = { kind: "idle" }
        if (s.state === "off") this.ui.toast("dictation is switched off (dictation.enabled in your config)", "warn")
        else if (s.state === "installing") this.follow()
        else if (s.state === "setup" && s.declined) {
          const bytes = s.offer?.models.find((m) => m.id === s.model?.id)?.bytes
          this.ui.toast(`voice dictation isn't installed: /dictate install adds it${bytes ? ` (${megabytes(bytes)})` : ""}`)
        } else this.ui.setOverlay("dictation")
        return
      }
      this.audio = []
      this.samples = 0
      // loads the model while you speak
      void this.ui.client.call("dictation.warm", {}).catch(() => {})
      const mic = await this.recorder.start({
        ...(s.device ? { device: s.device } : {}),
        onAudio: (pcm) => this.heard(take, pcm, s.maxSeconds),
        onError: (e) => {
          if (take !== this.take || this.phase.kind !== "recording") return
          this.mic = undefined
          this.fail(e)
          // what was said before it broke off is still worth having
          void this.finish()
        },
      })
      if (take !== this.take) return void mic.stop()
      this.mic = mic
      this.phase = { kind: "recording", since: Date.now(), levels: [], heard: false }
    } catch (e) {
      if (take !== this.take) return
      this.phase = { kind: "idle" }
      this.fail(e)
    }
  }

  private heard(take: number, pcm: Int16Array, maxSeconds: number): void {
    if (take !== this.take) return
    const room = maxSeconds * SPEECH_RATE - this.samples
    const part = pcm.length > room ? pcm.subarray(0, Math.max(0, room)) : pcm
    this.audio.push(part)
    this.samples += part.length
    const p = this.phase
    if (p.kind !== "recording") return
    const level = rms(pcm)
    this.phase = { ...p, levels: [...p.levels, level].slice(-METER), heard: p.heard || level >= SPEECH_SILENCE }
    if (this.samples >= maxSeconds * SPEECH_RATE) {
      this.ui.toast(`that's the longest recording (${maxSeconds} s, dictation.max_seconds)`)
      void this.finish()
    }
  }

  private async finish(): Promise<void> {
    const take = this.take
    const mic = this.mic
    this.mic = undefined
    this.phase = { kind: "transcribing", since: Date.now() }
    try {
      await mic?.stop()
      if (take !== this.take) return
      const pcm = new Int16Array(this.samples)
      let at = 0
      for (const a of this.audio) {
        pcm.set(a, at)
        at += a.length
      }
      this.audio = []
      // a slip of the key, not a sentence
      if (pcm.length < SPEECH_RATE / 4) return this.ui.toast("too short: press the key, speak, then press it again")
      const r = await this.ui.client?.call("dictation.transcribe", { wav: Buffer.from(speechWav(pcm).buffer).toString("base64") })
      if (take !== this.take) return
      if (r?.text) this.insert?.(r.text)
      else this.ui.toast("no words recognised")
    } catch (e) {
      if (take === this.take) this.fail(e)
    } finally {
      if (take === this.take) this.phase = { kind: "idle" }
    }
  }

  /** Esc: drop the recording, or the text that is still being made. False when there is nothing to drop. */
  cancel(): boolean {
    if (this.phase.kind === "idle") return false
    this.take++
    void this.mic?.stop().catch(() => {})
    this.mic = undefined
    this.audio = []
    this.phase = { kind: "idle" }
    return true
  }

  /** The user said yes in the overlay. */
  async setup(model: string): Promise<void> {
    try {
      const s = await this.ui.client?.call("dictation.setup", { consent: true, model })
      if (s?.state === "ready" && !s.progress) this.ready()
      else this.follow()
    } catch (e) {
      this.fail(e)
    }
  }

  private ready(): void {
    const key = this.ui.keymap.keysFor("input.dictate")[0]
    this.ui.toast(`dictation is ready: ${key ? this.ui.keymap.display(key) : "/dictate"}, speak, and the same again`)
  }

  /** Watch a download until it ends. */
  follow(): void {
    clearTimeout(this.poll)
    const look = async () => {
      const s = await this.ui.client?.call("dictation.status", {}).catch(() => undefined)
      this.installSig[1](s?.progress)
      if (s?.progress) this.poll = setTimeout(() => void look(), POLL_MS)
      else if (s?.error) this.ui.toast(s.error, "warn")
      else if (s?.state === "ready") this.ready()
    }
    void look()
  }

  /** What the composer shows above the box while something is going on. */
  line(): Seg[] | undefined {
    const t = this.ui.theme()
    const p = this.phase
    const key = this.ui.keymap.keysFor("input.dictate")[0]
    const again = key ? this.ui.keymap.display(key) : "/dictate"
    if (p.kind === "opening")
      return [
        { text: "● ", fg: t.textMuted },
        { text: "opening the microphone…", fg: t.textMuted },
      ]
    if (p.kind === "recording") {
      const ms = Math.max(0, this.nowSig[0]() - p.since)
      const quiet = !p.heard && ms > QUIET_MS
      return [
        { text: "● ", fg: t.error, bold: true },
        { text: `${clock(ms)} `, fg: t.text, bold: true },
        ...(quiet ? [{ text: "nothing heard: is the microphone on?", fg: t.warning }] : [{ text: p.levels.map(bar).join("").padStart(METER), fg: t.success }]),
        { text: `  ${again} insert · esc cancel`, fg: t.textMuted },
      ]
    }
    if (p.kind === "transcribing")
      return [
        { text: "◌ ", fg: t.accent, bold: true },
        { text: `writing it down… ${Math.floor(Math.max(0, this.nowSig[0]() - p.since) / 1000)}s`, fg: t.text },
        { text: "  esc cancel", fg: t.textMuted },
      ]
    const i = this.installSig[0]()
    if (i)
      return [
        { text: "↓ ", fg: t.accent, bold: true },
        { text: `dictation: ${megabytes(i.done)} of ${megabytes(i.total)}`, fg: t.text },
        { text: "  /dictate stop cancels", fg: t.textMuted },
      ]
    const size = this.newsSig[0]()
    if (size)
      return [
        { text: "● ", fg: t.accent, bold: true },
        { text: "New: voice dictation. ", fg: t.text, bold: true },
        { text: `${again} sets it up`, fg: t.text },
        { text: ` (${size}, runs on this computer)`, fg: t.textMuted },
      ]
    return undefined
  }

  /** `/dictate [install | setup | stop | devices | remove]` */
  async command(arg: string): Promise<void> {
    const client = this.ui.client
    if (!client) return
    try {
      if (!arg) return await this.toggle()
      if (arg === "setup" || arg === "install") return void this.ui.setOverlay("dictation")
      if (arg === "stop") {
        const r = await client.call("dictation.cancel", {})
        if (!r.ok && !this.cancel()) this.ui.toast("nothing to stop")
        return
      }
      if (arg === "devices") {
        const names = await this.recorder.devices()
        this.ui.report(
          "/dictate devices",
          names.length ? `${names.join("\n")}\n\nChoose one with dictation.device in your config.` : "no microphones listed: Baton uses the system's default",
        )
        return
      }
      if (arg === "remove") {
        const r = await client.call("dictation.remove", {})
        return this.ui.toast(r.freed ? `removed the speech engine and models (${megabytes(r.freed)})` : "nothing was downloaded")
      }
      this.ui.toast("/dictate [install|setup|stop|devices|remove]", "warn")
    } catch (e) {
      this.fail(e)
    }
  }

  dispose(): void {
    this.cancel()
    clearTimeout(this.poll)
  }
}

const stores = new WeakMap<UiState, DictationStore>()
export function dictationStore(ui: UiState): DictationStore {
  let s = stores.get(ui)
  if (!s) {
    s = new DictationStore(ui)
    stores.set(ui, s)
  }
  return s
}
