/** The one audio format dictation speaks: 16 kHz mono 16-bit PCM in a WAV container. */

export const SPEECH_RATE = 16_000

/** Quieter than this (RMS, 0..1) is a muted or blocked microphone, not someone speaking softly. */
export const SPEECH_SILENCE = 0.0008

/** Root mean square of `pcm[from, to)`, 0..1. */
export function rms(pcm: Int16Array, from = 0, to = pcm.length): number {
  let sum = 0
  for (let i = from; i < to; i++) sum += ((pcm[i] as number) / 32768) ** 2
  return Math.sqrt(sum / Math.max(1, to - from))
}

export function speechWav(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(44 + pcm.length * 2)
  const v = new DataView(out.buffer)
  const tag = (at: number, s: string) => {
    for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i)
  }
  tag(0, "RIFF")
  v.setUint32(4, 36 + pcm.length * 2, true)
  tag(8, "WAVE")
  tag(12, "fmt ")
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, SPEECH_RATE, true)
  v.setUint32(28, SPEECH_RATE * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  tag(36, "data")
  v.setUint32(40, pcm.length * 2, true)
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i] as number, true)
  return out
}
