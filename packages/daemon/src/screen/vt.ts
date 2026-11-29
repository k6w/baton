/**
 * A small VT100/xterm screen emulator: enough of the escape sequences TUIs use (cursor moves,
 * erase, scroll regions, insert/delete, SGR colors, the alternate screen) to keep a text frame
 * of what a terminal would show. Rendered as text (term_screen) or HTML (term_screenshot).
 */

export interface Cell {
  ch: string
  /** undefined = default color · 0-255 = palette · "#rrggbb" = truecolor. */
  fg?: number | string
  bg?: number | string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  inverse?: boolean
}

type Attrs = Omit<Cell, "ch">

const blank = (a: Attrs = {}): Cell => ({ ch: " ", ...(a.bg !== undefined ? { bg: a.bg } : {}) })

export class VtScreen {
  cols: number
  rows: number
  private main: Cell[][]
  private alt: Cell[][]
  private onAlt = false
  x = 0
  y = 0
  private wrapPending = false
  private attrs: Attrs = {}
  private saved: { x: number; y: number; attrs: Attrs } = { x: 0, y: 0, attrs: {} }
  private top = 0
  private bottom: number
  cursorVisible = true
  title = ""
  /** Parser state for sequences split across writes. */
  private pending = ""
  /** Answers to terminal queries (cursor position, device attributes) go back to the program. */
  reply?: (s: string) => void

  constructor(cols = 100, rows = 30) {
    this.cols = cols
    this.rows = rows
    this.main = this.grid()
    this.alt = this.grid()
    this.bottom = rows - 1
  }

  private grid(): Cell[][] {
    return Array.from({ length: this.rows }, () => Array.from({ length: this.cols }, () => blank()))
  }

  private get buf(): Cell[][] {
    return this.onAlt ? this.alt : this.main
  }

  resize(cols: number, rows: number) {
    const fit = (g: Cell[][]) => {
      const out = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => g[r]?.[c] ?? blank()))
      return out
    }
    this.main = fit(this.main)
    this.alt = fit(this.alt)
    this.cols = cols
    this.rows = rows
    this.top = 0
    this.bottom = rows - 1
    this.x = Math.min(this.x, cols - 1)
    this.y = Math.min(this.y, rows - 1)
  }

  /** The current frame, one string per row (trailing spaces trimmed). */
  lines(): string[] {
    return this.buf.map((row) =>
      row
        .map((c) => c.ch)
        .join("")
        .trimEnd(),
    )
  }

  text(): string {
    const l = this.lines()
    while (l.length && !l[l.length - 1]) l.pop()
    return l.join("\n")
  }

  cells(): Cell[][] {
    return this.buf
  }

  write(data: string) {
    const s = this.pending + data
    this.pending = ""
    let i = 0
    while (i < s.length) {
      const c = s[i] as string
      if (c === "\x1b") {
        const used = this.escape(s, i)
        if (used === 0) {
          // incomplete sequence: keep it for the next write (unless it's absurdly long)
          if (s.length - i < 512) this.pending = s.slice(i)
          return
        }
        i += used
        continue
      }
      const code = c.charCodeAt(0)
      if (code < 0x20 || code === 0x7f) {
        this.control(c)
        i++
        continue
      }
      // surrogate pairs stay one cell
      const cp = s.codePointAt(i) as number
      const ch = String.fromCodePoint(cp)
      this.print(ch)
      i += ch.length
    }
  }

  private control(c: string) {
    switch (c) {
      case "\r":
        this.x = 0
        this.wrapPending = false
        break
      case "\n":
      case "\x0b":
      case "\x0c":
        this.lineFeed()
        break
      case "\b":
        if (this.x > 0) this.x--
        this.wrapPending = false
        break
      case "\t":
        this.x = Math.min(this.cols - 1, (Math.floor(this.x / 8) + 1) * 8)
        break
    }
  }

  private print(ch: string) {
    if (this.wrapPending) {
      this.x = 0
      this.lineFeed()
      this.wrapPending = false
    }
    const row = this.buf[this.y] as Cell[]
    row[this.x] = { ch, ...this.attrs }
    if (this.x === this.cols - 1) this.wrapPending = true
    else this.x++
  }

  private lineFeed() {
    this.wrapPending = false
    if (this.y === this.bottom) this.scrollUp(1)
    else if (this.y < this.rows - 1) this.y++
  }

  private scrollUp(n: number) {
    const b = this.buf
    for (let k = 0; k < n; k++) {
      b.splice(this.top, 1)
      b.splice(
        this.bottom,
        0,
        Array.from({ length: this.cols }, () => blank(this.attrs)),
      )
    }
  }

  private scrollDown(n: number) {
    const b = this.buf
    for (let k = 0; k < n; k++) {
      b.splice(this.bottom, 1)
      b.splice(
        this.top,
        0,
        Array.from({ length: this.cols }, () => blank(this.attrs)),
      )
    }
  }

  /** Parse an escape sequence at s[i]; returns how many chars it used, 0 when incomplete. */
  private escape(s: string, i: number): number {
    const n = s[i + 1]
    if (n === undefined) return 0
    if (n === "[") {
      let j = i + 2
      while (j < s.length && !/[\x40-\x7e]/.test(s[j] as string)) j++
      if (j >= s.length) return 0
      this.csi(s.slice(i + 2, j), s[j] as string)
      return j - i + 1
    }
    if (n === "]" || n === "P" || n === "_" || n === "^") {
      // OSC / DCS / APC / PM: up to BEL or ST
      let j = i + 2
      while (j < s.length) {
        if (s[j] === "\x07") break
        if (s[j] === "\x1b" && s[j + 1] === "\\") break
        j++
      }
      if (j >= s.length) return 0
      const body = s.slice(i + 2, j)
      if (n === "]") {
        const m = /^[02];(.*)$/s.exec(body)
        if (m) this.title = m[1] as string
      }
      return j - i + (s[j] === "\x07" ? 1 : 2)
    }
    if (n === "(" || n === ")" || n === "*" || n === "+" || n === "#" || n === "%") return s[i + 2] === undefined ? 0 : 3
    switch (n) {
      case "7":
        this.saved = { x: this.x, y: this.y, attrs: { ...this.attrs } }
        break
      case "8":
        this.x = this.saved.x
        this.y = this.saved.y
        this.attrs = { ...this.saved.attrs }
        break
      case "D":
        this.lineFeed()
        break
      case "E":
        this.x = 0
        this.lineFeed()
        break
      case "M":
        if (this.y === this.top) this.scrollDown(1)
        else if (this.y > 0) this.y--
        break
      case "c":
        this.reset()
        break
    }
    return 2
  }

  private reset() {
    this.main = this.grid()
    this.alt = this.grid()
    this.onAlt = false
    this.x = 0
    this.y = 0
    this.attrs = {}
    this.top = 0
    this.bottom = this.rows - 1
    this.cursorVisible = true
  }

  private csi(paramStr: string, final: string) {
    const priv = /^[?>=<]/.test(paramStr) ? (paramStr[0] as string) : ""
    const ps = (priv ? paramStr.slice(1) : paramStr).replace(/[ !"'$]+$/, "")
    const params = ps.length ? ps.split(";").map((p) => (p === "" ? Number.NaN : Number.parseInt(p.split(":")[0] as string, 10))) : []
    const p = (k: number, d = 1) => {
      const v = params[k]
      return v === undefined || Number.isNaN(v) || v === 0 ? d : v
    }
    const clampX = (v: number) => Math.max(0, Math.min(this.cols - 1, v))
    const clampY = (v: number) => Math.max(0, Math.min(this.rows - 1, v))
    if (final !== "m") this.wrapPending = false
    switch (final) {
      case "A":
        this.y = Math.max(this.y >= this.top ? this.top : 0, this.y - p(0))
        break
      case "B":
      case "e":
        this.y = Math.min(this.y <= this.bottom ? this.bottom : this.rows - 1, this.y + p(0))
        break
      case "C":
      case "a":
        this.x = clampX(this.x + p(0))
        break
      case "D":
        this.x = clampX(this.x - p(0))
        break
      case "E":
        this.y = clampY(this.y + p(0))
        this.x = 0
        break
      case "F":
        this.y = clampY(this.y - p(0))
        this.x = 0
        break
      case "G":
      case "`":
        this.x = clampX(p(0) - 1)
        break
      case "d":
        this.y = clampY(p(0) - 1)
        break
      case "H":
      case "f":
        this.y = clampY(p(0) - 1)
        this.x = clampX(p(1) - 1)
        break
      case "J":
        this.eraseDisplay(params[0] || 0)
        break
      case "K":
        this.eraseLine(params[0] || 0)
        break
      case "X": {
        const row = this.buf[this.y] as Cell[]
        for (let c = this.x; c < Math.min(this.cols, this.x + p(0)); c++) row[c] = blank(this.attrs)
        break
      }
      case "@": {
        const row = this.buf[this.y] as Cell[]
        for (let k = 0; k < p(0); k++) {
          row.splice(this.x, 0, blank(this.attrs))
          row.pop()
        }
        break
      }
      case "P": {
        const row = this.buf[this.y] as Cell[]
        for (let k = 0; k < p(0); k++) {
          row.splice(this.x, 1)
          row.push(blank(this.attrs))
        }
        break
      }
      case "L":
        if (this.y >= this.top && this.y <= this.bottom) {
          const t = this.top
          this.top = this.y
          this.scrollDown(p(0))
          this.top = t
        }
        break
      case "M":
        if (this.y >= this.top && this.y <= this.bottom) {
          const t = this.top
          this.top = this.y
          this.scrollUp(p(0))
          this.top = t
        }
        break
      case "S":
        this.scrollUp(p(0))
        break
      case "T":
        if (!priv) this.scrollDown(p(0))
        break
      case "r":
        if (!priv) {
          this.top = clampY(p(0) - 1)
          this.bottom = clampY(p(1, this.rows) - 1)
          if (this.top >= this.bottom) {
            this.top = 0
            this.bottom = this.rows - 1
          }
          this.x = 0
          this.y = 0
        }
        break
      case "s":
        if (!priv) this.saved = { x: this.x, y: this.y, attrs: { ...this.attrs } }
        break
      case "u":
        if (!priv) {
          this.x = this.saved.x
          this.y = this.saved.y
        }
        break
      case "h":
      case "l":
        if (priv === "?") for (const m of params) this.mode(m, final === "h")
        break
      case "m":
        if (!priv) this.sgr(params)
        break
      case "n":
        if (!priv && params[0] === 6) this.reply?.(`\x1b[${this.y + 1};${this.x + 1}R`)
        else if (!priv && params[0] === 5) this.reply?.("\x1b[0n")
        break
      case "c":
        if (!priv || priv === "?") this.reply?.("\x1b[?1;2c")
        else if (priv === ">") this.reply?.("\x1b[>0;0;0c")
        break
    }
  }

  private mode(m: number, on: boolean) {
    if (m === 25) this.cursorVisible = on
    else if (m === 1049 || m === 1047 || m === 47) {
      if (on === this.onAlt) return
      if (on) {
        if (m === 1049) this.saved = { x: this.x, y: this.y, attrs: { ...this.attrs } }
        this.alt = this.grid()
        this.onAlt = true
      } else {
        this.onAlt = false
        if (m === 1049) {
          this.x = this.saved.x
          this.y = this.saved.y
        }
      }
    }
  }

  private eraseDisplay(mode: number) {
    const b = this.buf
    if (mode === 2 || mode === 3) {
      for (let r = 0; r < this.rows; r++) b[r] = Array.from({ length: this.cols }, () => blank(this.attrs))
      return
    }
    if (mode === 0) {
      this.eraseLine(0)
      for (let r = this.y + 1; r < this.rows; r++) b[r] = Array.from({ length: this.cols }, () => blank(this.attrs))
    } else if (mode === 1) {
      this.eraseLine(1)
      for (let r = 0; r < this.y; r++) b[r] = Array.from({ length: this.cols }, () => blank(this.attrs))
    }
  }

  private eraseLine(mode: number) {
    const row = this.buf[this.y] as Cell[]
    const [from, to] = mode === 0 ? [this.x, this.cols] : mode === 1 ? [0, this.x + 1] : [0, this.cols]
    for (let c = from; c < to; c++) row[c] = blank(this.attrs)
  }

  private sgr(params: number[]) {
    if (!params.length) params = [0]
    for (let k = 0; k < params.length; k++) {
      const v = Number.isNaN(params[k] as number) ? 0 : (params[k] as number)
      if (v === 0) this.attrs = {}
      else if (v === 1) this.attrs.bold = true
      else if (v === 2) this.attrs.dim = true
      else if (v === 3) this.attrs.italic = true
      else if (v === 4) this.attrs.underline = true
      else if (v === 7) this.attrs.inverse = true
      else if (v === 22) {
        delete this.attrs.bold
        delete this.attrs.dim
      } else if (v === 23) delete this.attrs.italic
      else if (v === 24) delete this.attrs.underline
      else if (v === 27) delete this.attrs.inverse
      else if (v >= 30 && v <= 37) this.attrs.fg = v - 30
      else if (v === 39) delete this.attrs.fg
      else if (v >= 40 && v <= 47) this.attrs.bg = v - 40
      else if (v === 49) delete this.attrs.bg
      else if (v >= 90 && v <= 97) this.attrs.fg = v - 90 + 8
      else if (v >= 100 && v <= 107) this.attrs.bg = v - 100 + 8
      else if (v === 38 || v === 48) {
        const key = v === 38 ? "fg" : "bg"
        if (params[k + 1] === 5) {
          this.attrs[key] = (params[k + 2] ?? 0) & 255
          k += 2
        } else if (params[k + 1] === 2) {
          const [r, g, b] = [params[k + 2] ?? 0, params[k + 3] ?? 0, params[k + 4] ?? 0]
          this.attrs[key] = `#${[r, g, b].map((x) => (x & 255).toString(16).padStart(2, "0")).join("")}`
          k += 4
        }
      }
    }
  }
}

/** Keys by name for term_send: "{Enter}", "{Ctrl+C}", "{Up}", … (the rest is sent as typed). */
const KEYS: Record<string, string> = {
  enter: "\r",
  return: "\r",
  tab: "\t",
  "shift+tab": "\x1b[Z",
  esc: "\x1b",
  escape: "\x1b",
  backspace: "\x7f",
  delete: "\x1b[3~",
  space: " ",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  pageup: "\x1b[5~",
  pagedown: "\x1b[6~",
  insert: "\x1b[2~",
  f1: "\x1bOP",
  f2: "\x1bOQ",
  f3: "\x1bOR",
  f4: "\x1bOS",
  f5: "\x1b[15~",
  f6: "\x1b[17~",
  f7: "\x1b[18~",
  f8: "\x1b[19~",
  f9: "\x1b[20~",
  f10: "\x1b[21~",
  f11: "\x1b[23~",
  f12: "\x1b[24~",
  "{": "{",
  "}": "}",
}

/** Turn "hello{Enter}{Ctrl+C}" into the bytes a terminal would send. `{{` / `{}}` are literal braces. */
export function encodeKeys(keys: string): string {
  return keys.replace(/\{([^{}]+|\{|\})\}/g, (whole, name: string) => {
    const k = name.trim().toLowerCase().replace(/\s+/g, "")
    if (k in KEYS) return KEYS[k] as string
    const ctrl = /^(?:ctrl|control|c)[+-](.)$/.exec(k)
    if (ctrl) {
      const ch = (ctrl[1] as string).toUpperCase().charCodeAt(0)
      if (ch >= 64 && ch <= 95) return String.fromCharCode(ch - 64)
      if (ctrl[1] === "?") return "\x7f"
    }
    const alt = /^(?:alt|meta|m)[+-](.+)$/.exec(k)
    if (alt) return `\x1b${encodeKeys(alt[1]?.length === 1 ? (alt[1] as string) : `{${alt[1]}}`)}`
    return whole
  })
}
