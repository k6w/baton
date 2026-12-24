/**
 * The microphone on Windows with nothing installed: winmm's waveIn functions through bun:ffi. The system
 * converts to 16 kHz mono itself. No callback into JavaScript: finished buffers are polled.
 */
import type { Recorder } from "./recorder.ts"

const WAVE_MAPPER = 0xffffffff
const MAXERRORLENGTH = 256
/** WAVEINCAPSW: the name (32 UTF-16 units) follows two u16 and a u32. */
const CAPS = { size: 80, name: 8, nameUnits: 32 }
/** WAVEHDR on 64-bit. */
const HDR = { size: 48, data: 0, length: 8, recorded: 12, flags: 24 }
const WHDR_DONE = 1
const BUFFERS = 8
/** 100 ms. */
const BUFFER_BYTES = 3200
const POLL_MS = 50

const NO_MIC = "no microphone found: plug one in, or pick one in Windows Settings › System › Sound"
const BLOCKED = "Windows didn't open the microphone: allow it for desktop apps in Settings › Privacy & security › Microphone"

function winmm() {
  const { dlopen, FFIType: T } = require("bun:ffi") as typeof import("bun:ffi")
  return dlopen("winmm.dll", {
    waveInGetNumDevs: { args: [], returns: T.u32 },
    waveInGetDevCapsW: { args: [T.u64, T.ptr, T.u32], returns: T.u32 },
    waveInGetErrorTextW: { args: [T.u32, T.ptr, T.u32], returns: T.u32 },
    waveInOpen: { args: [T.ptr, T.u32, T.ptr, T.u64, T.u64, T.u32], returns: T.u32 },
    waveInPrepareHeader: { args: [T.u64, T.ptr, T.u32], returns: T.u32 },
    waveInUnprepareHeader: { args: [T.u64, T.ptr, T.u32], returns: T.u32 },
    waveInAddBuffer: { args: [T.u64, T.ptr, T.u32], returns: T.u32 },
    waveInStart: { args: [T.u64], returns: T.u32 },
    waveInStop: { args: [T.u64], returns: T.u32 },
    waveInReset: { args: [T.u64], returns: T.u32 },
    waveInClose: { args: [T.u64], returns: T.u32 },
  }).symbols
}
let loaded: ReturnType<typeof winmm> | undefined
const lib = () => {
  loaded ??= winmm()
  return loaded
}
const wide = (b: Uint8Array) => Buffer.from(b).toString("utf16le").split("\0")[0] as string

/** Input devices by name (Windows cuts them at 31 characters). Only lists them: opens nothing. */
export function windowsMicrophones(): string[] {
  const w = lib()
  const out: string[] = []
  for (let i = 0; i < w.waveInGetNumDevs(); i++) {
    const caps = new Uint8Array(CAPS.size)
    if (w.waveInGetDevCapsW(BigInt(i), caps, CAPS.size) === 0) out.push(wide(caps.subarray(CAPS.name, CAPS.name + CAPS.nameUnits * 2)))
  }
  return out
}

/** WAVEFORMATEX for 16 kHz mono 16-bit. */
export function waveFormat(): Uint8Array {
  const f = new Uint8Array(18)
  const v = new DataView(f.buffer)
  v.setUint16(0, 1, true)
  v.setUint16(2, 1, true)
  v.setUint32(4, 16_000, true)
  v.setUint32(8, 32_000, true)
  v.setUint16(12, 2, true)
  v.setUint16(14, 16, true)
  return f
}

export const windowsRecorder: Recorder = {
  devices: async () => windowsMicrophones(),
  async start({ device, onAudio, onError }) {
    const w = lib()
    const { ptr } = require("bun:ffi") as typeof import("bun:ffi")
    const names = windowsMicrophones()
    if (!names.length) throw new Error(NO_MIC)
    let id = WAVE_MAPPER
    if (device) {
      id = names.findIndex((n) => n === device || (n.length >= 31 && device.startsWith(n)))
      if (id < 0) throw new Error(`the microphone "${device}" (dictation.device) isn't connected; there is: ${names.join(", ")}`)
    }
    const handle = new BigUint64Array(1)
    const opened = w.waveInOpen(ptr(handle), id, ptr(waveFormat()), 0n, 0n, 0)
    if (opened !== 0) {
      const text = new Uint8Array(MAXERRORLENGTH * 2)
      w.waveInGetErrorTextW(opened, text, MAXERRORLENGTH)
      throw new Error(
        opened === 2 ? NO_MIC : opened === 4 ? "the microphone is in use by another app" : `${BLOCKED} (${wide(text).trim() || `error ${opened}`})`,
      )
    }
    const h = handle[0] as bigint
    // winmm writes into these while it records: the closure keeps them alive until close()
    const buffers = Array.from({ length: BUFFERS }, () => {
      const data = new Uint8Array(BUFFER_BYTES)
      const hdr = new Uint8Array(HDR.size)
      const v = new DataView(hdr.buffer)
      v.setBigUint64(HDR.data, BigInt(ptr(data)), true)
      v.setUint32(HDR.length, BUFFER_BYTES, true)
      return { data, hdr, v }
    })
    const close = () => {
      w.waveInReset(h)
      for (const b of buffers) w.waveInUnprepareHeader(h, ptr(b.hdr), HDR.size)
      w.waveInClose(h)
    }
    for (const b of buffers) {
      const r = w.waveInPrepareHeader(h, ptr(b.hdr), HDR.size) || w.waveInAddBuffer(h, ptr(b.hdr), HDR.size)
      if (r === 0) continue
      close()
      throw new Error(`the microphone could not start (error ${r})`)
    }
    let next = 0
    /** Hand over finished buffers in the order they were filled; `again` queues them for more. */
    const drain = (again: boolean) => {
      for (let n = 0; n < BUFFERS; n++) {
        const b = buffers[next] as (typeof buffers)[number]
        if (!(b.v.getUint32(HDR.flags, true) & WHDR_DONE)) return
        const bytes = b.v.getUint32(HDR.recorded, true)
        if (bytes) onAudio(new Int16Array(b.data.slice(0, bytes & ~1).buffer))
        next = (next + 1) % BUFFERS
        if (!again) {
          b.v.setUint32(HDR.flags, b.v.getUint32(HDR.flags, true) & ~WHDR_DONE, true)
          continue
        }
        const r = w.waveInAddBuffer(h, ptr(b.hdr), HDR.size)
        if (r !== 0) throw new Error("the microphone was disconnected")
      }
    }
    const started = w.waveInStart(h)
    if (started !== 0) {
      close()
      throw new Error(`${BLOCKED} (error ${started})`)
    }
    let open = true
    const timer = setInterval(() => {
      try {
        drain(true)
      } catch (e) {
        void stop()
        onError(e as Error)
      }
    }, POLL_MS)
    const stop = async () => {
      if (!open) return
      open = false
      clearInterval(timer)
      // hands back the buffer being filled, with what it has
      w.waveInStop(h)
      drain(false)
      close()
    }
    return { stop }
  },
}
