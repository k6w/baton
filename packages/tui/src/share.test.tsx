/** Read-only share links in the TUI: /share's arguments, the status bar's watchers, and the /web screen's share rows. */
import { expect, test } from "bun:test"
import { BatonConfig, RunState } from "@batonsh/kernel"
import type { BatonClient } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { LOCAL_COMMANDS } from "./completion.ts"
import { leftText, parseShareArgs, RemoteOverlay } from "./components/Remote.tsx"
import { StatusBar } from "./components/StatusBar.tsx"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

test("/share [name] [duration]: the duration anywhere, the rest is who it's for", () => {
  expect(parseShareArgs("")).toEqual({})
  expect(parseShareArgs("Sam")).toEqual({ name: "Sam" })
  expect(parseShareArgs("Sam 30m")).toEqual({ name: "Sam", expires: "30m" })
  expect(parseShareArgs("2h Sam Lee")).toEqual({ name: "Sam Lee", expires: "2h" })
  expect(parseShareArgs('"Sam"')).toEqual({ name: "Sam" })
  expect(parseShareArgs("1d")).toEqual({ expires: "1d" })
  expect(LOCAL_COMMANDS.share).toContain("read-only")
})

test("time left on a link", () => {
  expect(leftText(80 * 60_000, 0)).toBe("1h 20m left")
  expect(leftText(5 * 60_000, 0)).toBe("5m left")
  expect(leftText(0, 1)).toBe("expiring")
  expect(leftText(3 * 86_400_000, 0)).toBe("3d left")
})

test("the status bar names who is watching and marks read-only viewers", async () => {
  const run = new RunState()
  run.viewers = [
    { name: "me", via: "tui" },
    { name: "Sam", via: "share", readOnly: true },
    { name: "iPhone", via: "web" },
  ]
  const config = BatonConfig.parse({ ui: { status_right: "{viewers}" } })
  const ui = createUiState({ run, config, theme: loadTheme("baton"), persist: false, me: "me" })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <StatusBar width={160} />
      </UiContext.Provider>
    ),
    { width: 160, height: 3 },
  )
  await t.renderOnce()
  const f = t.captureCharFrame()
  expect(f).toContain("2 watching: Sam (read-only), iPhone")
  t.renderer.destroy()
})

test("the /web screen lists read-only links (watching, time left); x x revokes one; v makes one and shows its warnings", async () => {
  const now = Date.now()
  let shares = [{ id: "s1", name: "Sam", sharedBy: "Ada", createdAt: now, expiresAt: now + 90 * 60_000, maxViewers: 5, watching: 2 }]
  const calls: { method: string; params: unknown }[] = []
  const client = {
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === "remote.start")
        return {
          url: "http://127.0.0.1:4777",
          openUrl: "http://127.0.0.1:4777/",
          lanUrls: [],
          lan: false,
          qr: [],
          pairUrl: "http://127.0.0.1:4777/#p=ABCD-EFGH",
        }
      if (method === "remote.devices") return { devices: [], legacy: false, shares }
      if (method === "remote.revoke") {
        const id = (params as { shareId?: string }).shareId
        const ok = shares.some((x) => x.id === id)
        shares = shares.filter((x) => x.id !== id)
        return { ok, revoked: ok ? 1 : 0 }
      }
      if (method === "remote.share") {
        const share = { id: "s2", name: "Guest", sharedBy: "me", createdAt: now, expiresAt: now + 2 * 3_600_000, maxViewers: 5, watching: 0 }
        shares = [...shares, share]
        return {
          url: "http://127.0.0.1:4777/#v=v_abc",
          qr: [],
          share,
          expiresIn: "2h",
          warnings: ["This link only works on this machine (127.0.0.1): nobody else can open it."],
        }
      }
      throw new Error(`unexpected ${method}`)
    },
  } as unknown as BatonClient
  const ui = createUiState({ client, run: new RunState(), config: BatonConfig.parse({}), theme: loadTheme("baton"), persist: false, me: "me" })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <RemoteOverlay onClose={() => {}} />
      </UiContext.Provider>
    ),
    { width: 130, height: 34 },
  )
  const frame = async () => {
    await Bun.sleep(40)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  let f = ""
  for (let i = 0; i < 50 && !f.includes("Read-only links"); i++) f = await frame()
  expect(f).toContain("Read-only links")
  expect(f).toContain("Sam")
  expect(f).toContain("2 watching")
  expect(f).toContain("1h 30m left")
  t.mockInput.pressKey("x")
  f = await frame()
  expect(f).toContain("x again to revoke the read-only link for Sam")
  t.mockInput.pressKey("x")
  for (let i = 0; i < 50 && f.includes("2 watching"); i++) f = await frame()
  expect(calls.find((c) => c.method === "remote.revoke")?.params).toEqual({ shareId: "s1" })
  expect(f).not.toContain("2 watching")
  // v: a new link, shown with its warning (the device token never appears in it)
  t.mockInput.pressKey("v")
  for (let i = 0; i < 50 && !f.includes("#v=v_abc"); i++) f = await frame()
  expect(f).toContain("Read-only link for Guest")
  expect(f).toContain("#v=v_abc")
  expect(f).toContain("only works on this machine")
  expect(f).not.toContain("#t=")
  t.renderer.destroy()
})
