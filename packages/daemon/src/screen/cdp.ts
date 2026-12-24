/**
 * A small Chrome DevTools Protocol client: finds a Chromium-family browser on this machine,
 * starts it headless and off-screen (its own temporary profile, a random debugging port) and
 * talks CDP over its WebSocket. No browser automation dependency.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

/** Browser executables to try, best first (playwright's headless shell is the lightest). */
export function browserCandidates(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string[] {
  const out: string[] = []
  if (env.BATON_BROWSER) out.push(env.BATON_BROWSER)
  const pw =
    env.PLAYWRIGHT_BROWSERS_PATH ||
    (platform === "win32"
      ? join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "ms-playwright")
      : platform === "darwin"
        ? join(homedir(), "Library", "Caches", "ms-playwright")
        : join(homedir(), ".cache", "ms-playwright"))
  try {
    const dirs = readdirSync(pw).sort().reverse()
    const exe = platform === "win32" ? ".exe" : ""
    for (const d of dirs.filter((d) => d.startsWith("chromium_headless_shell-")))
      for (const sub of ["chrome-headless-shell-win64", "chrome-headless-shell-linux64", "chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64"])
        out.push(join(pw, d, sub, `chrome-headless-shell${exe}`))
    for (const d of dirs.filter((d) => d.startsWith("chromium-"))) {
      out.push(join(pw, d, "chrome-win64", "chrome.exe"), join(pw, d, "chrome-win", "chrome.exe"), join(pw, d, "chrome-linux", "chrome"))
      out.push(join(pw, d, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"))
    }
  } catch {}
  if (platform === "win32") {
    for (const base of [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean) as string[]) {
      out.push(join(base, "Microsoft", "Edge", "Application", "msedge.exe"))
      out.push(join(base, "Google", "Chrome", "Application", "chrome.exe"))
      out.push(join(base, "Chromium", "Application", "chrome.exe"))
    }
  } else if (platform === "darwin") {
    out.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium")
    out.push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")
  } else {
    for (const n of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "microsoft-edge"]) {
      const p = Bun.which(n)
      if (p) out.push(p)
    }
  }
  return out
}

/** The first browser that exists (`preferred` first), or undefined. */
export function findBrowser(preferred?: string): string | undefined {
  return [...(preferred ? [preferred] : []), ...browserCandidates()].find((p) => existsSync(p))
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; method: string }
type Listener = (params: Record<string, unknown>, sessionId?: string) => void

/** One CDP connection to a browser (flat sessions: page commands carry a sessionId). */
export class CdpConnection {
  private nextId = 1
  private pending = new Map<number, Pending>()
  private listeners = new Map<string, Set<Listener>>()
  closed = false

  private constructor(private ws: WebSocket) {
    ws.addEventListener("message", (ev) => this.onMessage(String(ev.data)))
    ws.addEventListener("close", () => this.onClose())
  }

  static connect(url: string, timeoutMs = 10_000): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url)
      const t = setTimeout(() => {
        ws.close()
        reject(new Error("browser debugging connection timed out"))
      }, timeoutMs)
      ws.addEventListener("open", () => {
        clearTimeout(t)
        resolve(new CdpConnection(ws))
      })
      ws.addEventListener("error", () => {
        clearTimeout(t)
        reject(new Error("could not connect to the browser"))
      })
    })
  }

  private onMessage(raw: string) {
    let msg: { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string }
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`))
      else p.resolve(msg.result)
      return
    }
    if (msg.method) for (const l of this.listeners.get(msg.method) ?? []) l(msg.params ?? {}, msg.sessionId)
  }

  private onClose() {
    this.closed = true
    for (const p of this.pending.values()) p.reject(new Error("browser connection closed"))
    this.pending.clear()
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error("browser connection closed"))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} timed out`))
      }, timeoutMs)
      this.pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(t)
          resolve(v as T)
        },
        reject: (e) => {
          clearTimeout(t)
          reject(e)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  on(method: string, l: Listener): () => void {
    let set = this.listeners.get(method)
    if (!set) {
      set = new Set()
      this.listeners.set(method, set)
    }
    set.add(l)
    return () => set.delete(l)
  }

  /** Resolve on the next `method` event for `sessionId` (or reject after timeoutMs). */
  once(method: string, sessionId: string | undefined, timeoutMs: number): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const off = this.on(method, (p, s) => {
        if (sessionId && s !== sessionId) return
        off()
        clearTimeout(t)
        resolve(p)
      })
      const t = setTimeout(() => {
        off()
        reject(new Error(`timed out waiting for ${method}`))
      }, timeoutMs)
    })
  }

  /** Close the socket; pending commands fail now (not when their timeouts run out). Idempotent. */
  close() {
    if (!this.closed) this.onClose()
    this.listeners.clear()
    try {
      this.ws.close()
    } catch {}
  }
}

/** Resolve after `ms` (false) or when `p` settles first (true): never waits longer than `ms`. */
export async function within(p: Promise<unknown>, ms: number): Promise<boolean> {
  let t: ReturnType<typeof setTimeout> | undefined
  const timer = new Promise<false>((r) => {
    t = setTimeout(() => r(false), ms)
  })
  try {
    return await Promise.race([
      p.then(
        () => true,
        () => true,
      ),
      timer,
    ])
  } finally {
    clearTimeout(t)
  }
}

/**
 * Signal a process and, on POSIX, its whole process group (it was started as a group leader), so
 * helpers it spawned (renderers, crash handlers, a shell's children) go too.
 */
export function signalTree(proc: { pid: number; kill(sig?: number | NodeJS.Signals): void }, sig: NodeJS.Signals, group: boolean): void {
  if (group && process.platform !== "win32") {
    try {
      process.kill(-proc.pid, sig)
    } catch {}
  }
  try {
    proc.kill(sig)
  } catch {}
}

/**
 * Stop a process for sure, in bounded time: SIGTERM, then SIGKILL if it is still there after
 * `graceMs`. Resolves whether it exited (false only if even SIGKILL didn't take within `graceMs`).
 */
export async function stopProcess(
  proc: { pid: number; exited: Promise<unknown>; kill(sig?: number | NodeJS.Signals): void },
  opts: { graceMs?: number; group?: boolean } = {},
): Promise<boolean> {
  const grace = opts.graceMs ?? 2000
  const group = opts.group ?? false
  signalTree(proc, "SIGTERM", group)
  if (await within(proc.exited, grace)) {
    // the leader is gone; make sure nothing in its group lingers
    if (group) signalTree(proc, "SIGKILL", group)
    return true
  }
  signalTree(proc, "SIGKILL", group)
  return within(proc.exited, grace)
}

/** A headless browser process with its CDP connection. */
export interface LaunchedBrowser {
  exe: string
  cdp: CdpConnection
  pid: number
  close(): Promise<void>
}

/**
 * Chrome's sandbox needs unprivileged user namespaces, which CI runners (Ubuntu 23.10+ AppArmor) and
 * root don't allow — it crashes at start there. Only then, or when asked (BATON_BROWSER_NO_SANDBOX=1),
 * run without it; the pages are local and the profile is throwaway.
 */
export function noSandboxArgs(env: Record<string, string | undefined> = process.env): string[] {
  if (process.platform !== "linux") return []
  const root = typeof process.getuid === "function" && process.getuid() === 0
  return env.BATON_BROWSER_NO_SANDBOX === "1" || env.CI || root ? ["--no-sandbox"] : []
}

/** Start `exe` headless with a throwaway profile and connect to it. */
export async function launchBrowser(exe: string, opts: { timeoutMs?: number; args?: string[] } = {}): Promise<LaunchedBrowser> {
  const profile = mkdtempSync(join(tmpdir(), "baton-browser-"))
  const headless = /headless[-_]shell/i.test(exe) ? "--headless" : "--headless=new"
  const proc = Bun.spawn(
    [
      exe,
      headless,
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--mute-audio",
      "--hide-scrollbars",
      // macOS: never touch the real keychain (a locked or prompting keychain stalls the browser on CI)
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-breakpad",
      "--noerrdialogs",
      ...noSandboxArgs(),
      ...(opts.args ?? []),
      "about:blank",
    ],
    // POSIX: its own process group, so closing it takes every helper process with it
    { stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true, detached: process.platform !== "win32" },
  )
  const reader = proc.stderr.getReader()
  let cleaning: Promise<void> | undefined
  // bounded whatever the browser does: SIGTERM, SIGKILL after 2 s, stop reading its stderr, drop the profile
  const cleanup = () =>
    (cleaning ??= (async () => {
      await stopProcess(proc, { graceMs: 2000, group: process.platform !== "win32" })
      void reader.cancel().catch(() => {})
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(profile, { recursive: true, force: true })
          break
        } catch {
          await Bun.sleep(200)
        }
      }
    })())
  try {
    const wsUrl = await readDevtoolsUrl(reader, opts.timeoutMs ?? 20_000)
    const cdp = await CdpConnection.connect(wsUrl)
    let closing: Promise<void> | undefined
    return {
      exe,
      cdp,
      pid: proc.pid,
      close() {
        closing ??= (async () => {
          if (!cdp.closed) await cdp.send("Browser.close", {}, undefined, 2000).catch(() => {})
          cdp.close()
          await cleanup()
        })()
        return closing
      },
    }
  } catch (e) {
    await cleanup()
    throw e
  }
}

async function readDevtoolsUrl(reader: { read(): Promise<{ done: boolean; value?: Uint8Array }> }, timeoutMs: number): Promise<string> {
  const dec = new TextDecoder()
  let buf = ""
  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      const r = await Promise.race([reader.read(), Bun.sleep(deadline - Date.now()).then(() => undefined)])
      if (!r || r.done) break
      buf += dec.decode(r.value, { stream: true })
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf)
      if (m) {
        // keep draining stderr so the browser never blocks on a full pipe
        void (async () => {
          try {
            while (!(await reader.read()).done) {}
          } catch {}
        })()
        return m[1] as string
      }
    }
  } catch {}
  throw new Error(`the browser did not start${buf.trim() ? `: ${buf.trim().split("\n").slice(-3).join(" ")}` : ""}`)
}
