import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { ago, RemoteOverlay } from "./components/Remote.tsx"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

let d: Daemon
let client: BatonClient
let live: LiveRun

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const root = mkdtempSync(join(tmpdir(), "baton-remote-tui-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } },
  })
  client = await BatonClient.open(d.socketPath)
  live = await client.live()
})

afterAll(async () => {
  await client?.call("remote.stop", {}).catch(() => {})
  await live?.stop()
  client?.close()
  await d?.stop()
})

/** Pair a "phone" the way the page does: the code from the QR link, traded for a token. */
async function pairPhone(ua: string) {
  const r = await client.call("remote.start", {})
  const res = await fetch(`${r.url}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": ua },
    body: JSON.stringify({ code: r.pairCode }),
  })
  expect(res.status).toBe(200)
  return r
}

test("the /web screen shows the pairing code and the paired devices; x x signs one out, X X everything", async () => {
  await pairPhone("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1")
  await pairPhone("Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36")
  const config = (await client.call("config.get", {})).config as never
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton"), persist: false })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <RemoteOverlay onClose={() => {}} />
      </UiContext.Provider>
    ),
    { width: 130, height: 30 },
  )
  const frame = async (ms = 60) => {
    await Bun.sleep(ms)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  let f = ""
  for (let i = 0; i < 50 && !f.includes("Pixel 8"); i++) f = await frame()
  if (process.env.BATON_PRINT) console.log(f)
  expect(f).toContain("Paired devices")
  expect(f).toContain("iPhone · Safari")
  expect(f).toContain("Pixel 8 · Chrome")
  expect(f).toContain("legacy link")
  expect(f).toMatch(/pairing code [A-Z2-9]{4}-[A-Z2-9]{4}/)
  expect(f).toContain("expires in 10 min")
  expect(f).toContain("#p=")
  expect(f).not.toContain("#t=")

  // the first row is selected: one x only asks, the second signs it out
  t.mockInput.pressKey("x")
  f = await frame()
  expect(f).toContain("x again to sign out iPhone")
  t.mockInput.pressKey("x")
  for (let i = 0; i < 50 && f.includes("iPhone"); i++) f = await frame()
  expect(f).not.toContain("iPhone · Safari")
  expect(f).toContain("Pixel 8 · Chrome")
  expect((await client.call("remote.devices", {})).devices.map((x) => x.name)).toEqual(["Pixel 8 · Chrome"])

  // X X: every device and the legacy link
  t.mockInput.pressKey("x", { shift: true })
  f = await frame()
  expect(f).toContain("X again to sign out every device")
  t.mockInput.pressKey("x", { shift: true })
  for (let i = 0; i < 50 && f.includes("Pixel 8"); i++) f = await frame()
  expect(f).toContain("none yet")
  const after = await client.call("remote.devices", {})
  expect(after.devices).toEqual([])
  expect(after.legacy).toBe(false)
  ui.dispose()
  t.renderer.destroy()
})

test("last seen reads as a short age", () => {
  expect(ago(0, 30_000)).toBe("just now")
  expect(ago(0, 5 * 60_000)).toBe("5m ago")
  expect(ago(0, 3 * 3_600_000)).toBe("3h ago")
})

test("streamer mode: the /web screen hides the link, the pairing code and the QR, and shows why", async () => {
  const config = (await client.call("config.get", {})).config as never
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton"), persist: false })
  ui.setPrefs("streamer", true)
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <RemoteOverlay onClose={() => {}} />
      </UiContext.Provider>
    ),
    { width: 130, height: 40 },
  )
  let f = ""
  for (let i = 0; i < 50 && !f.includes("Paired devices"); i++) {
    await Bun.sleep(60)
    await t.renderOnce()
    f = t.captureCharFrame()
  }
  expect(f).toContain("hidden in streamer mode")
  expect(f).not.toContain("#p=")
  expect(f).not.toMatch(/pairing code [A-Z2-9]{4}-[A-Z2-9]{4}/)
  expect(f).not.toMatch(/https?:\/\//)
  // no QR: its half-block characters never appear
  expect(f).not.toMatch(/[▀▄█]{4}/)
  // off again: all of it is back
  ui.setPrefs("streamer", false)
  await Bun.sleep(60)
  await t.renderOnce()
  f = t.captureCharFrame()
  expect(f).toContain("#p=")
  ui.dispose()
  t.renderer.destroy()
})

const onNetwork = Object.values(networkInterfaces()).some((list) => list?.some((a) => a.family === "IPv4" && !a.internal))

test.skipIf(!onNetwork)("on the network, /web also shows this machine's own link", async () => {
  await client.call("remote.start", { lan: true })
  const config = (await client.call("config.get", {})).config as never
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton"), persist: false })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <RemoteOverlay onClose={() => {}} />
      </UiContext.Provider>
    ),
    { width: 130, height: 40 },
  )
  let f = ""
  for (let i = 0; i < 50 && !f.includes("on this machine"); i++) {
    await Bun.sleep(60)
    await t.renderOnce()
    f = t.captureCharFrame()
  }
  expect(f).toContain("on this machine (full control):")
  expect(f).toContain("http://127.0.0.1:")
  ui.dispose()
  t.renderer.destroy()
})
