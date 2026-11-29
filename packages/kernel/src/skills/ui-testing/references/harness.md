# Harness: start a server, run a flow, tear everything down

Use the project's own e2e setup when it exists (`playwright.config.*` with a `webServer` block
pointing at `process.env.PORT`). Otherwise put these two files outside the app's source, e.g.
`.baton/e2e/`, and run them with Bun or Node. Install the browser once:
`bunx playwright install chromium` (or `npx playwright install chromium`).

## 1. `with-server.ts`: cross-platform start / wait / run / kill

```ts
// Usage: bun .baton/e2e/with-server.ts "<server command>" <url-path> -- <test command…>
// e.g.   bun .baton/e2e/with-server.ts "bun run dev" / -- bun .baton/e2e/flow.ts
// The server gets PORT from the environment (falls back to a free port), the test gets BASE_URL.
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { createServer } from "node:net"

const args = process.argv.slice(2)
const sep = args.indexOf("--")
const [serverCmd, path = "/"] = args.slice(0, sep === -1 ? args.length : sep)
const testCmd = sep === -1 ? [] : args.slice(sep + 1)
if (!serverCmd || !testCmd.length) throw new Error('usage: with-server "<server cmd>" <path> -- <test cmd…>')

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
const port = Number(process.env.PORT) || (await freePort())
const baseUrl = `http://127.0.0.1:${port}`
const win = process.platform === "win32"
const env = { ...process.env, PORT: String(port), BASE_URL: baseUrl, BROWSER: "none" }

// A shell runs the command so `npm run dev`, `bun run dev` and `.cmd` shims work everywhere.
// detached on POSIX makes it a process group we can kill as a whole.
const server: ChildProcess = spawn(win ? "cmd.exe" : "sh", win ? ["/d", "/s", "/c", serverCmd] : ["-c", serverCmd], {
  env, stdio: ["ignore", "pipe", "pipe"], detached: !win, windowsHide: true,
})
let log = ""
server.stdout?.on("data", (d) => (log += d))
server.stderr?.on("data", (d) => (log += d))

function killTree() {
  if (server.exitCode !== null || !server.pid) return
  if (win) spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" })
  else try { process.kill(-server.pid, "SIGTERM") } catch {}
}
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { killTree(); process.exit(130) })

async function waitForUrl(url: string, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (server.exitCode !== null) throw new Error(`server exited (${server.exitCode}):\n${log.slice(-2000)}`)
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (res.status < 500) return
    } catch {}
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`server did not answer ${url} within ${timeoutMs}ms:\n${log.slice(-2000)}`)
}

let code = 1
try {
  await waitForUrl(baseUrl + path)
  console.log(`server up at ${baseUrl}`)
  const test = spawnSync(testCmd[0], testCmd.slice(1), { env, stdio: "inherit", shell: win })
  code = test.status ?? 1
} catch (e) {
  console.error(String(e))
} finally {
  killTree()
}
process.exit(code)
```

Notes:
- Many dev servers ignore `PORT`. Pass it explicitly in the command: `"bunx vite --port $PORT --strictPort"`
  (POSIX shell) or `"bunx vite --port %PORT% --strictPort"` (cmd.exe), `next dev -p $PORT`,
  `astro dev --port $PORT`. `--strictPort` makes Vite fail instead of silently picking another port.
- Bind to `127.0.0.1` / `localhost`; `0.0.0.0` only when testing from a phone on the LAN.
- If the server prints its URL instead, parse `log` for `http://localhost:\d+` rather than guessing.
- The `finally` + signal handlers matter: a leaked dev server keeps the port and ~300MB of RAM.

## 2. `flow.ts`: one user flow with the standard assertions

```ts
import { chromium, expect, type Page } from "@playwright/test"

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000"
const out = ".baton/shots/e2e"
const IGNORE = [/Download the React DevTools/] // known noise, each with a reason

function watch(page: Page) {
  const problems: string[] = []
  page.on("console", (m) => {
    if (m.type() === "error" && !IGNORE.some((r) => r.test(m.text()))) problems.push(`console: ${m.text()}`)
  })
  page.on("pageerror", (e) => problems.push(`exception: ${e.message}`))
  page.on("requestfailed", (r) => problems.push(`failed: ${r.method()} ${r.url()} ${r.failure()?.errorText}`))
  page.on("response", (r) => {
    if (r.status() >= 400 && r.url().startsWith(base)) problems.push(`http ${r.status()}: ${r.url()}`)
  })
  return problems
}

const browser = await chromium.launch()
let failed = false
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  const problems = watch(page)

  await page.goto(base + "/", { waitUntil: "networkidle" })
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()

  // the flow: act like the user, assert what the user would see
  await page.getByRole("link", { name: "Sign up" }).click()
  await page.getByLabel("Email").fill("not-an-email")
  await page.getByRole("button", { name: "Create account" }).click()
  await expect(page.getByText(/valid email/i)).toBeVisible()          // failure path
  await expect(page.getByLabel("Email")).toBeFocused()
  await page.getByLabel("Email").fill("dana@example.test")
  await page.getByRole("button", { name: "Create account" }).click()
  await expect(page).toHaveURL(/\/welcome/)                            // happy path end state

  // keyboard pass: Tab reaches the main action and Escape closes the dialog
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus-visible")).toHaveCount(1)

  if (problems.length) throw new Error(problems.join("\n"))
  console.log("signup flow: pass")
} catch (e) {
  failed = true
  console.error("signup flow: FAIL\n" + String(e))
  for (const p of browser.contexts().flatMap((c) => c.pages()))
    await p.screenshot({ path: `${out}/failure-${Date.now()}.png`, fullPage: true }).catch(() => {})
} finally {
  await browser.close()
}
process.exit(failed ? 1 : 0)
```

Run: `bun .baton/e2e/with-server.ts "bun run dev" / -- bun .baton/e2e/flow.ts`.

## 3. Using the Playwright test runner instead

```ts
// playwright.config.ts
import { defineConfig } from "@playwright/test"
const port = Number(process.env.PORT ?? 4173)
export default defineConfig({
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  webServer: { command: `bun run dev --port ${port} --strictPort`, url: `http://127.0.0.1:${port}`, reuseExistingServer: false, timeout: 60_000 },
})
```

`bunx playwright test` then starts, waits for and stops the server itself (it kills the tree on
Windows too). Put the console/network watcher in a fixture so every test gets it.

## 4. Simulating hard conditions

```ts
// slow network for one context (Chromium): latency in ms, throughput in bytes/s
const cdp = await context.newCDPSession(page)
await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 20_000 })

// a failing or slow endpoint
await page.route("**/api/items", (r) => r.fulfill({ status: 500, body: '{"error":"boom"}' }))
await page.route("**/api/items", async (r) => { await new Promise((s) => setTimeout(s, 5000)); await r.continue() })

// worst-case data
await page.route("**/api/members", (r) => r.fulfill({ json: worstMembers }))

// offline
await context.setOffline(true)

// environment
await browser.newContext({ locale: "ar-EG", colorScheme: "dark", reducedMotion: "reduce", hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
await page.evaluate(() => { document.documentElement.dir = "rtl" })
// 200% zoom approximation: half the CSS viewport at double density
await browser.newContext({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 })
// large text setting
await page.addStyleTag({ content: "html { font-size: 200% !important }" })
```

Double submit: click the submit button twice quickly (`await Promise.all([btn.click(), btn.click()])`)
and assert exactly one request was sent (count with `page.on("request")`).
