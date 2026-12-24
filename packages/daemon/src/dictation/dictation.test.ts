/** The dictation service with a fake engine and small pinned files served by a fake fetch: consent, checks, limits, the alternatives. */
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import { SPEECH_RATE, speechWav } from "@batonsh/protocol"
import { AudioError, readWav, splitSpeech } from "./audio.ts"
import { ENGINES, type EngineBuild, MODELS, type ModelId, type PinnedFile, type SpeechModel } from "./catalog.ts"
import { type SpeechEngine, startEngine } from "./engine.ts"
import { type Fetch, freeBytes, sweep, unpack } from "./install.ts"
import { Dictation, type DictationConfig, type DictationDeps, tidy } from "./service.ts"
import { recognizerConfig, type WorkerJob } from "./worker.ts"

const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex")
const bytes = (s: string) => new TextEncoder().encode(s)

/** `seconds` of a 220 Hz tone, with a pause at `quiet` (seconds). */
function tone(seconds: number, quiet?: [number, number]): Int16Array {
  return Int16Array.from({ length: Math.round(seconds * SPEECH_RATE) }, (_, i) => {
    const t = i / SPEECH_RATE
    return quiet && t >= quiet[0] && t < quiet[1] ? 0 : Math.round(8000 * Math.sin(2 * Math.PI * 220 * t))
  })
}

function tgz(files: Record<string, Uint8Array>): Uint8Array {
  const blocks: Uint8Array[] = []
  for (const [name, data] of Object.entries(files)) {
    const h = Buffer.alloc(512)
    h.write(name, 0)
    h.write(`${data.length.toString(8).padStart(11, "0")} `, 124)
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return Bun.gzipSync(new Uint8Array(Buffer.concat(blocks)))
}

const archive = tgz({ "package/rt.lib": bytes("runtime"), "package/evil.js": bytes("nope"), "package/api.lib": bytes("the api") })
const weights = bytes("w".repeat(5000))
const tokens = bytes("tokens")
const pin = (name: string, b: Uint8Array): PinnedFile => ({ name, url: `https://files.test/${name}`, bytes: b.length, sha256: sha(b) })
const engines: Record<string, EngineBuild> = { "test-x": { ...pin("engine.tgz", archive), libs: ["rt.lib", "api.lib"] } }
const files = [pin("weights.bin", weights), pin("tokens.txt", tokens)]
const models = Object.fromEntries(Object.values(MODELS).map((m) => [m.id, { ...m, files }])) as Record<ModelId, SpeechModel>
const served: Record<string, Uint8Array> = { "engine.tgz": archive, "weights.bin": weights, "tokens.txt": tokens }
const body = (b: Uint8Array) => new Uint8Array(b)

interface Rig {
  d: Dictation
  dir: string
  asked: string[]
  jobs: WorkerJob[]
  heard: number[]
  stopped: () => number
}
const rigs: Rig[] = []
afterEach(() => {
  for (const r of rigs.splice(0)) r.d.stop()
})

function rig(config: Partial<DictationConfig> = {}, over: Partial<DictationDeps> = {}): Rig {
  const dir = join(mkdtempSync(join(tmpdir(), "baton-dict-")), "dictation")
  const asked: string[] = []
  const jobs: WorkerJob[] = []
  const heard: number[] = []
  let stopped = 0
  const conf = { ...BatonConfig.parse({}).dictation, ...config }
  const d = new Dictation({
    config: () => conf,
    dir,
    platform: "test-x",
    engines,
    models,
    retryMs: 0,
    fetch: async (url) => {
      const name = String(url).split("/").at(-1) as string
      asked.push(name)
      return new Response(body(served[name] as Uint8Array))
    },
    start: (job): SpeechEngine => {
      jobs.push(job)
      return {
        ready: Promise.resolve(),
        gone: Promise.resolve(),
        dead: false,
        transcribe: async (pcm) => {
          heard.push(pcm.length)
          return ` part ${heard.length}`
        },
        stop: () => void stopped++,
      }
    },
    ...over,
  })
  const r = { d, dir, asked, jobs, heard, stopped: () => stopped }
  rigs.push(r)
  return r
}
async function setUp(r: Rig) {
  r.d.setup({ consent: true })
  await r.d.settled()
  expect(r.d.status()).toMatchObject({ state: "ready" })
}
/** What a download left behind (not the chosen model's name, nor that dictation was announced). */
const left = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n !== "model" && n !== "seen") : [])

describe("setup", () => {
  test("nothing is fetched before the user agrees; the offer says what, from where and how big", async () => {
    const r = rig()
    const s = r.d.status()
    expect(s).toMatchObject({ state: "setup", engine: "local", where: "this machine", model: { id: "parakeet" } })
    expect(s.offer?.models.map((m) => m.id)).toEqual(["parakeet", "whisper-small", "whisper-base"])
    expect(s.offer?.models[0]).toMatchObject({ bytes: archive.length + weights.length + tokens.length, hosts: ["files.test"] })
    expect(() => r.d.setup({ consent: false })).toThrow(/consent/)
    expect(() => r.d.setup({} as { consent: boolean })).toThrow(/consent/)
    await expect(r.d.transcribe(speechWav(tone(1)))).rejects.toThrow(/isn't set up/)
    r.d.warm()
    expect(r.asked).toEqual([])
    expect(r.jobs).toEqual([])
    expect(left(r.dir)).toEqual([])
  })

  test("after a yes: downloaded, checked, unpacked (only the named libraries), and usable", async () => {
    const r = rig()
    expect(r.d.setup({ consent: true, model: "whisper-base" }).state).toBe("installing")
    await r.d.settled()
    expect(r.d.status()).toMatchObject({ state: "ready", model: { id: "whisper-base" } })
    const engine = left(r.dir).find((n) => n.startsWith("engine-")) as string
    expect(readdirSync(join(r.dir, engine)).sort()).toEqual(["api.lib", "rt.lib"])
    expect(readFileSync(join(r.dir, engine, "api.lib"), "utf8")).toBe("the api")
    expect(await r.d.transcribe(speechWav(tone(1)))).toBe("part 1")
    expect(r.jobs[0]).toMatchObject({ kind: "whisper", language: "" })
    // offline from here on: nothing is asked for again
    const n = r.asked.length
    expect(r.d.setup({ consent: true }).state).toBe("ready")
    expect(r.asked.length).toBe(n)
    expect((await r.d.remove()).freed).toBeGreaterThan(5000)
    expect(left(r.dir)).toEqual([])
    expect(r.d.status().state).toBe("setup")
  })

  test("changing the model: the old one works until the new one is there, and stays when the download fails", async () => {
    let offline = false
    let open: () => void = () => {}
    let gate = Promise.resolve()
    // each model has files of its own here
    const own = Object.fromEntries(Object.values(models).map((m) => [m.id, { ...m, files: [pin(`${m.id}.bin`, bytes(m.id)), pin("tokens.txt", tokens)] }]))
    const r = rig(
      {},
      {
        models: own as Record<ModelId, SpeechModel>,
        fetch: async (url) => {
          await gate
          if (offline) throw new Error("offline")
          const name = url.split("/").at(-1) as string
          return new Response(body(served[name] ?? bytes(name.replace(".bin", ""))))
        },
      },
    )
    await setUp(r)
    const wav = speechWav(tone(0.5))
    expect(r.d.status()).toMatchObject({ model: { id: "parakeet" }, offer: { models: [{ bytes: 0, hosts: [] }, { bytes: 13 + tokens.length }, {}] } })

    offline = true
    r.d.setup({ consent: true, model: "whisper-small" })
    await r.d.settled()
    expect(r.d.status()).toMatchObject({ state: "ready", model: { id: "parakeet" }, error: expect.stringContaining("offline") })

    offline = false
    gate = new Promise((done) => {
      open = done
    })
    expect(r.d.setup({ consent: true, model: "whisper-small" })).toMatchObject({ state: "ready", model: { id: "parakeet" }, progress: { done: 0 } })
    await r.d.transcribe(wav)
    open()
    await r.d.settled()
    const s = r.d.status()
    expect(s).toMatchObject({ state: "ready", model: { id: "whisper-small" } })
    expect([s.error, s.progress]).toEqual([undefined, undefined])
    await r.d.transcribe(wav)
    // both are here now: going back downloads nothing
    offline = true
    expect(r.d.setup({ consent: true, model: "parakeet" })).toMatchObject({ state: "ready", model: { id: "parakeet" } })
    await r.d.transcribe(wav)
    expect(r.jobs.map((j) => j.kind)).toEqual(["transducer", "whisper", "transducer"])
  })

  test("a no is remembered for every project until setup; what is installed is never declined", async () => {
    const r = rig()
    expect(r.d.status().declined).toBeUndefined()
    expect(r.d.decline()).toMatchObject({ state: "setup", declined: true, offer: { models: expect.any(Array) } })
    // another project's daemon, or the next version: it is on disk, and deleting downloads keeps it
    const other = rig({}, { dir: r.dir })
    await other.d.remove()
    expect(other.d.status().declined).toBe(true)
    // your own command needs no download, so there is nothing to have declined
    expect(rig({ command: "x {file}" }, { dir: r.dir }).d.status()).toMatchObject({ state: "ready" })
    expect(r.asked).toEqual([])
    await setUp(other)
    expect(r.d.status().declined).toBeUndefined()
    expect(r.d.decline()).toMatchObject({ state: "ready" })
    // removed later: offered again, as for anybody else
    await r.d.remove()
    expect(r.d.status()).toMatchObject({ state: "setup" })
    expect(r.d.status().declined).toBeUndefined()
  })

  test("news until somebody was told: by a client, a no, or setting it up; then never again", async () => {
    const r = rig()
    expect(r.d.status().news).toBe(true)
    r.d.seen()
    // another project's daemon, or the next version
    expect(rig({}, { dir: r.dir }).d.status()).toMatchObject({ state: "setup" })
    expect(rig({}, { dir: r.dir }).d.status().news).toBeUndefined()
    const no = rig()
    no.d.decline()
    expect(no.d.status()).toMatchObject({ declined: true })
    expect(no.d.status().news).toBeUndefined()
    const yes = rig()
    await setUp(yes)
    await yes.d.remove()
    expect(yes.d.status()).toMatchObject({ state: "setup" })
    expect(yes.d.status().news).toBeUndefined()
    expect(rig({ enabled: false }).d.status().news).toBeUndefined()
  })

  test("a model named in the config is the only one offered", async () => {
    const r = rig({ model: "whisper-base" })
    expect(r.d.status().offer?.models.map((m) => m.id)).toEqual(["whisper-base"])
    await setUp(r)
    expect(r.d.status().offer).toBeUndefined()
    expect(() => r.d.setup({ consent: true, model: "parakeet" })).toThrow(/change it there/)
  })

  test("free disk space: a full disk is 0, a reading that can't be right (Bun on Intel Macs) is not", () => {
    expect(freeBytes({ bsize: 4096, bavail: 27_369_790 })).toBe(112_106_659_840)
    expect(freeBytes({ bsize: 4096, bavail: 0 })).toBe(0)
    expect(freeBytes({ bsize: 0, bavail: 85_112_822 })).toBe(Number.POSITIVE_INFINITY)
  })

  test("a file that isn't the pinned one is refused and deleted", async () => {
    for (const bad of [bytes("x".repeat(5000)), bytes("w".repeat(5001))]) {
      const r = rig(
        {},
        {
          fetch: async (url) => new Response(body(String(url).endsWith("weights.bin") ? bad : (served[String(url).split("/").at(-1) as string] as Uint8Array))),
        },
      )
      r.d.setup({ consent: true })
      await r.d.settled()
      const s = r.d.status()
      expect(s.state).toBe("setup")
      expect(s.error).toMatch(/weights\.bin (failed its SHA-256 check|is larger than expected)/)
      // the engine was fine and stays; nothing of the model does
      expect(left(r.dir).filter((n) => !n.startsWith("engine-"))).toEqual([])
      await expect(r.d.transcribe(speechWav(tone(1)))).rejects.toThrow(/isn't set up/)
    }
  })

  test("a dropped connection goes on where it stopped; a 404 is not retried; cancelling leaves nothing", async () => {
    const ranges: (string | undefined)[] = []
    const flaky: Fetch = async (url, init) => {
      const name = url.split("/").at(-1) as string
      if (name !== "weights.bin") return new Response(body(served[name] as Uint8Array))
      const range = (init.headers as Record<string, string> | undefined)?.Range
      ranges.push(range)
      if (!range) return new Response(body(weights.subarray(0, 2000)))
      return new Response(body(weights.subarray(Number(/\d+/.exec(range)?.[0]))), { status: 206 })
    }
    const a = rig({}, { fetch: flaky })
    await setUp(a)
    expect(ranges).toEqual([undefined, "bytes=2000-"])

    let tries = 0
    const gone: Fetch = async () => {
      tries++
      return new Response("gone", { status: 404 })
    }
    const b = rig({}, { fetch: gone })
    b.d.setup({ consent: true })
    await b.d.settled()
    expect(tries).toBe(1)
    expect(b.d.status().error).toContain("HTTP 404")

    const c = rig({}, { fetch: (_u, init) => new Promise((_, no) => init.signal?.addEventListener("abort", () => no(new Error("aborted")))) })
    c.d.setup({ consent: true })
    await Bun.sleep(20)
    expect(c.d.cancelSetup()).toBe(true)
    await c.d.settled()
    expect(c.d.status()).toMatchObject({ state: "setup", error: "download cancelled" })
    expect(left(c.dir)).toEqual([])
  })

  test("no engine for this platform, or switched off: says so", () => {
    expect(rig({}, { platform: "sunos-sparc" }).d.status()).toMatchObject({ state: "unsupported" })
    const off = rig({ enabled: false })
    expect(off.d.status().state).toBe("off")
    expect(() => off.d.setup({ consent: true })).toThrow(/switched off/)
  })

  test("the real catalog is pinned: exact versions, sizes and hashes over https", () => {
    const all = [...Object.values(ENGINES), ...Object.values(MODELS).flatMap((m) => m.files)]
    expect(Object.keys(ENGINES).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"])
    for (const f of all) {
      expect(f.url).toMatch(/^https:\/\/(registry\.npmjs\.org\/.+-\d+\.\d+\.\d+\.tgz|huggingface\.co\/.+\/resolve\/[0-9a-f]{40}\/.+)$/)
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(f.bytes).toBeGreaterThan(1000)
    }
  })

  test("an archive without the library is an error, and what a crash left is swept", () => {
    expect(() => unpack(archive, ["other.lib"])).toThrow(/has no other\.lib/)
    const dir = mkdtempSync(join(tmpdir(), "baton-sweep-"))
    for (const n of ["partial-old", "partial-new", "clip-old", "model-keep"]) mkdirSync(join(dir, n))
    const old = new Date(Date.now() - 2 * 86_400_000)
    for (const n of ["partial-old", "clip-old", "model-keep"]) utimesSync(join(dir, n), old, old)
    sweep(dir)
    expect(readdirSync(dir).sort()).toEqual(["model-keep", "partial-new"])
  })
})

describe("recordings", () => {
  test("only 16 kHz mono 16-bit WAV, no longer than allowed", () => {
    const pcm = tone(1)
    expect(readWav(speechWav(pcm), 5)).toEqual(pcm)
    const stereo = speechWav(pcm)
    stereo[22] = 2
    for (const [wav, why] of [
      [bytes("hello"), /not a WAV/],
      [new Uint8Array(100), /not a WAV/],
      [stereo, /16 kHz mono/],
      [speechWav(tone(6)), /longer than 5 s/],
      [speechWav(pcm).subarray(0, 36), /not a WAV/],
    ] as const)
      expect(() => readWav(wav, 5)).toThrow(why)
    // a header that promises more than there is
    const lying = speechWav(pcm)
    new DataView(lying.buffer).setUint32(40, 0xffffffff, true)
    expect(readWav(lying, 5).length).toBe(pcm.length)
  })

  test("silence is not sent to the model, long clips are cut in a pause", async () => {
    const r = rig()
    await setUp(r)
    await expect(r.d.transcribe(speechWav(new Int16Array(SPEECH_RATE)))).rejects.toThrow(AudioError)
    expect(r.heard).toEqual([])
    const parts = splitSpeech(tone(40, [22, 22.5]))
    expect(parts.length).toBe(2)
    const cut = (parts[0] as Int16Array).length / SPEECH_RATE
    expect(cut).toBeGreaterThan(22)
    expect(cut).toBeLessThan(22.5)
    expect(await r.d.transcribe(speechWav(tone(40, [22, 22.5])))).toBe("part 1 part 2")
    expect(r.heard.reduce((a, b) => a + b)).toBe(40 * SPEECH_RATE)
  })

  test("one at a time, and a full queue is refused", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let running = 0
    let most = 0
    const r = rig(
      {},
      {
        start: () => ({
          ready: Promise.resolve(),
          gone: Promise.resolve(),
          dead: false,
          stop: () => {},
          transcribe: async () => {
            most = Math.max(most, ++running)
            await gate
            running--
            return "ok"
          },
        }),
      },
    )
    await setUp(r)
    const wav = speechWav(tone(0.5))
    const four = [1, 2, 3, 4].map(() => r.d.transcribe(wav))
    await expect(r.d.transcribe(wav)).rejects.toThrow(/busy/)
    release()
    expect(await Promise.all(four)).toEqual(["ok", "ok", "ok", "ok"])
    expect(most).toBe(1)
  })

  test("the model leaves memory when idle and comes back for the next clip; a new language restarts it", async () => {
    const r = rig({ model: "whisper-small", keep_warm_s: 0.05 as number, language: "pt-BR" })
    await setUp(r)
    r.d.warm()
    await r.d.transcribe(speechWav(tone(0.5)))
    expect(r.jobs.length).toBe(1)
    expect(r.jobs[0]?.language).toBe("pt")
    await Bun.sleep(200)
    expect(r.stopped()).toBe(1)
    await r.d.transcribe(speechWav(tone(0.5)))
    expect(r.jobs.length).toBe(2)
  })

  test("what comes back is one plain line, without the notes models write for noise", () => {
    expect(tidy(" Fix\nthe \u001b[31mbug\u0007 \t please ")).toBe("Fix the [31mbug please")
    expect(tidy("[BLANK_AUDIO]")).toBe("")
    expect(tidy("(music) [noise]")).toBe("")
    expect(tidy("call f(x) now")).toBe("call f(x) now")
  })
})

describe("your own speech-to-text", () => {
  test("a command gets the WAV as a file, which is deleted whatever happens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "baton-cmd-"))
    const script = join(dir, "stt.ts").replaceAll("\\", "/")
    const seen = join(dir, "seen.txt").replaceAll("\\", "/")
    writeFileSync(
      script,
      `const [file, lang, mode] = process.argv.slice(2)
       const b = await Bun.file(file).bytes()
       await Bun.write(${JSON.stringify(seen)}, file)
       if (mode === "fail") { console.error("no model here"); process.exit(3) }
       console.log("heard", b.length, "bytes in", lang)`,
    )
    const bun = process.execPath.replaceAll("\\", "/")
    const wav = speechWav(tone(1))
    const ok = rig({ command: `"${bun}" "${script}" {file} {language}`, language: "de" })
    expect(ok.d.status()).toMatchObject({ state: "ready", engine: "command", where: "your own command" })
    expect(await ok.d.transcribe(wav)).toBe(`heard ${wav.length} bytes in de`)
    expect(existsSync(readFileSync(seen, "utf8"))).toBe(false)
    expect(left(ok.dir)).toEqual([])
    for (const q of ['"', "'"]) expect(await rig({ command: `"${bun}" "${script}" ${q}{file}${q} en` }).d.transcribe(wav)).toContain(`heard ${wav.length}`)
    const bad = rig({ command: `"${bun}" "${script}" {file} {language} fail` })
    await expect(bad.d.transcribe(wav)).rejects.toThrow(/exit code 3.*no model here/)
    expect(existsSync(readFileSync(seen, "utf8"))).toBe(false)
    expect(left(bad.dir)).toEqual([])
    expect(ok.asked).toEqual([])
  }, 30_000)

  test("an OpenAI-compatible endpoint gets the recording and the key; a redirect is refused", async () => {
    let got: { auth: string | null; model: unknown; language: unknown; size: number } | undefined
    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const path = new URL(req.url).pathname
        if (path === "/moved/audio/transcriptions") return Response.redirect("/v1/audio/transcriptions", 307)
        if (path === "/broke/audio/transcriptions") return Response.json({ error: { message: "quota used up" } }, { status: 429 })
        const f = await req.formData()
        got = { auth: req.headers.get("authorization"), model: f.get("model"), language: f.get("language"), size: (f.get("file") as File).size }
        return Response.json({ text: "from the endpoint" })
      },
    })
    try {
      const at = `http://127.0.0.1:${srv.port}`
      const real = { fetch: undefined } as Partial<DictationDeps>
      const wav = speechWav(tone(1))
      const r = rig({ endpoint: `${at}/v1/`, api_key: "sk-test", language: "fr" }, real)
      expect(r.d.status()).toMatchObject({ state: "ready", engine: "endpoint", where: `127.0.0.1:${srv.port}` })
      expect(await r.d.transcribe(wav)).toBe("from the endpoint")
      expect(got).toEqual({ auth: "Bearer sk-test", model: "whisper-1", language: "fr", size: wav.length })
      got = undefined
      await expect(rig({ endpoint: `${at}/moved` }, real).d.transcribe(wav)).rejects.toThrow()
      expect(got).toBeUndefined()
      await expect(rig({ endpoint: `${at}/broke` }, real).d.transcribe(wav)).rejects.toThrow(/HTTP 429: quota used up/)
    } finally {
      srv.stop(true)
    }
  })
})

describe("the model's process", () => {
  const job: WorkerJob = { libs: ["rt", "api"], kind: "transducer", files: ["e", "d", "j", "t"], language: "", threads: 2 }

  test("answers in order; noise on stdout is ignored; a crash fails what was waiting", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "baton-worker-")), "fake.ts")
    writeFileSync(
      file,
      `let n = 0
       for await (const line of console) {
         if (n === 0) console.log("onnx says hi\\n@baton " + JSON.stringify({ ready: true }))
         else if (n === 3) { console.error("bad alloc"); process.exit(7) }
         else console.log("@baton " + JSON.stringify({ text: "clip " + n + " " + Buffer.from(line, "base64").length }))
         n++
       }`,
    )
    const e = startEngine(job, [process.execPath, file])
    await e.ready
    expect(await Promise.all([e.transcribe(new Int16Array(10)), e.transcribe(new Int16Array(20).subarray(5))])).toEqual(["clip 1 20", "clip 2 30"])
    await expect(e.transcribe(new Int16Array(1))).rejects.toThrow(/exit code 7.*bad alloc/)
    expect(e.dead).toBe(true)
    await expect(e.transcribe(new Int16Array(1))).rejects.toThrow(/stopped/)
  }, 30_000)

  test("the real worker says why it can't load a missing library", async () => {
    const e = startEngine({ ...job, libs: ["/nowhere/rt.lib", "/nowhere/api.lib"] })
    await expect(e.ready).rejects.toThrow(/open library|dlopen|load/i)
    await e.gone
  }, 30_000)

  test("the engine's config: numbers and strings where the pinned header has them", () => {
    const { config, keep } = recognizerConfig(job)
    const v = new DataView(config.buffer)
    expect([v.getInt32(0, true), v.getInt32(4, true), v.getInt32(112, true)]).toEqual([16_000, 80, 2])
    const set = (c: Uint8Array) => {
      const d = new DataView(c.buffer)
      return [...Array(c.length / 8).keys()].map((i) => i * 8).filter((at) => at !== 0 && at !== 112 && d.getBigUint64(at, true) !== 0n)
    }
    expect(set(config)).toEqual([8, 16, 24, 104, 120, 128])
    expect(set(recognizerConfig({ ...job, kind: "whisper", files: ["e", "d", "t"] }).config)).toEqual([48, 56, 64, 72, 104, 120])
    expect(keep.map((b) => new TextDecoder().decode(b))).toEqual(["cpu\0", "t\0", "e\0", "d\0", "j\0", "nemo_transducer\0"])
  })
})
