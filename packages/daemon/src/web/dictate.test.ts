import { expect, test } from "bun:test"
import { placeSpeech } from "@batonsh/protocol"
import { readWav } from "../dictation/audio.ts"
import { webComposer } from "./composer.ts"
import { webDictate } from "./dictate.ts"
import { STYLES } from "./styles.ts"

// The microphone as the page runs it, with a made-up browser: no real device and no sound.

type Any = any

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
}

interface Options {
  secure?: boolean
  worklet?: boolean
  /** What getUserMedia does; default: hands out a stream. */
  media?: () => Promise<Any>
  status?: Any
  /** What the page's POST of the recording answers, one per call. */
  answers?: { status: number; body: Any }[]
  viewOnly?: string
  /** Live words: what each request answers. */
  live?: Any[]
}

function page(o: Options = {}) {
  const listeners = () => {
    const on: Record<string, ((e: Any) => void)[]> = {}
    return {
      addEventListener: (n: string, f: (e: Any) => void) => {
        on[n] = [...(on[n] ?? []), f]
      },
      fire: (n: string, ev: Any = {}) => {
        const e = { defaultPrevented: false, preventDefault: () => (e.defaultPrevented = true), stopPropagation() {}, ...ev }
        for (const f of on[n] ?? []) f(e)
        return e
      },
    }
  }
  const el = (): Any => {
    const e: Any = {
      value: "",
      innerHTML: "",
      textContent: "",
      hidden: false,
      disabled: false,
      isConnected: true,
      style: {},
      attrs: {} as Record<string, string>,
      selectionStart: 0,
      selectionEnd: 0,
      scrollHeight: 0,
      classList: { add() {}, remove() {}, toggle() {} },
      ...listeners(),
      setAttribute: (n: string, v: string) => {
        e.attrs[n] = v
      },
      removeAttribute() {},
      querySelector: (s: string) => ({ focus: () => focused.push(s) }),
      setRangeText: (t: string, a: number, b: number) => {
        e.value = e.value.slice(0, a) + t + e.value.slice(b)
        e.selectionStart = e.selectionEnd = a + t.length
      },
      setSelectionRange: (a: number, b: number) => Object.assign(e, { selectionStart: a, selectionEnd: b }),
      focus() {},
    }
    return e
  }
  const els: Record<string, Any> = {}
  const focused: string[] = []
  const $ = (id: string) => {
    els[id] ??= el()
    return els[id]
  }
  $("layer").querySelector = () => null
  const doc: Any = { ...listeners(), visibilityState: "visible", body: el(), activeElement: null }

  /** Every track and audio context ever handed out: all must end up stopped. */
  const tracks: { stopped: boolean; onended: null | (() => void) }[] = []
  const contexts: Any[] = []
  const stream = () => {
    const track: Any = {
      stopped: false,
      onended: null,
      stop: () => {
        track.stopped = true
      },
    }
    tracks.push(track)
    return { getTracks: () => [track] }
  }
  let node: Any = null
  class Context {
    sampleRate = 48_000
    closed = false
    destination = {}
    audioWorklet = o.worklet ? { addModule: async () => {} } : undefined
    constructor() {
      contexts.push(this)
    }
    resume = async () => {}
    close = async () => {
      this.closed = true
    }
    createScriptProcessor = () => {
      node = { connect() {}, disconnect() {} }
      return node
    }
    createMediaStreamSource = () => ({ connect() {}, disconnect() {} })
  }
  class WorkletNode {
    port: Any = {}
    constructor() {
      node = this
    }
    connect() {}
    disconnect() {}
  }
  const win: Any = {
    ...listeners(),
    isSecureContext: o.secure ?? true,
    AudioContext: Context,
    matchMedia: () => ({ matches: false }),
  }
  let asked = 0
  const navigator = {
    mediaDevices:
      o.secure === false
        ? undefined
        : {
            getUserMedia: () => {
              asked++
              return o.media ? o.media() : Promise.resolve(stream())
            },
          },
  }
  const clips: Uint8Array[] = []
  /** The live requests: what was sent and, one per call, what comes back (the last one again after that). */
  const live: { q: URLSearchParams; samples: number; body: Any }[] = []
  const fetch = async (path: string, init: Any) => {
    if (path.startsWith("/api/dictate/live")) {
      const q = new URLSearchParams(path.split("?")[1])
      live.push({ q, samples: (init.body.byteLength ?? 0) / 2, body: init.body })
      if (q.get("cancel")) return Response.json({ ok: true })
      const a = (o.live as Any[]).length > 1 ? o.live?.shift() : o.live?.[0]
      if (a instanceof Error) throw a
      return Response.json({ ok: true, settled: "", tail: "", ...a }, { status: a.status ?? 200 })
    }
    clips.push(init.body)
    const a = o.answers?.shift() ?? { status: 200, body: { ok: true, text: "spoken words" } }
    return Response.json(a.body, { status: a.status })
  }

  const posts: [string, Any][] = []
  let status: Any = o.status ?? { state: "ready", maxSeconds: 3, ...(o.live ? { live: true } : {}) }
  const toasts: string[] = []
  let dialog: Any = null
  const ticks: (() => void)[] = []
  const later: (() => void)[] = []
  const own: Any = {
    S: { to: "", files: new Map(), pastes: [], pasteN: 0, picked: new Set(), sent: [], hist: -1, sugg: null, view: null },
    $,
    doc,
    lib: { placeSpeech },
    token: "key",
    viewOnly: o.viewOnly ?? "",
    esc: (s: unknown) => String(s),
    icon: (n: string) => `[${n}]`,
    setHTML: (e: Any, h: string) => {
      e.innerHTML = h
    },
    store: { get: () => null, set: () => true },
    api: (path: string, body?: Any) => {
      if (body) posts.push([path, body])
      return Promise.resolve(path === "/api/dictate/setup" ? { ok: true, ...status } : status)
    },
    toast: (t: string) => toasts.push(t),
    layer: (html: string) => {
      dialog = el()
      dialog.innerHTML = html
      return dialog
    },
    closeLayer: () => {
      dialog.isConnected = false
    },
    agentById: () => null,
    chatAgent: () => null,
    commands: () => [],
    modelName: () => "",
    way: () => ["queue", "Queue", "wait", ""],
    agentsAll: () => [],
    phone: () => false,
  }
  const names = ["window", "navigator", "fetch", "AudioWorkletNode", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "URL"]
  const globals = [
    win,
    navigator,
    fetch,
    WorkletNode,
    // the short waits of the live loop run; the rest a test calls itself
    (f: () => void, ms: number) => (ms < 100 ? setTimeout(f, 1) : later.push(f)),
    () => {},
    (f: () => void) => ticks.push(f),
    () => {},
    { createObjectURL: () => "blob:x", revokeObjectURL() {} },
  ]
  const run = (part: unknown) => new Function(...names, `return (${String(part)})`)(...globals)(own)
  run(webComposer)
  run(webDictate)

  /** The microphone hears `seconds` of a tone, in blocks as the audio thread sends them. */
  const hear = (seconds: number) => {
    for (let at = 0; at < seconds * 48_000; at += 4800) {
      const block = Float32Array.from({ length: 4800 }, (_, i) => 0.5 * Math.sin((at + i) / 10))
      if (node.port) node.port.onmessage?.({ data: block })
      else node.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } })
    }
  }
  const press = async () => {
    $("mic").fire("click")
    await settle()
  }
  const key = (k: Any) => doc.fire("keydown", { key: "", ...k })
  const released = () => tracks.every((t) => t.stopped) && contexts.every((c) => c.closed)
  const strip = () => ($("dict").hidden ? "" : ($("dict").innerHTML as string))
  const button = (on: string, set: Record<string, string>) => $(on).fire("click", { target: { closest: () => ({ dataset: set }) } })
  return {
    live,
    ...{ focused, $, doc, win, W: own, posts, toasts, clips, ticks, later, tracks, hear, press, key, released, strip },
    asked: () => asked,
    dialog: () => dialog,
    setStatus: (s: Any) => {
      status = s
    },
    strips: (what: string) => button("dict", { dict: what }),
  }
}

for (const worklet of [false, true])
  test(`click, speak, click: a 16 kHz WAV goes out and the text lands at the cursor, unsent (${worklet ? "AudioWorklet" : "fallback"})`, async () => {
    const p = page({ worklet })
    const text = p.$("text")
    text.value = "fixthe bug"
    text.setSelectionRange(3, 3)
    let sent = 0
    p.$("composer").addEventListener("submit", () => sent++)
    await p.press()
    // no clock, no meter, no ×: only the button shows it
    expect(p.strip()).toBe("")
    expect(p.$("mic").attrs["aria-label"]).toBe("Stop dictating")
    expect(p.$("mic").attrs["aria-pressed"]).toBe("true")
    expect(p.posts.map((x) => x[0])).toEqual(["/api/dictate/warm"])
    p.hear(1)
    await p.press()
    expect(p.released()).toBe(true)
    const pcm = readWav(p.clips[0] as Uint8Array, 3)
    expect(pcm.length).toBe(16_000)
    expect(Math.max(...pcm)).toBeGreaterThan(12_000)
    expect(text.value).toBe("fix spoken words the bug")
    expect(text.selectionStart).toBe("fix spoken words ".length)
    expect(p.strip()).toBe("")
    expect(sent).toBe(0)
    expect(p.posts.some((x) => x[0] === "/api/submit")).toBe(false)
  })

test("Escape throws the recording away, and a microphone that opens late is let go of", async () => {
  let open: (s: Any) => void = () => {}
  const late = { stopped: false }
  const p = page()
  await p.press()
  p.hear(1)
  const e = p.key({ key: "Escape" })
  expect(e.defaultPrevented).toBe(true)
  expect([p.released(), p.clips.length, p.strip()]).toEqual([true, 0, ""])

  const slow = page({ media: () => new Promise((r) => (open = r)) })
  await slow.press()
  expect(slow.$("mic").attrs["aria-pressed"]).toBe("true")
  await slow.press()
  open({
    getTracks: () => [
      {
        stop: () => {
          late.stopped = true
        },
      },
    ],
  })
  await settle()
  expect([late.stopped, slow.released(), slow.strip()]).toEqual([true, true, ""])
})

test("Alt+V and F8 start and stop; a hidden composer ignores them", async () => {
  const p = page()
  p.key({ code: "KeyV", altKey: true })
  await settle()
  p.hear(1)
  p.key({ key: "F8" })
  await settle()
  expect(p.clips.length).toBe(1)
  p.$("composer").hidden = true
  p.key({ key: "F8" })
  await settle()
  expect(p.asked()).toBe(1)
})

test("leaving the page or the conversation releases the microphone at once", async () => {
  for (const leave of [
    (p: Any) => p.W.leaveDictation(),
    (p: Any) => p.win.fire("pagehide"),
    (p: Any) => {
      p.doc.visibilityState = "hidden"
      p.doc.fire("visibilitychange")
    },
  ]) {
    const p = page()
    await p.press()
    p.hear(1)
    leave(p)
    expect([p.released(), p.clips.length]).toEqual([true, 0])
  }
})

test("another view while it is being written down loses nothing", async () => {
  const p = page()
  await p.press()
  p.hear(1)
  p.$("mic").fire("click")
  p.W.leaveDictation()
  p.$("composer").hidden = true
  p.key({ key: "Escape" })
  await settle()
  expect(p.$("text").value).toBe("spoken words")
  expect(p.toasts).toEqual(["What you said is in your message."])
})

test("a recording kept to send again survives another view", async () => {
  const p = page({ answers: [{ status: 429, body: { ok: false } }] })
  await p.press()
  p.hear(1)
  await p.press()
  p.W.leaveDictation()
  p.strips("retry")
  await settle()
  expect(p.$("text").value).toBe("spoken words")
})

test("the shortcut leaves another field alone", async () => {
  const p = page()
  p.doc.activeElement = { tagName: "TEXTAREA" }
  p.key({ key: "F8" })
  await settle()
  expect(p.asked()).toBe(0)
})

test("the longest recording ends by itself and is written down", async () => {
  const p = page()
  await p.press()
  p.hear(4)
  await settle()
  expect(p.released()).toBe(true)
  expect(readWav(p.clips[0] as Uint8Array, 3).length).toBe(3 * 16_000)
})

test("no HTTPS, a refusal and no microphone each say their own thing", async () => {
  const plain = page({ secure: false })
  await plain.press()
  expect(plain.strip()).toContain("baton web --https")
  const fail = (name: string) => () => Promise.reject(Object.assign(new Error(name), { name }))
  const refused = page({ media: fail("NotAllowedError") })
  await refused.press()
  expect(refused.strip()).toContain("blocked for this page")
  expect(refused.released()).toBe(true)
  const none = page({ media: fail("NotFoundError") })
  await none.press()
  expect(none.strip()).toContain("No microphone found")
  none.strips("dismiss")
  expect(none.strip()).toBe("")
})

test("a busy Baton keeps the recording to send again", async () => {
  const p = page({ answers: [{ status: 429, body: { ok: false, error: "busy", reason: "busy" } }] })
  await p.press()
  p.hear(1)
  await p.press()
  expect(p.strip()).toContain("busy writing down other recordings")
  p.strips("retry")
  await settle()
  expect(p.clips[1]).toEqual(p.clips[0])
  expect(p.$("text").value).toBe("spoken words")
})

test("the first time, it shows what would be downloaded and downloads only after the button", async () => {
  const model = (id: string, bytes: number) => ({ id, title: id, blurb: "b", license: "CC-BY-4.0", source: "s", bytes, hosts: ["huggingface.co"] })
  const offer = {
    dir: "/state/dictation",
    engine: { name: "sherpa-onnx 1", license: "Apache-2.0", source: "https://github.com/k2-fsa/sherpa-onnx" },
    models: [model("parakeet", 681e6), model("whisper-base", 170e6)],
  }
  const p = page({ status: { state: "setup", canSetup: true, maxSeconds: 60, offer } })
  await p.press()
  const body = p.$("dl-body").innerHTML
  for (const s of ["about 681 MB", "about 170 MB", "CC-BY-4.0", "Apache-2.0", "huggingface.co", "/state/dictation"]) expect(body).toContain(s)
  expect([p.asked(), p.posts.length, p.released()]).toEqual([0, 0, true])
  // the dialog has the focus, so Enter can't send what's in the box behind it
  expect(p.focused).toEqual(["input:checked"])
  p.dialog().fire("change", { target: { name: "dl-model", value: "whisper-base" } })
  p.setStatus({ state: "installing", maxSeconds: 60, progress: { done: 85e6, total: 170e6 } })
  p.dialog().fire("click", { target: { closest: () => ({ dataset: { dl: "get" } }) } })
  await settle()
  expect(p.posts).toEqual([["/api/dictate/setup", { consent: true, model: "whisper-base" }]])
  expect(p.$("dl-n").textContent).toBe("85 MB of 170 MB")
  expect(p.focused.at(-1)).toBe("[data-x]")
  p.setStatus({ state: "ready", maxSeconds: 60 })
  p.later.pop()?.()
  await settle()
  expect(p.toasts.at(-1)).toContain("ready")
  // it never starts recording on its own
  expect(p.asked()).toBe(0)
})

test("after a no in the installer it says so, and opens the download only from its Install button", async () => {
  const offer = {
    dir: "/d",
    engine: { name: "e", license: "l", source: "https://x" },
    models: [{ id: "parakeet", title: "Parakeet", blurb: "b", license: "l", source: "s", bytes: 681e6, hosts: ["h"] }],
  }
  const p = page({ status: { state: "setup", declined: true, canSetup: true, maxSeconds: 60, offer } })
  await p.press()
  expect(p.strip()).toContain("isn’t installed")
  expect(p.strip()).toContain('data-dict="install"')
  expect([p.dialog(), p.asked(), p.posts.length, p.released()]).toEqual([null, 0, 0, true])
  p.strips("dismiss")
  expect(p.strip()).toBe("")
  await p.press()
  p.strips("install")
  expect(p.strip()).toBe("")
  expect(p.$("dl-body").innerHTML).toContain("about 681 MB")
  expect(p.posts).toEqual([])
})

test("a browser that may not start the download is told why", async () => {
  const p = page({ status: { state: "setup", canSetup: false, why: "start it on the computer running Baton", maxSeconds: 60 } })
  await p.press()
  expect(p.strip()).toContain("start it on the computer running Baton")
  expect(p.dialog()).toBe(null)
})

test("on the narrowest phones the / button makes room, so the recipient's name stays readable", () => {
  expect(STYLES).toContain("@media (max-width: 439px) { .cbar .ib.slash { display: none; } }")
})

test("before there is a lead, the message bar names it without an icon", () => {
  const p = page()
  p.W.S.view = { lead: null }
  p.W.target()
  expect(p.$("to").innerHTML).toStartWith("<span>Lead</span>")
  expect(p.$("to").innerHTML).not.toContain("[lead]")
})

test("a read-only link has no microphone and no shortcut", async () => {
  const p = page({ viewOnly: "v_x" })
  expect(p.$("mic").hidden).toBe(true)
  p.key({ key: "F8" })
  await settle()
  expect(p.asked()).toBe(0)
})

test("after an update the strip says once that dictation exists; dismissing or installing ends it", async () => {
  const model = { id: "parakeet", title: "Parakeet v3", blurb: "", license: "CC-BY-4.0", bytes: 681e6, hosts: ["huggingface.co"] }
  const status = {
    state: "setup",
    news: true,
    canSetup: true,
    maxSeconds: 3,
    model,
    offer: { dir: "/d", engine: { name: "e", license: "MIT", source: "https://e.test" }, models: [model] },
  }
  for (const what of ["dismiss", "install"]) {
    const p = page({ status })
    await settle()
    expect(p.strip()).toContain("New: speak your messages")
    expect(p.strip()).toContain("681 MB")
    // another view and back: still there
    p.W.leaveDictation()
    expect([p.strip().includes("New:"), p.posts.length]).toEqual([true, 0])
    p.strips(what)
    expect(p.posts).toEqual([["/api/dictate/setup", { seen: true }]])
    expect([p.strip(), !!p.dialog()]).toEqual(["", what === "install"])
  }
  // a browser that may not start the download isn't told
  const guest = page({ status: { ...status, canSetup: false } })
  await settle()
  expect(guest.strip()).toBe("")
})

/** Until the page's loop has got there. */
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(ok()).toBe(true)
}

test("live: words land in the box while speaking, corrected in place, with nothing else on the screen", async () => {
  const p = page({ live: [{ tail: "at" }, { settled: "Add a", tail: "tess" }, { settled: "Add a test." }] })
  const text = p.$("text")
  text.value = "lead:"
  text.setSelectionRange(5, 5)
  await p.press()
  p.hear(1)
  await until(() => text.value === "lead: at")
  expect(p.strip()).toBe("")
  p.hear(1)
  await until(() => text.value === "lead: Add a tess")
  // two minutes are no limit here
  p.hear(4)
  await until(() => text.value === "lead: Add a test.")
  expect(p.$("mic").attrs["aria-pressed"]).toBe("true")
  p.hear(0.1)
  await p.press()
  await until(() => p.$("mic").attrs["aria-label"] === "Dictate" && !p.$("mic").disabled)
  expect(p.released()).toBe(true)
  expect(p.clips.length).toBe(0)
  let at = 0
  for (const c of p.live) {
    expect(Number(c.q.get("at"))).toBe(at)
    at += c.samples
  }
  expect([at, p.live.at(-1)?.q.get("done")]).toEqual([6.1 * 16_000, "1"])
  const first = new Int16Array(p.live[0]?.body.buffer)
  expect(Math.max(...first)).toBeGreaterThan(12_000)
})

test("live: Escape takes the words back; what was typed meanwhile stays", async () => {
  const p = page({ live: [{ tail: "one" }, { tail: "one two" }] })
  const text = p.$("text")
  await p.press()
  p.hear(1)
  await until(() => text.value === "one")
  text.value = "Note: one"
  text.setSelectionRange(9, 9)
  p.hear(1)
  await until(() => text.value === "Note: one two")
  p.key({ key: "Escape" })
  expect([text.value, p.released()]).toEqual(["Note: ", true])
  await until(() => p.live.at(-1)?.q.get("cancel") === "1")
  expect(text.value).toBe("Note: ")
})

test("live: Send while speaking waits for the last words, and sends once", async () => {
  const p = page({ live: [{ tail: "ship" }, { settled: "ship it" }] })
  const sent: string[] = []
  const form = p.$("composer")
  form.requestSubmit = () => {
    sent.push(p.$("text").value)
  }
  await p.press()
  p.hear(1)
  await until(() => p.$("text").value === "ship")
  p.hear(0.1)
  expect(p.W.afterDictation(form.requestSubmit)).toBe(true)
  await until(() => sent.length > 0)
  expect([sent, p.released(), p.W.afterDictation(form.requestSubmit)]).toEqual([["ship it"], true, false])
})

test("live: a lost connection sends the same part again, then gives up and keeps the words", async () => {
  const gone = new Error("network")
  const p = page({ live: [{ tail: "kept" }, gone, { tail: "kept on" }, gone] })
  await p.press()
  p.hear(1)
  await until(() => p.$("text").value === "kept")
  p.later.length = 0
  p.hear(1)
  await until(() => p.later.length > 0)
  const again = p.live.length
  for (let i = 0; i < 6 && !p.strip(); i++) {
    for (const f of p.later.splice(0)) f()
    p.hear(1)
    await settle()
    await new Promise((r) => setTimeout(r, 20))
  }
  expect(p.live[again]?.q.get("at")).toBe(p.live[again - 1]?.q.get("at") as string)
  expect(p.strip()).toContain("No connection to Baton")
  expect([p.$("text").value, p.released()]).toEqual(["kept on", true])
})

test("live: another view or a hidden page closes the microphone and keeps the words", async () => {
  const p = page({ live: [{ tail: "so" }, { settled: "so far" }] })
  await p.press()
  p.hear(1)
  await until(() => p.$("text").value === "so")
  p.doc.visibilityState = "hidden"
  p.doc.fire("visibilitychange")
  expect(p.released()).toBe(true)
  await until(() => p.$("text").value === "so far")
  expect(p.strip()).toBe("")
})

test("live: a message waiting for its last words isn't sent from another conversation", async () => {
  const p = page({ live: [{ tail: "for" }, { settled: "for you" }] })
  let sent = 0
  await p.press()
  p.hear(1)
  await until(() => p.$("text").value === "for")
  p.W.afterDictation(() => sent++)
  p.W.leaveDictation()
  await until(() => p.$("text").value === "for you")
  await settle()
  expect(sent).toBe(0)
})
