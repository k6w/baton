/**
 * Fetching the pinned engine and model, only ever called after the user agreed (service.ts). Files land in a
 * `partial-…` folder, are checked against their size and SHA-256 while they arrive, and the folder is renamed
 * into place once everything in it is right: what is there is complete, and a failed or cancelled download
 * leaves nothing behind.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { open, readFile, statfs } from "node:fs/promises"
import { join } from "node:path"
import type { EngineBuild, PinnedFile, SpeechModel } from "./catalog.ts"

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export class InstallError extends Error {}

/** A folder per version: a changed pin is a new folder. */
const engineDir = (dir: string, e: EngineBuild) => join(dir, `engine-${e.name.replace(/\.tgz$/, "")}`)
const modelDir = (dir: string, m: SpeechModel) => join(dir, `model-${m.id}-${(m.files[0] as PinnedFile).sha256.slice(0, 8)}`)

const sizeOf = (p: string) => {
  try {
    return statSync(p).size
  } catch {
    return -1
  }
}

/** The engine's library paths, when installed. */
export function installedEngine(dir: string, e: EngineBuild): [string, string] | undefined {
  const [a, b] = e.libs.map((l) => join(engineDir(dir, e), l)) as [string, string]
  return existsSync(a) && existsSync(b) ? [a, b] : undefined
}

/** The model's file paths, when all are there in full. */
export function installedModel(dir: string, m: SpeechModel): string[] | undefined {
  const files = m.files.map((f) => join(modelDir(dir, m), f.name))
  return files.every((p, i) => sizeOf(p) === m.files[i]?.bytes) ? files : undefined
}

export const missingBytes = (dir: string, e: EngineBuild, m: SpeechModel): number =>
  (installedEngine(dir, e) ? 0 : e.bytes) + (installedModel(dir, m) ? 0 : m.files.reduce((n, f) => n + f.bytes, 0))

/**
 * Free space by `statfs`. Bun 1.3 reads its fields shifted on Intel Macs, with a block size of 0: then it isn't known,
 * and a disk that is really full fails the download when it is written.
 */
export const freeBytes = (s: { bsize: number; bavail: number }): number => (s.bsize > 0 ? s.bavail * s.bsize : Number.POSITIVE_INFINITY)

export interface InstallOptions {
  dir: string
  engine: EngineBuild
  model: SpeechModel
  signal: AbortSignal
  onProgress: (done: number, total: number) => void
  fetch?: Fetch
  /** Between attempts (tests: 0). */
  retryMs?: number
}

export async function install(o: InstallOptions): Promise<void> {
  mkdirSync(o.dir, { recursive: true, mode: 0o700 })
  sweep(o.dir)
  const total = missingBytes(o.dir, o.engine, o.model)
  const free = await statfs(o.dir).then(freeBytes, () => Number.POSITIVE_INFINITY)
  // the engine unpacks to about three times its archive
  const needed = total + o.engine.bytes * 3
  if (free < needed) throw new InstallError(`not enough disk space in ${o.dir}: ${mb(needed)} needed, ${mb(free)} free`)
  let before = 0
  const step = async (final: string, files: PinnedFile[], finish?: (tmp: string) => Promise<void>) => {
    const tmp = join(o.dir, `partial-${crypto.randomUUID()}`)
    mkdirSync(tmp, { mode: 0o700 })
    try {
      for (const f of files) {
        await download(f, join(tmp, f.name), o, (n) => o.onProgress(before + n, total))
        before += f.bytes
      }
      await finish?.(tmp)
      o.signal.throwIfAborted()
      // incomplete (a file was deleted by hand), or another project's daemon was faster
      rmSync(final, { recursive: true, force: true })
      renameSync(tmp, final)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  if (!installedEngine(o.dir, o.engine))
    await step(engineDir(o.dir, o.engine), [o.engine], async (tmp) => {
      const tgz = join(tmp, o.engine.name)
      for (const [name, data] of unpack(await readFile(tgz), o.engine.libs)) writeFileSync(join(tmp, name), data, { mode: 0o755 })
      rmSync(tgz)
    })
  if (!installedModel(o.dir, o.model)) await step(modelDir(o.dir, o.model), o.model.files)
}

/** Everything dictation downloaded; its own folders only. */
export function uninstall(dir: string): number {
  let freed = 0
  for (const name of list(dir)) {
    if (!/^(engine|model|partial)-/.test(name)) continue
    for (const f of list(join(dir, name))) freed += Math.max(0, sizeOf(join(dir, name, f)))
    rmSync(join(dir, name), { recursive: true, force: true })
  }
  return freed
}

/** Remove what a crash left: unfinished downloads after a day, a custom command's audio after an hour. */
export function sweep(dir: string, now = Date.now()): void {
  for (const name of list(dir)) {
    const maxAge = name.startsWith("partial-") ? 86_400_000 : name.startsWith("clip-") ? 3_600_000 : undefined
    if (maxAge === undefined) continue
    try {
      if (now - statSync(join(dir, name)).mtimeMs > maxAge) rmSync(join(dir, name), { recursive: true, force: true })
    } catch {}
  }
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export const mb = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`

const ATTEMPTS = 4
/** No byte for this long: the connection is dead. */
const STALL_MS = 45_000

/** One file, resumed where a dropped connection left it; the hash covers every byte written. */
async function download(f: PinnedFile, to: string, o: InstallOptions, onBytes: (n: number) => void): Promise<void> {
  const get: Fetch = o.fetch ?? fetch
  let hash = new Bun.CryptoHasher("sha256")
  let done = 0
  const file = await open(to, "w", 0o600)
  try {
    for (let attempt = 1; done < f.bytes; attempt++) {
      o.signal.throwIfAborted()
      const stall = new AbortController()
      let timer = setTimeout(() => stall.abort(), STALL_MS)
      try {
        const r = await get(f.url, { signal: AbortSignal.any([o.signal, stall.signal]), ...(done ? { headers: { Range: `bytes=${done}-` } } : {}) })
        if (!r.ok || !r.body) throw new HttpError(r.status, new URL(f.url).host)
        if (done && r.status !== 206) {
          // the server starts over
          hash = new Bun.CryptoHasher("sha256")
          done = 0
        }
        for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
          clearTimeout(timer)
          timer = setTimeout(() => stall.abort(), STALL_MS)
          if (done + chunk.byteLength > f.bytes) throw new InstallError(`${f.name} is larger than expected: not the pinned file, so it was deleted`)
          await file.write(chunk, 0, chunk.byteLength, done)
          hash.update(chunk)
          done += chunk.byteLength
          onBytes(done)
        }
        if (done < f.bytes) throw new Error("the connection closed early")
      } catch (e) {
        o.signal.throwIfAborted()
        if (e instanceof InstallError || (e instanceof HttpError && e.final)) throw e
        if (attempt >= ATTEMPTS)
          throw new InstallError(`could not download ${f.name} from ${new URL(f.url).host}: ${stall.signal.aborted ? "no data arrived" : (e as Error).message}`)
        await Bun.sleep((o.retryMs ?? 1000) * attempt)
      } finally {
        clearTimeout(timer)
      }
    }
  } finally {
    await file.close()
  }
  if (hash.digest("hex") !== f.sha256) throw new InstallError(`${f.name} failed its SHA-256 check: not the pinned file, so it was deleted`)
}

class HttpError extends Error {
  /** Asking again won't help. */
  readonly final: boolean
  constructor(status: number, host: string) {
    super(`${host} answered HTTP ${status}`)
    this.final = status >= 400 && status < 500 && status !== 408 && status !== 429
  }
}

/** The named members of an npm .tgz (`package/<name>`); nothing else in the archive is written anywhere. */
export function unpack(tgz: Uint8Array, names: readonly string[]): Map<string, Uint8Array> {
  const tar = Bun.gunzipSync(new Uint8Array(tgz))
  const text = (at: number, n: number) =>
    Buffer.from(tar.buffer, tar.byteOffset + at, n)
      .toString("utf8")
      .split("\0")[0] as string
  const out = new Map<string, Uint8Array>()
  for (let at = 0; at + 512 <= tar.length; ) {
    const name = text(at, 100)
    if (!name) break
    const size = Number.parseInt(text(at + 124, 12).trim() || "0", 8)
    const want = names.find((n) => name === `package/${n}`)
    if (want) out.set(want, tar.subarray(at + 512, at + 512 + size))
    at += 512 + Math.ceil(size / 512) * 512
  }
  const missing = names.find((n) => !out.has(n))
  if (missing) throw new InstallError(`the engine archive has no ${missing}`)
  return out
}
