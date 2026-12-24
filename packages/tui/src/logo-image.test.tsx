import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { CARROT } from "@batonsh/icons"
import { BatonConfig, SETTINGS } from "@batonsh/kernel"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

setDefaultTimeout(30_000)

let d: Daemon
let client: BatonClient
let live: LiveRun

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const root = mkdtempSync(join(tmpdir(), "baton-logo-"))
  mkdirSync(join(root, ".baton"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "c.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } },
  })
  client = await BatonClient.open(d.socketPath)
  await client.call("agents.detect", {})
  live = await client.live()
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await d?.stop()
})

type Node = { constructor: { name: string }; source?: unknown; getChildren?: () => Node[] }

const KITTY = { kitty_graphics: true, sixel: false, multiplexer: "none" }

/** The app on an empty chat, in a terminal with these capabilities (the test renderer has none of its own). */
async function mount(width: number, height: number, uiConfig: Record<string, unknown>, capabilities: object = KITTY) {
  const remote = (await client.call("config.get", {})).config as BatonConfig
  const config = { ...remote, ui: { ...remote.ui, ...uiConfig } } as BatonConfig
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton", { appearance: "dark" }), persist: false })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width, height },
  )
  Object.defineProperty(t.renderer, "capabilities", { get: () => capabilities })
  const settle = async () => {
    await Bun.sleep(320)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  await settle()
  /** The image sources on screen. */
  const pictures = () => {
    const found: string[] = []
    const walk = (n: Node) => {
      if (n.constructor.name.startsWith("ImageRenderable")) found.push(String(n.source))
      for (const c of n.getChildren?.() ?? []) walk(c)
    }
    walk(t.renderer.root as unknown as Node)
    return found
  }
  const dispose = () => {
    ui.dispose()
    t.renderer.destroy()
  }
  return { ui, settle, pictures, dispose }
}

async function pictures(width: number, height: number, uiConfig: Record<string, unknown>, capabilities?: object) {
  const m = await mount(width, height, uiConfig, capabilities)
  const found = m.pictures()
  m.dispose()
  return found
}

test("ui.logo_image is off by default and has a /settings row", () => {
  expect(BatonConfig.parse({}).ui.logo_image).toBe(false)
  expect(SETTINGS.find((s) => s.key === "ui.logo_image")?.type).toEqual({ kind: "bool" })
})

test("off: no picture is mounted", async () => {
  expect(await pictures(150, 44, {})).toEqual([])
})

test("on: the carrot in an empty chat, as a picture", async () => {
  expect(await pictures(150, 44, { logo_image: true })).toEqual([CARROT])
  expect(await pictures(80, 24, { logo_image: true })).toEqual([CARROT])
})

test("on, without pictures: the screen is the same as with it off", async () => {
  const none = { kitty_graphics: false, sixel: false, multiplexer: "none" }
  for (const caps of [none, { ...KITTY, multiplexer: "tmux" }]) expect(await pictures(150, 44, { logo_image: true }, caps)).toEqual([])
  process.env.BATON_NO_IMAGES = "1"
  try {
    expect(await pictures(150, 44, { logo_image: true })).toEqual([])
  } finally {
    delete process.env.BATON_NO_IMAGES
  }
  // the tip under the opening lines rotates with time: compare the wordmark's rows
  const art = async (on: boolean) => {
    const m = await mount(150, 44, { logo_image: on }, none)
    const rows = (await m.settle()).split("\n").filter((l) => /[█▀▄]/.test(l))
    m.dispose()
    return rows
  }
  expect(await art(true)).toEqual(await art(false))
})

test("turning it on or off in /settings applies at once", async () => {
  for (const on of [true, false]) {
    const m = await mount(150, 44, { logo_image: !on })
    // what /settings does: write the value into the live config
    m.ui.setConfig("ui", "logo_image", on)
    await m.settle()
    expect(m.pictures()).toEqual(on ? [CARROT] : [])
    m.dispose()
  }
})

test("on: not with ascii icons, and not in a window too small for it", async () => {
  expect(await pictures(150, 44, { logo_image: true, icons: "ascii" })).toEqual([])
  expect(await pictures(80, 18, { logo_image: true })).toEqual([])
})

// last: it starts the (simulated) lead and fills the chat
test("on: the carrot leaves with the first message", async () => {
  const m = await mount(150, 44, { logo_image: true })
  expect(m.pictures()).toEqual([CARROT])
  await client.call("input.submit", { text: "add a login page" })
  let frame = ""
  for (let i = 0; i < 40 && !(frame.includes("add a login page") && m.pictures().length === 0); i++) {
    m.ui.bump()
    frame = await m.settle()
  }
  expect(frame).toContain("add a login page")
  expect(m.pictures()).toEqual([])
  m.dispose()
})
