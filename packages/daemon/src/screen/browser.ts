/**
 * One headless page per worker, driven over CDP. Every request the page makes is checked against
 * the sandbox (Fetch interception), so a click or a script can't wander off to the internet either.
 * Input goes to the page through CDP (Input.dispatch*): never to a real window.
 */
import { writeFileSync } from "node:fs"
import type { CdpConnection, LaunchedBrowser } from "./cdp.ts"
import { findBrowser, launchBrowser } from "./cdp.ts"
import { outputPath, urlRefusal } from "./sandbox.ts"

export interface Viewport {
  width: number
  height: number
}

export interface BrowserSandbox {
  /** The worker's worktree: file:// pages and every output stay in it. */
  root: string
  allowHosts: readonly string[]
  /** Preferred browser executable (config `[screen] browser`). */
  browser?: string
}

const DEFAULT_VIEWPORT: Viewport = { width: 1280, height: 800 }

type Rect = { x: number; y: number; width: number; height: number }

export class BrowserPage {
  private browser?: LaunchedBrowser
  private sessionId?: string
  private viewport = DEFAULT_VIEWPORT
  /** Requests the sandbox blocked since the last open (shown to the agent). */
  blocked: string[] = []
  /** Set by close(): a launch still in flight is closed when it lands, never kept. */
  private disposed = false

  constructor(private sb: BrowserSandbox) {}

  get open(): boolean {
    return !!this.browser && !this.browser.cdp.closed
  }

  private get cdp(): CdpConnection {
    if (!this.browser || !this.sessionId || this.browser.cdp.closed) throw new Error("no page open: call browser_open first")
    return this.browser.cdp
  }

  private send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    return this.cdp.send<T>(method, params, this.sessionId, timeoutMs)
  }

  private async ensure(): Promise<void> {
    if (this.open && this.sessionId) return
    const exe = findBrowser(this.sb.browser)
    if (!exe)
      throw new Error(
        "no Chromium-family browser found (Edge, Chrome, Chromium or playwright's). Install one, or set [screen] browser / BATON_BROWSER to its executable",
      )
    // a half-set-up browser (its connection dropped) is closed before a new one starts
    if (this.browser) {
      const old = this.browser
      this.browser = undefined
      this.sessionId = undefined
      await old.close()
    }
    const launched = await launchBrowser(exe)
    if (this.disposed) {
      await launched.close()
      throw new Error("the browser was closed")
    }
    this.browser = launched
    try {
      await this.attach(launched.cdp)
    } catch (e) {
      if (this.browser === launched) {
        this.browser = undefined
        this.sessionId = undefined
      }
      await launched.close()
      throw e
    }
  }

  private async attach(cdp: CdpConnection): Promise<void> {
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true })
    this.sessionId = sessionId
    // the sandbox: every request (documents, scripts, fetch/XHR, images) is checked first
    cdp.on("Fetch.requestPaused", (p, s) => {
      if (s !== this.sessionId) return
      const req = p.request as { url: string }
      const why = urlRefusal(req.url, this.sb.root, this.sb.allowHosts, { internal: true })
      if (why) {
        if (this.blocked.length < 50) this.blocked.push(req.url)
        void cdp.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }, s).catch(() => {})
      } else void cdp.send("Fetch.continueRequest", { requestId: p.requestId }, s).catch(() => {})
    })
    await this.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] })
    await this.send("Page.enable")
    await this.send("Runtime.enable")
  }

  async openUrl(url: string, viewport?: Partial<Viewport>): Promise<{ url: string; title: string; blocked: string[] }> {
    const why = urlRefusal(url, this.sb.root, this.sb.allowHosts)
    if (why) throw new Error(`refused: ${why}`)
    await this.ensure()
    this.viewport = { width: viewport?.width ?? this.viewport.width, height: viewport?.height ?? this.viewport.height }
    await this.send("Emulation.setDeviceMetricsOverride", { width: this.viewport.width, height: this.viewport.height, deviceScaleFactor: 1, mobile: false })
    this.blocked = []
    const loaded = this.cdp.once("Page.loadEventFired", this.sessionId, 20_000).catch(() => undefined)
    const nav = await this.send<{ errorText?: string }>("Page.navigate", { url })
    if (nav.errorText) throw new Error(`could not load ${url}: ${nav.errorText}`)
    await loaded
    const info = await this.evaluate("({ url: location.href, title: document.title })")
    const v = info as { url: string; title: string }
    return { url: v.url, title: v.title, blocked: [...this.blocked] }
  }

  async evaluate(js: string): Promise<unknown> {
    const r = await this.send<{
      result: { value?: unknown; description?: string; type: string }
      exceptionDetails?: { text: string; exception?: { description?: string } }
    }>("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value !== undefined ? r.result.value : r.result.type === "undefined" ? undefined : (r.result.description ?? null)
  }

  /** The element's box (scrolled into view), by CSS selector or by its visible text. */
  private async locate(target: { selector?: string; text?: string }): Promise<Rect> {
    if (!target.selector && !target.text) throw new Error("give a selector or a text")
    const r = (await this.evaluate(`(() => {
      const sel = ${JSON.stringify(target.selector ?? null)}, text = ${JSON.stringify(target.text ?? null)}
      let el = null
      if (sel) el = document.querySelector(sel)
      else {
        const want = text.trim().toLowerCase()
        let best = null
        for (const e of document.querySelectorAll("body *")) {
          const t = (e.innerText || e.value || e.getAttribute("aria-label") || "").trim().toLowerCase()
          if (!t || !t.includes(want)) continue
          const r = e.getBoundingClientRect()
          if (r.width === 0 || r.height === 0) continue
          const exact = t === want
          if (!best || (exact && !best.exact) || (exact === best.exact && t.length <= best.len)) best = { e, exact, len: t.length }
        }
        el = best && best.e
      }
      if (!el) return null
      el.scrollIntoView({ block: "center", inline: "center" })
      const b = el.getBoundingClientRect()
      return { x: b.x, y: b.y, width: b.width, height: b.height }
    })()`)) as Rect | null
    if (!r) throw new Error(`no element matches ${target.selector ? `selector ${target.selector}` : `text "${target.text}"`}`)
    return r
  }

  async click(target: { selector?: string; text?: string }): Promise<string> {
    const r = await this.locate(target)
    const x = r.x + r.width / 2
    const y = r.y + r.height / 2
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
    await Bun.sleep(100)
    return `clicked at ${Math.round(x)},${Math.round(y)}`
  }

  async type(text: string, target: { selector?: string; text?: string }): Promise<string> {
    if (target.selector || target.text) {
      await this.click(target)
    }
    await this.send("Input.insertText", { text })
    return `typed ${text.length} character(s)`
  }

  /** A key or chord, e.g. "Enter", "Tab", "ArrowDown", "Control+a", "Shift+Tab". */
  async press(chord: string): Promise<string> {
    const { key, modifiers } = parseChord(chord)
    const def = keyDef(key)
    const base = { modifiers, key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, nativeVirtualKeyCode: def.keyCode }
    const printable = def.text !== undefined && !(modifiers & (2 | 4))
    await this.send("Input.dispatchKeyEvent", { type: printable ? "keyDown" : "rawKeyDown", ...base, ...(printable ? { text: def.text } : {}) })
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base })
    await Bun.sleep(50)
    return `pressed ${chord}`
  }

  async screenshot(opts: { path?: string; fullPage?: boolean; selector?: string } = {}): Promise<string> {
    if (!this.open || !this.sessionId) throw new Error("no page open: call browser_open first")
    const file = outputPath(this.sb.root, opts.path, "page", "png")
    let params: Record<string, unknown> = { format: "png" }
    let restore = false
    if (opts.selector) {
      const r = await this.locate({ selector: opts.selector })
      const scroll = (await this.evaluate("({ x: scrollX, y: scrollY })")) as { x: number; y: number }
      params = { ...params, clip: { x: r.x + scroll.x, y: r.y + scroll.y, width: Math.max(1, r.width), height: Math.max(1, r.height), scale: 1 } }
    } else if (opts.fullPage) {
      // grow the viewport to the page (captureBeyondViewport is unreliable in some headless builds)
      const m = await this.send<{ cssContentSize: { width: number; height: number } }>("Page.getLayoutMetrics")
      const height = Math.min(16_384, Math.max(this.viewport.height, Math.ceil(m.cssContentSize.height)))
      await this.send("Emulation.setDeviceMetricsOverride", { width: this.viewport.width, height, deviceScaleFactor: 1, mobile: false })
      restore = true
    }
    try {
      const shot = await this.send<{ data: string }>("Page.captureScreenshot", params, 60_000)
      writeFileSync(file, Buffer.from(shot.data, "base64"))
    } finally {
      if (restore)
        await this.send("Emulation.setDeviceMetricsOverride", { width: this.viewport.width, height: this.viewport.height, deviceScaleFactor: 1, mobile: false })
    }
    return file
  }

  /** Render `html` (a full document) and save a PNG of it: used for terminal screenshots. */
  async renderHtml(html: string, size: Viewport, path: string): Promise<string> {
    await this.ensure()
    await this.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false })
    const { frameTree } = await this.send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree")
    await this.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html })
    await Bun.sleep(50)
    const shot = await this.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, 60_000)
    writeFileSync(path, Buffer.from(shot.data, "base64"))
    return path
  }

  async close(): Promise<void> {
    this.disposed = true
    const b = this.browser
    this.browser = undefined
    this.sessionId = undefined
    if (b) await b.close()
  }
}

function parseChord(chord: string): { key: string; modifiers: number } {
  const parts = chord.split("+")
  // "Control++" → key "+"
  let key = parts.pop() ?? ""
  if (key === "" && chord.endsWith("+")) {
    parts.pop()
    key = "+"
  }
  let modifiers = 0
  for (const m of parts.map((p) => p.toLowerCase())) {
    if (m === "alt" || m === "option") modifiers |= 1
    else if (m === "control" || m === "ctrl") modifiers |= 2
    else if (m === "meta" || m === "cmd" || m === "command") modifiers |= 4
    else if (m === "shift") modifiers |= 8
    else throw new Error(`unknown modifier "${m}" in ${chord}`)
  }
  return { key, modifiers }
}

const NAMED: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  Space: { code: "Space", keyCode: 32, text: " " },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
}

function keyDef(key: string): { key: string; code: string; keyCode: number; text?: string } {
  const named = Object.keys(NAMED).find((k) => k.toLowerCase() === key.toLowerCase() || (key.toLowerCase() === "esc" && k === "Escape"))
  if (named) {
    const d = NAMED[named] as { code: string; keyCode: number; text?: string }
    return { key: named === "Space" ? " " : named, ...d }
  }
  if (key.length === 1) {
    const up = key.toUpperCase()
    const letter = /[A-Z]/.test(up)
    const digit = /[0-9]/.test(key)
    return { key, code: letter ? `Key${up}` : digit ? `Digit${key}` : "", keyCode: letter || digit ? up.charCodeAt(0) : 0, text: key }
  }
  const f = /^F([1-9]|1[0-2])$/i.exec(key)
  if (f) return { key: key.toUpperCase(), code: key.toUpperCase(), keyCode: 111 + Number(f[1]) }
  throw new Error(`unknown key "${key}" (use names like Enter, Tab, Escape, ArrowDown, or one character)`)
}
