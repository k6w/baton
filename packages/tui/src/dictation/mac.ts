/**
 * The microphone on macOS with nothing installed: an AudioToolbox queue through bun:ffi, which converts to 16 kHz
 * mono itself. A process of its own (`baton dictation-record`) that prints raw samples like sox does: macOS may hold
 * or end whoever asks for the microphone, and that must not be the terminal app.
 */

import { type Pointer, ptr } from "bun:ffi"
import { join } from "node:path"

const FRAMEWORK = (name: string) => `/System/Library/Frameworks/${name}.framework/${name}`
const RATE = 16_000
/** 50 ms. */
const BUFFER_BYTES = 1600
const BUFFERS = 6
/** A running microphone sends something all the time, silence included. */
const SILENT_MS = 3000
const UTF8 = 0x08000100
const SYSTEM = 1
/** A four-character code, as CoreAudio names its properties. */
export const code = (s: string): number => [...s].reduce((n, c) => (n << 8) | c.charCodeAt(0), 0) >>> 0

/** The command that records on this Mac; `args`: ["--device", name] or ["--list"]. */
export function macRecorderCommand(args: string[] = []): string[] {
  const compiled = !!process.env.BATON_TARGET || /\$bunfs|~BUN/.test(Bun.main)
  return compiled ? [process.execPath, "dictation-record", ...args] : [process.execPath, join(import.meta.dir, "mac-main.ts"), ...args]
}

/** AudioStreamBasicDescription: 16 kHz mono, packed signed 16-bit. */
export function streamFormat(): Uint8Array {
  const f = new Uint8Array(40)
  const v = new DataView(f.buffer)
  v.setFloat64(0, RATE, true)
  for (const [i, n] of [code("lpcm"), 4 | 8, 2, 1, 2, 1, 16, 0].entries()) v.setUint32(8 + i * 4, n, true)
  return f
}

function open() {
  const { dlopen, FFIType: T } = require("bun:ffi") as typeof import("bun:ffi")
  const cf = dlopen(FRAMEWORK("CoreFoundation"), {
    CFStringCreateWithCString: { args: [T.ptr, T.ptr, T.u32], returns: T.ptr },
    // a short string is no address but 64 bits of its own, which a JavaScript number would round
    CFStringGetCString: { args: [T.u64, T.ptr, T.i64, T.u32], returns: T.u8 },
    CFRunLoopGetCurrent: { args: [], returns: T.ptr },
    CFRunLoopRunInMode: { args: [T.ptr, T.f64, T.u8], returns: T.i32 },
  }).symbols
  const audio = dlopen(FRAMEWORK("CoreAudio"), {
    AudioObjectGetPropertyDataSize: { args: [T.u32, T.ptr, T.u32, T.ptr, T.ptr], returns: T.i32 },
    AudioObjectGetPropertyData: { args: [T.u32, T.ptr, T.u32, T.ptr, T.ptr, T.ptr], returns: T.i32 },
  }).symbols
  const queue = dlopen(FRAMEWORK("AudioToolbox"), {
    AudioQueueNewInput: { args: [T.ptr, T.ptr, T.ptr, T.ptr, T.ptr, T.u32, T.ptr], returns: T.i32 },
    AudioQueueAllocateBuffer: { args: [T.ptr, T.u32, T.ptr], returns: T.i32 },
    AudioQueueEnqueueBuffer: { args: [T.ptr, T.ptr, T.u32, T.ptr], returns: T.i32 },
    AudioQueueSetProperty: { args: [T.ptr, T.u32, T.ptr, T.u32], returns: T.i32 },
    AudioQueueStart: { args: [T.ptr, T.ptr], returns: T.i32 },
  }).symbols
  return { cf, audio, queue }
}
type Lib = ReturnType<typeof open>

const address = (selector: string, scope = "glob") => new Uint32Array([code(selector), code(scope), 0])

function property(l: Lib, object: number, selector: string, scope?: string): Uint8Array {
  const at = address(selector, scope)
  const size = new Uint32Array(1)
  if (l.audio.AudioObjectGetPropertyDataSize(object, ptr(at), 0, null, ptr(size)) !== 0 || !size[0]) return new Uint8Array()
  const out = new Uint8Array(size[0])
  return l.audio.AudioObjectGetPropertyData(object, ptr(at), 0, null, ptr(size), ptr(out)) === 0 ? out.subarray(0, size[0]) : new Uint8Array()
}

function words(l: Lib, object: number, selector: string): { ref: Uint8Array; text: string } {
  const ref = property(l, object, selector)
  if (ref.length < 8) return { ref, text: "" }
  const s = new DataView(ref.buffer).getBigUint64(0, true)
  const buf = new Uint8Array(1024)
  if (!s || !l.cf.CFStringGetCString(s, ptr(buf), BigInt(buf.length), UTF8)) return { ref, text: "" }
  return { ref, text: Buffer.from(buf).toString("utf8").split("\0")[0] as string }
}

/** Everything that can record. */
function microphones(l: Lib): { id: number; name: string }[] {
  const ids = property(l, SYSTEM, "dev#")
  return [...new Uint32Array(ids.buffer, 0, ids.length >> 2)]
    .filter((id) => property(l, id, "stm#", "inpt").length > 0)
    .map((id) => ({ id, name: words(l, id, "lnam").text }))
}

function check(status: number, what: string): void {
  if (status !== 0) throw new Error(`${what} (macOS error ${status})`)
}

async function record(l: Lib, device: string | undefined): Promise<never> {
  const { JSCallback, toArrayBuffer, read } = require("bun:ffi") as typeof import("bun:ffi")
  const mics = microphones(l)
  if (!mics.length) throw new Error("no microphone found")
  const text = (s: string) => l.cf.CFStringCreateWithCString(null, ptr(Buffer.from(`${s}\0`)), UTF8) as Pointer
  // a mode of our own: nothing else of this thread's run loop is run
  const mode = text("baton.dictation")
  let heard = 0
  const onSound = new JSCallback(
    (_user: Pointer, q: Pointer, buffer: Pointer) => {
      heard = performance.now()
      const n = read.u32(buffer, 16)
      const data = read.ptr(buffer, 8) as Pointer
      // a copy: the queue fills the buffer again
      if (n) process.stdout.write(new Uint8Array(toArrayBuffer(data, 0, n).slice(0)))
      l.queue.AudioQueueEnqueueBuffer(q, buffer, 0, null)
    },
    { args: ["ptr", "ptr", "ptr", "ptr", "u32", "ptr"], returns: "void" },
  )
  const out = new BigUint64Array(1)
  const format = streamFormat()
  check(l.queue.AudioQueueNewInput(ptr(format), onSound.ptr, null, l.cf.CFRunLoopGetCurrent(), mode, 0, ptr(out)), "the microphone could not be opened")
  const q = Number(out[0]) as Pointer
  if (device) {
    const mic =
      mics.find((m) => m.name === device) ?? (/^\d+$/.test(device) ? undefined : mics.find((m) => m.name.toLowerCase().includes(device.toLowerCase())))
    if (!mic) throw new Error(`no microphone called "${device}": there is ${mics.map((m) => m.name).join(", ")}`)
    check(l.queue.AudioQueueSetProperty(q, code("aqcd"), ptr(words(l, mic.id, "uid ").ref), 8), `"${mic.name}" could not be opened`)
  }
  for (let i = 0; i < BUFFERS; i++) {
    const b = new BigUint64Array(1)
    check(l.queue.AudioQueueAllocateBuffer(q, BUFFER_BYTES, ptr(b)), "no memory for the recording")
    check(l.queue.AudioQueueEnqueueBuffer(q, Number(b[0]) as Pointer, 0, null), "the recording could not start")
  }
  check(l.queue.AudioQueueStart(q, null), "the microphone could not be started")
  for (;;) {
    l.cf.CFRunLoopRunInMode(mode, 0.02, 0)
    // unplugged: without this it would wait for ever, unnoticed. (Before the first sound macOS may be asking for permission.)
    if (heard && performance.now() - heard > SILENT_MS) throw new Error("the microphone stopped sending sound")
    // lets what was printed go out, and signals in
    await new Promise((r) => setImmediate(r))
  }
}

/** `baton dictation-record [--list | --device name]`: raw samples on stdout until it is stopped. */
export async function recordOnMac(args: string[]): Promise<void> {
  // nobody listens any more: let go of the microphone
  process.stdout.on("error", () => process.exit(0))
  process.on("SIGINT", () => process.exit(0))
  try {
    const l = open()
    if (args[0] === "--list") {
      await Bun.write(
        Bun.stdout,
        microphones(l)
          .map((m) => `${m.name}\n`)
          .join(""),
      )
      return
    }
    await record(l, args[0] === "--device" ? args[1] : undefined)
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  }
}
