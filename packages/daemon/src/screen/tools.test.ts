import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startDaemon } from "../daemon.ts"
import { findBrowser } from "./cdp.ts"

const text = (r: unknown) => ((r as { content?: { text: string }[] }).content ?? []).map((c) => c.text).join("\n")

test("screen tools over the bus: sandboxed, outputs in the worktree, closed when the agent exits", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
  const root = realpathSync(mkdtempSync(join(tmpdir(), "baton-screen-mcp-")))
  const d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  const rt = d.runtime
  try {
    const w = await rt.spawn({ adapter: "mock", name: "ui", options: { speed: 0 } })
    const c = new Client({ name: "ui", version: "1" })
    await c.connect(new StreamableHTTPClientTransport(new URL(`${rt.mcpBaseUrl}/mcp/${rt.agents.get(w.agentId)?.token}`)))
    const call = (name: string, args: Record<string, unknown> = {}) => c.callTool({ name, arguments: args })
    const names = (await c.listTools()).tools.map((t) => t.name)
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

    if (findBrowser()) {
      writeFileSync(join(root, "index.html"), "<title>local</title><button onclick=\"document.title='done'\">Press me</button>")
      const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(Bun.file(join(root, "index.html"))) })
      try {
        expect(text(await call("browser_open", { url: `http://localhost:${server.port}/` }))).toContain('"local"')
        expect(text(await call("browser_click", { text: "Press me" }))).toContain("clicked")
        expect(text(await call("browser_eval", { js: "document.title" }))).toBe('"done"')
        const shot = text(await call("browser_screenshot"))
        expect(shot).toStartWith(join(root, ".baton", "screens"))
        expect(existsSync(shot)).toBe(true)
        const tshot = text(await call("term_screenshot"))
        expect(existsSync(tshot)).toBe(true)
        expect(rt.screens.counts().browsers).toBe(1)
      } finally {
        server.stop(true)
      }
    }
    await c.close()
    // the agent goes: its browser and terminal go with it
    await rt.kill(w.agentId)
    expect(rt.screens.counts()).toEqual({ browsers: 0, terms: 0 })
  } finally {
    await d.stop()
    rmSync(root, { recursive: true, force: true })
  }
}, 120_000)
