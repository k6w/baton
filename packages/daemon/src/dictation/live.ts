/**
 * Words while they are spoken, from a recogniser that only takes whole clips: the open end of the recording is
 * transcribed again and again, and each stretch between two pauses is written down once and then left alone.
 */
import { rms, SPEECH_RATE } from "@batonsh/protocol"
import { loudness, splitSpeech } from "./audio.ts"

const FRAME = SPEECH_RATE / 20
/** Below this it is a room, not somebody speaking (loudest 50 ms). */
const SPEAKING = 0.0012
/** Quiet, compared to the loudest part of the same stretch. */
const QUIET = 0.1
/** A pause this long ends a stretch; a shorter one does once the stretch is long. */
const PAUSE_S = 0.7
const SHORT_PAUSE_S = 0.35
const LONG_S = 8
/** Without any pause it is cut at its quietest place. */
const LONGEST_S = 12
/** Kept before the first word, and after the last one. */
const MARGIN = Math.round(SPEECH_RATE * 0.3)
/** Not worth transcribing again for less new speech than this. */
const NEWS = SPEECH_RATE / 4
/** An engine slower than this per clip shows each stretch when it ends, instead of its beginnings. */
const SLOW_MS = 5000

export interface LiveText {
  /** Written down for good. */
  settled: string
  /** What the last few seconds sound like so far; the next answer may correct it. */
  tail: string
}

export class LiveSpeech {
  /** Samples taken in since the start: the next ones must begin here. */
  received = 0
  private pcm = new Int16Array(SPEECH_RATE * 20)
  private length = 0
  private settled = ""
  private tail = ""
  /** How much of the open end `tail` covers. */
  private covered = 0
  /** Loudness of the speech so far, to tell it from the room. */
  private voice = 0
  private cost = 0

  constructor(private readonly decode: (pcm: Int16Array) => Promise<string>) {}

  /** `at`: where these samples begin, so a repeated request adds nothing twice. False when some are missing before them. */
  add(at: number, pcm: Int16Array): boolean {
    if (at > this.received) return false
    const fresh = pcm.subarray(Math.min(pcm.length, this.received - at))
    if (this.length + fresh.length > this.pcm.length) {
      const more = new Int16Array(Math.max(this.pcm.length * 2, this.length + fresh.length))
      more.set(this.pcm.subarray(0, this.length))
      this.pcm = more
    }
    this.pcm.set(fresh, this.length)
    this.length += fresh.length
    this.received += fresh.length
    return true
  }

  get text(): LiveText {
    return { settled: this.settled, tail: this.tail }
  }

  /** Transcribe what is due: the stretch that ended, else the open end. `done`: everything there is. */
  async step(done = false): Promise<LiveText> {
    for (;;) {
      const s = this.stretch()
      if (s.end !== undefined) {
        // the last look at it already heard all of its words, and nothing after them
        const known = this.heardAll(s.spoken) && this.covered <= s.quiet
        // words after the cut are on the screen already: they must not vanish until the next answer
        const more = !known && this.covered > s.end
        this.settle(known ? this.tail : await this.timed(this.pcm.slice(0, s.end)), s.end)
        if (done || more) continue
        return this.text
      }
      if (done) {
        const n = this.length
        this.settle(s.spoken && !this.heardAll(s.spoken) ? await this.timed(this.pcm.slice(0, n)) : this.tail, n)
      } else if (
        this.cost < SLOW_MS &&
        (s.spoken - this.covered >= NEWS || (s.spoken > 0 && !this.heardAll(s.spoken) && this.length - s.spoken >= FRAME * 5))
      ) {
        const n = this.length
        this.tail = await this.timed(this.pcm.slice(0, n))
        this.covered = n
      }
      return this.text
    }
  }

  /** The last look went on for a moment after the last sound of speech, so no word was cut off in it. */
  private heardAll(spoken: number): boolean {
    return this.covered >= spoken + FRAME * 3
  }

  private async timed(pcm: Int16Array): Promise<string> {
    const t0 = performance.now()
    const text = await this.decode(pcm)
    // the first clip after a load is slower than the rest: one slow clip alone doesn't decide
    this.cost = this.cost ? (this.cost + performance.now() - t0) / 2 : Math.min(SLOW_MS - 1, performance.now() - t0)
    if (text) this.voice = Math.max(this.voice, loudness(pcm))
    return text
  }

  private settle(text: string, samples: number): void {
    if (text) this.settled = this.settled ? `${this.settled} ${text}` : text
    this.tail = ""
    this.covered = 0
    this.drop(samples)
  }

  private drop(samples: number): void {
    this.pcm.copyWithin(0, samples, this.length)
    this.length -= samples
    this.covered = Math.max(0, this.covered - samples)
  }

  /** `spoken`: where the last sound of speech ends (0 = none); `end`: where to cut, once this stretch is over, with no speech until `quiet`. */
  private stretch(): { spoken: number; end?: undefined } | { spoken: number; end: number; quiet: number } {
    const levels: number[] = []
    for (let at = 0; at + FRAME <= this.length; at += FRAME) levels.push(rms(this.pcm, at, at + FRAME))
    const peak = levels.reduce((a, b) => Math.max(a, b), 0)
    if (peak < Math.max(SPEAKING, this.voice * QUIET)) {
      // a room: only its last moment may be the beginning of a word
      if (!this.tail && this.length > MARGIN * 4) this.drop(this.length - MARGIN)
      return { spoken: 0 }
    }
    const loud = (l: number) => l >= Math.max(SPEAKING / 2, peak * QUIET)
    const first = levels.findIndex(loud)
    // an engine that takes long needs long stretches to keep up
    const least = this.cost >= SLOW_MS ? Math.min(LONGEST_S - 1, (this.cost / 1000) * 1.5) : 0
    let last = first
    for (let i = first; i < levels.length; i++) {
      if (loud(levels[i] as number)) {
        last = i
        continue
      }
      const said = ((last + 1 - first) * FRAME) / SPEECH_RATE
      const pause = ((i - last) * FRAME) / SPEECH_RATE
      if (said < least || pause < (said >= LONG_S ? SHORT_PAUSE_S : PAUSE_S)) continue
      const next = levels.findIndex((l, j) => j > i && loud(l))
      return { spoken: (last + 1) * FRAME, end: (last + 1) * FRAME + MARGIN, quiet: next < 0 ? this.length : next * FRAME }
    }
    const spoken = (last + 1) * FRAME
    if (this.length <= LONGEST_S * SPEECH_RATE) return { spoken }
    const end = (splitSpeech(this.pcm.subarray(0, this.length), LONGEST_S)[0] as Int16Array).length
    return { spoken: end, end, quiet: end }
  }
}
