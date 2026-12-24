/**
 * The process that holds the speech model (`baton dictation-worker`): it loads the engine's C API through
 * bun:ffi, says when the model is ready, then answers one clip per line on stdin. A process of its own, so a
 * crash in native code can't take the daemon down, decoding never blocks it, and exiting gives the RAM back.
 * Audio only travels over its stdin: nothing is written to disk.
 */
import { CString, dlopen, FFIType, type Pointer, ptr } from "bun:ffi"

export interface WorkerJob {
  /** Paths: the onnxruntime library, the engine's C API library. */
  libs: [string, string]
  kind: "transducer" | "whisper"
  /** encoder, decoder, (joiner,) tokens */
  files: string[]
  /** Whisper's language hint; "" = detect. */
  language: string
  threads: number
}

/** Replies start with this: native libraries may print to stdout too. */
export const REPLY = "@baton "
export type WorkerReply = { ready: true } | { text: string } | { error: string }

// Offsets in SherpaOnnxOfflineRecognizerConfig (c-api.h of the pinned version, 64-bit). Everything not set
// stays zero, which the library reads as "default"; the buffer is larger than the struct on purpose.
const CONFIG_BYTES = 4096
const AT = {
  sampleRate: 0,
  featureDim: 4,
  transducer: [8, 16, 24],
  whisper: [48, 56],
  whisperLanguage: 64,
  whisperTask: 72,
  tokens: 104,
  threads: 112,
  provider: 120,
  modelType: 128,
}

export function recognizerConfig(job: WorkerJob): { config: Uint8Array; keep: Uint8Array[] } {
  const config = new Uint8Array(CONFIG_BYTES)
  const v = new DataView(config.buffer)
  const keep: Uint8Array[] = []
  const str = (at: number, s: string) => {
    const b = new TextEncoder().encode(`${s}\0`)
    keep.push(b)
    v.setBigUint64(at, BigInt(ptr(b)), true)
  }
  v.setInt32(AT.sampleRate, 16_000, true)
  v.setInt32(AT.featureDim, 80, true)
  v.setInt32(AT.threads, job.threads, true)
  str(AT.provider, "cpu")
  str(AT.tokens, job.files.at(-1) as string)
  if (job.kind === "transducer") {
    for (const [i, at] of AT.transducer.entries()) str(at, job.files[i] as string)
    str(AT.modelType, "nemo_transducer")
  } else {
    for (const [i, at] of AT.whisper.entries()) str(at, job.files[i] as string)
    str(AT.whisperLanguage, job.language)
    str(AT.whisperTask, "transcribe")
  }
  return { config, keep }
}

function load(job: WorkerJob): (pcm: Int16Array) => string {
  // by full path and first: Windows has an old onnxruntime.dll of its own in System32
  dlopen(job.libs[0], { OrtGetApiBase: { args: [], returns: FFIType.ptr } })
  const { symbols: api } = dlopen(job.libs[1], {
    SherpaOnnxCreateOfflineRecognizer: { args: [FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxCreateOfflineStream: { args: [FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxAcceptWaveformOffline: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.void },
    SherpaOnnxDecodeOfflineStream: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    SherpaOnnxGetOfflineStreamResultAsJson: { args: [FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxDestroyOfflineStreamResultJson: { args: [FFIType.ptr], returns: FFIType.void },
    SherpaOnnxDestroyOfflineStream: { args: [FFIType.ptr], returns: FFIType.void },
  })
  const { config, keep } = recognizerConfig(job)
  const recognizer = api.SherpaOnnxCreateOfflineRecognizer(ptr(config))
  if (!recognizer || !keep.length) throw new Error("the speech model could not be loaded")
  return (pcm) => {
    if (!pcm.length) return ""
    const samples = Float32Array.from(pcm, (s) => s / 32768)
    const stream = api.SherpaOnnxCreateOfflineStream(recognizer) as Pointer
    try {
      api.SherpaOnnxAcceptWaveformOffline(stream, 16_000, ptr(samples), samples.length)
      api.SherpaOnnxDecodeOfflineStream(recognizer, stream)
      const json = api.SherpaOnnxGetOfflineStreamResultAsJson(stream)
      if (!json) return ""
      const text = String((JSON.parse(new CString(json).toString()) as { text?: string }).text ?? "")
      api.SherpaOnnxDestroyOfflineStreamResultJson(json)
      return text.trim()
    } finally {
      api.SherpaOnnxDestroyOfflineStream(stream)
    }
  }
}

/** First stdin line: the WorkerJob; each further line: a clip's samples as base64. Ends with its stdin. */
export async function dictationWorker(): Promise<void> {
  const say = (r: WorkerReply) => process.stdout.write(`${REPLY}${JSON.stringify(r)}\n`)
  let transcribe: ((pcm: Int16Array) => string) | undefined
  for await (const line of console) {
    if (!line) continue
    try {
      if (!transcribe) {
        transcribe = load(JSON.parse(line) as WorkerJob)
        say({ ready: true })
        continue
      }
      const bytes = Uint8Array.from(Buffer.from(line, "base64"))
      say({ text: transcribe(new Int16Array(bytes.buffer, 0, bytes.length >> 1)) })
    } catch (e) {
      say({ error: e instanceof Error ? e.message : String(e) })
      // without a model there is nothing to answer with
      if (!transcribe) break
    }
  }
  process.exit(0)
}
