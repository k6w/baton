/**
 * `/btw` in the TUI: a side question to a busy worker (a real daemon, the mock agent with its fake
 * fork) streams into the panel, labelled as a side answer from the worker's context, and the
 * worker's own feed never shows it. Plus completion after /btw and the reopen key.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import type { BatonEvent } from "@batonsh/protocol"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { BtwStore, btwMarkdown, btwStore, onBtwEvent } from "./btw-state.ts"
import { completions } from "./completion.ts"
import { UiContext } from "./context.ts"
import { DEFAULT_COMMANDS, Keymap } from "./keymap.ts"
import { createUiState } from "./state.ts"

setDefaultTimeout(60_000)

let d: Daemon
let client: BatonClient
let live: LiveRun

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_NO_WELCOME = "1"
  const root = mkdtempSync(join(tmpdir(), "baton-btw-tui-"))
  d = await startDaemon({ projectRoot: root, ephemeral: true, socketPath: join(root, "p.sock"), overrides: { bus: { heartbeat_s: 0 } } })
  client = await BatonClient.open(d.socketPath, "tui")
  live = await client.live()
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await d?.stop()
})

const theme = loadTheme("baton", { appearance: "dark" })

test("the store follows btw.* events: streamed text, then the final answer", () => {
  const s = new BtwStore()
  const ev = (type: string, data: Record<string, unknown>) => ({ type, data, id: "e", seq: 1, ts: 1, runId: "r" }) as unknown as BatonEvent
  expect(s.apply(ev("btw.asked", { btwId: "b1", threadId: "t1", agentId: "a", agent: "w", question: "why?", path: "fork" }))).toBe(true)
  s.apply(ev("btw.delta", { btwId: "b1", threadId: "t1", text: "Because " }))
  expect(btwMarkdown(s.thread()!)).toContain("Because  ▍")
  s.apply(ev("btw.answered", { btwId: "b1", threadId: "t1", agentId: "a", text: "Because it is.", costUsd: 0.01 }))
  expect(btwMarkdown(s.thread()!)).toBe("**› why?**\n\nBecause it is.")
})

test("/btw completes agent names; alt+b reopens the panel without clashing", () => {
  const km = new Keymap()
  expect(km.usedBy("alt+b", "global", "btw.open")).toEqual([])
  expect(DEFAULT_COMMANDS.find((c) => c.id === "btw.open")?.keys).toEqual(["alt+b"])
})

test("a side question to a busy worker streams into the panel; the worker's feed never shows it", async () => {
  const w = await d.runtime.spawn({ adapter: "mock", name: "w", prompt: "refactor the parser", options: { speed: 3, steps: ["read", "exec", "edit", "read"] } })
  const remote = (await client.call("config.get", {})).config as never as Parameters<typeof createUiState>[0]["config"]
  const config = { ...remote, ui: { ...remote.ui, fps: 120, icons: "ascii" as const } }
  const ui = createUiState({ client, run: live.state, config, theme, persist: false })
  // what run.tsx does with live events
  const off = live.onEvent((e) => {
    if (!onBtwEvent(ui, e)) ui.bump()
  })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 140, height: 40 },
  )
  const frame = async () => {
    await Bun.sleep(40)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  const until = async (ok: (f: string) => boolean, n = 200) => {
    let f = await frame()
    for (let i = 0; i < n && !ok(f); i++) f = await frame()
    return f
  }
  try {
    const end = Date.now() + 8000
    while (live.state.agents.get(w.agentId)?.status !== "busy" && Date.now() < end) await Bun.sleep(20)
    expect(completions("/btw ", live.state, config, client).map((c) => c.label)).toContain("@w")

    await client.call("input.submit", { text: "/btw @w what are you working on?" })
    let f = await until((x) => x.includes("By the way") && x.includes("fork of w"))
    expect(ui.overlay()).toBe("btw")
    expect(f).toContain("side answer from w's context")
    expect(f).toContain("what are you working on?")
    f = await until((x) => x.includes('latest: "refactor the parser"'))
    expect(f).toContain('latest: "refactor the parser"')
    // the streamed text can be on screen just before the final btw.answered lands
    await until(() => !!btwStore(ui).thread()?.items[0]?.done)
    expect(btwStore(ui).thread()?.items[0]?.done).toBe(true)
    // the worker is still on its own turn, and nothing of this is in its feed
    expect(live.state.agents.get(w.agentId)?.status).not.toBe("ready")
    expect(JSON.stringify(live.state.feed(w.agentId).items)).not.toContain("what are you working on")

    // esc hides it; alt+b brings it back
    t.mockInput.pressEscape()
    await until(() => ui.overlay() === null)
    expect(ui.overlay()).toBe(null)
    t.mockInput.pressKey("b", { meta: true })
    await until(() => ui.overlay() === "btw")
    expect(ui.overlay()).toBe("btw")
  } finally {
    off()
    ui.dispose()
    t.renderer.destroy()
  }
})
