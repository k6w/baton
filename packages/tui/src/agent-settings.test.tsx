import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { detectedAgents } from "./agents.ts"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

let d: Daemon
let client: BatonClient
let live: LiveRun
let root: string

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  root = mkdtempSync(join(tmpdir(), "baton-agentset-"))
  mkdirSync(join(root, ".baton"))
  // a worker that is not installed anywhere: it must stay visible, marked
  writeFileSync(join(root, ".baton", "config.toml"), `[orchestrator]\nagent = "mock"\n[defaults]\nworker = "ghost-agent"\n`)
  d = await startDaemon({ projectRoot: root, ephemeral: true, socketPath: join(root, "s.sock"), overrides: { bus: { heartbeat_s: 0 } } })
  client = await BatonClient.open(d.socketPath)
  live = await client.live()
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await d?.stop()
})

test("settings: Default worker and Reviewer cycle only through agents installed here", async () => {
  const config = (await client.call("config.get", {})).config as never
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton"), persist: false })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 130, height: 40 },
  )
  const frame = async () => {
    await Bun.sleep(40)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  await frame()
  for (let i = 0; i < 400 && detectedAgents(client).length === 0; i++) await Bun.sleep(25)
  const installed = (await client.call("agents.detect", undefined)).adapters.filter((a) => a.installed && a.id !== "mock").map((a) => a.id)
  const cfg = () => readFileSync(join(root, ".baton", "config.toml"), "utf8")
  const open = async (query: string) => {
    ui.setOverlay("settings")
    await frame()
    t.mockInput.pressKey("/")
    await Bun.sleep(30)
    await t.mockInput.typeText(query)
    return frame()
  }

  // Default worker: starts on the unknown "ghost-agent" (shown, marked), then walks the installed agents
  let f = await open("default worker")
  expect(f).toContain("ghost-agent")
  expect(f).toContain("not installed")
  // not installed is neutral: the theme's muted text and a hollow glyph, never the error color or a ✗
  const spans = t.captureSpans().lines.flatMap((l) => l.spans)
  const muted = RGBA.fromHex(ui.theme().textMuted)
  const error = RGBA.fromHex(ui.theme().error)
  const note = spans.find((sp) => sp.text.includes("not installed"))!
  expect(note.fg.equals(muted)).toBe(true)
  const ghost = spans.find((sp) => sp.text.includes("ghost-agent"))!
  expect(ghost.fg.equals(muted)).toBe(true)
  expect(spans.some((sp) => sp.text.includes("○") && sp.fg.equals(muted))).toBe(true)
  expect(spans.some((sp) => /ghost-agent|not installed/.test(sp.text) && sp.fg.equals(error))).toBe(false)
  expect(f).not.toContain("✗ ghost-agent")
  t.mockInput.pressEnter() // jump to the row (this first press also cycles once)
  await frame()
  // walk the whole cycle (until a choice comes round again): the daemon lists agents in no fixed order
  const seen = new Set<string>()
  for (let i = 0; i < 30; i++) {
    const m = /worker = "([^"]*)"/.exec(cfg())
    if (m && seen.has(m[1]!)) break
    if (m) seen.add(m[1]!)
    const before = cfg()
    t.mockInput.pressEnter() // enter on a picker row steps to the next choice
    for (let n = 0; n < 40 && cfg() === before; n++) await frame()
  }
  seen.delete("ghost-agent")
  expect(seen.size).toBeGreaterThan(0)
  expect(seen.has("mock")).toBe(false)
  // Claude is offered when installed, and nothing uninstalled or mock is
  if (installed.includes("claude")) expect(seen.has("claude")).toBe(true)
  expect([...seen].every((id) => installed.includes(id))).toBe(true)
  // one Enter is one step: the cycle visits every installed agent (Enter in the search box once stepped twice)
  expect(installed.filter((id) => !seen.has(id))).toEqual([])
  t.mockInput.pressEscape()
  await frame()

  // Reviewer: auto first; the model row says it needs an agent
  f = await open("reviewer model")
  expect(f).toContain("applies once an agent is chosen")
  t.mockInput.pressEscape()
  await frame()
  await open("reviewer")
  t.mockInput.pressEnter()
  for (let n = 0; n < 40 && !/reviewer = /.test(cfg()); n++) await frame()
  expect(/reviewer = "[^"]+"/.test(cfg())).toBe(true)
  expect(installed).toContain(/reviewer = "([^"]+)"/.exec(cfg())![1]!)
  ui.dispose()
  t.renderer.destroy()
}, 30000)
