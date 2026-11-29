/** The team views wired into the app: keys, slash commands, the digest on refocus. */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, handleInput, startDaemon } from "@batonsh/daemon"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { UiContext } from "./context.ts"
import { DEFAULT_COMMANDS, Keymap } from "./keymap.ts"
import { createUiState } from "./state.ts"

let d: Daemon
let client: BatonClient
let live: LiveRun

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const root = mkdtempSync(join(tmpdir(), "baton-views-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "v.sock"),
    demo: { workers: 2, speed: 0.05 },
    overrides: { bus: { heartbeat_s: 0 } },
  })
  await handleInput(d.runtime, "fix the typo in the README")
  const end = Date.now() + 15_000
  while (d.runtime.state.workers().length < 2 && Date.now() < end) await Bun.sleep(50)
  client = await BatonClient.open(d.socketPath, "test")
  live = await client.live()
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await d?.stop()
})

async function mountApp(uiPrefs: Record<string, unknown> = {}) {
  const remote = (await client.call("config.get", {})).config as never as Parameters<typeof createUiState>[0]["config"]
  const config = { ...remote, ui: { ...remote.ui, fps: 120, ...uiPrefs } }
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton"), persist: false })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 130, height: 36 },
  )
  const frame = async () => {
    await Bun.sleep(40)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  const until = async (ok: (f: string) => boolean) => {
    let f = await frame()
    for (let i = 0; i < 100 && !ok(f); i++) f = await frame()
    return f
  }
  const slash = async (text: string) => {
    await t.mockInput.typeText(text)
    await frame()
    t.mockInput.pressEnter()
    return await frame()
  }
  await frame()
  return {
    t,
    ui,
    frame,
    until,
    slash,
    dispose() {
      ui.dispose()
      t.renderer.destroy()
    },
  }
}

test("the new bindings collide with nothing", () => {
  expect(new Keymap().conflicts()).toEqual([])
  const km = new Keymap()
  for (const id of ["timeline.open", "talk.open", "radar.open", "pane.takeover"]) {
    const c = DEFAULT_COMMANDS.find((x) => x.id === id)!
    for (const k of c.keys) expect(km.usedBy(k, c.context, id)).toEqual([])
  }
})

test("alt+l opens the timeline, /talk and /radar their views, esc closes", async () => {
  const m = await mountApp()
  m.t.mockInput.pressKey("l", { meta: true })
  let f = await m.until((x) => x.includes("Timeline") && x.includes("codex-1"))
  expect(m.ui.overlay()).toBe("timeline")
  expect(f).toContain("codex-1")
  m.t.mockInput.pressEscape()
  await m.frame()
  expect(m.ui.overlay()).toBe(null)
  await m.slash("/talk")
  f = await m.until((x) => x.includes("Conversations"))
  expect(m.ui.overlay()).toBe("talk")
  m.t.mockInput.pressEscape()
  await m.frame()
  await m.slash("/radar")
  f = await m.until((x) => x.includes("Conflict radar"))
  expect(m.ui.overlay()).toBe("radar")
  m.t.mockInput.pressEscape()
  m.dispose()
})

test("/takeover explains a worker whose adapter has no CLI, and hands it back", async () => {
  const m = await mountApp()
  const w = live.state.workers()[0]!
  await m.slash(`/takeover ${w.name}`)
  const f = await m.until((x) => x.includes("Can't take over"))
  expect(f).toContain("no CLI to take over")
  // parked, then handed straight back
  const end = Date.now() + 5000
  while (d.runtime.agents.get(w.agentId)?.held && Date.now() < end) await Bun.sleep(20)
  expect(d.runtime.agents.get(w.agentId)?.held).toBeUndefined()
  m.t.mockInput.pressEscape()
  m.dispose()
})

test("coming back after ui.digest_after_s shows the digest card", async () => {
  const m = await mountApp({ digest_after_s: 0.05 })
  m.ui.setTermFocused(false)
  await Bun.sleep(120)
  // something waits on the user when they come back
  const w = live.state.workers()[0]!
  d.runtime.emit(
    { type: "question.requested", data: { requestId: "q-away", questions: [{ question: "Which colour?", header: "", options: [], multiSelect: false }] } },
    w.agentId,
  )
  m.ui.setTermFocused(true)
  let f = await m.until((x) => x.includes("While you were away"))
  for (let i = 0; i < 100 && !f.includes("While you were away"); i++) f = await m.frame()
  expect(m.ui.overlay()).toBe("digest")
  expect(f).toContain("In ")
  m.t.mockInput.pressEnter()
  await m.frame()
  expect(m.ui.overlay()).toBe(null)
  m.dispose()
})
