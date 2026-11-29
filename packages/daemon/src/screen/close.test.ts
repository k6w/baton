/**
 * Closing a browser or a terminal always ends in bounded time and leaves nothing running, even when
 * the program ignores SIGTERM / SIGHUP or the close lands while the browser is still starting.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserPage } from "./browser.ts"
import { CdpConnection, findBrowser, launchBrowser, stopProcess } from "./cdp.ts"
import { TermSession } from "./term.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "baton-screen-close-")))
// Windows may still hold a just-closed program's files for a moment: retry, and never fail the run over a temp dir
afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {}
})

const posix = process.platform !== "win32"

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function gone(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (!alive(pid)) return true
    await Bun.sleep(50)
  }
  return !alive(pid)
}

async function readPid(file: string, ms = 10_000): Promise<number> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (existsSync(file)) {
      const n = Number(readFileSync(file, "utf8").trim())
      if (n > 0) return n
    }
    await Bun.sleep(50)
  }
  throw new Error(`no pid in ${file}`)
}

describe("bounded close", () => {
  test("stopProcess gives up waiting after its grace period", async () => {
    const p = Bun.spawn([process.execPath, "-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdout: "ignore", stderr: "ignore" })
    const t0 = Date.now()
    await stopProcess(p, { graceMs: 1000 })
    expect(Date.now() - t0).toBeLessThan(2500)
    expect(await gone(p.pid, 2000)).toBe(true)
  }, 20_000)

  test("closing the CDP connection fails pending commands at once", async () => {
    // a debugging endpoint that accepts the socket and never answers
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("no", { status: 400 })),
      websocket: { message() {} },
    })
    try {
      const cdp = await CdpConnection.connect(`ws://127.0.0.1:${server.port}/devtools/browser/x`)
      const pending = cdp.send("Target.getTargets", {}, undefined, 30_000)
      const t0 = Date.now()
      cdp.close()
      await expect(pending).rejects.toThrow("closed")
      expect(Date.now() - t0).toBeLessThan(1000)
      cdp.close() // idempotent
    } finally {
      server.stop(true)
    }
  }, 20_000)

  test.skipIf(!posix)(
    "a terminal program that ignores SIGTERM and SIGHUP is gone after close()",
    async () => {
      const pidFile = join(root, "term.pid")
      const t = new TermSession({ command: `echo $$ > "${pidFile}"; trap '' TERM HUP; echo ready; while :; do sleep 1; done`, cwd: root, cols: 40, rows: 6 })
      const pid = await readPid(pidFile)
      expect(await t.settle({ waitFor: "ready", timeoutMs: 10_000 })).toBe(true)
      const t0 = Date.now()
      await t.close()
      expect(Date.now() - t0).toBeLessThan(5000)
      expect(await gone(pid, 3000)).toBe(true)
      expect(t.running).toBe(false)
      await t.close() // idempotent
    },
    30_000,
  )

  test.skipIf(!posix)(
    "a browser that ignores SIGTERM and never answers is gone after close()",
    async () => {
      const pidFile = join(root, "browser.pid")
      const fake = join(root, "fake-browser.ts")
      writeFileSync(
        fake,
        `process.on("SIGTERM", () => {})
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("")), websocket: { message() {} } })
process.stderr.write("DevTools listening on ws://127.0.0.1:" + s.port + "/devtools/browser/fake\\n")
setInterval(() => {}, 1000)
`,
      )
      const exe = join(root, "fake-browser")
      writeFileSync(exe, `#!/bin/sh\nexec "${process.execPath}" "${fake}"\n`)
      chmodSync(exe, 0o755)
      const b = await launchBrowser(exe, { timeoutMs: 10_000 })
      const pid = await readPid(pidFile)
      const t0 = Date.now()
      await b.close()
      expect(Date.now() - t0).toBeLessThan(10_000)
      expect(await gone(pid, 3000)).toBe(true)
      await b.close() // idempotent
    },
    30_000,
  )

  const exe = findBrowser()
  test.skipIf(!exe)(
    "closing a page while its browser is still starting leaves no browser behind",
    async () => {
      const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<title>x</title>", { headers: { "content-type": "text/html" } }) })
      const page = new BrowserPage({ root, allowHosts: [] })
      try {
        const opening = page.openUrl(`http://localhost:${server.port}/`).catch((e: Error) => e)
        await Bun.sleep(20) // the launch is in flight
        await page.close()
        await opening
        expect(page.open).toBe(false)
      } finally {
        // (before the fix the late browser stayed attached to the page: close it so the test leaves nothing)
        await (page as unknown as { browser?: { close(): Promise<void> } }).browser?.close()
        server.stop(true)
      }
    },
    60_000,
  )
})
