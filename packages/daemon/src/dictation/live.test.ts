/** Live words from a clip-at-a-time engine: when it transcribes what, and what stays. The engine here counts tones. */
import { expect, test } from "bun:test"
import { SPEECH_RATE } from "@batonsh/protocol"
import { LiveSpeech } from "./live.ts"

const sound = (seconds: number, loud = 6000) => Int16Array.from({ length: Math.round(seconds * SPEECH_RATE) }, (_, i) => Math.round(loud * Math.sin(i / 8)))
const quiet = (seconds: number) => sound(seconds, 8)

function rig(ms = 0) {
  const clips: number[] = []
  /** The seconds of sound in a clip, as "words". */
  const speech = new LiveSpeech(async (pcm) => {
    clips.push(pcm.length / SPEECH_RATE)
    if (ms) await Bun.sleep(ms)
    let loud = 0
    for (let i = 0; i < pcm.length; i += 160) if (pcm.subarray(i, i + 160).some((s) => Math.abs(s) > 1000)) loud++
    return loud ? `${(loud / 100).toFixed(1)}s` : ""
  })
  return { clips, speech, hear: (pcm: Int16Array) => speech.add(speech.received, pcm) }
}

test("words show while they are spoken; a pause settles them, without transcribing them once more", async () => {
  const r = rig()
  r.hear(sound(0.5))
  expect(await r.speech.step()).toEqual({ settled: "", tail: "0.5s" })
  r.hear(sound(0.5))
  expect(await r.speech.step()).toEqual({ settled: "", tail: "1.0s" })
  r.hear(quiet(0.4))
  await r.speech.step()
  const n = r.clips.length
  r.hear(quiet(0.5))
  expect(await r.speech.step()).toEqual({ settled: "1.0s", tail: "" })
  // silence costs nothing
  for (let i = 0; i < 20; i++) {
    r.hear(quiet(0.5))
    await r.speech.step()
  }
  expect(r.clips.length).toBe(n)
  r.hear(sound(0.6))
  expect(await r.speech.step()).toEqual({ settled: "1.0s", tail: "0.6s" })
  expect(await r.speech.step(true)).toEqual({ settled: "1.0s 0.6s", tail: "" })
})

test("a backlog (the model was loading) comes out whole, cut at its pauses", async () => {
  const r = rig()
  for (const s of [1, 2, 1.5]) {
    r.hear(sound(s))
    r.hear(quiet(1))
  }
  r.hear(sound(0.5))
  expect(await r.speech.step(true)).toEqual({ settled: "1.0s 2.0s 1.5s 0.5s", tail: "" })
  expect(r.clips.length).toBe(4)
})

test("speech without a pause is cut before it gets long, and nothing of it is lost or vanishes", async () => {
  const r = rig()
  const total = (t: { settled: string; tail: string }) => `${t.settled} ${t.tail}`.match(/[\d.]+/g)?.reduce((a, b) => a + Number(b), 0) ?? 0
  let last = 0
  for (let i = 0; i < 70; i++) {
    r.hear(sound(0.5))
    const now = total(await r.speech.step())
    expect(now).toBeGreaterThanOrEqual(last - 0.2)
    last = now
  }
  expect(Math.max(...r.clips)).toBeLessThanOrEqual(12.6)
  expect(total(await r.speech.step(true))).toBeCloseTo(35, 0)
})

test("a repeated part is taken once, a missing one is noticed", async () => {
  const r = rig()
  expect(r.speech.add(0, sound(1))).toBe(true)
  expect(r.speech.add(0, sound(1))).toBe(true)
  expect(r.speech.add(SPEECH_RATE / 2, sound(1))).toBe(true)
  expect(r.speech.received).toBe(SPEECH_RATE * 1.5)
  expect(r.speech.add(SPEECH_RATE * 2, sound(1))).toBe(false)
  expect((await r.speech.step(true)).settled).toBe("1.5s")
})

test("sound that arrives during a transcription is kept for the next one", async () => {
  const r = rig(20)
  r.hear(sound(1))
  r.hear(quiet(1))
  const step = r.speech.step()
  r.hear(sound(2))
  expect((await step).settled).toBe("1.0s")
  expect((await r.speech.step(true)).settled).toBe("1.0s 2.0s")
})

test("a room is not speech", async () => {
  const r = rig()
  for (let i = 0; i < 10; i++) {
    r.hear(sound(0.5, 20))
    await r.speech.step()
  }
  expect(await r.speech.step(true)).toEqual({ settled: "", tail: "" })
  expect(r.clips).toEqual([])
})
