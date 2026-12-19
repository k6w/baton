/** The composer: saved history + ctrl+r, @file completion, esc-esc / undo / stash, paste chips, vim, # notes, the queue list. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { type loadConfig, readNotes } from "@batonsh/kernel"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

let daemon: Daemon
let client: BatonClient
let live: LiveRun
const root = mkdtempSync(join(tmpdir(), "baton-composer-"))
writeFileSync(join(root, "README.md"), "# hello\n")

async function until(pred: () => boolean, ms = 8000) {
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
    demo: { workers: 1, speed: 0.05 },
    overrides: { project: { name: "composer" }, bus: { heartbeat_s: 1 }, features: { notes: true } },
  })
  client = await BatonClient.open(daemon.socketPath, "test")
  live = await client.live()
  await until(() => !!live.state.projectRoot)
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await daemon?.stop()
})

async function mount(prefs: Record<string, unknown> = {}, uiConfig: Record<string, unknown> = {}) {
  const remote = (await client.call("config.get", {})).config as ReturnType<typeof loadConfig>["config"]
  const config = { ...remote, ui: { ...remote.ui, fps: 120, ...uiConfig, ...prefs } } as typeof remote
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme(config.ui.theme, { appearance: "dark" }), persist: false })
  const off = live.onEvent(() => ui.bump())
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 120, height: 36, kittyKeyboard: true },
  )
  return {
    t,
    ui,
    async frame() {
      await Bun.sleep(30)
      await t.renderOnce()
      return t.captureCharFrame()
    },
    dispose() {
      off()
      ui.dispose()
      t.renderer.destroy()
    },
  }
}

const input = (f: string) => f.split("\n").find((l) => /[❯!#] |[NI]❯ /.test(l)) ?? ""

describe("composer", () => {
  test("history is saved: a new session's ↑ brings back what was sent; ctrl+r searches it", async () => {
    const a = await mount()
    await a.frame()
    for (const m of ["/merge all", "fix the build please", "/layout grid"]) {
      await a.t.mockInput.typeText(m)
      a.t.mockInput.pressEnter()
      await a.frame()
    }
    a.dispose()

    const b = await mount()
    await b.frame()
    b.t.mockInput.pressArrow("up")
    await b.frame()
    expect(b.ui.input()).toBe("/layout grid")
    b.t.mockInput.pressArrow("up")
    await b.frame()
    expect(b.ui.input()).toBe("fix the build please")
    b.t.mockInput.pressArrow("down")
    b.t.mockInput.pressArrow("down")
    await b.frame()
    expect(b.ui.input()).toBe("")

    // ctrl+r: reverse-i-search row, narrowing as you type, esc-free accept with →
    b.t.mockInput.pressKey("r", { ctrl: true })
    await b.t.mockInput.typeText("merg")
    let f = await b.frame()
    expect(f).toContain("(reverse-i-search) 'merg'")
    expect(b.ui.input()).toBe("/merge all")
    expect(b.ui.overlay()).toBeNull() // shadowed the History overlay while typing
    await b.t.mockInput.typeText("zz")
    f = await b.frame()
    expect(f).toContain("(failed reverse-i-search) 'mergzz'")
    b.t.mockInput.pressBackspace()
    b.t.mockInput.pressBackspace()
    b.t.mockInput.pressArrow("right")
    f = await b.frame()
    expect(f).not.toContain("reverse-i-search")
    expect(b.ui.input()).toBe("/merge all")
    // cancelling puts the draft back
    b.ui.setInput("")
    await b.frame()
    await b.t.mockInput.typeText("my draft")
    b.t.mockInput.pressKey("r", { ctrl: true })
    await b.t.mockInput.typeText("fix")
    await b.frame()
    expect(b.ui.input()).toBe("fix the build please")
    expect(b.ui.composerAction()?.("input.escape")).toBe(true)
    await b.frame()
    expect(b.ui.input()).toBe("my draft")
    b.dispose()
  })

  test("esc twice clears (with a hint between), ctrl+z restores; ctrl+s stashes and restores", async () => {
    const m = await mount()
    await m.frame()
    await m.t.mockInput.typeText("a long careful draft")
    const act = () => m.ui.composerAction()!
    expect(act()("input.escape")).toBe(true)
    let f = await m.frame()
    expect(f).toContain("esc again to clear")
    expect(m.ui.input()).toBe("a long careful draft")
    expect(act()("input.escape")).toBe(true)
    f = await m.frame()
    expect(m.ui.input()).toBe("")
    expect(f).toContain("draft cleared · ctrl+z to restore")
    // empty: esc is the global one again (interrupt)
    expect(act()("input.escape")).toBe(false)
    m.t.mockInput.pressKey("z", { ctrl: true })
    f = await m.frame()
    expect(m.ui.input()).toBe("a long careful draft")

    m.t.mockInput.pressKey("s", { ctrl: true })
    f = await m.frame()
    expect(m.ui.input()).toBe("")
    expect(f).toContain("◇ stashed draft")
    expect(m.ui.overlay()).toBeNull()
    m.t.mockInput.pressKey("s", { ctrl: true })
    f = await m.frame()
    expect(m.ui.input()).toBe("a long careful draft")
    expect(f).not.toContain("stashed draft")
    // with nothing typed and nothing stashed, ctrl+s keeps its global job (settings)
    m.ui.setInput("")
    await m.frame()
    m.t.mockInput.pressKey("s", { ctrl: true })
    await m.frame()
    expect(m.ui.overlay()).toBe("settings")
    m.dispose()
  })

  test("@ completes files with sizes and bolds the matched characters; /mrg finds /merge", async () => {
    const m = await mount()
    await m.frame()
    await m.t.mockInput.typeText("read @RDME")
    let f = await m.frame()
    expect(f).toContain("@README.md")
    expect(f).toContain("file · 8 B")
    m.t.mockInput.pressTab()
    await m.frame()
    expect(m.ui.input()).toBe("read @README.md ")
    m.ui.setInput("")
    await m.frame()
    await m.t.mockInput.typeText("/mrg")
    f = await m.frame()
    expect(f).toContain("/merge")
    m.dispose()
  })

  test("a big paste becomes a chip that expands on send; backspace removes the chip whole", async () => {
    const m = await mount({}, { paste_collapse_lines: 3 })
    await m.frame()
    const big = ["one", "two", "three", "four", "five"].join("\n")
    await m.t.mockInput.pasteBracketedText(big)
    let f = await m.frame()
    expect(f).toContain("[Pasted text #1 · 5 lines]")
    expect(m.ui.input()).toBe("[Pasted text #1 · 5 lines]")
    m.t.mockInput.pressBackspace()
    f = await m.frame()
    expect(m.ui.input()).toBe("")
    await m.t.mockInput.typeText("log: ")
    await m.t.mockInput.pasteBracketedText(big)
    await m.frame()
    m.t.mockInput.pressEnter()
    await until(() => {
      const s = live.state
      const want = `log: ${big}`
      return s.pending().some((p) => p.text === want) || [...s.feeds.values()].some((fd) => fd.items.some((i) => i.kind === "user" && i.text === want))
    })
    // small pastes go in as text
    await m.t.mockInput.pasteBracketedText("tiny")
    await m.frame()
    expect(m.ui.input()).toBe("tiny")
    m.dispose()
  })

  test("# adds a team note; !! and # change the prompt glyph", async () => {
    const m = await mount()
    await m.frame()
    await m.t.mockInput.typeText("!!echo hi")
    let f = await m.frame()
    expect(input(f)).toContain("! !!echo hi")
    m.ui.setInput("")
    await m.frame()
    await m.t.mockInput.typeText("#tests run with bun")
    f = await m.frame()
    expect(input(f)).toContain("# #tests run with bun")
    m.t.mockInput.pressEnter()
    await until(() => readNotes(root).some((n) => n.text.includes("tests run with bun")))
    m.dispose()
  })

  test("vim mode: esc to normal, motions and edits, i back to insert; /vim toggles it", async () => {
    const m = await mount({ vim: true })
    let f = await m.frame()
    expect(input(f)).toContain("I❯")
    await m.t.mockInput.typeText("hello world")
    expect(m.ui.composerAction()?.("input.escape")).toBe(true)
    f = await m.frame()
    expect(input(f)).toContain("N❯")
    await m.t.mockInput.typeText("0x")
    await m.frame()
    expect(m.ui.input()).toBe("ello world")
    await m.t.mockInput.typeText("wdw")
    await m.frame()
    expect(m.ui.input()).toBe("ello ")
    await m.t.mockInput.typeText("A!")
    await m.frame()
    expect(m.ui.input()).toBe("ello !")
    m.ui.setInput("/vim off")
    await m.frame()
    m.t.mockInput.pressEnter()
    f = await m.frame()
    expect(m.ui.prefs.vim).toBe(false)
    expect(input(f)).toContain("❯")
    expect(input(f)).not.toContain("I❯")
    m.dispose()
  })

  test("queue list: alt+↑ opens a numbered list and picks which queued message ↑ / ctrl+x act on", async () => {
    if (!live.state.orchestratorId) await client.submit("hello")
    await until(() => !!live.state.orchestratorId && !!daemon.runtime.orchestrator())
    const lead = daemon.runtime.orchestrator()!
    lead.finishing = true
    const hold = (text: string) => {
      const inputId = `in_test_${Math.random().toString(36).slice(2)}`
      lead.inputs.push({ inputId, text, mode: "queue", handed: false })
      daemon.runtime.emit({ type: "input.pending", data: { inputId, text, mode: "queue" } }, lead.info.agentId)
    }
    const m = await mount()
    hold("first queued")
    hold("second queued")
    hold("third queued")
    // the events reach this client through the daemon socket: wait for them, not a fixed sleep
    await until(() => live.state.pending().filter((p) => p.text.endsWith(" queued")).length >= 3)
    let f = await m.frame()
    expect(f).toContain("alt+↑ list")
    m.t.mockInput.pressArrow("up", { meta: true })
    f = await m.frame()
    expect(f).toContain("3 queued · alt+↑/↓ pick")
    expect(f).toContain("› 3. third queued")
    m.t.mockInput.pressArrow("up", { meta: true })
    f = await m.frame()
    expect(f).toContain("› 2. second queued")
    m.t.mockInput.pressKey("x", { ctrl: true })
    await until(() => !live.state.pending().some((p) => p.text === "second queued"))
    expect(live.state.pending().some((p) => p.text === "third queued")).toBe(true)
    lead.finishing = false
    m.dispose()
  })

  test("a paste chip that expands to !!, /, ! or # is sent as a plain message, never run as a command", async () => {
    const calls: [string, string | undefined, { plain?: boolean } | undefined][] = []
    const real = client.submit.bind(client)
    client.submit = ((text: string, delivery?: "auto" | "steer" | "queue", opts?: { plain?: boolean }) => {
      calls.push([text, delivery, opts])
      return Promise.resolve({ routedTo: [] })
    }) as typeof client.submit
    try {
      const m = await mount({}, { paste_collapse_lines: 3 })
      await m.frame()
      for (const head of ["!!echo pwned", "/kill all", "!", "# Title"]) {
        calls.length = 0
        const body = [head, "two", "three", "four", "five"].join("\n")
        await m.t.mockInput.pasteBracketedText(body)
        await m.frame()
        expect(m.ui.input()).toMatch(/^\[Pasted text #\d+ · 5 lines\]$/)
        m.t.mockInput.pressEnter()
        await until(() => calls.length > 0)
        expect(calls[0]?.[0]).toBe(body)
        expect(calls[0]?.[2]).toEqual({ plain: true })
        expect(m.ui.shellRuns().length).toBe(0)
      }
      // typed prefixes still are commands
      calls.length = 0
      await m.t.mockInput.typeText("!!echo hi")
      m.t.mockInput.pressEnter()
      await until(() => calls.length > 0)
      expect(calls[0]?.[0]).toBe("!!echo hi")
      expect(calls[0]?.[2]?.plain).toBeUndefined()
      m.dispose()
    } finally {
      client.submit = real
    }
  })

  test("alt+enter sends as a steer; plain enter leaves the delivery to the daemon", async () => {
    const calls: [string, string | undefined][] = []
    const real = client.submit.bind(client)
    client.submit = ((text: string, delivery?: "auto" | "steer" | "queue") => {
      calls.push([text, delivery])
      return Promise.resolve({ routedTo: [] })
    }) as typeof client.submit
    try {
      const m = await mount()
      await m.frame()
      m.ui.setInput("@codex-1 steer-ping")
      await m.frame()
      m.t.mockInput.pressEnter({ meta: true })
      await until(() => calls.length > 0)
      expect(calls[0]).toEqual(["@codex-1 steer-ping", "steer"])
      expect(m.ui.input()).toBe("")
      m.dispose()
    } finally {
      client.submit = real
    }
  })
})
