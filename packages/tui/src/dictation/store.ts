/**
 * Dictation in the message box: one store per UI. The composer shows `line()`, passes on the key
 * (`toggle`) and esc (`cancel`), and gives it its `box`; the setup overlay (components/Dictation.tsx)
 * asks before anything is downloaded. Words go into the box while they are spoken (with your own command or an
 * endpoint: when the recording ends), and only there: sending stays the user's.
 */
import { type DictationStatus, placeSpeech, rms, SPEECH_RATE, SPEECH_SILENCE, type SpokenText, speechWav } from "@batonsh/protocol"
import { createSignal } from "solid-js"
import { keyText } from "../keymap.ts"
import type { Seg } from "../lines.ts"
import type { UiState } from "../state.ts"
import { type Recorder, systemRecorder } from "./recorder.ts"

type Phase =
  | { kind: "idle" }
  | { kind: "opening" }
  /** `loading`: the model isn't there yet, so no words come. */
  | { kind: "recording"; since: number; heard: boolean; loading: boolean }
  | { kind: "transcribing" }

/** The message box: its text and cursor (an index into the text). */
export interface MessageBox {
  read(): { text: string; cursor: number }
  write(text: string, cursor: number): void
}

/** Say "nothing heard" after this long without a sound. */
const QUIET_MS = 2500
/** Without a new word for this long, the microphone closes: nobody is dictating any more. */
const FORGOTTEN_MS = 45_000
/** No answer to the first words for this long: the model is still loading. */
const LOADING_MS = 1500
const POLL_MS = 1000
/** Sound sent at once: at least (while speaking), at most. */
const LEAST = SPEECH_RATE / 5
const MOST = SPEECH_RATE * 30

export const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1e6))} MB`

export class DictationStore {
  recorder: Recorder = systemRecorder()
  /** Set by the composer. */
  box: MessageBox | undefined
  private readonly phaseSig = createSignal<Phase>({ kind: "idle" })
  private readonly nowSig = createSignal(Date.now())
  private readonly installSig = createSignal<DictationStatus["progress"]>()
  /** Megabytes to download, while the one-time notice that dictation exists shows. */
  private readonly newsSig = createSignal<string>()
  private ticker: ReturnType<typeof setInterval> | undefined
  private poll: ReturnType<typeof setTimeout> | undefined
  /** What was recorded and not sent yet; `sent` samples were. */
  private audio: Int16Array[] = []
  private sent = 0
  private samples = 0
  private mic: { stop(): Promise<void> } | undefined
  /** Each recording has its own number: what belongs to a cancelled one is dropped. */
  private take = 0
  private live = false
  private spoken: SpokenText | undefined
  /** The recording that just ended had no sound at all. */
  private silent = false
  /** Resolves when a live recording's last words are in the box (false: they never came). */
  private written: Promise<boolean> = Promise.resolve(true)

  constructor(private readonly ui: UiState) {}

  get phase(): Phase {
    return this.phaseSig[0]()
  }
  private set phase(p: Phase) {
    this.phaseSig[1](p)
    const live = p.kind === "recording" && !p.heard
    if (live && !this.ticker) this.ticker = setInterval(() => this.nowSig[1](Date.now()), 500)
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

  /** The key: start, or stop. */
  async toggle(): Promise<void> {
    this.seen()
    if (this.phase.kind === "recording") return void (await this.finish())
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
      this.sent = 0
      this.spoken = undefined
      this.live = !!s.live
      // loads the model while you speak
      void this.ui.client.call("dictation.warm", {}).catch(() => {})
      const mic = await this.recorder.start({
        ...(s.device ? { device: s.device } : {}),
        onAudio: (pcm) => this.heard(take, pcm, s.live ? Number.POSITIVE_INFINITY : s.maxSeconds),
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
      this.phase = { kind: "recording", since: Date.now(), heard: false, loading: false }
      if (this.live) this.written = this.listen(take)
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
    if (!p.heard && rms(pcm) >= SPEECH_SILENCE) this.phase = { ...p, heard: true }
    if (this.samples >= maxSeconds * SPEECH_RATE) {
      this.ui.toast(`that's the longest recording (${maxSeconds} s, dictation.max_seconds)`)
      void this.finish()
    }
  }

  /** What was recorded since the last call, at most `most` samples. */
  private takeAudio(most: number): Int16Array {
    const n = Math.min(
      most,
      this.audio.reduce((sum, a) => sum + a.length, 0),
    )
    const pcm = new Int16Array(n)
    for (let at = 0; at < n; ) {
      const a = this.audio.shift() as Int16Array
      const part = a.subarray(0, n - at)
      pcm.set(part, at)
      at += part.length
      if (part.length < a.length) this.audio.unshift(a.subarray(part.length))
    }
    return pcm
  }

  private place(said: string): void {
    if (!this.box) return
    const { text, cursor } = this.box.read()
    const r = placeSpeech(this.spoken, text, cursor, said)
    this.spoken = r.spoken
    if (r.box !== text) this.box.write(r.box, r.cursor)
  }

  /** While speaking: send what is new, show what comes back, and again. The next part waits for the answer, so a slow computer never falls behind. */
  private async listen(take: number): Promise<boolean> {
    const id = crypto.randomUUID()
    const { client } = this.ui
    let text = ""
    let news = 0
    let slow: ReturnType<typeof setTimeout> | undefined
    try {
      for (;;) {
        const over = this.phase.kind === "transcribing" && !this.mic
        const waiting = this.samples - this.sent
        if (!over && waiting < LEAST) {
          await Bun.sleep(50)
          if (take !== this.take || this.phase.kind === "idle") break
          continue
        }
        const pcm = this.takeAudio(MOST)
        const done = over && pcm.length === waiting
        // silence is answered at once, also while the model loads: only an answer that takes long says so
        if (!text)
          slow = setTimeout(() => {
            const p = this.phase
            if (take === this.take && p.kind === "recording") this.phase = { ...p, loading: true }
          }, LOADING_MS)
        const r = await client?.call("dictation.live", {
          id,
          at: this.sent,
          pcm: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64"),
          ...(done ? { done } : {}),
        })
        if (take !== this.take || !r) break
        this.sent += pcm.length
        clearTimeout(slow)
        const p = this.phase
        if (p.kind === "recording" && p.loading) this.phase = { ...p, loading: false }
        const said = [r.settled, r.tail].filter(Boolean).join(" ")
        if (said !== text || !news) news = Date.now()
        text = said
        this.place(said)
        if (done) {
          if (!said)
            this.ui.toast(
              this.silent ? "only silence was recorded: check that the microphone is on and that this app may use it" : "no words recognised",
              this.silent ? "warn" : undefined,
            )
          return true
        }
        if (p.kind === "recording" && Date.now() - news > FORGOTTEN_MS) {
          this.ui.toast("stopped listening: nothing was said for a while")
          void this.finish()
        }
      }
      void client?.call("dictation.live", { id, at: 0, cancel: true }).catch(() => {})
      return false
    } catch (e) {
      if (take === this.take) {
        // what was written so far stays
        this.fail(e)
        this.close()
      }
      return false
    } finally {
      clearTimeout(slow)
    }
  }

  /** Resolves when the recording is over: whether its words arrived. */
  private ending: Promise<boolean> = Promise.resolve(true)
  /** The message that goes out when it is. */
  private send: (() => void) | undefined
  private finish(): Promise<boolean> {
    this.ending = this.end()
    return this.ending
  }
  private async end(): Promise<boolean> {
    const take = this.take
    const p = this.phase
    this.silent = p.kind === "recording" && !p.heard
    const mic = this.mic
    this.phase = { kind: "transcribing" }
    try {
      await mic?.stop()
      if (take !== this.take) return false
      this.mic = undefined
      if (this.live) return await this.written
      const pcm = this.takeAudio(Number.POSITIVE_INFINITY)
      // a slip of the key, not a sentence
      if (pcm.length < SPEECH_RATE / 4) {
        this.ui.toast("too short: press the key, speak, then press it again")
        return true
      }
      const r = await this.ui.client?.call("dictation.transcribe", { wav: Buffer.from(speechWav(pcm).buffer).toString("base64") })
      if (take !== this.take) return false
      if (r?.text) this.place(r.text)
      else this.ui.toast("no words recognised")
      return true
    } catch (e) {
      if (take === this.take) this.fail(e)
      return false
    } finally {
      if (take === this.take) this.phase = { kind: "idle" }
    }
  }

  /** Enter while the microphone is on: the last words first, then `send`. False when nothing is going on. */
  before(send: () => void): boolean {
    if (this.phase.kind === "idle") return false
    if (this.phase.kind === "opening") return !this.cancel()
    const take = this.take
    // pressed twice: still one message
    const again = !!this.send
    this.send = send
    if (again) return true
    void (this.phase.kind === "recording" ? this.finish() : this.ending).then((arrived) => {
      // it broke or was cancelled: the message stays to be looked at (and another may be waiting by now)
      if (take !== this.take) return
      const out = this.send
      this.send = undefined
      if (arrived) out?.()
    })
    return true
  }

  /** Esc: drop the recording and the words it put in the box. False when there is nothing to drop. */
  cancel(): boolean {
    if (this.phase.kind === "idle") return false
    if (this.spoken) this.place("")
    this.close()
    return true
  }

  /** Let go of the microphone; what is written stays. */
  private close(): void {
    this.take++
    this.send = undefined
    this.spoken = undefined
    void this.mic?.stop().catch(() => {})
    this.mic = undefined
    this.audio = []
    this.phase = { kind: "idle" }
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

  /** The key as shown. What option+v types depends on a Mac's keyboard language, so there the ctrl key shows too. */
  private key(): string {
    const { keymap } = this.ui
    const keys = keymap.keysFor("input.dictate")
    const first = keys[0]
    if (!first) return "/dictate"
    const any = keyText("alt+") !== "alt+" && first.startsWith("alt+") ? keys.find((k) => k.startsWith("ctrl+")) : undefined
    return any ? `${keymap.display(first)} or ${keymap.display(any)}` : keymap.display(first)
  }

  private ready(): void {
    this.ui.toast(`dictation is ready: ${this.key()}, speak, and the same again`)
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
    const again = this.key()
    if (p.kind === "opening")
      return [
        { text: "● ", fg: t.textMuted },
        { text: "opening the microphone…", fg: t.textMuted },
      ]
    if (p.kind === "recording") {
      const quiet = !p.heard && this.nowSig[0]() - p.since > QUIET_MS
      return [
        { text: "● ", fg: t.error, bold: true },
        { text: "listening", fg: t.text, bold: true },
        ...(quiet
          ? [
              {
                text:
                  process.platform === "darwin"
                    ? "  nothing heard: allow your terminal in System Settings › Privacy & Security › Microphone, then restart it"
                    : "  nothing heard: is the microphone on?",
                fg: t.warning,
              },
            ]
          : p.loading
            ? [{ text: "  loading the speech model, keep talking", fg: t.textMuted }]
            : []),
        { text: `  ${again} ${this.live ? "stop" : "write it down"} · esc cancel`, fg: t.textMuted },
      ]
    }
    if (p.kind === "transcribing")
      return [
        { text: "◌ ", fg: t.accent, bold: true },
        { text: this.live ? "the last words…" : "writing it down…", fg: t.text },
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
    this.close()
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
