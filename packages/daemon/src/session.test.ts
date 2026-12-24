import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, type DaemonOptions, startDaemon } from "./daemon.ts"
import { goingOn, watchPages } from "./web-session.ts"

/**
 * A daemon started for a person's session ends with it: closing the window or killing the TUI
 * must not leave the team working. These run a real (in-memory) daemon over its real socket.
 */
// real daemons and sockets: slow on a loaded machine, and none of these tests is about speed
setDefaultTimeout(20_000)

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
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, resources: { min_free_gib: 0 } },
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
async function until(pred: () => boolean, ms = 12_000) {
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

describe("a session in the browser (baton web --app)", () => {
  /** Starts it as the launcher does, which then goes away. */
  const launch = async (opts: Partial<DaemonOptions> = {}) => {
    const d = await boot({ sessionBound: true, ...opts })
    const host = await open(d, "web-host")
    const r = await host.call("remote.start", { session: true })
    const base = new URL(r.localPairUrl).origin
    const paired = await fetch(`${base}/api/pair`, { method: "POST", body: JSON.stringify({ code: r.pairCode }) })
    const { token } = (await paired.json()) as { token: string }
    const headers = (tab: string) => ({ authorization: `Bearer ${token}`, "x-baton-client": tab })
    const page = async (tab: string) => {
      const cut = new AbortController()
      const res = await fetch(`${base}/api/stream`, { headers: headers(tab), signal: cut.signal })
      await res.body?.getReader().read()
      return () => cut.abort()
    }
    return { d, host, page, base, headers }
  }

  test("an open page keeps it up after the launcher is gone; closing the last one stops it", async () => {
    const { d, host, page } = await launch()
    const a = await page("a")
    const b = await page("b")
    host.close()
    a()
    await settle(500)
    expect(stopped(d)).toBe(false)
    b()
    await until(() => stopped(d))
  })

  test("stops when no page ever comes", async () => {
    const { d, host } = await launch()
    host.close()
    await until(() => stopped(d))
  })

  test("an agent at work finishes first, however long the page is gone", async () => {
    const { d, host, page } = await launch()
    const w = await d.runtime.spawn({ adapter: "mock", name: "w", options: { speed: 0 } })
    const rt = d.runtime.agents.get(w.agentId)!
    const a = await page("a")
    host.close()
    rt.busy = true
    a()
    await settle(900) // six times the grace
    expect(stopped(d)).toBe(false)
    rt.busy = false
    await until(() => stopped(d))
  })

  test("an approval waiting for the user, or a queued message, keeps it up", async () => {
    const { d, host } = await launch()
    const w = await d.runtime.spawn({ adapter: "mock", name: "w", options: { speed: 0 } })
    expect(goingOn(d.runtime)).toBeUndefined()
    d.runtime.emit({ type: "permission.requested", data: { requestId: "r1", title: "Bash(ls)", kind: "execute", options: [] } }, w.agentId)
    host.close()
    await settle(700)
    expect(stopped(d)).toBe(false)
    d.runtime.state.approvals.clear()
    const rt = d.runtime.agents.get(w.agentId)!
    rt.inputs.push({} as never)
    expect(goingOn(d.runtime)).toContain("queued")
    await settle(500)
    expect(stopped(d)).toBe(false)
    rt.inputs.length = 0
    await until(() => stopped(d))
  })

  test("an agent's message held back by a budget stop doesn't keep it up; one from the user does", async () => {
    const { d } = await launch()
    const w = await d.runtime.spawn({ adapter: "mock", name: "w", options: { speed: 0 } })
    const rt = d.runtime.agents.get(w.agentId)!
    rt.inbox.push({ kind: "chat" } as never)
    expect(goingOn(d.runtime)).toContain("unread")
    d.runtime.runStopped = true
    expect(goingOn(d.runtime)).toBeUndefined()
    // (what the user sends still goes out: see promptAgent)
    rt.inputs.push({} as never)
    expect(goingOn(d.runtime)).toContain("queued")
    rt.inputs.length = rt.inbox.length = 0
  })

  test("a page that comes back in time cancels the stop; reloads never cause one", async () => {
    // a wide margin: on a loaded machine a page takes a while to come back
    const { d, host, page, base, headers } = await launch({ sessionGraceMs: 2500 })
    let close = await page("a")
    host.close()
    for (let i = 0; i < 3; i++) {
      await fetch(`${base}/api/leave`, { method: "POST", headers: headers("a") })
      close()
      await settle(200)
      close = await page("a")
    }
    await settle(3500)
    expect(stopped(d)).toBe(false)
  })

  test("daemon.background keeps it running", async () => {
    const { d, host, page } = await launch({ overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, daemon: { background: true } } })
    const a = await page("a")
    host.close()
    a()
    await settle(600)
    expect(stopped(d)).toBe(false)
  })

  test("waits long for a page that was lost, briefly for one that said it was closing", async () => {
    const { d, page, base, headers } = await launch()
    const grace = watchPages(d.runtime, () => {})
    const a = await page("a")
    a()
    await until(() => grace.open() === 0)
    expect(grace.graceMs()).toBe(600_000)
    const b = await page("b")
    expect((await fetch(`${base}/api/leave`, { method: "POST", headers: headers("b") })).status).toBe(200)
    b()
    await until(() => grace.open() === 0)
    expect(grace.graceMs()).toBe(15_000)
  })

  test("the project switcher only opens projects from the list", async () => {
    const { base, headers } = await launch({ openProject: async () => ({ url: "never" }) })
    expect(((await (await fetch(`${base}/api/projects`, { headers: headers("a") })).json()) as { projects: unknown[] }).projects).toBeArray()
    const r = await fetch(`${base}/api/projects/open`, { method: "POST", headers: headers("a"), body: JSON.stringify({ id: "nope" }) })
    expect(await r.json()).toMatchObject({ ok: false })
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
