/**
 * An off-screen terminal: a program in its own pseudo-terminal (ConPTY on Windows), its output fed
 * through a VT emulator. Keys go only to that pseudo-terminal; nothing ever reaches a real window.
 */
import { signalTree, stopProcess } from "./cdp.ts"
import { type Cell, encodeKeys, VtScreen } from "./vt.ts"

export interface TermOptions {
  command: string
  cwd: string
  cols?: number
  rows?: number
  env?: Record<string, string>
}

type PtyChild = {
  terminal?: { write(d: string | Uint8Array): number; resize(c: number, r: number): void; close(): void }
  kill(signal?: number | NodeJS.Signals): void
  exited: Promise<number>
  pid: number
}

/** The shell argv that runs `command` (cmd.exe on Windows, sh elsewhere). */
export function shellArgv(command: string, platform = process.platform): string[] {
  // cmd /s /c "<command>": cmd strips the outer quotes and runs the rest verbatim (with windowsVerbatimArguments)
  return platform === "win32" ? [process.env.ComSpec || "cmd.exe", "/d", "/s", "/c", `"${command}"`] : ["/bin/sh", "-c", command]
}

export class TermSession {
  readonly screen: VtScreen
  readonly command: string
  private child: PtyChild
  exitCode: number | undefined
  /** Bumped on every chunk of output (to wait for the screen to settle). */
  private lastOutput = Date.now()
  private dec = new TextDecoder()

  constructor(opts: TermOptions) {
    const cols = opts.cols ?? 100
    const rows = opts.rows ?? 30
    this.command = opts.command
    this.screen = new VtScreen(cols, rows)
    this.screen.reply = (s) => this.write(s)
    this.child = Bun.spawn(shellArgv(opts.command), {
      cwd: opts.cwd,
      windowsHide: true,
      windowsVerbatimArguments: process.platform === "win32",
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...opts.env },
      terminal: {
        cols,
        rows,
        data: (_t: unknown, d: Uint8Array) => {
          this.lastOutput = Date.now()
          this.screen.write(this.dec.decode(d, { stream: true }))
        },
      },
    } as never) as unknown as PtyChild
    if (!this.child.terminal) {
      this.kill()
      throw new Error("pseudo-terminals are not supported by this Bun build")
    }
    void this.child.exited.then((c) => {
      this.exitCode = c
    })
  }

  get running(): boolean {
    return this.exitCode === undefined
  }

  private write(s: string) {
    try {
      this.child.terminal?.write(s)
    } catch {}
  }

  /** Send keys: plain text plus named keys in braces ("q{Enter}", "{Ctrl+C}", "{Up}"). */
  send(keys: string): number {
    if (!this.running) throw new Error(`the program exited (code ${this.exitCode})`)
    const bytes = encodeKeys(keys)
    this.write(bytes)
    return bytes.length
  }

  resize(cols: number, rows: number) {
    this.screen.resize(cols, rows)
    try {
      this.child.terminal?.resize(cols, rows)
    } catch {}
  }

  /**
   * Wait until the output has been quiet for `settleMs` (at most `timeoutMs`), or until `waitFor`
   * appears on screen. Returns whether `waitFor` was found (true when none was asked).
   */
  async settle(opts: { settleMs?: number; timeoutMs?: number; waitFor?: string } = {}): Promise<boolean> {
    const settle = opts.settleMs ?? 250
    const until = Date.now() + (opts.timeoutMs ?? 5000)
    while (Date.now() < until) {
      if (opts.waitFor) {
        if (this.screen.text().includes(opts.waitFor)) return true
      } else if (Date.now() - this.lastOutput >= settle) return true
      if (!this.running && Date.now() - this.lastOutput >= 100) break
      await Bun.sleep(50)
    }
    return opts.waitFor ? this.screen.text().includes(opts.waitFor) : true
  }

  /** Kill now, without waiting (the program's whole pseudo-terminal session on POSIX). */
  kill() {
    signalTree(this.child, "SIGKILL", true)
    this.closeTerminal()
  }

  private terminalClosed = false
  private closeTerminal() {
    if (this.terminalClosed) return
    this.terminalClosed = true
    try {
      this.child.terminal?.close()
    } catch {}
  }

  private closing?: Promise<void>
  /**
   * Stop the program and close its pseudo-terminal, in bounded time (idempotent): SIGTERM to its
   * session, SIGKILL after a grace period, and the terminal is closed only once it is gone (or given up on).
   */
  close(): Promise<void> {
    this.closing ??= (async () => {
      // the program is the session leader of its pseudo-terminal: signal the whole group (shell + children)
      if (this.running) await stopProcess(this.child, { graceMs: 1500, group: true })
      else signalTree(this.child, "SIGKILL", true)
      this.closeTerminal()
    })()
    return this.closing
  }
}

// ───────────────────────────── rendering ─────────────────────────────

/** Baton's dark theme (packages/themes builtin "baton") as a terminal palette. */
export const BATON_TERM = {
  bg: "#161a24",
  fg: "#dde2ee",
  border: "#3b4256",
  muted: "#8a92a8",
  cursor: "#d97757",
  ansi: [
    "#232938",
    "#f07a7a",
    "#7fd88f",
    "#f2c66d",
    "#7fb4ff",
    "#c4a5f5",
    "#7fd8e8",
    "#c9d1e3",
    "#60677c",
    "#ff9a9a",
    "#9fe8ab",
    "#ffd98a",
    "#a3c8ff",
    "#d8c2ff",
    "#a3e8f2",
    "#ffffff",
  ],
}

function color(c: number | string | undefined, fallback: string): string {
  if (c === undefined) return fallback
  if (typeof c === "string") return c
  if (c < 16) return BATON_TERM.ansi[c] as string
  if (c < 232) {
    const n = c - 16
    const v = (k: number) => (k === 0 ? 0 : 55 + k * 40)
    return `rgb(${v(Math.floor(n / 36))},${v(Math.floor(n / 6) % 6)},${v(n % 6)})`
  }
  const g = 8 + (c - 232) * 10
  return `rgb(${g},${g},${g})`
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** Pixel size of a rendered frame (cell 9×18 px, 16 px padding, title bar 28 px). */
export function frameSize(cols: number, rows: number): { width: number; height: number } {
  return { width: cols * 9 + 32, height: rows * 18 + 32 + 28 }
}

/** The frame as an HTML document in the Baton theme (rendered to PNG by the headless browser). */
export function frameHtml(screen: VtScreen, title: string): string {
  const cells = screen.cells()
  const rows: string[] = []
  cells.forEach((row: Cell[], y: number) => {
    let html = ""
    let run = ""
    let style = ""
    const flush = () => {
      if (run) html += style ? `<span style="${style}">${esc(run)}</span>` : esc(run)
      run = ""
    }
    row.forEach((c, x) => {
      let fg = color(c.fg, BATON_TERM.fg)
      let bg = color(c.bg, "")
      if (c.bold && typeof c.fg === "number" && c.fg < 8) fg = color(c.fg + 8, fg)
      if (c.inverse) [fg, bg] = [bg || BATON_TERM.bg, fg]
      const cursor = screen.cursorVisible && x === screen.x && y === screen.y
      if (cursor) bg = BATON_TERM.cursor
      const s = [
        fg !== BATON_TERM.fg ? `color:${fg}` : "",
        bg ? `background:${bg}` : "",
        c.bold ? "font-weight:700" : "",
        c.dim ? "opacity:.6" : "",
        c.italic ? "font-style:italic" : "",
        c.underline ? "text-decoration:underline" : "",
      ]
        .filter(Boolean)
        .join(";")
      if (s !== style) {
        flush()
        style = s
      }
      run += c.ch
    })
    flush()
    rows.push(`<div class="r">${html}</div>`)
  })
  const { width, height } = frameSize(screen.cols, screen.rows)
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:${BATON_TERM.bg};width:${width}px;height:${height}px;overflow:hidden}
.bar{height:28px;line-height:28px;padding:0 16px;color:${BATON_TERM.muted};font:12px system-ui,sans-serif;border-bottom:1px solid ${BATON_TERM.border};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.t{padding:16px;color:${BATON_TERM.fg};font:15px/18px "Cascadia Mono","Cascadia Code",Consolas,"DejaVu Sans Mono",Menlo,monospace}
.r{height:18px;white-space:pre;overflow:hidden;width:${screen.cols * 9}px}
.r span{display:inline}
</style></head><body><div class="bar">${esc(title)}</div><div class="t">${rows.join("")}</div></body></html>`
}
