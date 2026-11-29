import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { BrowserPage } from "./browser.ts"
import { findBrowser } from "./cdp.ts"
import { outputPath, urlRefusal } from "./sandbox.ts"
import { frameHtml, TermSession } from "./term.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "baton-screen-")))
// Windows may still hold a just-closed program's files for a moment: retry, and never fail the run over a temp dir
afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {}
})

const PNG = [0x89, 0x50, 0x4e, 0x47]
const isPng = (p: string) => existsSync(p) && [...readFileSync(p).subarray(0, 4)].every((b, i) => b === PNG[i])

describe("sandbox", () => {
  test("local pages and worktree files only", () => {
    expect(urlRefusal("http://localhost:5173/", root, [])).toBeUndefined()
    expect(urlRefusal("http://127.0.0.1:8080/x", root, [])).toBeUndefined()
    expect(urlRefusal("http://[::1]:3000/", root, [])).toBeUndefined()
    expect(urlRefusal(pathToFileURL(join(root, "index.html")).href, root, [])).toBeUndefined()
    expect(urlRefusal("https://example.com/", root, [])).toContain("not allowed")
    expect(urlRefusal("http://localhost.evil.com/", root, [])).toContain("not allowed")
    expect(urlRefusal(pathToFileURL(join(tmpdir(), "elsewhere.html")).href, root, [])).toContain("outside your worktree")
    expect(urlRefusal("javascript:alert(1)", root, [])).toContain("not allowed")
    expect(urlRefusal("chrome://settings", root, [])).toContain("not allowed")
  })

  test("allow_hosts, with wildcards", () => {
    expect(urlRefusal("https://example.com/", root, ["example.com"])).toBeUndefined()
    expect(urlRefusal("https://a.dev.example.com/", root, ["*.example.com"])).toBeUndefined()
    expect(urlRefusal("https://example.org/", root, ["*.example.com"])).toContain("not allowed")
  })

  test("outputs stay in the worktree", () => {
    expect(outputPath(root, undefined, "page", "png")).toStartWith(join(root, ".baton", "screens"))
    expect(outputPath(root, "shots/a.png", "page", "png")).toBe(join(root, "shots", "a.png"))
    expect(() => outputPath(root, "../escape.png", "page", "png")).toThrow("outside your worktree")
    expect(() => outputPath(root, join(tmpdir(), "abs.png"), "page", "png")).toThrow("outside your worktree")
  })
})

const exe = findBrowser()
const PAGE = `<!doctype html><html><head><title>Screen test</title></head><body style="margin:0">
<h1 id="h">hello</h1><input id="name"><button id="go" onclick="document.getElementById('h').textContent='clicked:'+document.getElementById('name').value">Go now</button>
<div id="keys"></div><script>addEventListener('keydown', e => { document.getElementById('keys').textContent += e.key + ',' })</script>
<div style="height:3000px"></div></body></html>`

describe.skipIf(!exe)("browser (headless, CDP)", () => {
  let server: ReturnType<typeof Bun.serve>
  let external: ReturnType<typeof Bun.serve>
  let page: BrowserPage
  let externalHits = 0
  beforeAll(() => {
    external = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => {
        externalHits++
        return new Response("x")
      },
    })
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        const u = new URL(req.url)
        if (u.pathname === "/leak")
          return new Response(`<img src="http://external.test:${external.port}/pixel.png">`, { headers: { "content-type": "text/html" } })
        return new Response(PAGE, { headers: { "content-type": "text/html" } })
      },
    })
    page = new BrowserPage({ root, allowHosts: [] })
  })
  afterAll(async () => {
    await page.close()
    server.stop(true)
    external.stop(true)
  })

  test("open, click, type, press, eval, screenshot", async () => {
    const r = await page.openUrl(`http://127.0.0.1:${server.port}/`, { width: 800, height: 600 })
    expect(r.title).toBe("Screen test")
    await page.type("Ada", { selector: "#name" })
    await page.click({ text: "Go now" })
    expect(await page.evaluate("document.getElementById('h').textContent")).toBe("clicked:Ada")
    await page.press("Escape")
    await page.press("a")
    expect(await page.evaluate("document.getElementById('keys').textContent")).toContain("Escape,a,")
    expect(await page.evaluate("Promise.resolve(innerWidth)")).toBe(800)
    const shot = await page.screenshot()
    expect(shot).toStartWith(join(root, ".baton", "screens"))
    expect(isPng(shot)).toBe(true)
    const full = await page.screenshot({ path: "full.png", fullPage: true })
    expect(isPng(full)).toBe(true)
    expect(readFileSync(full).length).toBeGreaterThan(0)
    expect(isPng(await page.screenshot({ selector: "#go", path: "button.png" }))).toBe(true)
    await expect(page.screenshot({ path: "../out.png" })).rejects.toThrow("outside your worktree")
  }, 60_000)

  test("refuses external URLs, and blocks what a page tries to fetch", async () => {
    await expect(page.openUrl("https://example.com/")).rejects.toThrow("not allowed")
    const r = await page.openUrl(`http://localhost:${server.port}/leak`)
    expect(r.url).toContain("/leak")
    await Bun.sleep(200)
    expect(externalHits).toBe(0)
    expect(page.blocked.some((u) => u.includes("external.test"))).toBe(true)
  }, 60_000)

  test("file:// inside the worktree only", async () => {
    mkdirSync(join(root, "site"), { recursive: true })
    writeFileSync(join(root, "site", "index.html"), "<title>file page</title><p>hi</p>")
    expect((await page.openUrl(pathToFileURL(join(root, "site", "index.html")).href)).title).toBe("file page")
    await expect(page.openUrl(pathToFileURL(join(tmpdir(), "x.html")).href)).rejects.toThrow("outside your worktree")
  }, 60_000)
})

describe("off-screen terminal", () => {
  const script = join(root, "keyapp.ts")
  writeFileSync(
    script,
    `process.stdout.write("\\x1b[1;32mready\\x1b[0m: press a key\\r\\n")
process.stdin.setRawMode?.(true)
process.stdin.once("data", (d) => {
  process.stdout.write("got:" + JSON.stringify(d.toString()) + "\\r\\n")
  setTimeout(() => process.exit(0), 100)
})
`,
  )

  test("runs a program, reads its screen, sends it a key", async () => {
    const t = new TermSession({ command: `"${process.execPath}" "${script}"`, cwd: root, cols: 60, rows: 10 })
    try {
      expect(await t.settle({ waitFor: "press a key", timeoutMs: 20_000 })).toBe(true)
      expect(t.screen.text()).toContain("ready: press a key")
      t.send("x")
      expect(await t.settle({ waitFor: "got:", timeoutMs: 10_000 })).toBe(true)
      expect(t.screen.text()).toContain('got:"x"')
      const html = frameHtml(t.screen, "keyapp")
      expect(html).toContain("ready")
      expect(html).toContain("color:#9fe8ab;font-weight:700") // bold green, from the Baton theme
    } finally {
      await t.close()
    }
  }, 60_000)

  test.skipIf(!exe)(
    "term screenshot renders a PNG",
    async () => {
      const t = new TermSession({ command: `"${process.execPath}" "${script}"`, cwd: root, cols: 40, rows: 6 })
      const p = new BrowserPage({ root, allowHosts: [] })
      try {
        await t.settle({ waitFor: "ready", timeoutMs: 20_000 })
        const file = outputPath(root, undefined, "term", "png")
        await p.renderHtml(frameHtml(t.screen, "keyapp"), { width: 400, height: 200 }, file)
        expect(isPng(file)).toBe(true)
      } finally {
        await p.close()
        await t.close()
      }
    },
    60_000,
  )
})
