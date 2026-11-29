/**
 * Learning from corrections in the TUI: the offer shows in the lead pane and as a card in the inbox;
 * e edits the wording, n saves it as a team note, x dismisses; /learned lists it and u y undoes it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { type loadConfig, readNotes, suppressedBy } from "@batonsh/kernel"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

let daemon: Daemon
let client: BatonClient
let live: LiveRun
const root = mkdtempSync(join(tmpdir(), "baton-learn-tui-"))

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
  const off = live.onEvent(() => ui.bump())
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 160, height: 40, kittyKeyboard: true },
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

const offer = (quote: string) => daemon.runtime.learning.offer({ kind: "message", quote, agent: "codex-1", ts: Date.now() })

test("inbox card: e edits the rule, n saves it as a team note; x dismisses for good; /learned undoes", async () => {
  const a = await mount()
  const toasts = () => a.ui.toasts().map((x) => x.text)
  const id = offer("no, don't use tabs in this repo")
  expect(id).toBeDefined()
  await until(() => live.state.learnOffers.size === 1)
  let f = await a.frame()
  // the lead pane's compact card
  expect(f).toContain("Turn this into a rule?")
  expect(f).toContain("Don't use tabs in this repo.")

  a.t.mockInput.pressKey("a", { ctrl: true })
  await until(() => a.ui.overlay() === "inbox")
  f = await a.frame()
  expect(f).toContain("[n] team note")
  expect(f).toContain("[x] dismiss")
  expect(f).toContain('you told codex-1: "no, don\'t use tabs in this repo"')

  // e: edit the wording (backspace the period, add more), enter keeps it
  a.t.mockInput.pressKey("e")
  await a.frame()
  a.t.mockInput.pressBackspace()
  await a.t.mockInput.typeText(": indent with two spaces.")
  await a.frame()
  a.t.mockInput.pressEnter()
  f = await a.frame()
  expect(f).toContain("Don't use tabs in this repo: indent with two spaces.")

  // n: a team note with the edited text
  a.t.mockInput.pressKey("n")
  await until(() => live.state.learnOffers.size === 0)
  await until(() => toasts().some((x) => x.startsWith("learned: Don't use tabs in this repo: indent with two spaces.")))
  expect(readNotes(root).map((n) => n.text)).toContain("Don't use tabs in this repo: indent with two spaces.")

  // x: dismissed, and something much like it isn't offered again
  offer("stop adding emoji to the README")
  await until(() => live.state.learnOffers.size === 1)
  if (a.ui.overlay() !== "inbox") {
    a.t.mockInput.pressKey("a", { ctrl: true })
    await until(() => a.ui.overlay() === "inbox")
  }
  await a.frame()
  a.t.mockInput.pressKey("x")
  await until(() => live.state.learnOffers.size === 0)
  expect(suppressedBy(root, "Don't add emoji to the README.")).toBe("dismissed")
  expect(offer("don't add emoji to the README")).toBeUndefined()

  // /learned: the rule with its source; u y undoes it (out of notes.md)
  if (a.ui.overlay()) {
    a.t.mockInput.pressEscape()
    await a.frame()
  }
  a.ui.setOverlay("learned")
  for (let i = 0; i < 50 && !f.includes("Learned from your corrections (1)"); i++) f = await a.frame()
  expect(f).toContain("Don't use tabs in this repo: indent with two spaces.")
  expect(f).toContain(".baton/notes.md")
  a.t.mockInput.pressKey("u")
  f = await a.frame()
  expect(f).toContain("y undo")
  a.t.mockInput.pressKey("y")
  await until(() => readNotes(root).length === 0)
  for (let i = 0; i < 50 && !f.includes("Nothing learned yet"); i++) f = await a.frame()
  expect(f).toContain("Nothing learned yet")
  a.dispose()
})
