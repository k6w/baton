import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, type DaemonOptions, startDaemon } from "./daemon.ts"

/**
 * A daemon started for a person's session ends with it: closing the window or killing the TUI
 * must not leave the team working. These run a real (in-memory) daemon over its real socket.
 */
const roots: string[] = []
const daemons: Daemon[] = []
const clients: BatonClient[] = []
/** Daemons whose control server has stopped listening. */
const closedControls = new WeakSet<Daemon>()

async function boot(opts: Partial<DaemonOptions> = {}): Promise<Daemon> {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const root = mkdtempSync(join(tmpdir(), "baton-session-"))
  roots.push(root)
  const d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "t.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } },
    sessionGraceMs: 150,
    ...opts,
  })
  daemons.push(d)
  const stopControl = d.control.stop.bind(d.control)
  d.control.stop = (closing) => {
    closedControls.add(d)
    stopControl(closing)
  }
  return d
}
const open = async (d: Daemon, name: string) => {
  const c = await BatonClient.open(d.socketPath, name)
  clients.push(c)
  return c
}
/**
 * The control socket is removed when the daemon has stopped. Windows listens on a named pipe
 * instead (no file at socketPath), so there it is whether the control server was stopped.
 */
const stopped = (d: Daemon) => (process.platform === "win32" ? closedControls.has(d) : !existsSync(d.socketPath))
const settle = (ms: number) => Bun.sleep(ms)
async function until(pred: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(10)
  }
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  for (const d of daemons.splice(0)) await d.stop()
})

describe("a session daemon", () => {
  test("stops itself when its TUI goes away without a goodbye", async () => {
    const d = await boot({ sessionBound: true })
    const tui = await open(d, "tui")
    tui.close() // a closed window, a killed process: the socket just ends
    await until(() => stopped(d))
  })

  test("stops when the process behind `baton web` goes away", async () => {
    const d = await boot({ sessionBound: true })
    const web = await open(d, "web-host")
    web.close()
    await until(() => stopped(d))
  })

  test("waits for the last of several TUIs", async () => {
    const d = await boot({ sessionBound: true })
    const a = await open(d, "tui")
    const b = await open(d, "tui")
    a.close()
    await settle(500)
    expect(stopped(d)).toBe(false)
    b.close()
    await until(() => stopped(d))
  })

  test("a TUI that comes back within the grace keeps it alive", async () => {
    const d = await boot({ sessionBound: true, sessionGraceMs: 600 })
    const first = await open(d, "tui")
    first.close()
    await settle(150)
    await open(d, "tui")
    await settle(900)
    expect(stopped(d)).toBe(false)
  })

  test("keeps running after /detach", async () => {
    const d = await boot({ sessionBound: true })
    const tui = await open(d, "tui")
    await tui.detach()
    tui.close()
    await settle(600)
    expect(stopped(d)).toBe(false)
  })

  test("keeps running with daemon.background on", async () => {
    const d = await boot({ sessionBound: true, overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, daemon: { background: true } } })
    const tui = await open(d, "tui")
    tui.close()
    await settle(600)
    expect(stopped(d)).toBe(false)
  })

  test("is not stopped by scripts and the CLI coming and going", async () => {
    const d = await boot({ sessionBound: true })
    const tui = await open(d, "tui")
    const cli = await open(d, "cli")
    cli.close()
    await settle(500)
    expect(stopped(d)).toBe(false)
    tui.close()
    await until(() => stopped(d))
  })
})

describe("a headless daemon", () => {
  test("keeps running when a TUI that attached goes away", async () => {
    const d = await boot()
    const tui = await open(d, "tui")
    tui.close()
    await settle(600)
    expect(stopped(d)).toBe(false)
  })

  test("is never stopped by a session that never came", async () => {
    const d = await boot({ sessionBound: true })
    await settle(500)
    expect(stopped(d)).toBe(false)
  })
})
