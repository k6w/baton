/** Checking and cutting recordings (16 kHz mono 16-bit WAV; the writer is in @batonsh/protocol). */
import { rms, SPEECH_RATE } from "@batonsh/protocol"

/** Header room: a WAV writer may add small chunks (LIST, fact) before the samples. */
const HEADER_SLACK = 4096

/** The most bytes a clip of `seconds` may have. */
export const maxWavBytes = (seconds: number): number => seconds * SPEECH_RATE * 2 + HEADER_SLACK

/** What's wrong with the recording (its message is for the user). */
export class AudioError extends Error {}

/** The samples of a 16 kHz mono 16-bit WAV of at most `maxSeconds`; throws AudioError on anything else. */
export function readWav(wav: Uint8Array, maxSeconds: number): Int16Array {
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const tag = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4))
  if (wav.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new AudioError("not a WAV recording")
  let ok = false
  for (let at = 12; at + 8 <= wav.byteLength; ) {
    const id = tag(at)
    const size = v.getUint32(at + 4, true)
    const body = at + 8
    if (id === "fmt ") {
      if (size < 16 || body + 16 > wav.byteLength) throw new AudioError("not a WAV recording")
      ok =
        v.getUint16(body, true) === 1 && v.getUint16(body + 2, true) === 1 && v.getUint32(body + 4, true) === SPEECH_RATE && v.getUint16(body + 14, true) === 16
      if (!ok) throw new AudioError("the recording must be 16 kHz mono 16-bit PCM")
    } else if (id === "data") {
      if (!ok) throw new AudioError("not a WAV recording")
      // a streamed WAV has no real length in its header: take what is there
      const n = Math.floor(Math.min(size, wav.byteLength - body) / 2)
      if (n > maxSeconds * SPEECH_RATE) throw new AudioError(`the recording is longer than ${maxSeconds} s (dictation.max_seconds)`)
      const out = new Int16Array(n)
      for (let i = 0; i < n; i++) out[i] = v.getInt16(body + i * 2, true)
      return out
    }
    at = body + size + (size & 1)
  }
  throw new AudioError("the recording is empty")
}

/** Loudest 50 ms of the clip, 0..1. */
export function loudness(pcm: Int16Array): number {
  const frame = SPEECH_RATE / 20
  let best = 0
  for (let at = 0; at < pcm.length; at += frame) best = Math.max(best, rms(pcm, at, Math.min(pcm.length, at + frame)))
  return best
}

/**
 * Cut a long clip into pieces of at most `max` seconds (Whisper reads 30 s at a time, and memory grows with
 * length), each cut at the quietest 100 ms of the piece's last third so no word is split.
 */
export function splitSpeech(pcm: Int16Array, max = 28): Int16Array[] {
  const limit = max * SPEECH_RATE
  const frame = SPEECH_RATE / 10
  const out: Int16Array[] = []
  let at = 0
  while (pcm.length - at > limit) {
    let cut = at + limit
    let quiet = Number.POSITIVE_INFINITY
    for (let f = at + Math.floor((limit * 2) / 3); f + frame <= at + limit; f += frame) {
      const r = rms(pcm, f, f + frame)
      if (r < quiet) {
        quiet = r
        cut = f + frame / 2
      }
    }
    out.push(pcm.subarray(at, cut))
    at = cut
  }
  out.push(pcm.subarray(at))
  return out
}
