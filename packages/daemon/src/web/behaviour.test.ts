import { expect, test } from "bun:test"
import { webActions } from "./actions.ts"
import { webAsk } from "./ask.ts"
import { webBoot } from "./client.ts"
import { isLongPaste, pasteLabel, withPastes } from "./compose.ts"
import { webComposer } from "./composer.ts"
import { webCore } from "./core.ts"
import { webFeed } from "./feed.ts"
import { webLive } from "./live.ts"
import { webNotify } from "./notify.ts"
import { webPanels } from "./panels.ts"
import { webPickers } from "./pickers.ts"
import { webUsage } from "./usage.ts"
import { webViews } from "./views.ts"

// The page's parts one at a time, as the page runs them, on a DOM made of only what each one touches.

type Any = any
type Handler = (e: Any) => void

/** An element: listeners you can fire, a value, focus tracked on `doc`. */
function fakeDoc() {
  const doc: Any = { on: {} as Record<string, Handler[]>, activeElement: null, body: { classList: { add() {}, remove() {} } } }
  doc.addEventListener = (n: string, f: Handler) => {
    doc.on[n] = [...(doc.on[n] ?? []), f]
  }
  doc.querySelector = () => null
  doc.querySelectorAll = () => []
  const el = (more: Any = {}): Any => {
    const on: Record<string, Handler[]> = {}
    const e: Any = {
      value: "",
      innerHTML: "",
      hidden: false,
      style: {},
      dataset: {},
      offsetHeight: 0,
      offsetWidth: 0,
      scrollHeight: 0,
      selectionStart: 0,
      selectionEnd: 0,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener: (n: string, f: Handler) => {
        on[n] = [...(on[n] ?? []), f]
      },
      fire: (n: string, ev: Any = {}) => {
        const event = { preventDefault() {}, stopPropagation() {}, target: e, ...ev }
        for (const f of on[n] ?? []) f(event)
      },
      setAttribute() {},
      removeAttribute() {},
      querySelector: () => null,
      contains: (x: Any) => x === e || x?.inside === e,
      matches: () => false,
      closest: () => null,
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
      setSelectionRange: (a: number, b: number) => Object.assign(e, { selectionStart: a, selectionEnd: b }),
      setRangeText: (t: string, a: number, b: number) => {
        e.value = e.value.slice(0, a) + t + e.value.slice(b)
      },
      focus: () => {
        doc.activeElement = e
      },
      blur: () => {
        if (doc.activeElement === e) doc.activeElement = doc.body
      },
      ...more,
    }
    return e
  }
  return { doc, el }
}
/** What the page left for a timer. */
const later: (() => void)[] = []
const run = (part: Any, W: Any, window: Any = {}) =>
  new Function("window", "CSS", "setTimeout", "clearTimeout", `return (${part.toString()})`)(
    { matchMedia: () => ({ matches: false }), innerHeight: 900, innerWidth: 1440, ...window },
    { escape: (s: string) => s },
    (f: () => void) => {
      later.push(f)
      return later.length
    },
    () => {},
  )(W)
const setHTML = (el: Any, h: string) => {
  el.innerHTML = h
}
const settle = () => new Promise((r) => setTimeout(r, 0))

/** The question card above the composer, with the agent's two questions and a field for your own words. */
function ask() {
  const { doc, el } = fakeDoc()
  const box = el()
  const posts: Any[] = []
  let answer: (r: Any) => void = () => {}
  const q = (header: string) => ({ header, question: `${header}?`, options: [{ label: "A" }, { label: "B" }] })
  const S: Any = {
    view: {
      agents: [],
      lead: { id: "l" },
      attention: [{ kind: "question", requestId: "r", agentId: "a", agent: "codex-1", questions: [q("First"), q("Second")] }],
    },
    route: { name: "lead", id: "" },
    ...{ qd: {}, qstep: {}, qsending: new Set(), dismissed: new Set(), askFolds: {}, feeds: {} },
  }
  const W: Any = {
    S,
    doc,
    lib: {},
    $: () => box,
    esc: String,
    icon: () => "",
    logo: () => "",
    glyph: () => "",
    store: { get: () => null, set: () => true },
    stamp: () => "",
    since: () => "",
    plural: (n: number, w: string) => `${n} ${w}`,
    isOpen: () => true,
    nameOf: (a: Any) => a?.name,
    agentById: () => null,
    chatAgent: () => null,
    toast() {},
    setHTML,
    act: (path: string, body: Any) => {
      posts.push([path, body])
      return new Promise((r) => {
        answer = r
      })
    },
  }
  run(webAsk, W)
  W.render = () => W.askDock()
  W.render()
  /** Type in the card's own-words field, which keeps the focus as in a browser. */
  const type = (text: string) => {
    const field = el({ inside: box, matches: (s: string) => s.includes("input"), closest: (s: string) => (s === "[data-qcard]" ? {} : null) })
    field.focus()
    const qi = S.qstep.r || 0
    S.qd.r[qi] = { picked: [], other: true, text }
    return field
  }
  return { W, S, box, posts, type, reply: (r: Any) => answer(r) }
}

test("Enter in your own words goes on to the next question, though the field still has the focus", () => {
  const { W, box, type } = ask()
  expect(box.innerHTML).toContain("First?")
  type("mine")
  // an update from the run leaves the card alone while you type
  W.render()
  W.qstep("r", 1)
  expect(box.innerHTML).toContain("Second?")
  expect(box.innerHTML).toContain("Question 2 of 2")
})

test("an answer goes out once: Send is off at once, and stays off until the card goes", async () => {
  const { W, box, posts, type, reply } = ask()
  type("one")
  W.qstep("r", 1)
  type("two")
  expect(box.innerHTML).toMatch(/data-qsend="r"[^>]*>/)
  expect(box.innerHTML).not.toMatch(/data-qsend="r"[^>]* disabled/)
  W.sendAnswers("r", "a")
  expect(box.innerHTML).toMatch(/data-qsend="r"[^>]* disabled/)
  W.sendAnswers("r", "a")
  expect(posts).toEqual([["/api/answer", { agentId: "a", requestId: "r", answers: { "First?": "one", "Second?": "two" } }]])
  reply({ ok: true })
  await settle()
  W.sendAnswers("r", "a")
  expect(posts.length).toBe(1)
})

test("an answer that didn't arrive can be sent again, with what you wrote", async () => {
  const { W, box, posts, type, reply } = ask()
  type("one")
  W.qstep("r", 1)
  type("two")
  W.sendAnswers("r", "a")
  reply(undefined)
  await settle()
  expect(box.innerHTML).not.toMatch(/data-qsend="r"[^>]* disabled/)
  W.sendAnswers("r", "a")
  expect(posts.length).toBe(2)
  expect(posts[1]).toEqual(posts[0])
})

/** The composer over a browser's storage: make a second one on the same `disk` and the page was reloaded. */
function composer(disk: Map<string, string>, o: { full?: boolean; fail?: boolean } = {}) {
  const { doc, el } = fakeDoc()
  const els: Record<string, Any> = {}
  const $ = (id: string) => {
    els[id] ??= el()
    return els[id]
  }
  const sent: string[] = []
  const toasts: string[] = []
  /** The button in the last toast that has one. */
  let button: Any = null
  const lead = { id: "l", lead: true, name: "lead", status: "idle" }
  const W: Any = {
    S: { view: { lead }, to: "", files: new Map(), pastes: [], pasteN: 0, picked: new Set(), sent: [], hist: -1, draft: "", sugg: null, delivery: "queue" },
    $,
    doc,
    lib: { isLongPaste, pasteLabel, withPastes },
    esc: String,
    icon: () => "",
    logo: () => "",
    store: {
      get: (k: string) => JSON.parse(disk.get(k) ?? "null"),
      set: (k: string, v: unknown) => {
        if (o.full && k === "pastes") return false
        disk.set(k, JSON.stringify(v))
        return true
      },
    },
    api: (_path: string, body: Any) => {
      sent.push(body.text)
      return o.fail ? Promise.reject(new Error("offline")) : Promise.resolve({})
    },
    setHTML,
    toast: (t: string, _kind: string, action: Any) => {
      toasts.push(t)
      button = action ?? button
    },
    phone: () => false,
    agentNamed: () => null,
    agentById: () => null,
    agentsAll: () => [lead],
    chatAgent: () => lead,
    commands: () => [],
    nameOf: () => "Lead",
    modelName: () => "",
    way: () => ["queue", "Queue", "wait", ""],
    runCommand: (t: string) => sent.push(`ran ${t}`),
  }
  run(webComposer, W)
  W.target()
  const write = (t: string) => {
    $("text").value = t
    $("text").fire("input")
  }
  const paste = (t: string) => $("text").fire("paste", { clipboardData: { getData: () => t } })
  return { W, $, sent, toasts, write, paste, button: () => button, send: () => $("composer").fire("submit") }
}
const LONG = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n")

test("a long paste outlives a reload and goes out whole", () => {
  const disk = new Map<string, string>()
  const a = composer(disk)
  a.write("why does this fail?")
  a.paste(LONG)
  // the text you edit never holds the paste, so no edit can damage it
  expect(a.$("text").value).toBe("why does this fail?")
  const b = composer(disk)
  expect(b.$("pastes").hidden).toBe(false)
  expect(b.$("pastes").innerHTML).toContain("Pasted text #1 · 30 lines")
  b.paste(`${LONG}\nmore`)
  expect(b.$("pastes").innerHTML).toContain("Pasted text #2 · 31 lines")
  b.write("why does it fail?")
  b.send()
  expect(b.sent).toEqual([`why does it fail?\n\n${LONG}\n\n${LONG}\nmore`])
  // sent: nothing of it comes back
  expect(composer(disk).$("pastes").hidden).toBe(true)
})

test("a paste alone can be sent, and one that starts with / is not run", () => {
  const a = composer(new Map())
  expect(a.$("send").disabled).toBe(true)
  a.paste(`/kill all\n${LONG}`)
  expect(a.$("send").disabled).toBe(false)
  a.send()
  expect(a.sent).toEqual([`Pasted text:\n\n/kill all\n${LONG}`])
})

test("a message that didn't go out comes back with its pastes, but never into the next one", async () => {
  const a = composer(new Map(), { fail: true })
  a.write("look")
  a.paste(LONG)
  a.send()
  expect(a.$("pastes").hidden).toBe(true)
  await settle()
  expect(a.$("text").value).toBe("look")
  expect(a.W.S.pastes.map((p: Any) => p.text)).toEqual([LONG])
  a.send()
  a.write("the next one")
  await settle()
  expect(a.$("text").value).toBe("the next one")
  expect(a.W.S.pastes).toEqual([])
  expect(a.toasts.at(-1)).toBe("offline Your message wasn’t sent.")
  // ↑ has all of it, and then the next one is where it was
  a.$("text").fire("keydown", { key: "ArrowUp" })
  expect(a.$("text").value).toBe(`look\n\n${LONG}`)
  a.$("text").fire("keydown", { key: "ArrowDown" })
  expect(a.$("text").value).toBe("the next one")
})

test("Restore in the error brings a failed message back as it was, and swaps it with what you're writing", async () => {
  const a = composer(new Map(), { fail: true })
  const codex = { id: "c", name: "codex-1", status: "idle" }
  a.W.agentById = (id: string) => (id === "c" ? codex : null)
  a.write("look")
  a.paste(LONG)
  a.W.S.to = "c"
  a.send()
  a.write("the next one")
  await settle()
  const restore = a.button()
  expect(restore.label).toBe("Restore")
  restore.run()
  expect(a.$("text").value).toBe("look")
  expect(a.W.S.pastes.map((p: Any) => p.text)).toEqual([LONG])
  expect(a.W.S.to).toBe("c")
  // what made room has its own way back, and nothing of the two is mixed
  expect(a.toasts.at(-1)).toContain("set aside")
  a.button().run()
  expect(a.$("text").value).toBe("the next one")
  expect(a.W.S.pastes).toEqual([])
  expect(a.W.S.to).toBe("")
})

test("a message that fails after you left its chat doesn't land in the other one", async () => {
  const a = composer(new Map(), { fail: true })
  const lead = a.W.chatAgent()
  a.write("for the lead")
  a.send()
  a.W.chatAgent = () => ({ id: "c", name: "codex-1", status: "idle" })
  await settle()
  expect(a.$("text").value).toBe("")
  a.button().run()
  expect(a.$("text").value).toBe("for the lead")
  // still for the lead, though codex-1's chat is open
  expect(a.W.S.to).toBe(lead.id)
})

test("a failed message leaves a paste for the next one alone", async () => {
  const a = composer(new Map(), { fail: true })
  a.paste(LONG)
  a.send()
  a.paste(`other\n${LONG}`)
  await settle()
  expect(a.W.S.pastes.map((p: Any) => p.text)).toEqual([`other\n${LONG}`])
})

test("a command that takes no free text runs as typed and keeps the pastes; a question gets them", () => {
  const a = composer(new Map())
  a.W.commands = () => ["kill", "spawn", "btw"].map((name) => ({ name, group: "Agents" })).concat([{ name: "mine", group: "Custom" }])
  a.W.slash = (c: Any) => `/${c.name}`
  a.paste(LONG)
  for (const t of ["/spawn", "/kill codex-1", "/unknown"]) {
    a.write(t)
    a.send()
  }
  expect(a.sent).toEqual(["ran /spawn", "ran /kill codex-1", "ran /unknown"])
  expect(a.$("pastes").hidden).toBe(false)
  a.write("/btw why?")
  a.send()
  expect(a.sent.at(-1)).toBe(`ran /btw why? ${LONG}`)
  expect(a.$("pastes").hidden).toBe(true)
  a.paste(LONG)
  a.write("/mine")
  a.send()
  expect(a.sent.at(-1)).toBe(`ran /mine ${LONG}`)
})

test("a browser with no room for the paste says so, and still sends it", () => {
  const a = composer(new Map(), { full: true })
  a.paste(LONG)
  expect(a.toasts[0]).toContain("no room")
  a.send()
  expect(a.sent).toEqual([LONG])
})

test("a file picked at the start of a draft is still a file after a reload", () => {
  const disk = new Map<string, string>()
  const a = composer(disk)
  a.W.S.picked.add("src/app.ts")
  a.write("@src/app.ts is broken")
  const b = composer(disk)
  b.send()
  expect(b.sent).toEqual(["`@src/app.ts` is broken"])
})

test("a renamed agent's name changes in what it already said", () => {
  const W: Any = {
    S: { feeds: { a: [{ k: "text", id: "1", ts: 1, text: "hi" }] }, cards: [], win: {}, open: new Set(), shut: new Set(), ui: 0, view: { pending: [] } },
    lib: {},
    esc: String,
    icon: () => "",
    logo: () => "",
    stamp: () => "",
    since: () => "",
    plural: String,
    isOpen: () => false,
    delta: () => "",
    path: String,
    mdToHtml: String,
    narrow: () => false,
    nameOf: (a: Any) => a.name,
    stateOf: () => ({ s: "idle" }),
  }
  run(webFeed, W)
  const html = (name: string) =>
    W.feedView({ id: "a", name }, true)
      .map((r: Any) => r.h)
      .join("")
  expect(html("claude-1")).toContain("claude-1")
  expect(html("fixer")).toContain("fixer")
  expect(html("fixer")).not.toContain("claude-1")
})

test("arrows in an empty menu do nothing: Enter still picks the first entry that arrives", async () => {
  const { doc, el } = fakeDoc()
  doc.querySelector = () => ({})
  const list = el()
  const input = el()
  const layer = el({ firstElementChild: el(), querySelector: (s: string) => (s === "input" ? input : list) })
  const S: Any = { files: new Map(), picked: new Set(), view: { agents: [] } }
  const text = el()
  const W: Any = {
    S,
    doc,
    $: () => text,
    esc: String,
    icon: () => "",
    store: { get: () => null, set: () => true },
    api: () => Promise.resolve({ files: [{ path: "src/app.ts" }] }),
    layer: () => layer,
    closeLayer() {},
    phone: () => false,
    grow() {},
    target() {},
    toast() {},
  }
  run(webPickers, W)
  W.attach(el({ isConnected: true }))
  input.value = "app"
  input.fire("input")
  layer.fire("keydown", { key: "ArrowDown" })
  layer.fire("keydown", { key: "ArrowUp" })
  // the files arrive
  later.pop()?.()
  await settle()
  layer.fire("keydown", { key: "Enter" })
  expect([...S.picked]).toEqual(["src/app.ts"])
})

/** Open a pairing link in a browser that holds `key`; `answers` are the daemon's, by path. */
async function openPairingLink(key: string, answers: Record<string, () => Any>) {
  const calls: string[] = []
  const kept = new Map(key ? [["baton-token:127.0.0.1:1", key]] : [])
  let reloads = 0
  const doc: Any = { querySelector: () => null, body: { innerHTML: "" } }
  const location = { hash: "#p=code", pathname: "/", host: "127.0.0.1:1", reload: () => reloads++ }
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
  const fetchIt = async (path: string, o: Any) => {
    calls.push(path === "/api/pair" ? `${path} ${o.body}` : `${path} ${o.headers.Authorization}`)
    return answers[path]?.()
  }
  const names = ["window", "document", "location", "history", "localStorage", "fetch"]
  const started = new Function(...names, `return (${webCore.toString()})`)(
    { addEventListener() {} },
    doc,
    location,
    { replaceState() {} },
    storage,
    fetchIt,
  )({ lib: {} })
  expect(started).toBe(false)
  for (let i = 0; i < 3; i++) await settle()
  return { calls, reloads, key: kept.get("baton-token:127.0.0.1:1"), page: doc.body.innerHTML as string }
}
const reply = (status: number, body: Any) => () => Response.json(body, { status })

test("a pairing link keeps a key that already has full control, and pairs otherwise", async () => {
  const pair = reply(200, { token: "new" })
  const paired = '/api/pair {"code":"code"}'
  const again = await openPairingLink("mine", { "/api/commands": reply(200, { full: true }), "/api/pair": pair })
  expect(again).toMatchObject({ calls: ["/api/commands Bearer mine"], reloads: 1, key: "mine" })
  // no key yet; one that was revoked; one that can only watch or ask
  expect(await openPairingLink("", { "/api/pair": pair })).toMatchObject({ calls: [paired], reloads: 1, key: "new" })
  for (const answer of [reply(401, { error: "unauthorized" }), reply(200, { full: false })])
    expect(await openPairingLink("old", { "/api/commands": answer, "/api/pair": pair })).toMatchObject({
      calls: ["/api/commands Bearer old", paired],
      reloads: 1,
      key: "new",
    })
  const wrong = await openPairingLink("", { "/api/pair": reply(403, { error: "This pairing code is wrong" }) })
  expect(wrong.reloads).toBe(0)
  expect(wrong.page).toContain("This pairing code is wrong")
})

test("a new project opens on the chat, with its message box: the lead only starts with your first message", () => {
  const open = (view: Any) => {
    const { doc, el } = fakeDoc()
    const els: Record<string, Any> = {}
    const $ = (id: string) => {
      els[id] ??= el()
      return els[id]
    }
    const own: Any = {
      S: { view: { attention: [], ...view }, route: { name: "", id: "" }, cards: [], announced: 0, me: "you" },
      $,
      doc,
      esc: String,
      plural: String,
      needs: () => 0,
      agentById: () => null,
      welcome: () => [{ k: "hello", h: "" }],
      teamView: () => [],
      empty: () => [],
    }
    // everything else it calls only draws
    const W = new Proxy(own, { get: (t, k) => (k in t ? t[k] : () => undefined) })
    const names = ["window", "location", "history", "ResizeObserver", "setInterval"]
    class Watch {
      observe() {}
    }
    new Function(...names, `return (${webBoot.toString()})`)({ addEventListener() {} }, { hash: "" }, {}, Watch, () => 0)(W)
    return { route: own.S.route.name, box: !$("composer").hidden }
  }
  expect(open({ lead: null, agents: [] })).toEqual({ route: "lead", box: true })
  expect(open({ lead: { id: "l", lead: true }, agents: [] })).toEqual({ route: "lead", box: true })
  // a run of agents without a lead still opens on them
  expect(open({ lead: null, agents: [{ id: "a" }] })).toEqual({ route: "agents", box: false })
})

/** A part of the page alone: what it calls elsewhere only draws, but for what `own` says. */
function alone(part: Any, own: Any) {
  const { doc, el } = fakeDoc()
  const els: Record<string, Any> = {}
  const $ = (id: string) => {
    els[id] ??= el()
    return els[id]
  }
  const base = { $, doc, esc: String, icon: () => "", plural: String, store: { get: () => null, set: () => true }, lib: {}, setHTML, ...own }
  const W: Any = new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => "") })
  const names = ["window", "setTimeout", "clearTimeout", "setInterval", "requestAnimationFrame"]
  new Function(...names, `return (${part.toString()})`)(
    { matchMedia: () => ({ matches: false, addEventListener() {} }) },
    (f: () => void) => later.push(f),
    () => {},
    () => 0,
    () => 0,
  )(W)
  return { W, $, doc, el }
}

test("memory is asked for while the details are on screen: beside the page, or in the open sheet", () => {
  const asked = (narrow: boolean, menu: boolean) => {
    let n = 0
    const S = { view: { agents: [] }, conn: "live", menu, route: {} }
    const { W, doc } = alone(webPanels, { S, viewOnly: "", narrow: () => narrow, api: () => new Promise(() => void n++) })
    doc.visibilityState = "visible"
    W.pollMemory()
    return n
  }
  expect(asked(true, true)).toBe(1)
  expect(asked(true, false)).toBe(0)
  expect(asked(false, false)).toBe(1)
})

test("Ctrl+K leaves the question about your name open, and closes any other dialog", () => {
  const press = (keep: boolean) => {
    const { $, doc, el } = alone(webActions, { S: { view: null, open: new Set() }, viewOnly: "", calm: () => true })
    let removed = 0
    const scrim = el({ remove: () => removed++ })
    $("layer").querySelector = (s: string) => (s === "[data-keep]" ? (keep ? scrim : null) : scrim)
    for (const f of doc.on.keydown) f({ ctrlKey: true, key: "k", preventDefault() {}, target: el() })
    return removed
  }
  expect(press(true)).toBe(0)
  expect(press(false)).toBe(1)
})

/** The page's actions, with a click on a button that has this in its dataset; calls and toasts are listed. */
function actions(S: Any, api: (path: string, body?: Any) => Promise<Any>, more: Any = {}) {
  const calls: string[] = []
  const toasts: string[] = []
  const call = (path: string, body?: Any) => {
    calls.push(body ? `${path} ${JSON.stringify(body)}` : path)
    return api(path, body)
  }
  // what net.ts does with one: an error becomes a toast
  const act = (path: string, body: Any) => call(path, body).catch((e: Error) => void toasts.push(e.message))
  const a = alone(webActions, { S: { view: null, open: new Set(), pastes: [], sent: [], ...S }, viewOnly: "", calm: () => true, api: call, act, ...more })
  a.$("toasts").appendChild = (t: Any) => toasts.push(t.innerHTML)
  a.$("toasts").querySelectorAll = () => []
  a.doc.createElement = () => a.el()
  const click = async (dataset: Any) => {
    const t: Any = a.el({ dataset, getAttribute: () => null })
    t.closest = () => t
    for (const f of a.doc.on.click) f({ target: t })
    await settle()
  }
  return { ...a, calls, toasts, click }
}

test("Edit has all of a queued message before it leaves the queue, and never takes a draft's place", async () => {
  const whole = "x".repeat(50_000)
  const S = () => ({ view: { pending: [{ id: "i1", text: "x".repeat(16_000), agentId: "l" }] }, route: { name: "lead" } })
  const a = actions(S(), async (path) => (path.startsWith("/api/pending") ? { text: whole } : { ok: true }), { chatAgent: () => ({ id: "l" }) })
  a.$("text").value = "my draft"
  await a.click({ edit: "i1" })
  expect(a.calls).toEqual([])
  expect(a.$("text").value).toBe("my draft")
  expect(a.toasts.at(-1)).toContain("Send or clear")
  a.$("text").value = ""
  await a.click({ edit: "i1" })
  expect(a.calls).toEqual(["/api/pending?id=i1", '/api/cancel {"inputId":"i1"}'])
  expect(a.$("text").value).toBe(whole)
  // its text can't be had: it stays queued
  const b = actions(S(), () => Promise.reject(new Error("offline")))
  await b.click({ edit: "i1" })
  expect(b.calls).toEqual(["/api/pending?id=i1"])
  expect(b.$("text").value).toBe("")
  expect(b.toasts.at(-1)).toContain("offline")
})

test("New agent waits for the list of agents, never guesses it, and can ask again", async () => {
  let answer: () => Promise<Any> = () => Promise.reject(new Error("offline"))
  const a = actions({ catalog: null }, () => answer())
  const shown: string[] = []
  const layer = a.$("layer")
  layer.firstElementChild = a.el({ isConnected: true, querySelector: () => a.el(), querySelectorAll: () => [] })
  Object.defineProperty(layer, "innerHTML", { get: () => shown.at(-1) ?? "", set: (h) => shown.push(h) })
  await a.click({ new: "" })
  expect(shown).toHaveLength(1)
  expect(shown[0]).toContain("Looking for the agents")
  expect(a.$("sp-wait").innerHTML).toContain("Try again")
  expect(a.$("sp-wait").innerHTML).toContain('data-new=""')
  answer = async () => ({ adapters: [{ id: "codex", name: "Codex", installed: false }], roles: [] })
  await a.click({ new: "" })
  expect(a.calls).toEqual(["/api/catalog", "/api/catalog"])
  expect(shown.at(-1)).toContain("Codex")
  expect(shown.at(-1)).toContain("not installed")
})

test("a toast with a button stays until it is used; the others go by themselves", () => {
  const left: Any[] = []
  const a = actions({}, async () => ({}))
  a.$("toasts").appendChild = (t: Any) => left.push(t)
  let ran = 0
  const timers = later.length
  a.W.toast("Sent.")
  expect(later.length).toBe(timers + 1)
  left.length = 0
  a.W.toast("Not sent.", "err", { label: "Restore", run: () => ran++ })
  expect(later.length).toBe(timers + 1)
  const el = left[0]
  expect(el.innerHTML).toContain("Restore")
  const press = (what: string) => el.fire("click", { target: { closest: (s: string) => (s.includes(what) ? {} : null) } })
  press("data-drop")
  expect(ran).toBe(0)
  press("data-act")
  expect(ran).toBe(1)
})

test("leaving the history ends its search", () => {
  const S: Any = { view: { agents: [] }, route: { name: "history" }, runq: "login", runs: [{ id: "r1" }] }
  const { W } = alone(webViews, { S, viewOnly: "" })
  W.endSearch()
  expect([S.runq, S.runs]).toEqual(["", null])
  // without one, the list you have stays
  S.runs = [{ id: "r2" }]
  W.endSearch()
  expect(S.runs).toEqual([{ id: "r2" }])
})

test("a line in a live pane goes to that agent: into its turn while it works, once, and it stays when it didn't arrive", async () => {
  const agents: Any = {
    l: { id: "l", lead: true, name: "lead", s: "work" },
    a: { id: "a", name: "codex-1", s: "work" },
    b: { id: "b", name: "gemini-1", s: "done" },
  }
  const sent: Any[] = []
  let answer: (r: Any) => void = () => {}
  const { doc, el } = alone(webLive, {
    S: { route: { name: "live" } },
    agentById: (id: string) => agents[id],
    stateOf: (a: Any) => ({ s: a.s }),
    nameOf: (a: Any) => a.name,
    act: (path: string, body: Any) => {
      sent.push([path, body])
      return new Promise((r) => {
        answer = r
      })
    },
  })
  const input = el({ value: "  use the new table  ", readOnly: false })
  const submit = (id: string) => {
    for (const f of doc.on.submit) f({ target: { dataset: { lpmsg: id }, querySelector: () => input }, preventDefault() {} })
  }
  submit("a")
  submit("a")
  expect(sent).toEqual([["/api/submit", { text: "@codex-1 use the new table", delivery: "steer" }]])
  answer(undefined)
  await settle()
  expect([input.value.trim(), input.readOnly]).toEqual(["use the new table", false])
  // a finished one starts a new turn, the lead needs no name
  submit("b")
  expect(sent[1]).toEqual(["/api/submit", { text: "@gemini-1 use the new table" }])
  answer({ ok: true })
  await settle()
  expect(input.value).toBe("")
  input.value = "stop there"
  submit("l")
  expect(sent[2]).toEqual(["/api/submit", { text: "stop there", delivery: "steer" }])
})

test("in the live view a question is asked in its pane only, and above the page on the others", () => {
  const { W, S, box } = ask()
  W.liveHas = (id: string) => id === "a"
  S.route = { name: "live", id: "" }
  W.render()
  expect(box.hidden).toBe(true)
  // an agent without a pane still gets the place above the page
  W.liveHas = () => false
  W.render()
  expect(box.hidden).toBe(false)
  W.liveHas = () => true
  S.route = { name: "changes", id: "" }
  W.render()
  expect(box.hidden).toBe(false)
})

/** The page's notices with a browser that shows notifications: what it showed, and the timers it left. */
function notices(o: { on?: boolean; permission?: string; viewer?: boolean } = {}) {
  const { doc, el } = fakeDoc()
  const shown: Any[] = []
  const timers = new Map<number, () => void>()
  const disk: Any = { notify: o.on ?? true }
  let asked = 0
  let n = 0
  class Notification {
    static permission = o.permission ?? "granted"
    static requestPermission = async () => {
      asked++
      return Notification.permission
    }
    constructor(title: string, more: Any) {
      shown.push(Object.assign(this, { title }, more))
    }
    close() {
      Object.assign(this, { closed: true })
    }
  }
  const icon = el({ getAttribute: () => "data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E" })
  const links: string[] = []
  icon.cloneNode = () => el({ setAttribute: (_n: string, v: string) => links.push(v) })
  icon.replaceWith = () => {}
  const S: Any = { view: { title: "Login", project: "app", lead: { id: "l", s: "idle" }, agents: [], attention: [], pending: [] } }
  const went: string[] = []
  const W: Any = {
    ...{ S, doc, $: () => icon, viewOnly: o.viewer ? "x" : "", render() {}, toast() {} },
    store: { get: (k: string) => disk[k] ?? null, set: (k: string, v: Any) => (disk[k] = v) },
    plural: (c: number, w: string) => `${c} ${w}${c === 1 ? "" : "s"}`,
    needs: () => S.view.attention.length,
    inbox: () => S.view.attention.map((a: Any, i: number) => ({ a, i })),
    agentsAll: () => [S.view.lead, ...S.view.agents],
    agentById: (id: string) => S.view.agents.find((a: Any) => a.id === id),
    nameOf: (a: Any) => a.name,
    stateOf: (a: Any) => ({ s: a.s }),
    withChanges: () => S.view.agents.filter((a: Any) => a.changed),
    go: (name: string) => went.push(name),
  }
  const window = { isSecureContext: true, addEventListener() {}, focus() {} }
  new Function("window", "navigator", "Notification", "setTimeout", "clearTimeout", `return (${webNotify.toString()})`)(
    window,
    {},
    Notification,
    (f: () => void) => {
      timers.set(++n, f)
      return n
    },
    (id: number) => timers.delete(id),
  )(W)
  doc.visibilityState = "hidden"
  const pass = () => {
    const all = [...timers.values()]
    timers.clear()
    for (const f of all) f()
  }
  return { W, S, doc, shown, went, links, pass, asked: () => asked, disk }
}
const QUESTION = { kind: "question", requestId: "q1", agentId: "a", agent: "codex-1", title: "codex-1 asks", questions: [{ question: "Which one?" }] }

test("a question tells you once, only while you're elsewhere and only when it's turned on; clicking opens it", () => {
  const n = notices()
  n.W.news()
  n.S.view.attention = [QUESTION]
  n.W.news()
  n.W.news()
  expect(n.shown.map((x) => [x.title, x.body, x.silent])).toEqual([["codex-1 has a question", "Which one?", true]])
  expect(n.doc.title).toBe("(1) Login · app · Baton")
  expect(decodeURIComponent(n.links.at(-1) ?? "")).toContain("#ff7a1a")
  n.shown[0].onclick()
  expect([n.went, n.shown[0].closed]).toEqual([["inbox"], true])
  // answered: the mark goes
  n.S.view.attention = []
  n.W.news()
  expect(n.doc.title).toBe("Login · app · Baton")
  expect(n.links.at(-1)).not.toContain("ff7a1a")
  for (const quiet of [notices({ on: false }), notices({ permission: "default" }), notices({ viewer: true }), notices()]) {
    if (quiet.disk.notify && !quiet.W.viewOnly && quiet.W.notifyOn()) quiet.doc.visibilityState = "visible"
    quiet.W.news()
    quiet.S.view.attention = [QUESTION]
    quiet.W.news()
    expect(quiet.shown).toEqual([])
    // the count in the title is always there
    expect(quiet.doc.title).toStartWith("(1) ")
  }
})

test("what already waited when the page opened, or came with another chat, is not news", () => {
  const n = notices()
  n.S.view.attention = [QUESTION]
  n.W.news()
  n.S.view = { ...n.S.view, lead: { id: "l2", s: "idle" }, attention: [{ ...QUESTION, requestId: "q2" }] }
  n.W.news()
  expect(n.shown).toEqual([])
})

test("the team is done: told when everyone has been quiet for a while, not in the lead's pauses, not while it waits for you", () => {
  const n = notices()
  const lead = n.S.view.lead
  const step = (s: string) => {
    lead.s = s
    n.W.news()
  }
  // nobody has worked since the page opened
  step("idle")
  n.pass()
  expect(n.shown).toEqual([])
  step("work")
  step("idle")
  step("work")
  n.pass()
  expect(n.shown).toEqual([])
  n.S.view.agents = [{ id: "a", name: "codex-1", s: "done", changed: true }]
  step("idle")
  step("idle")
  n.pass()
  n.pass()
  expect(n.shown.map((x) => [x.title, x.body])).toEqual([["The team is done", "Login. 1 agent with work to merge"]])
  n.shown[0].onclick()
  expect(n.went).toEqual(["changes"])
  step("work")
  n.S.view.attention = [{ ...QUESTION, kind: "approval", agentId: "a" }]
  step("idle")
  n.pass()
  expect(n.shown.map((x) => x.title)).toEqual(["The team is done", "codex-1 needs your approval"])
})

test("a chat you left can't report its end under the next one's name", () => {
  const n = notices()
  n.S.view.lead.s = "work"
  n.W.news()
  n.S.view.lead.s = "idle"
  n.W.news()
  n.S.view = { ...n.S.view, title: "Other", lead: { id: "l2", s: "idle" } }
  n.W.news()
  n.pass()
  expect(n.shown).toEqual([])
})

test("the browser is asked about notifications only when you turn them on, and a no leaves them off", async () => {
  const n = notices({ on: false, permission: "default" })
  n.W.news()
  expect(n.asked()).toBe(0)
  await n.W.notifyToggle()
  expect([n.asked(), n.disk.notify, n.W.notifyOn()]).toEqual([1, false, false])
  const yes = notices({ on: false })
  await yes.W.notifyToggle()
  expect([yes.disk.notify, yes.W.notifyOn(), yes.shown.length]).toEqual([true, true, 1])
  await yes.W.notifyToggle()
  expect(yes.W.notifyOn()).toBe(false)
})

test("? shows every key that works here: on a share link only those a viewer has", () => {
  const sheet = (viewOnly: string) => {
    const went: string[] = []
    const a = alone(webActions, { S: { view: {}, open: new Set() }, viewOnly, calm: () => true, go: (n: string) => went.push(n) })
    const layer = a.$("layer")
    layer.firstElementChild = a.el({ querySelector: () => a.el() })
    // nothing is open yet
    layer.querySelector = () => null
    a.doc.documentElement = a.el()
    a.doc.activeElement = { tagName: "BODY" }
    const press = (key: string) => {
      for (const f of a.doc.on.keydown) f({ key, preventDefault() {}, target: a.el() })
    }
    for (const k of ["v", "u", "h", "c"]) press(k)
    a.doc.activeElement = { tagName: "BODY" }
    press("?")
    return { html: layer.innerHTML as string, went }
  }
  const mine = sheet("")
  expect(mine.went).toEqual(["live", "usage", "history", "changes"])
  for (const word of ["Live view", "Usage", "History", "Command menu", "New agent", "Allow", "New line", "This list"]) expect(mine.html).toContain(word)
  const theirs = sheet("token")
  expect(theirs.went).toEqual(["live", "changes"])
  expect(theirs.html).toContain("Live view")
  for (const word of ["Usage", "History", "Command menu", "New agent", "Allow"]) expect(theirs.html).not.toContain(word)
})

test("the diff offers one next step: your comments while there are some to send, then the merge", async () => {
  const S: Any = { rv: {}, route: { name: "diff", id: "a" }, view: { agents: [] } }
  const agent: Any = {
    id: "a",
    name: "codex-1",
    status: "ready",
    workspace: { mode: "worktree", files: [{ path: "a.ts", added: 1, removed: 0 }], added: 1, removed: 0, conflicts: [], review: { status: "approve" } },
  }
  const line = { path: "a.ts", kind: "add", n: 1, text: "x" }
  const { W } = alone(webViews, {
    ...{ S, viewOnly: "", watching: () => false, agentById: () => agent, api: async () => ({ patch: "+x" }), delta: () => "", path: String },
    plural: (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`,
    lib: { reviewDiffLines: () => [line], reviewHash: () => "h", reviewAddressed: () => false, reviewLocation: () => "a.ts:1" },
  })
  W.diffView("a")
  await settle()
  const bar = () => W.diffView("a")[0].h as string
  const main = () => [...bar().matchAll(/class="btn sm pri" type="button" data-(\w+)/g)].map((m) => m[1])
  expect(main()).toEqual(["merge"])
  expect(bar()).toContain('data-run="/review codex-1"')
  expect(bar()).toContain("Review passed")
  expect(bar()).not.toContain("data-rvsend")
  W.rvState("a").comments.push({ id: "c1", path: "a.ts", lines: [line], text: "why?" })
  expect(main()).toEqual(["rvsend"])
  expect(bar()).toContain("1 comment to send")
  expect(W.unsent("a")).toBe(1)
  W.rvState("a").comments[0].sentTo = "codex-1"
  expect(main()).toEqual(["merge"])
  // it works in your own folder: there is nothing to merge
  agent.workspace.mode = "shared"
  expect(main()).toEqual([])
})

test("a slow answer to an earlier search never replaces the one you're waiting for", async () => {
  const waiting = new Map<string, (r: Any) => void>()
  const asked: string[] = []
  const { W } = alone(webUsage, {
    S: { view: {}, route: { name: "history" } },
    viewOnly: "",
    api: (path: string) => {
      asked.push(path)
      return new Promise((r) => waiting.set(path, r))
    },
  })
  const type = (q: string) => {
    W.findText(q)
    later.pop()?.()
  }
  const hit = (text: string) => ({ results: [{ runId: "r", title: "Chat", startedAt: 1, matches: [{ agent: "lead", lead: true, ts: 1, text }] }] })
  type("a")
  expect(W.foundRows()).toEqual([])
  type("log")
  type("login")
  expect(asked).toEqual(["/api/search?q=log", "/api/search?q=login"])
  waiting.get("/api/search?q=login")?.(hit("the <b>Login</b> page"))
  await settle()
  waiting.get("/api/search?q=log")?.(hit("a log file"))
  await settle()
  const html = W.foundRows()[0].h as string
  expect(html).toContain("<mark>Login</mark>")
  expect(html).not.toContain("log file")
  W.findText("")
  expect(W.foundRows()).toEqual([])
})

test("a search that ran out of time doesn't claim nobody said it", async () => {
  const say = async (answer: Any) => {
    const { W } = alone(webUsage, { S: { view: {}, route: { name: "history" } }, viewOnly: "", api: async () => answer })
    W.findText("login")
    later.pop()?.()
    await settle()
    return W.foundRows()[0].h as string
  }
  expect(await say({ results: [] })).toContain("Nobody said")
  const cut = await say({ results: [], partial: true })
  expect(cut).not.toContain("Nobody said")
  expect(cut).toContain("Nothing found in the latest chats")
})

test("a pane that left the live view is gone before the others are updated, so none of them has to move", () => {
  const agents = ["l", "a", "b"].map((id) => ({ id, name: id, lead: id === "l", status: "busy" }))
  const panes: Any[] = []
  const at: string[][] = []
  const { W, $, el } = alone(webLive, {
    S: { route: { name: "live" }, feeds: {} },
    agentsAll: () => agents,
    stateOf: () => ({ s: "work" }),
    nameOf: (a: Any) => a.name,
    patch: () => at.push(panes.map((p) => p.key)),
  })
  for (const key of ["l", "gone", "a", "b"]) {
    const p = el({ key, getAttribute: () => key, remove: () => panes.splice(panes.indexOf(p), 1) })
    panes.push(p)
  }
  Object.assign($("liveG"), { children: panes, querySelectorAll: () => [], style: { setProperty() {} } })
  W.liveFill()
  expect(at).toEqual([["l", "a", "b"]])
})
