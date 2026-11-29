import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startDaemon } from "../daemon.ts"
import { findBrowser, launchBrowser } from "./cdp.ts"

const text = (r: unknown) => ((r as { content?: { text: string }[] }).content ?? []).map((c) => c.text).join("\n")

/**
 * Every await in this test has its own deadline, and all of them share one overall budget that ends
 * well before the test timeout: a stuck step fails with its name (and the cleanup still runs),
 * instead of hitting bun's timeout with a browser and a pseudo-terminal left running.
 */
const BUDGET_MS = 90_000
const CLEANUP_MS = 30_000
function deadlines(budgetMs: number) {
  const end = Date.now() + budgetMs
  return async function step<T>(label: string, ms: number, p: Promise<T>): Promise<T> {
    const limit = Math.max(1, Math.min(ms, end - Date.now()))
    let t: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      t = setTimeout(() => reject(new Error(`${label}: did not finish within ${limit} ms`)), limit)
    })
    try {
      return await Promise.race([p, timeout])
    } finally {
      clearTimeout(t)
    }
  }
}

/** Whether a browser starts here within 20 s (CI runners are sometimes too slow or lack one). */
async function browserStarts(): Promise<boolean> {
  const exe = findBrowser()
  if (!exe) return false
  const launching = launchBrowser(exe, { timeoutMs: 15_000 })
  const b = await deadlines(20_000)("browser probe", 20_000, launching).catch(() => undefined)
  if (!b) {
    void launching.then((l) => l.close()).catch(() => {})
    console.warn("no browser started within 20 s: skipping the browser parts")
    return false
  }
  await deadlines(10_000)("browser probe close", 10_000, b.close()).catch(() => {})
  return true
}

test(
  "screen tools over the bus: sandboxed, outputs in the worktree, closed when the agent exits",
  async () => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
    const step = deadlines(BUDGET_MS)
    const root = realpathSync(mkdtempSync(join(tmpdir(), "baton-screen-mcp-")))
    let d: Awaited<ReturnType<typeof startDaemon>> | undefined
    let c: InstanceType<typeof Client> | undefined
    let agentId: string | undefined
    try {
      d = await step(
        "start the daemon",
        20_000,
        startDaemon({
          projectRoot: root,
          ephemeral: true,
          socketPath: join(root, "s.sock"),
          overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
        }),
      )
      const rt = d.runtime
      const w = await step("spawn the worker", 15_000, rt.spawn({ adapter: "mock", name: "ui", options: { speed: 0 } }))
      agentId = w.agentId
      const client = new Client({ name: "ui", version: "1" })
      c = client
      await step(
        "connect over MCP",
        15_000,
        client.connect(new StreamableHTTPClientTransport(new URL(`${rt.mcpBaseUrl}/mcp/${rt.agents.get(w.agentId)?.token}`))),
      )
      const call = (name: string, args: Record<string, unknown> = {}, ms = 30_000) =>
        step(name, ms + 1000, client.callTool({ name, arguments: args }, undefined, { timeout: ms }))
      const names = (await step("list tools", 15_000, client.listTools())).tools.map((t) => t.name)
      for (const n of ["browser_open", "browser_screenshot", "browser_click", "browser_type", "browser_press", "browser_eval", "browser_close"])
        expect(names).toContain(n)
      for (const n of ["term_run", "term_send", "term_screen", "term_screenshot", "term_close"]) expect(names).toContain(n)

      // sandbox refusals need no browser
      const ext = await call("browser_open", { url: "https://example.com/" })
      expect(ext.isError).toBe(true)
      expect(text(ext)).toContain("not allowed")
      const outside = await call("browser_open", { url: `file:///${tmpdir().replace(/\\/g, "/")}/x.html` })
      expect(outside.isError).toBe(true)
      expect(text(outside)).toContain("outside your worktree")
      expect((await call("browser_screenshot")).isError).toBe(true)

      // the off-screen terminal
      const script = join(root, "app.ts")
      writeFileSync(
        script,
        `process.stdout.write("menu> ")\nprocess.stdin.setRawMode?.(true)\nprocess.stdin.once("data", (d) => { process.stdout.write("pressed " + d + "\\r\\n"); setTimeout(() => process.exit(0), 100) })\n`,
      )
      const run = await call("term_run", { command: `"${process.execPath}" "${script}"`, cols: 50, rows: 8 })
      expect(run.isError).toBeFalsy()
      expect(text(await call("term_screen", { wait_for: "menu>", timeout_s: 20 }))).toContain("menu>")
      await call("term_send", { keys: "z" })
      expect(text(await call("term_screen", { wait_for: "pressed", timeout_s: 10 }))).toContain("pressed z")
      const badShot = await call("term_screenshot", { path: "../t.png" })
      expect(badShot.isError).toBe(true)
      expect(text(badShot)).toContain("outside your worktree")

      if (await browserStarts()) {
        writeFileSync(join(root, "index.html"), "<title>local</title><button onclick=\"document.title='done'\">Press me</button>")
        const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(Bun.file(join(root, "index.html"))) })
        try {
          expect(text(await call("browser_open", { url: `http://localhost:${server.port}/` }, 45_000))).toContain('"local"')
          expect(text(await call("browser_click", { text: "Press me" }))).toContain("clicked")
          expect(text(await call("browser_eval", { js: "document.title" }))).toBe('"done"')
          const shot = text(await call("browser_screenshot"))
          expect(shot).toStartWith(join(root, ".baton", "screens"))
          expect(existsSync(shot)).toBe(true)
          const tshot = text(await call("term_screenshot", {}, 45_000))
          expect(existsSync(tshot)).toBe(true)
          expect(rt.screens.counts().browsers).toBe(1)
        } finally {
          server.stop(true)
        }
      }
      await step("close the MCP client", 5000, client.close())
      c = undefined
      // the agent goes: its browser and terminal go with it
      await step("kill the agent", 25_000, rt.kill(w.agentId))
      expect(rt.screens.counts()).toEqual({ browsers: 0, terms: 0 })
    } finally {
      // bounded too: a cleanup that hangs would hang the whole test run
      const cleanup = deadlines(CLEANUP_MS)
      if (c) await cleanup("close the MCP client", 5000, c.close()).catch(() => {})
      if (d && agentId) await cleanup("close the agent's screens", 20_000, d.runtime.screens.closeAgent(agentId)).catch(() => {})
      if (d) await cleanup("stop the daemon", 20_000, d.stop()).catch((e) => console.warn(String(e)))
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
      } catch {}
    }
  },
  BUDGET_MS + CLEANUP_MS + 10_000,
)
