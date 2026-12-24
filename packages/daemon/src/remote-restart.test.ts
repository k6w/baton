import { afterEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import { startDaemon } from "./daemon.ts"
import { ensureRemote, remotePairing, remoteServer, restoreRemote, startRemoteOnBoot, stopRemote } from "./remote.ts"
import { DeviceStore } from "./remote-devices.ts"
import { shareStore } from "./remote-shares.ts"
import { Runtime } from "./runtime.ts"
import { isWebSession } from "./web-session.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const rt of runtimes.splice(0)) {
    stopRemote(rt)
    await rt.close()
  }
})
const setup = (remote: Record<string, unknown> = {}, projectRoot = mkdtempSync(join(tmpdir(), "baton-web-"))) => {
  const rt = new Runtime({ projectRoot, config: BatonConfig.parse({ bus: { heartbeat_s: 0 }, remote }) })
  runtimes.push(rt)
  return rt
}

test("reopening /web keeps the running web view (phone access stays on, same link)", () => {
  const rt = setup()
  const phone = ensureRemote(rt, { lan: true })
  // esc, then /web again: no options → the same server, not a restart back to local-only
  expect(ensureRemote(rt, {})).toBe(phone)
  expect(ensureRemote(rt, {}).lan).toBe(true)
})

test("a restart whose old port is taken falls back to a free one; a configured port says so clearly", () => {
  const rt = setup()
  const first = ensureRemote(rt, {})
  const port = first.port
  stopRemote(rt)
  const squatter = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("other program") })
  try {
    // a restart (lan → local) while something else holds the old port
    const lan = ensureRemote(rt, { lan: true })
    const back = ensureRemote(rt, { lan: false })
    expect(back.port).toBeGreaterThan(0)
    expect(back.lan).toBe(false)
    expect(lan.port).toBeGreaterThan(0)
    stopRemote(rt)
    const fixed = setup({ port })
    expect(() => ensureRemote(fixed, {})).toThrow(`port ${port} is in use by another program`)
  } finally {
    squatter.stop(true)
  }
})

test("a paired device keeps working after the daemon is replaced: same port, same key, the web view back on", async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-web-"))
  const first = setup({}, root)
  const before = ensureRemote(first, {})
  const { pairCode } = remotePairing(first)
  const url = `http://127.0.0.1:${before.port}`
  const paired = (await (await fetch(`${url}/api/pair`, { method: "POST", body: JSON.stringify({ code: pairCode }) })).json()) as { token: string }
  // an update: the daemon goes, keeping the web view on
  stopRemote(first, { keep: true })
  const next = setup({}, root)
  expect(restoreRemote(next)?.port).toBe(before.port)
  // as a new process reads it from disk
  expect(new DeviceStore(root).check(paired.token)?.local).toBe(true)
  expect((await fetch(`${url}/api/view`, { headers: { Authorization: `Bearer ${paired.token}` } })).status).toBe(200)

  // stopped on purpose: it stays off, and turning it on again uses the same port
  stopRemote(next)
  const last = setup({}, root)
  expect(restoreRemote(last)).toBeUndefined()
  expect(ensureRemote(last, {}).port).toBe(before.port)
})

test("with autostart on, a restart still brings back what was running (--lan), not just the config", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-web-"))
  const first = setup({ autostart: true }, root)
  const port = ensureRemote(first, { lan: true }).port
  stopRemote(first, { keep: true })
  const next = setup({ autostart: true }, root)
  startRemoteOnBoot(next)
  expect(remoteServer(next)).toMatchObject({ lan: true, port })
  // stopped on purpose: the config decides again
  stopRemote(next)
  const last = setup({ autostart: true }, root)
  startRemoteOnBoot(last)
  expect(remoteServer(last)).toMatchObject({ lan: false, port })
})

test("a session held by its pages goes on after an update, not after a crash (whoever starts Baton then decides)", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-web-"))
  const first = setup({}, root)
  ensureRemote(first, { session: true })
  stopRemote(first, { keep: true })
  const updated = setup({}, root)
  startRemoteOnBoot(updated, { updated: true })
  expect(isWebSession(updated)).toBe(true)
  stopRemote(updated, { keep: true })
  const crashed = setup({}, root)
  startRemoteOnBoot(crashed)
  expect(remoteServer(crashed)).toBeDefined()
  expect(isWebSession(crashed)).toBe(false)
  stopRemote(crashed)
})

test("a daemon the system stops, or an ephemeral one, leaves the web view to come back", async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-web-"))
  const rt = setup({}, root)
  const port = ensureRemote(rt, {}).port
  stopRemote(rt, { keep: true })
  // the demo daemon on the same project never started the web view, and must not turn it off
  const demo = await startDaemon({ projectRoot: root, ephemeral: true, socketPath: join(root, "d.sock") })
  await demo.stop()
  const next = setup({}, root)
  expect(restoreRemote(next)?.port).toBe(port)
})

test("stopping the daemon turns the web view off, unless the system is what stopped it", async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-web-"))
  const boot = () => startDaemon({ projectRoot: root, socketPath: join(root, "d.sock"), overrides: { orchestrator: { agent: "mock" } } })
  let daemon = await boot()
  const port = ensureRemote(daemon.runtime, {}).port
  // what the SIGTERM / SIGHUP handlers do (a reboot, a logout)
  await daemon.stop(undefined, { keepWeb: true })
  daemon = await boot()
  expect(remoteServer(daemon.runtime)?.port).toBe(port)
  // baton stop
  await daemon.stop()
  daemon = await boot()
  expect(remoteServer(daemon.runtime)).toBeUndefined()
  await daemon.stop()
})

test("a page that reconnects replaces its old stream instead of counting as another viewer", async () => {
  const rt = setup()
  const s = ensureRemote(rt, {})
  const { token } = shareStore(rt.projectRoot).create({ sharedBy: "me", ttlMs: 600_000, maxViewers: 1 })
  const open = (client: string) => fetch(`http://127.0.0.1:${s.port}/api/stream`, { headers: { Authorization: `Bearer ${token}`, "x-baton-client": client } })
  const first = await open("tab-1")
  expect(first.status).toBe(200)
  expect((await open("tab-2")).status).toBe(429)
  const again = await open("tab-1")
  expect(again.status).toBe(200)
  // the first one was ended by the server
  const reader = first.body!.getReader()
  while (!(await reader.read()).done);
  await again.body?.cancel()
})
