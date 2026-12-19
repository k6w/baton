/** Slash-command replies: one short line toasts; multi-line output and errors become a block in the lead's feed. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { commandItem, fitsToast, isCommandItem, TOAST_MAX } from "./command-result.ts"
import { UiContext } from "./context.ts"
import { renderItem } from "./lines.ts"
import { createUiState } from "./state.ts"

setDefaultTimeout(20_000)

let daemon: Daemon
let client: BatonClient
let live: LiveRun

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-cmdres-"))
  daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } },
  })
  client = await BatonClient.open(daemon.socketPath)
  live = await client.live()
})
afterAll(async () => {
  client.close()
  await daemon.stop()
})

async function mount() {
  const config = (await client.call("config.get", {})).config as never
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton"), persist: false })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 120, height: 36 },
  )
  const frame = async () => {
    await Bun.sleep(60)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  await frame()
  return {
    ui,
    t,
    frame,
    dispose() {
      ui.dispose()
      t.renderer.destroy()
    },
  }
}

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 100 && !fn(); i++) await Bun.sleep(50)
  expect(fn()).toBe(true)
}

test("fitsToast: one line up to the limit", () => {
  expect(fitsToast("killed claude-3")).toBe(true)
  expect(fitsToast("x".repeat(TOAST_MAX))).toBe(true)
  expect(fitsToast("x".repeat(TOAST_MAX + 1))).toBe(false)
  expect(fitsToast("a\nb")).toBe(false)
  expect(fitsToast("  ")).toBe(false)
})

test("a command block renders the command dim, then the output with its alignment kept", () => {
  const theme = loadTheme("baton")
  const out: import("./lines.ts").Line[] = []
  const it = commandItem("/roles", "tester   writes tests\nreviewer reviews", false)
  expect(isCommandItem(it)).toBe(true)
  renderItem(it, { theme, width: 40 } as never, out)
  const rows = out.map((l) => l.segs.map((s) => s.text).join(""))
  expect(rows).toEqual(["", "/roles", "  tester   writes tests", "  reviewer reviews"])
  expect(out[1]?.segs[0]?.fg).toBe(theme.textSubtle)
})

test("ui.report: a short confirmation toasts, multi-line output goes to the feed", async () => {
  const m = await mount()
  m.ui.report("/kill claude-3", "killed claude-3")
  expect(m.ui.toasts().map((x) => x.text)).toEqual(["killed claude-3"])
  expect(m.ui.shellRuns().length).toBe(0)
  m.ui.report("/mcp", "blender  enabled\ndocs     held")
  expect(m.ui.toasts().length).toBe(1)
  expect(m.ui.shellRuns().length).toBe(1)
  m.dispose()
})

test("typing /roles shows the list in the feed, not in a toast", async () => {
  const m = await mount()
  await m.t.mockInput.typeText("/roles")
  m.t.mockInput.pressEnter()
  await until(() => m.ui.shellRuns().length > 0)
  const f = await m.frame()
  expect(f).toContain("/roles")
  expect(f).toContain("reviewer")
  expect(m.ui.toasts().some((x) => x.text.includes("reviewer"))).toBe(false)
  m.dispose()
})

test("a command that fails shows its message as an error block in the feed", async () => {
  const m = await mount()
  await m.t.mockInput.typeText("/mcp remove")
  m.t.mockInput.pressEnter()
  await until(() => m.ui.shellRuns().length > 0)
  const item = m.ui.shellRuns()[0]
  expect(item?.kind).toBe("error")
  expect(m.ui.toasts().length).toBe(0)
  expect(await m.frame()).toContain("/mcp remove")
  m.dispose()
})

test("with the lead's feed hidden (an agent zoomed), a toast says where the answer went", async () => {
  const m = await mount()
  m.ui.setZoomed("ag_x")
  m.ui.report("/mcp", "blender  enabled\ndocs     held")
  expect(m.ui.shellRuns().length).toBe(1)
  expect(m.ui.toasts().map((x) => x.text)).toEqual(["/mcp: the answer is in the lead's conversation"])
  m.ui.report("/mcp remove", "usage: /mcp remove <name>\nmore", "error")
  expect(m.ui.toasts().at(-1)).toMatchObject({ text: "usage: /mcp remove <name>", level: "error" })
  m.dispose()
})
