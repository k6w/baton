/** The page's side of dictation: `/api/dictate…`. Routes and who may call them are in remote.ts. */
import type { DictationStatus } from "@batonsh/protocol"
import { AudioError } from "./audio.ts"
import { type Dictation, DictationUnavailable, MAX_LIVE_BYTES } from "./service.ts"

const SETUP_REFUSAL =
  'Dictation needs a one-time download on the computer running Baton: start it there (/dictate in the terminal, or its own browser), or set [remote] full_control = "all".'

const DECLINED = "Voice dictation isn’t installed on the computer running Baton. To install it, run there: baton dictation install"

/** GET /api/dictate: `canSetup` = this browser may start the download. */
export function webStatus(d: Dictation, full: boolean): DictationStatus & { canSetup: boolean; why?: string } {
  const s = d.status()
  return { ...s, canSetup: full, ...(!full && s.state === "setup" ? { why: s.declined ? DECLINED : SETUP_REFUSAL } : {}) }
}

export interface Reply {
  status: number
  body: Record<string, unknown>
}
const no = (status: number, error: string, more: Record<string, unknown> = {}): Reply => ({ status, body: { ok: false, error, ...more } })

/** POST /api/dictate/setup: `{consent: true, model?}` starts the download, `{cancel: true}` stops it, `{seen: true}` ends the one-time notice. */
export function webSetup(d: Dictation, body: Record<string, unknown>, full: boolean): Reply {
  if (!full) return no(403, SETUP_REFUSAL, { refused: true })
  if (body.cancel === true) return { status: 200, body: { ok: d.cancelSetup() } }
  if (body.seen === true) {
    d.seen()
    return { status: 200, body: { ok: true } }
  }
  if (body.consent !== true) return no(400, "dictation downloads nothing without your consent (send consent: true)")
  return { status: 200, body: { ok: true, ...d.setup({ consent: true, ...(typeof body.model === "string" ? { model: body.model } : {}) }) } }
}

/** POST /api/dictate: the body is the WAV itself. */
export async function webTranscribe(d: Dictation, req: Request): Promise<Reply> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase()
  if (type !== "audio/wav" && type !== "audio/x-wav" && type !== "audio/wave") return no(415, "send a WAV recording (content-type: audio/wav)")
  const max = d.maxBytes
  const wav = Number(req.headers.get("content-length") ?? 0) > max ? undefined : await readUpTo(req, max)
  if (!wav) return no(413, `the recording is too long: ${d.status().maxSeconds} s at most (dictation.max_seconds)`)
  try {
    return { status: 200, body: { ok: true, text: await d.transcribe(wav) } }
  } catch (e) {
    return failed(e)
  }
}

function failed(e: unknown): Reply {
  const message = e instanceof Error ? e.message : String(e)
  if (e instanceof AudioError) return no(400, message)
  if (e instanceof DictationUnavailable) return no(e.reason === "busy" ? 429 : 409, message, { reason: e.reason })
  return no(502, message)
}

/** POST /api/dictate/live?id=…&at=…[&done=1|&cancel=1]: the body is what was recorded since the last one, as bare 16-bit samples. */
export async function webLive(d: Dictation, req: Request, q: URLSearchParams): Promise<Reply> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase()
  if (type !== "application/octet-stream") return no(415, "send 16 kHz mono 16-bit samples (content-type: application/octet-stream)")
  const id = q.get("id") ?? ""
  const at = Number(q.get("at") || Number.NaN)
  if (!/^[\w-]{8,64}$/.test(id) || !Number.isSafeInteger(at) || at < 0) return no(400, "id and at are needed")
  const pcm = await readUpTo(req, MAX_LIVE_BYTES)
  if (!pcm) return no(413, "too much sound in one request")
  try {
    return { status: 200, body: { ok: true, ...(await d.live({ id, at, pcm, done: q.get("done") === "1", cancel: q.get("cancel") === "1" })) } }
  } catch (e) {
    return failed(e)
  }
}

/**
 * The body, or undefined when it is larger than `max`. A moderate overrun is still read (and thrown away): an
 * answer in the middle of an upload would spoil the connection for the next request.
 */
async function readUpTo(req: Request, max: number): Promise<Uint8Array | undefined> {
  if (!req.body) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = req.body.getReader()
  for (;;) {
    const r = await reader.read()
    if (r.done) return size > max ? undefined : Buffer.concat(chunks)
    size += r.value.byteLength
    if (size <= max) chunks.push(r.value)
    else chunks.length = 0
    if (size > max * 4) {
      await reader.cancel().catch(() => {})
      return undefined
    }
  }
}
