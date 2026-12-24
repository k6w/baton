/** /api/dictate over HTTP: who may use it, its limits, and that nothing spoken ends up in the event log. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SPEECH_RATE, speechWav } from "@batonsh/protocol"
import { type Daemon, startDaemon } from "../daemon.ts"
import { ensureRemote, READ_ONLY_REFUSAL, type RemoteServer, remotePairing, stopRemote } from "../remote.ts"
import { shareStore } from "../remote-shares.ts"
import { Dictation, setDictation } from "./service.ts"

setDefaultTimeout(30_000)

const SPOKEN = "a sentence only the speaker may see"
let d: Daemon
let web: RemoteServer
let owner: string
let far: string
let viewer: string
let fetched = 0
let dictation: Dictation
const tone = (seconds: number) => Int16Array.from({ length: seconds * SPEECH_RATE }, (_, i) => Math.round(8000 * Math.sin(i / 10)))

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-dictweb-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "r.sock"),
    overrides: { orchestrator: { agent: "mock" }, dictation: { max_seconds: 5 } },
  })
  web = ensureRemote(d.runtime, {})
  owner = await pair()
  far = await pair({ "x-forwarded-for": "100.64.0.9" })
  viewer = shareStore(root).create({ sharedBy: "me", ttlMs: 600_000, maxViewers: 2 }).token
  // nothing may reach the network from here
  dictation = new Dictation({
    config: () => d.runtime.config.dictation,
    fetch: async () => {
      fetched++
      throw new Error("offline")
    },
    retryMs: 0,
  })
  setDictation(d.runtime, dictation)
})
afterAll(async () => {
  stopRemote(d.runtime)
  await d?.stop()
})

const base = () => `http://127.0.0.1:${web.port}`
async function pair(headers: Record<string, string> = {}) {
  const r = await fetch(`${base()}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ code: remotePairing(d.runtime).pairCode }),
  })
  return ((await r.json()) as { token: string }).token
}
const send = async (token: string, path: string, body?: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>, type = "application/json") => {
  const r = await fetch(`${base()}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": type },
    body,
  })
  return { status: r.status, body: (await r.json()) as Record<string, any> }
}
const say = (token: string, wav: Uint8Array, type = "audio/wav") => send(token, "/api/dictate", new Uint8Array(wav), type)

test("no token: 401; a read-only viewer: refused on every route", async () => {
  expect((await fetch(`${base()}/api/dictate`, { method: "POST", body: "x" })).status).toBe(401)
  for (const [path, body] of [["/api/dictate"], ["/api/dictate", "x"], ["/api/dictate/warm", "{}"], ["/api/dictate/setup", '{"consent":true}']] as const)
    expect([path, await send(viewer, path, body)]).toEqual([path, { status: 403, body: { error: READ_ONLY_REFUSAL, readOnly: true } }])
})

test("the download needs a yes, from the owner's browser", async () => {
  expect((await send(owner, "/api/dictate")).body).toMatchObject({ state: "setup", canSetup: true, offer: { models: expect.any(Array) } })
  expect((await send(far, "/api/dictate")).body).toMatchObject({ state: "setup", canSetup: false, why: expect.stringContaining("full_control") })
  expect((await send(far, "/api/dictate/setup", '{"consent":true}')).status).toBe(403)
  expect((await send(owner, "/api/dictate/setup", "{}")).status).toBe(400)
  expect(fetched).toBe(0)
  const early = await say(owner, speechWav(tone(1)))
  expect(early).toMatchObject({ status: 409, body: { ok: false, reason: "setup" } })
  expect(fetched).toBe(0)
  expect((await send(owner, "/api/dictate/setup", '{"consent":true}')).body.ok).toBe(true)
  while ((await send(owner, "/api/dictate")).body.state === "installing") await Bun.sleep(20)
  expect(fetched).toBeGreaterThan(0)
  expect((await send(owner, "/api/dictate")).body).toMatchObject({ state: "setup", error: expect.stringContaining("offline") })
})

test("after a no, the page is told so, and who may not install it gets the command", async () => {
  dictation.decline()
  expect((await send(owner, "/api/dictate")).body).toMatchObject({ state: "setup", declined: true, canSetup: true })
  expect((await send(far, "/api/dictate")).body).toMatchObject({ declined: true, canSetup: false, why: expect.stringContaining("baton dictation install") })
})

test("a recording comes back as text to whoever sent it, and is in no event", async () => {
  // a paired phone may dictate like it may write
  d.runtime.config.dictation.command = `echo "${SPOKEN}" #`
  try {
    for (const t of [owner, far]) expect(await say(t, speechWav(tone(1)))).toEqual({ status: 200, body: { ok: true, text: SPOKEN } })
    expect((await say(owner, speechWav(new Int16Array(SPEECH_RATE)))).body.error).toContain("only silence")
  } finally {
    d.runtime.config.dictation.command = undefined
  }
  expect(JSON.stringify(d.runtime.store.query({ runId: d.runtime.runId }))).not.toContain(SPOKEN)
  expect(d.runtime.agents.size).toBe(0)
})

test("live: who may, what it takes, and that words come back in parts", async () => {
  const pcm = (seconds: number) => new Uint8Array(tone(seconds).buffer as ArrayBuffer)
  const live = (token: string, q: string, body: Uint8Array<ArrayBuffer>, type = "application/octet-stream") => send(token, `/api/dictate/live?${q}`, body, type)
  expect((await live(viewer, "id=abcdefgh&at=0", pcm(1))).status).toBe(403)
  // not installed here
  expect(await live(owner, "id=abcdefgh&at=0", pcm(1))).toMatchObject({ status: 409, body: { reason: "setup" } })
  const fake = new Dictation({
    config: () => d.runtime.config.dictation,
    start: () => ({ ready: Promise.resolve(), gone: Promise.resolve(), dead: false, stop() {}, transcribe: async (p) => `${p.length / SPEECH_RATE}s` }),
  })
  Object.assign(fake, { installed: () => ({ libs: ["a", "b"], files: [] }) })
  setDictation(d.runtime, fake)
  try {
    expect(fake.status()).toMatchObject({ state: "ready", live: true })
    expect((await live(owner, "id=abcdefgh&at=0", pcm(1), "audio/wav")).status).toBe(415)
    expect((await live(owner, "id=x&at=0", pcm(1))).status).toBe(400)
    expect((await live(owner, "id=abcdefgh", pcm(1))).status).toBe(400)
    expect((await live(owner, "id=abcdefgh&at=16000", pcm(1))).status).toBe(400)
    expect((await live(owner, "id=abcdefgh&at=0", pcm(61))).status).toBe(413)
    expect((await live(owner, "id=abcdefgh&at=0", pcm(1))).body).toEqual({ ok: true, settled: "", tail: "1s" })
    // an answer that got lost: the same part again
    expect((await live(owner, "id=abcdefgh&at=0", pcm(1))).body).toEqual({ ok: true, settled: "", tail: "1s" })
    expect((await live(far, "id=ijklmnop&at=0", pcm(3))).body).toEqual({ ok: true, settled: "", tail: "3s" })
    expect((await live(owner, "id=abcdefgh&at=16000&done=1", pcm(1))).body).toEqual({ ok: true, settled: "2s", tail: "" })
    // the answer to the last part got lost: the same text again
    expect((await live(owner, "id=abcdefgh&at=16000&done=1", pcm(1))).body).toEqual({ ok: true, settled: "2s", tail: "" })
    // recordings that ended take no place: many short ones in a row all work
    for (let i = 0; i < 7; i++) expect((await live(owner, `id=short-one-${i}&at=0&done=1`, pcm(1))).body).toEqual({ ok: true, settled: "1s", tail: "" })
    // cancelled: the beginning is gone
    expect((await live(far, "id=ijklmnop&at=0&cancel=1", pcm(0))).status).toBe(200)
    expect((await live(far, "id=ijklmnop&at=48000", pcm(1))).body.error).toContain("no longer has the beginning")
  } finally {
    fake.stop()
    setDictation(d.runtime, dictation)
  }
})

test("limits: type, size (declared or streamed) and length", async () => {
  expect((await say(owner, speechWav(tone(1)), "application/json")).status).toBe(415)
  expect((await say(owner, speechWav(tone(6)))).status).toBe(413)
  /** An upload that doesn't say how large it is. */
  const streamed = (total: number) => {
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull: (c) => {
        c.enqueue(new Uint8Array(64_000))
        sent += 64_000
        if (sent >= total) c.close()
      },
    })
    return { body, sent: () => sent }
  }
  expect((await send(owner, "/api/dictate", streamed(300_000).body, "audio/wav")).status).toBe(413)
  // the connection is still good for the next request
  expect(await say(owner, new TextEncoder().encode("not audio at all, just some text that is long enough to have a header"))).toMatchObject({
    status: 400,
    body: { error: "not a WAV recording" },
  })
  const endless = streamed(50_000_000)
  expect((await send(owner, "/api/dictate", endless.body, "audio/wav")).status).toBe(413)
  expect(endless.sent()).toBeLessThan(50_000_000)
})
