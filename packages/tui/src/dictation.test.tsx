/** Dictation in the terminal app: the setup question, recording with a fake microphone, inserting at the cursor, cancelling. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import type { loadConfig } from "@batonsh/kernel"
import { type DictationStatus, SPEECH_RATE } from "@batonsh/protocol"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { Dictation, setDictation } from "../../daemon/src/dictation/service.ts"
import { App } from "./App.tsx"
import { setupLines } from "./components/Dictation.tsx"
import { UiContext } from "./context.ts"
import { type Recorder, type RecordOptions, recordProblem, recordTools, toolRecorder } from "./dictation/recorder.ts"
import { dictationStore, megabytes } from "./dictation/store.ts"
import { waveFormat } from "./dictation/winmm.ts"
import { setMacKeys } from "./keymap.ts"
import { createUiState } from "./state.ts"

setDefaultTimeout(30_000)

let daemon: Daemon
let client: BatonClient
let live: LiveRun
let fetched = 0
let service: Dictation
const root = mkdtempSync(join(tmpdir(), "baton-dictui-"))
/** What the default model and this platform's engine come to (681 MB on Windows). */
const size = (d = service) => megabytes(d.status().offer?.models[0]?.bytes ?? 0)
/** What the "speech engine" (a shell command) prints. */
const says = (text: string, seconds = 0) => {
  daemon.runtime.config.dictation.command = `${seconds ? `sleep ${seconds}; ` : ""}echo "${text}" #`
}

async function until(pred: () => boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(20)
  }
}

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "t.sock"),
    overrides: { orchestrator: { agent: "mock" }, dictation: { max_seconds: 5 } },
  })
  service = new Dictation({
    config: () => daemon.runtime.config.dictation,
    retryMs: 0,
    fetch: async () => {
      fetched++
      throw new Error("offline")
    },
  })
  setDictation(daemon.runtime, service)
  client = await BatonClient.open(daemon.socketPath, "test")
  live = await client.live()
  // it would block this process for a second or two in the middle of the first test
  await client.call("agents.detect", {})
  await until(() => !!live.state.projectRoot)
})
afterAll(async () => {
  await live?.stop()
  client?.close()
  await daemon?.stop()
})
beforeEach(() => {
  daemon.runtime.config.dictation.command = undefined
})

/** Words come while speaking, one more for each request that brings sound; `last` when it ends. */
function liveEngine(words: string[], last = "") {
  const calls: { at: number; samples: number; done?: boolean; cancel?: boolean }[] = []
  let problem: Error | undefined
  let n = 0
  setDictation(daemon.runtime, service)
  service.status = () => ({ state: "ready", engine: "local", where: "this machine", maxSeconds: 5, live: true })
  service.live = async (p) => {
    calls.push({ at: p.at, samples: p.pcm.byteLength / 2, ...(p.done ? { done: true } : {}), ...(p.cancel ? { cancel: true } : {}) })
    if (problem) throw problem
    if (p.done) return { settled: [...words.slice(0, n), last].filter(Boolean).join(" "), tail: "" }
    if (p.pcm.byteLength) n = Math.min(words.length, n + 1)
    return { settled: words.slice(0, n - 1).join(" "), tail: words[n - 1] ?? "" }
  }
  return {
    calls,
    fail: (e: Error) => {
      problem = e
    },
    restore() {
      // the class's own methods show again
      Reflect.deleteProperty(service, "status")
      Reflect.deleteProperty(service, "live")
    },
  }
}

/** A loaded machine may take seconds to start a fake recorder. */
const SLOW_START = 30_000

class FakeMic implements Recorder {
  open: RecordOptions | undefined
  starts = 0
  problem: Error | undefined
  async start(o: RecordOptions) {
    this.starts++
    if (this.problem) throw this.problem
    this.open = o
    return {
      stop: async () => {
        this.open = undefined
      },
    }
  }
  devices = async () => ["Fake mic", "Other mic"]
  speak(seconds: number, loud = 6000) {
    for (let i = 0; i < seconds * 10; i++) this.open?.onAudio(Int16Array.from({ length: SPEECH_RATE / 10 }, (_, k) => Math.round(loud * Math.sin(k / 8))))
  }
}

async function mount(size = { width: 120, height: 36 }) {
  const config = (await client.call("config.get", {})).config as ReturnType<typeof loadConfig>["config"]
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton", { appearance: "dark" }), persist: false })
  const off = live.onEvent(() => ui.bump())
  const mic = new FakeMic()
  dictationStore(ui).recorder = mic
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { ...size, kittyKeyboard: true },
  )
  const frame = async () => {
    await Bun.sleep(30)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  await frame()
  return {
    t,
    ui,
    mic,
    frame,
    key: () => t.mockInput.pressKey("v", { meta: true }),
    kind: () => dictationStore(ui).phase.kind,
    dispose() {
      off()
      ui.dispose()
      t.renderer.destroy()
    },
  }
}

test("the first time it asks: what, from where, how big; esc and enter download nothing, y does", async () => {
  const m = await mount()
  m.key()
  await until(() => m.ui.overlay() === "dictation")
  await Bun.sleep(100)
  const f = await m.frame()
  for (const s of [
    "one-time download",
    "Parakeet v3",
    size(),
    "Whisper small",
    "registry.npmjs.org, huggingface.co",
    "CC-BY-4.0",
    "Apache-2.0",
    "SHA-256",
    "y download",
  ])
    expect(f).toContain(s)
  m.t.mockInput.pressEnter()
  await m.frame()
  m.t.mockInput.pressKey("n")
  await until(() => m.ui.overlay() === null)
  expect([fetched, m.mic.starts]).toEqual([0, 0])
  // the closing key didn't land in the box
  expect(m.ui.input()).toBe("")
  await Bun.sleep(20)
  await m.t.mockInput.typeText("/dictate")
  m.t.mockInput.pressEnter()
  await until(() => m.ui.overlay() === "dictation")
  await Bun.sleep(100)
  m.t.mockInput.pressKey("y")
  await until(() => m.ui.toasts().some((x) => x.text.includes("offline")))
  expect(fetched).toBeGreaterThan(0)
  m.dispose()
})

test("after a no in the installer the key and /dictate say how to install it; /dictate install opens the question", async () => {
  service.decline()
  const before = fetched
  const m = await mount()
  const told = () => m.ui.toasts().filter((x) => x.text === `voice dictation isn't installed: /dictate install adds it (${size()})`).length
  m.key()
  await until(() => told() > 0)
  expect([m.kind(), m.ui.overlay(), m.mic.starts]).toEqual(["idle", null, 0])
  await dictationStore(m.ui).command("")
  expect([m.kind(), m.ui.overlay(), m.mic.starts]).toEqual(["idle", null, 0])
  await dictationStore(m.ui).command("install")
  expect(m.ui.overlay()).toBe("dictation")
  await Bun.sleep(100)
  expect(await m.frame()).toContain("y download")
  m.t.mockInput.pressKey("n")
  await until(() => m.ui.overlay() === null)
  expect(fetched).toBe(before)
  m.dispose()
})

test("/dictate setup on a working install offers the other models", () => {
  const model = (id: string, bytes: number) => ({ id, title: id, blurb: "", license: "MIT", source: "src", bytes, hosts: bytes ? ["files.test"] : [] })
  const s: DictationStatus = {
    state: "ready",
    engine: "local",
    where: "this machine",
    maxSeconds: 5,
    model: { id: "parakeet", title: "parakeet", blurb: "" },
    offer: { dir: "/d", engine: { name: "e", license: "l", source: "s" }, models: [model("parakeet", 0), model("whisper-small", 385e6)] },
  }
  const show = (x: DictationStatus, sel: number) =>
    setupLines(x, sel, loadTheme("baton", { appearance: "dark" }), 90)
      .map((l) => l.segs.map((g) => g.text).join(""))
      .join("\n")
  expect(show(s, 0)).toMatch(/set up.*with parakeet[\s\S]*another model[\s\S]*› parakeet +on disk[\s\S]*whisper-small +385 MB[\s\S]*Already downloaded/)
  expect(show(s, 1)).toMatch(/From: files\.test/)
  expect(show({ ...s, offer: undefined, progress: { done: 1, total: 2 } }, 0)).toContain("download is running")
})

test("key, speak, key: the text goes in at the cursor and is not sent", async () => {
  says("add a test for it")
  const m = await mount()
  await m.t.mockInput.typeText("please  now")
  for (let i = 0; i < 4; i++) m.t.mockInput.pressArrow("left")
  m.key()
  await until(() => m.kind() === "recording")
  m.mic.speak(1.5)
  let f = await m.frame()
  expect(f).toContain("● listening  alt+v write it down · esc cancel")
  expect(f).not.toMatch(/\d:\d\d/)
  m.key()
  await until(() => m.kind() === "idle")
  expect(m.mic.open).toBeUndefined()
  f = await m.frame()
  expect(m.ui.input()).toBe("please add a test for it now")
  expect(f).toContain("please add a test for it now")
  // nothing went to the team
  expect(daemon.runtime.agents.size).toBe(0)
  expect(JSON.stringify(daemon.runtime.store.query({ runId: daemon.runtime.runId }))).not.toContain("add a test")
  m.dispose()
})

test("esc drops the recording, and the text that is still being written; the draft stays", async () => {
  says("late words", 1)
  const m = await mount()
  await m.t.mockInput.typeText("my draft")
  m.key()
  await until(() => m.kind() === "recording")
  m.mic.speak(1)
  m.ui.composerAction()?.("input.escape")
  await m.frame()
  expect([m.kind(), m.mic.open]).toEqual(["idle", undefined])
  m.key()
  await until(() => m.kind() === "recording")
  m.mic.speak(1)
  m.key()
  await until(() => m.kind() === "transcribing")
  expect(await m.frame()).toContain("writing it down…")
  m.ui.composerAction()?.("input.escape")
  await Bun.sleep(1800)
  await m.frame()
  expect(m.ui.input()).toBe("my draft")
  m.dispose()
})

test("enter while recording sends nothing when the words never arrive", async () => {
  daemon.runtime.config.dictation.command = "exit 3 #"
  const m = await mount()
  const sent: string[] = []
  const submit = client.submit
  client.submit = (async (text: string) => {
    sent.push(text)
    return {}
  }) as never
  try {
    await m.t.mockInput.typeText("delete the files in")
    m.key()
    await until(() => m.kind() === "recording")
    m.mic.speak(1)
    m.t.mockInput.pressEnter()
    m.t.mockInput.pressEnter()
    await until(() => m.kind() === "idle")
    await m.frame()
    expect([sent, m.ui.input()]).toEqual([[], "delete the files in"])
  } finally {
    client.submit = submit
    m.dispose()
  }
})

test("a silent microphone is noticed, a missing one is said, and the longest recording stops by itself", async () => {
  says("all of it")
  const m = await mount()
  m.key()
  await until(() => m.kind() === "recording")
  m.mic.speak(0.5, 0)
  await Bun.sleep(2700)
  expect(await m.frame()).toContain("nothing heard: is the microphone on?")
  m.key()
  await until(() => m.kind() === "idle")
  expect(m.ui.toasts().at(-1)?.text).toContain("only silence was recorded")
  m.key()
  await until(() => m.kind() === "recording")
  m.mic.speak(9)
  await until(() => m.kind() === "idle")
  expect(m.ui.input()).toBe("all of it")
  m.mic.problem = new Error("no microphone found")
  m.key()
  await until(() => m.ui.toasts().some((x) => x.text === "no microphone found"))
  expect(m.kind()).toBe("idle")
  m.dispose()
}, 30_000)

test("/dictate devices lists microphones; the swarm layout shows the recording too", async () => {
  says("swarm words")
  const m = await mount()
  await m.t.mockInput.typeText("/dictate devices")
  m.t.mockInput.pressEnter()
  await Bun.sleep(100)
  expect(await m.frame()).toContain("Other mic")
  m.ui.setPrefs("layout", "swarm")
  await m.frame()
  m.key()
  await until(() => m.kind() === "recording")
  m.mic.speak(1)
  expect(await m.frame()).toContain("listening  alt+v")
  m.dispose()
  // leaving closes the microphone
  expect(m.mic.open).toBeUndefined()
})

test("the Windows recording format", () => {
  const f = new DataView(waveFormat().buffer)
  expect([f.getUint16(0, true), f.getUint16(2, true), f.getUint32(4, true), f.getUint32(8, true), f.getUint16(12, true), f.getUint16(14, true)]).toEqual([
    1, 1, 16_000, 32_000, 2, 16,
  ])
})

test("macOS and Linux: the first recorder that works is used, its samples arrive whole, and problems are explained", async () => {
  expect(recordTools("darwin").map((t) => t.argv[0])).toEqual([process.execPath, "sox", "ffmpeg"])
  expect(recordTools("linux", "usb").map((t) => t.argv[0])).toEqual(["parecord", "arecord", "sox", "ffmpeg", "ffmpeg"])
  const dir = mkdtempSync(join(tmpdir(), "baton-rec-"))
  const script = (name: string, code: string) => {
    const p = join(dir, `${name}.ts`)
    writeFileSync(p, code)
    chmodSync(p, 0o755)
    return { argv: [process.execPath, p] }
  }
  const broken = script("broken", `console.error("cannot open audio device"); process.exit(1)`)
  // an odd number of bytes per write
  const good = script(
    "good",
    `const b = Buffer.alloc(3201); for (let i = 0; i < 3200; i += 2) b.writeInt16LE(1000, i)
     process.stdout.write(b.subarray(0, 1601)); await Bun.sleep(50); process.stdout.write(b.subarray(1601, 3200)); setInterval(() => {}, 1000)`,
  )
  const got: number[] = []
  const errors: string[] = []
  const rec = await toolRecorder(
    "linux",
    () => [broken, good],
    (b) => b,
    SLOW_START,
  ).start({ onAudio: (p) => got.push(...p), onError: (e) => errors.push(e.message) })
  await until(() => got.length >= 1600)
  await rec.stop()
  expect(got).toEqual(Array(1600).fill(1000))
  expect(errors).toEqual([])
  // odd chunks that never add up evenly, as a pipe may cut them (each arrives on its own)
  const cut = script(
    "cut",
    `const b = Buffer.alloc(14); for (let i = 0; i < 7; i++) b.writeInt16LE(i + 1, i * 2)
     for (const [a, z] of [[0, 3], [3, 7], [7, 11], [11, 14]]) { process.stdout.write(b.subarray(a, z)); await Bun.sleep(80) }
     setInterval(() => {}, 1000)`,
  )
  const seven: number[] = []
  const odd = await toolRecorder(
    "linux",
    () => [cut],
    (b) => b,
    SLOW_START,
  ).start({ onAudio: (p) => seven.push(...p), onError: (e) => errors.push(e.message) })
  await until(() => seven.length >= 7)
  await odd.stop()
  expect([seven, errors]).toEqual([[1, 2, 3, 4, 5, 6, 7], []])
  // sound that can't be taken in is reported, once, not swallowed
  let n = 0
  await toolRecorder(
    "linux",
    () => [cut],
    (b) => b,
    SLOW_START,
  ).start({
    onAudio: () => {
      if (++n === 2) throw new Error("no room")
    },
    onError: (e) => errors.push(e.message),
  })
  await until(() => errors.length > 0)
  await Bun.sleep(400)
  expect(errors).toEqual(["the recording broke off: no room"])
  const none = { onAudio: () => {}, onError: () => {} }
  await expect(
    toolRecorder(
      "linux",
      () => [broken],
      (b) => b,
      SLOW_START,
    ).start(none),
  ).rejects.toThrow(/cannot open audio device|SSH/)
  await expect(
    toolRecorder(
      "darwin",
      () => [{ argv: ["sox"] }],
      () => undefined,
    ).start(none),
  ).rejects.toThrow("brew install sox")
  // Baton's own Mac recorder failed and there is no other: why, and what else to try
  if (!process.env.SSH_CONNECTION && !process.env.SSH_TTY)
    await expect(
      toolRecorder(
        "darwin",
        () => [broken, { argv: ["sox"] }],
        () => undefined,
        SLOW_START,
      ).start(none),
    ).rejects.toThrow(/cannot open audio device\)\. .*brew install sox/)
  expect(recordProblem("Permission denied", "darwin", {})).toContain("System Settings")
  expect(recordProblem("", "linux", { SSH_TTY: "/dev/pts/1" })).toContain("over SSH")
}, 60_000)

test("after an update one line says that dictation exists; sending a message ends it for good", async () => {
  const before = fetched
  // a computer where nobody was told yet
  const fresh = new Dictation({ config: () => daemon.runtime.config.dictation, dir: mkdtempSync(join(tmpdir(), "baton-news-")) })
  setDictation(daemon.runtime, fresh)
  const m = await mount()
  await dictationStore(m.ui).announce()
  expect(await m.frame()).toContain(`New: voice dictation. alt+v sets it up (${size(fresh)}, runs on this computer)`)
  await m.t.mockInput.typeText("yes")
  // typing answers nothing
  expect([m.ui.overlay(), fetched, m.ui.input()]).toEqual([null, before, "yes"])
  m.t.mockInput.pressEnter()
  await until(() => fresh.status().news === undefined)
  expect(await m.frame()).not.toContain("New: voice dictation")
  await dictationStore(m.ui).announce()
  expect(await m.frame()).not.toContain("New: voice dictation")
  m.dispose()
})

test("on a Mac option+v arrives as √: it dictates, types nothing, and the line says option+v", async () => {
  says("from a mac")
  setMacKeys(true)
  const m = await mount()
  try {
    await m.t.mockInput.typeText("note: ")
    await m.t.mockInput.typeText("√")
    await until(() => m.kind() === "recording")
    m.mic.speak(1)
    expect(await m.frame()).toContain("option+v or ctrl+f write it down · esc cancel")
    await m.t.mockInput.typeText("√")
    await until(() => m.kind() === "idle")
    await m.frame()
    expect(m.ui.input()).toBe("note: from a mac")
    // somewhere else √ is just a character
    setMacKeys(false)
    await m.t.mockInput.typeText(" √")
    await m.frame()
    expect([m.kind(), m.ui.input()]).toEqual(["idle", "note: from a mac √"])
  } finally {
    setMacKeys(false)
    m.dispose()
  }
})

describe("live words", () => {
  let e: ReturnType<typeof liveEngine>
  let m: Awaited<ReturnType<typeof mount>>
  const start = async (words: string[], last?: string) => {
    e = liveEngine(words, last)
    m = await mount()
  }
  const listen = async () => {
    m.key()
    await until(() => m.kind() === "recording")
  }
  /** Speak, and wait until the box says so. */
  const says = async (box: string) => {
    m.mic.speak(0.5)
    await until(() => m.ui.input() === box)
  }
  afterEach(() => {
    m.dispose()
    e.restore()
  })

  test("appear in the box while speaking, with no clock; the key ends it with the last ones", async () => {
    await start(["add", "a", "test"], "please")
    const agents = daemon.runtime.agents.size
    await m.t.mockInput.typeText("lead: ")
    await listen()
    await says("lead: add")
    await says("lead: add a")
    const f = await m.frame()
    expect(f).toContain("● listening  alt+v stop · esc cancel")
    expect(f).toContain("lead: add a")
    expect(f).not.toMatch(/\d:\d\d/)
    m.mic.speak(9)
    await until(() => m.ui.input() === "lead: add a test")
    expect(m.kind()).toBe("recording")
    m.key()
    await until(() => m.kind() === "idle")
    expect(m.mic.open).toBeUndefined()
    expect(m.ui.input()).toBe("lead: add a test please")
    // every sample once, in order
    let at = 0
    for (const c of e.calls) {
      expect(c.at).toBe(at)
      at += c.samples
    }
    expect([at, e.calls.at(-1)?.done]).toEqual([SPEECH_RATE * 10, true])
    expect(daemon.runtime.agents.size).toBe(agents)
  })

  test("esc takes the words back and leaves the draft; typing meanwhile is kept", async () => {
    await start(["one", "two", "three"])
    await m.t.mockInput.typeText("draft")
    await listen()
    await says("draft one")
    await m.t.mockInput.typeText("!")
    await says("draft one two!")
    m.ui.composerAction()?.("input.escape")
    await m.frame()
    expect([m.kind(), m.mic.open, m.ui.input()]).toEqual(["idle", undefined, "draft!"])
    await until(() => e.calls.at(-1)?.cancel === true)
  })

  test("enter sends once the last words are there, and nothing arrives after it", async () => {
    await start(["ship"], "it")
    const sent: string[] = []
    const submit = client.submit
    client.submit = (async (text: string) => {
      sent.push(text)
      return {}
    }) as never
    try {
      await listen()
      await says("ship")
      m.mic.speak(0.1)
      m.t.mockInput.pressEnter()
      await until(() => sent.length > 0)
      await m.frame()
      expect([sent, m.ui.input(), m.kind(), m.mic.open]).toEqual([["ship it"], "", "idle", undefined])
    } finally {
      client.submit = submit
    }
  })

  test("when it breaks the words so far stay, the reason shows and the microphone closes", async () => {
    await start(["kept", "never"])
    await listen()
    await says("kept")
    e.fail(new Error("the speech engine stopped"))
    m.mic.speak(0.5)
    await until(() => m.kind() === "idle")
    expect([m.ui.input(), m.mic.open]).toEqual(["kept", undefined])
    expect(m.ui.toasts().at(-1)?.text).toContain("the speech engine stopped")
  })
})
