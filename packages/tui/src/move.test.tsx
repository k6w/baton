/** The wrong-project banner in the lead pane: m moves to the suggested repo, i ignores the folder; only with an empty draft. */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import type { loadConfig } from "@batonsh/kernel"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

let daemon: Daemon
let client: BatonClient
let live: LiveRun
// a plain folder whose only repo is below it
const root = mkdtempSync(join(tmpdir(), "baton-wrong-"))
const repo = join(root, "app")
mkdirSync(join(repo, ".git"), { recursive: true })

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
  daemon = await startDaemon({ projectRoot: root, ephemeral: true, socketPath: join(root, "t.sock"), overrides: { bus: { heartbeat_s: 0 } } })
  client = await BatonClient.open(daemon.socketPath, "tui")
  live = await client.live()
  await until(() => !!live.state.projectRoot)
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await daemon?.stop()
})

async function mount() {
  const remote = (await client.call("config.get", {})).config as ReturnType<typeof loadConfig>["config"]
  const config = { ...remote, ui: { ...remote.ui, fps: 120 } } as typeof remote
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme(config.ui.theme, { appearance: "dark" }), persist: false })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 160, height: 36, kittyKeyboard: true },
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
      ui.dispose()
      t.renderer.destroy()
    },
  }
}

test("the banner offers the repo below; m asks the daemon to move there, i ignores the folder for good", async () => {
  const a = await mount()
  await until(() => !!a.ui.wrongProject())
  expect(a.ui.wrongProject()).toMatchObject({ reason: "not-repo", guess: repo })
  let f = await a.frame()
  expect(f).toContain("wrong project?")
  expect(f).toContain("[i] ignore")
  expect(f).toContain("[m] move to app · [i] ignore")

  // with a draft the keys are just text
  await a.t.mockInput.typeText("xim")
  await a.frame()
  expect(a.ui.input()).toBe("xim")
  expect(a.ui.wrongProject()).toBeDefined()
  a.ui.setInput("")
  await a.frame()

  // m: /move <guess> — this test daemon can't hand over, and says so (nothing typed into the box)
  const toasts = () => a.ui.toasts().map((x) => x.text)
  await a.t.mockInput.typeText("m")
  await until(() => toasts().some((x) => x.includes("can't move")))
  expect(a.ui.input()).toBe("")

  // i: gone, and stays gone for this folder
  await a.t.mockInput.typeText("i")
  await until(() => !a.ui.wrongProject())
  f = await a.frame()
  expect(f).not.toContain("wrong project?")
  expect(a.ui.input()).toBe("")
  expect((await client.call("project.check", { cwd: root })).warning).toBeUndefined()
  a.dispose()
})
