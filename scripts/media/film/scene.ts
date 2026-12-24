/**
 * The launch film. `seek(t)` draws second t from nothing but t.
 *
 * The agents' own logos, a few panes of dark glass over a blurred picture, and the real app. Logos and panes
 * are flat and always face you: they grow, glide and make room for each other, and never turn, flip or burst.
 * Nothing is put behind a logo, and the frame itself never shakes. Units are pixels of 1920 × 1080.
 */
import { b, LINES, RECORDING } from "./timing.ts"

const W = 1920
const H = 1080
const WHITE = "#f7f7f5"
const MUTED = "#c3c4c8"
const GREEN = "#7ee2a0"
const DARK = "#0b0d10"
const TAU = Math.PI * 2

const clamp = (x: number) => Math.min(1, Math.max(0, x))
const mix = (a: number, z: number, x: number) => a + (z - a) * x
/** 0 → 1 from beat `at`, over `len` beats. */
const lin = (t: number, at: number, len: number) => clamp((t - b(at)) / b(len))
const io = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2)

type G = CanvasRenderingContext2D
type Pic = HTMLImageElement | HTMLCanvasElement
const image = (src: string) =>
  new Promise<HTMLImageElement>((ok, no) => {
    const i = new Image()
    i.onload = () => ok(i)
    i.onerror = () => no(new Error(`could not load ${src}`))
    i.src = src
  })
const canvas = (w: number, h: number, draw: (g: G) => void, scale = 1) => {
  const c = document.createElement("canvas")
  c.width = Math.ceil(w * scale)
  c.height = Math.ceil(h * scale)
  const g = c.getContext("2d") as G
  g.imageSmoothingQuality = "high"
  g.scale(scale, scale)
  draw(g)
  return c
}

// ── one exposure is drawn here, then added to the film's frame ──
const sheet = canvas(W, H, () => {})
const g = sheet.getContext("2d") as G
/** How visible what is drawn now is; scenes and their parts multiply it. */
let shown = 1
function part(alpha: number, draw: () => void, x = 0, y = 0, scale = 1, cx = W / 2, cy = H / 2, turn = 0) {
  if (alpha <= 0.002 || scale <= 0.001) return
  const before = shown
  shown *= Math.min(1, alpha)
  g.save()
  g.globalAlpha = shown
  g.translate(cx + x, cy + y)
  if (turn) g.rotate(turn)
  g.scale(scale, scale)
  g.translate(-cx, -cy)
  draw()
  g.restore()
  shown = before
}

// ── the picture behind ──
let sharp: Pic
let soft: Pic
let veil: Pic
let now = 0
function behind(picture: Pic) {
  const z = 1.05 + now * 0.003
  g.drawImage(picture, W / 2 - (W * z) / 2 - now * 1.6, H / 2 - (H * z) / 2, W * z, H * z)
}
const box = (x: number, y: number, w: number, h: number, r: number) => {
  g.beginPath()
  g.roundRect(x, y, w, h, r)
}
/** A pane of dark glass: the picture behind, blurred and darkened. */
function glass(x: number, y: number, w: number, h: number, r: number, dark = 0.72, rim = "rgba(255,255,255,.17)", rimWidth = 2) {
  g.save()
  g.shadowColor = "rgba(0,0,0,.45)"
  g.shadowBlur = 60
  g.shadowOffsetY = 24
  g.fillStyle = "#07090d"
  box(x, y, w, h, r)
  g.fill()
  g.restore()
  g.save()
  box(x, y, w, h, r)
  g.clip()
  const m = g.getTransform()
  g.setTransform(1, 0, 0, 1, 0, 0)
  behind(soft)
  g.setTransform(m)
  g.fillStyle = `rgba(6,7,10,${dark})`
  g.fillRect(x, y, w, h)
  g.restore()
  g.strokeStyle = rim
  g.lineWidth = rimWidth
  box(x + 1, y + 1, w - 2, h - 2, r - 1)
  g.stroke()
}

// ── words ──
type Word = { c: HTMLCanvasElement; w: number; pad: number; up: number }
const written = new Map<string, Word>()
/** Written once and moved as a picture, so letters glide instead of snapping to pixels. */
function word(s: string, font: string, color: string): Word {
  const key = `${font}|${color}|${s}`
  let o = written.get(key)
  if (!o) {
    g.save()
    g.font = font
    const w = g.measureText(s).width
    g.restore()
    const px = Number(/(\d+)px/.exec(font)?.[1])
    const pad = px * 0.6
    const c = canvas(
      w + pad * 2,
      px * 2.4,
      (k) => {
        k.font = font
        k.fillStyle = color
        k.shadowColor = "rgba(2,5,10,.6)"
        k.shadowBlur = px * 0.7
        k.fillText(s, pad, px * 1.5)
      },
      2,
    )
    o = { c, w, pad, up: px * 1.5 }
    written.set(key, o)
  }
  return o
}
/** `y` is the baseline. */
function say(s: string, font: string, color: string, x: number, y: number, align: "left" | "center" | "right" = "center") {
  const o = word(s, font, color)
  const left = align === "left" ? x : align === "center" ? x - o.w / 2 : x - o.w
  g.drawImage(o.c, left - o.pad, y - o.up, o.c.width / 2, o.c.height / 2)
  return o.w
}

// ── logos, as their makers drew them ──
const AGENTS = {
  claude: ["claude-color", "Claude Code"],
  codex: ["openai", "Codex"],
  gemini: ["gemini-color", "Gemini"],
  opencode: ["opencode", "OpenCode"],
  cursor: ["cursor", "Cursor"],
  copilot: ["githubcopilot", "Copilot"],
  mistral: ["mistral-color", "Mistral"],
  amp: ["amp", "Amp"],
  goose: ["goose", "Goose"],
  kiro: ["kiro", "Kiro"],
  cline: ["cline", "Cline"],
  junie: ["junie-color", "Junie"],
  kimi: ["kimi-color", "Kimi"],
} as const
type Agent = keyof typeof AGENTS
const logos = {} as Record<Agent | "baton", HTMLCanvasElement>
const EDGE = 0.2
/** Room round each logo for its soft shadow. */
async function loadLogos() {
  const prepare = (i: HTMLImageElement) =>
    canvas(512 * (1 + EDGE * 2), 512 * (1 + EDGE * 2), (k) => {
      k.shadowColor = "rgba(2,5,10,.5)"
      k.shadowBlur = 60
      k.shadowOffsetY = 12
      k.drawImage(i, 512 * EDGE, 512 * EDGE, 512, 512)
    })
  const svg = async (path: string, size: string) => {
    const s = (await (await fetch(path)).text()).replaceAll(size, '"512"').replaceAll("currentColor", WHITE)
    return prepare(await image(`data:image/svg+xml,${encodeURIComponent(s)}`))
  }
  await Promise.all((Object.keys(AGENTS) as Agent[]).map(async (n) => (logos[n] = await svg(`/assets/agents/${AGENTS[n][0]}.svg`, '"1em"'))))
  logos.baton = await svg("/assets/logo.svg", '"96"')
}
function check(x: number, y: number, r: number, color = GREEN) {
  g.fillStyle = color
  g.beginPath()
  g.arc(x, y, r, 0, TAU)
  g.fill()
  g.strokeStyle = DARK
  g.lineWidth = r * 0.24
  g.lineCap = g.lineJoin = "round"
  g.beginPath()
  g.moveTo(x - r * 0.42, y + r * 0.04)
  g.lineTo(x - r * 0.1, y + r * 0.36)
  g.lineTo(x + r * 0.44, y - r * 0.3)
  g.stroke()
}

// ── motion ──
/** A spring that never swings past: off at once, soft to the end. Everything that arrives moves like this. */
const glide = (t: number, at: number, len: number) => {
  const x = lin(t, at, len) * 10
  return x >= 10 ? 1 : (1 - (1 + x) * Math.exp(-x)) / 0.9995
}
const logo = (who: Agent | "baton", x: number, y: number, size: number) => {
  if (size < 0.5) return
  const s = size * (1 + EDGE * 2)
  g.drawImage(logos[who], x - s / 2, y - s / 2, s, s)
}
/** Places in a centred row, where each one takes only as much room as it has grown to (0 → 1). */
function seats(room: number[], gap: number) {
  let at = -room.reduce((v, w) => v + w, 0) / 2
  return room.map((w) => {
    at += w
    return (at - w / 2) * gap
  })
}
type Rect = [x: number, y: number, w: number, h: number, r: number]
const between = (a: Rect, z: Rect, k: number) => a.map((v, i) => mix(v, z[i]!, k)) as Rect

// ── lines that draw themselves ──
class Track {
  private el = document.createElementNS("http://www.w3.org/2000/svg", "path")
  private path: Path2D
  readonly length: number
  constructor(d: string) {
    this.el.setAttribute("d", d)
    this.path = new Path2D(d)
    this.length = this.el.getTotalLength()
  }
  draw(k: number, color: string, width: number) {
    if (k <= 0) return
    g.save()
    g.strokeStyle = color
    g.lineWidth = width
    g.lineCap = "round"
    if (k < 1) g.setLineDash([this.length * k, this.length * 2])
    g.stroke(this.path)
    g.restore()
  }
  at(k: number) {
    return this.el.getPointAtLength(this.length * k)
  }
}

// ── the scenes; whatever stays from one to the next is handed over where it is ──
const TINT: Partial<Record<Agent, string>> = { claude: "#e08a6a", gemini: "#6ea8ff", mistral: "#ffb52e", junie: "#48e054", kimi: "#4aa3ff" }
let recorded: Pic[] = []

// 1. the agents you have, then two rows of them running past each other, and all of it streams into Baton
const MID: [number, number] = [960, 575]
const GAP = 400
const DROP = 3
const PULL = 6.35
const LEFT: Agent[] = ["claude", "codex", "gemini", "opencode", "cursor", "mistral", "copilot", "junie"]
const RIGHT: Agent[] = ["kimi", "junie", "cline", "kiro", "amp", "goose", "claude", "codex"]
const FOUR = [-0.5, 1.15, 1.95, 0.4]
/** How far the rows have run: off slowly, then at full speed. */
const ran = (t: number) => {
  const u = Math.max(0, t / b(1) - DROP)
  return 520 * (u < 1 ? u * u * 0.5 : u - 0.5)
}
function agents(t: number) {
  const up = glide(t, DROP - 0.1, 1.4)
  const four = seats(
    FOUR.map((at) => glide(t, at, 1.3)),
    GAP,
  )
  let size = 190 * glide(t, 5.2, 1.2)
  const one = (who: Agent, x0: number, dir: number, y: number, e: number) => {
    const x = x0 + dir * ran(t)
    const then = x0 + dir * ran(b(PULL))
    const far = Math.abs(then - MID[0])
    // those out of sight when Baton starts pulling stay there
    if (far > 1090 && t > b(PULL)) return
    const at = PULL + (far / 1090) * 0.7
    const go = lin(t, at, 1) ** 2 * (3 - 2 * lin(t, at, 1))
    if (far <= 1090) size += 24 * glide(t, at + 0.6, 0.8)
    if (x < -160 || x > W + 160 || go >= 1) return
    // the row carries it on while Baton draws it in: a curve, not a corner
    part(clamp(e * 3), () => logo(who, mix(x, MID[0], go), mix(y, MID[1], go ** 1.35), 190 * e * mix(1, 0.35, go)))
    part(clamp((e - 0.6) * 2.5) * (1 - lin(t, 5, 0.6)), () => say(AGENTS[who][1], "500 40px Plex", WHITE, x, y + 158))
  }
  const y1 = mix(560, 385, up)
  LEFT.forEach((who, j) => {
    const x = MID[0] + (j < 4 ? four[j]! : (j - 1.5) * GAP)
    one(who, x, -1, y1, j < 4 ? glide(t, FOUR[j]!, 1.3) : glide(t, DROP - 0.1, 1.2))
  })
  RIGHT.forEach((who, j) => {
    const x = MID[0] + (2 - j) * GAP
    one(who, x, 1, 765, glide(t, DROP - 0.1 + Math.abs(x - MID[0]) / 5200, 1.2))
  })
  logo("baton", MID[0], MID[1], Math.min(size, 420))
}

// 2. one task; the moment it is sent, the box itself becomes four
const TASK = "Fix the login redirect and test it".split(" ")
const PARTS: [Agent, string, string, number][] = [
  ["claude", "Fix the redirect", "redirect.ts", 12],
  ["codex", "Write the test", "login.test.ts", 38],
  ["gemini", "Check every caller", "callers.ts", 7],
  ["opencode", "Update the docs", "login.md", 9],
]
const BOX: Rect = [180, 465, 1560, 190, 95]
const OPENS = 8.45
const SENT = 11
function compose(t: number) {
  const open = glide(t, OPENS, 1.3)
  const [x, y, w, h, r] = between([865, 465, 190, 190, 95], BOX, open)
  const press = Math.sin(lin(t, 10.6, 0.5) * Math.PI)
  part(clamp(lin(t, OPENS, 0.4) * 1.5), () => glass(x, y, w, h, r))
  logo("baton", x + 98, mix(MID[1], 560, open), mix(420, 124, open))
  let at = 372
  TASK.forEach((s, i) => {
    const e = glide(t, 8.95 + i * 0.1, 0.8)
    part(e, () => say(s, "500 68px Plex", WHITE, at, 583 + (1 - e) * 24, "left"))
    at += word(s, "500 68px Plex", WHITE).w + 19
  })
  const e = glide(t, 9.5, 0.9)
  part(
    e,
    () => {
      g.fillStyle = WHITE
      g.beginPath()
      g.arc(1640, 560, 58, 0, TAU)
      g.fill()
      g.strokeStyle = DARK
      g.lineWidth = 9
      g.lineCap = g.lineJoin = "round"
      g.stroke(new Path2D("M1640 586V536M1617 558L1640 535L1663 558"))
    },
    0,
    0,
    mix(0.3, 1, e) - press * 0.14,
    1640,
    560,
  )
}
const CARD = { w: 390, gap: 24, y: 272, h: 640 }
const cardAt = (i: number): Rect => [960 + (i - 2) * (CARD.w + CARD.gap) + CARD.gap / 2, CARD.y, CARD.w, CARD.h, 36]
/** The four parts of the box, each now an agent's own card; `into` takes them on to the app's window. */
function cards(t: number, into = 0) {
  const s = glide(t, SENT - 0.05, 0.9)
  PARTS.forEach(([who, title, file, lines], i) => {
    const from: Rect = [BOX[0] + (BOX[2] / 4) * i, BOX[1], BOX[2] / 4, BOX[3], 60]
    const [x, y, w, h, r] = between(between(from, cardAt(i), s), paneAt(i), into)
    part(1 - clamp((into - 0.55) / 0.4), () => glass(x, y, w, h, r, 0.8))
    const cx = x + w / 2
    part(clamp(s * 1.6) * (1 - clamp(into * 2.6)), () => {
      const e = glide(t, SENT, 0.9)
      logo(who, cx, y + 160, 170 * e)
      const f = glide(t, SENT + 0.1, 0.9)
      part(
        f,
        () => {
          say(AGENTS[who][1], "600 46px Plex", WHITE, cx, y + 328)
          say(title, "400 36px Plex", MUTED, cx, y + 384)
        },
        0,
        (1 - f) * 18,
      )
      // the work, as it happens
      const k = io(lin(t, 11.4, 2.3 - (i % 3) * 0.25))
      part(glide(t, 11.25, 0.8), () => {
        g.fillStyle = "rgba(255,255,255,.12)"
        g.fillRect(x + 36, y + 446, w - 72, 2)
        say(file, "400 28px Mono", MUTED, x + 36, y + 512, "left")
        g.font = "500 30px Mono"
        g.textAlign = "right"
        g.fillStyle = GREEN
        g.fillText(`+${Math.round(lines * k)}`, x + w - 36, y + 512)
        g.textAlign = "left"
        g.fillStyle = "rgba(255,255,255,.18)"
        box(x + 36, y + 560, w - 72, 10, 5)
        g.fill()
        g.fillStyle = k >= 1 ? GREEN : WHITE
        box(x + 36, y + 560, Math.max(10, (w - 72) * k), 10, 5)
        g.fill()
      })
    })
  })
}

// 3. the app itself, straight on; the pane being watched comes forward
const WIN = { x: 398, y: 296, w: 1124, h: 739 }
const PANES: [Agent, number, number, number][] = [
  ["claude", 0.006, 0.318, 0.327],
  ["codex", 0.334, 0.318, 0.327],
  ["gemini", 0.662, 0.318, 0.332],
  ["opencode", 0.006, 0.632, 0.499],
]
const paneAt = (i: number): Rect => {
  const [, px, py, pw] = PANES[i]!
  return [WIN.x + px * WIN.w, WIN.y + py * WIN.h, pw * WIN.w, 0.305 * WIN.h, 9]
}
const FOCUS = [14.92, 15.92, 16.92, 17.92]
const TAB = { y: 232, size: 60, gap: 86 }
const tabWide = (i: number) => word(AGENTS[PANES[i]![0]][1], "600 42px Plex", WHITE).w + 80
/** The middle of an agent's logo in the row of names. */
const tabAt = (i: number) => {
  const all = PANES.map((_, j) => tabWide(j))
  const total = all.reduce((v, w) => v + w, 0) + TAB.gap * 3
  return 960 - total / 2 + all.slice(0, i).reduce((v, w) => v + w + TAB.gap, 0) + 30
}
const APP = 13.93
const OVER = 18.88
function app(t: number) {
  const come = glide(t, APP, 1)
  const leave = io(lin(t, OVER - 0.05, 0.5))
  const hops = FOCUS.map((at) => glide(t, at, 1))
  let k = 0
  while (k + 1 < RECORDING.length && b(RECORDING[k + 1]![0]) <= t + 1e-6) k++
  const shot = recorded[k]!
  const step = hops[1]! + hops[2]! + hops[3]!
  const n = Math.min(2, Math.floor(step))
  part(
    1 - leave,
    () => {
      part(clamp(come * 1.6), () => {
        glass(WIN.x, WIN.y, WIN.w, WIN.h, 20, 0.84)
        g.save()
        box(WIN.x, WIN.y, WIN.w, WIN.h, 20)
        g.clip()
        g.drawImage(shot, WIN.x, WIN.y, WIN.w, WIN.h)
        g.fillStyle = `rgba(4,5,8,${0.62 * hops[0]!})`
        g.fillRect(WIN.x, WIN.y, WIN.w, WIN.h)
        g.restore()
      })
      // the first comes out of its place; then the panel slides from one agent to the next
      const open = hops[0]!
      if (open > 0.002) {
        const size = PANES.map((_, i) => {
          const [, , w, h] = paneAt(i)
          const tall = Math.min(570, (1180 * h) / w)
          return [(tall * w) / h, tall] as const
        })
        const [w, h] = [0, 1].map((j) => mix(size[n]![j]!, size[n + 1]![j]!, step - n)) as [number, number]
        const [x, y, pw, ph, r] = between(paneAt(0), [960 - w / 2, 676 - h / 2, w, h, 24], open)
        part(clamp(open * 5), () => {
          glass(x, y, pw, ph, r, 0.94, "rgba(255,255,255,.3)")
          g.save()
          box(x, y, pw, ph, r)
          g.clip()
          PANES.forEach((_, i) => {
            const off = i - step
            if (Math.abs(off) >= 1) return
            const home = paneAt(i)
            const z = ph / home[3]
            const cx = x + pw / 2 + off * (pw + 60) - (home[2] * z) / 2
            g.save()
            g.beginPath()
            g.rect(cx, y, home[2] * z, ph)
            g.clip()
            part(1 - Math.abs(off) * 0.6, () => g.drawImage(shot, cx - (home[0] - WIN.x) * z, y - (home[1] - WIN.y) * z, WIN.w * z, WIN.h * z))
            g.restore()
          })
          g.restore()
        })
      }
    },
    0,
    leave * 40,
    1 - leave * 0.04,
  )
  if (t < b(APP + 1)) cards(t, glide(t, APP, 1))
  // who is on: the light moves along the names
  const on = hops[0]!
  PANES.forEach(([who], i) => {
    const e = glide(t, APP + 0.1 + i * 0.06, 0.9)
    const lit = clamp(hops[i]! - (hops[i + 1] ?? 0))
    const mine = who === "claude" && t >= b(OVER) ? 0 : 1
    part(e * (1 - leave) * mix(1 - 0.5 * on, 1, lit), () => {
      if (mine) logo(who, tabAt(i), TAB.y, TAB.size * e)
      say(AGENTS[who][1], "600 42px Plex", WHITE, tabAt(i) + 50, TAB.y + 15, "left")
    })
  })
  const [lx, lw] = [mix(tabAt(n) - 30, tabAt(n + 1) - 30, step - n), mix(tabWide(n), tabWide(n + 1), step - n)]
  part(on * (1 - leave), () => {
    g.fillStyle = WHITE
    box(lx, TAB.y + 42, lw, 5, 2.5)
    g.fill()
  })
}

// 4. a question, and one tap: the answer you pick takes the whole row, and closes into a tick
const ASKS: [number, number, number] = [960, 330, 176]
const TAP = 20.95
const SHUT = 21.9
const PICK: [number, number, number, number] = [380, 640, 1160, 158]
const DONE: Rect = [885, 644, 150, 150, 75]
function ask(t: number) {
  const here = glide(t, OVER, 1.2)
  const [cx, cy, size] = ASKS
  const swell = 1 + 0.08 * Math.sin(lin(t, SHUT, 0.9) * Math.PI)
  if (t < b(READS)) logo("claude", mix(tabAt(0), cx, here), mix(TAB.y, cy, here), mix(TAB.size, size, here) * swell)
  const q = glide(t, OVER + 0.2, 1)
  const shut = glide(t, SHUT, 1)
  part(clamp(q * 1.4) * (1 - clamp(shut * 2)), () => say("CSS variables or a tokens file?", "600 78px Plex", WHITE, cx, 550 + (1 - q) * 50))
  const [px, py, pw, ph] = PICK
  const took = glide(t, TAP + 0.12, 1)
  const press = Math.sin(lin(t, TAP - 0.2, 0.55) * Math.PI) * 0.04
  const gap = 24 * (1 - took)
  const half = (pw - 24) / 2
  const mine = mix(half, pw, took)
  const come = [glide(t, OVER + 0.35, 1), glide(t, OVER + 0.5, 1)] as const
  // the other one gives way
  const rest = pw - mine - gap
  part(
    clamp(come[1] * 1.5) * (1 - clamp(took * 1.6)),
    () => {
      glass(px + mine + gap, py, Math.max(60, rest), ph, 44, 0.8)
      g.save()
      box(px + mine + gap, py, Math.max(60, rest), ph, 44)
      g.clip()
      say("Tokens file", "500 58px Plex", WHITE, px + mine + gap + half / 2, py + 99)
      g.restore()
    },
    0,
    (1 - come[1]) * 70,
  )
  const [x, y, w, h, r] = between([px, py, mine, ph, 44], DONE, shut)
  part(
    clamp(come[0] * 1.5),
    () => {
      const on = clamp(lin(t, TAP, 0.3))
      glass(x, y, w, h, r, 0.8)
      part(on, () => {
        g.fillStyle = shut > 0 ? GREEN : "#f4f4f2"
        box(x, y, w, h, r)
        g.fill()
      })
      part(1 - clamp(shut * 2.4), () => {
        part(1 - on, () => say("CSS variables", "500 58px Plex", WHITE, x + w / 2, py + 99))
        g.save()
        g.globalAlpha *= on
        g.font = "600 58px Plex"
        g.textAlign = "center"
        g.fillStyle = DARK
        g.fillText("CSS variables", x + w / 2, py + 99)
        g.restore()
      })
      part(clamp(shut * 2 - 0.6), () => tick(x + w / 2, y + h / 2, 66))
    },
    0,
    (1 - come[0]) * 70,
    1 - press,
    x + w / 2,
    y + h / 2,
  )
}
function tick(x: number, y: number, r: number, k = 1) {
  g.save()
  g.strokeStyle = DARK
  g.lineWidth = r * 0.24
  g.lineCap = g.lineJoin = "round"
  g.setLineDash([r * 1.6 * k, r * 4])
  g.translate(x, y)
  g.scale(r / 50, r / 50)
  g.lineWidth = 12
  g.stroke(new Path2D("M-21 2L-5 18L22 -15"))
  g.restore()
}

// 5. another vendor's eyes: Codex goes down the code and lights it up; the page folds into its verdict
const CODE = ["export function afterLogin(req) {", "  const next = req.query.next", "  if (!isLocal(next)) return home()", "  return redirect(next)", "}"]
const READS = 22.9
const YES = 25.95
const PAGE: Rect = [300, 262, 1320, 660, 40]
const VERDICT: Rect = [590, 490, 740, 200, 100]
const LINE = 100
const HEAD: [number, number, number] = [PAGE[0] + 130, PAGE[1] + 76, 64]
function review(t: number) {
  const open = glide(t, READS - 0.05, 1.1)
  const fold = glide(t, YES - 0.05, 1)
  const off = glide(t, MERGES, 0.8)
  const [x, y, w, h, r] = between(between(DONE, PAGE, open), VERDICT, fold)
  const read = io(lin(t, READS + 0.7, 2.25)) * (CODE.length + 0.3) - 0.15
  const at = (i: number) => PAGE[1] + 134 + i * LINE
  part(
    1 - clamp(off * 1.8),
    () => {
      glass(x, y, w, h, r, 0.84)
      part(Math.max(1 - clamp(open * 2.2), clamp(fold * 1.8)), () => {
        g.fillStyle = GREEN
        box(x, y, w, h, r)
        g.fill()
      })
      g.save()
      box(x, y, w, h, r)
      g.clip()
      part(clamp(open * 2 - 1) * (1 - clamp(fold * 3)), () => {
        say("Claude Code wrote this", "500 42px Plex", MUTED, HEAD[0] + 56, HEAD[1] + 15, "left")
        // the light Codex reads by
        const ly = at(read)
        const l = g.createLinearGradient(0, ly - 130, 0, ly + 60)
        l.addColorStop(0, "rgba(126,226,160,0)")
        l.addColorStop(0.68, "rgba(126,226,160,.2)")
        l.addColorStop(0.69, "rgba(255,255,255,0)")
        g.fillStyle = l
        g.fillRect(x, ly - 130, w, 190)
        g.fillStyle = GREEN
        g.fillRect(x, ly, w, 3)
        CODE.forEach((line, i) => {
          const seen = clamp((read - i) * 1.6)
          part(mix(0.3, 1, seen), () => say(line, "500 50px Mono", WHITE, PAGE[0] + 130, at(i) + 66, "left"))
          part(seen, () => check(PAGE[0] + PAGE[2] - 74, at(i) + 48, 24 * seen))
        })
      })
      // "Approved", on the page that has become a button
      part(clamp(fold * 2 - 0.7), () => {
        g.font = "700 96px Plex"
        g.textAlign = "left"
        g.fillStyle = DARK
        g.fillText("Approved", VERDICT[0] + 226, VERDICT[1] + 134)
      })
      g.restore()
    },
    0,
    0,
    1 - off * 0.25,
    960,
    590,
  )
  if (t >= b(MERGES)) return
  const k = glide(t, READS - 0.05, 1.1)
  part(1 - clamp(fold * 3), () => logo("claude", mix(ASKS[0], HEAD[0], k), mix(ASKS[1], HEAD[1], k), mix(ASKS[2], HEAD[2], k)))
  // the reviewer, on the edge of the page
  const j = glide(t, READS + 0.35, 1)
  logo("codex", mix(PAGE[0], EYES[0], fold), mix(at(clamp(read / CODE.length) * CODE.length), EYES[1], fold), mix(150, EYES[2], fold) * j)
}
const EYES: [number, number, number] = [VERDICT[0] + 118, VERDICT[1] + 100, 128]

// 6. each agent carries its own part through the checks and into main
const MERGES = 26.93
const LANES = [325, 485, 645, 805]
const MAIN = 565
const GATE = 1010
const lanes = LANES.map((y) => new Track(`M215 ${y}H${GATE}C1200 ${y} 1210 ${MAIN} 1400 ${MAIN}H1690`))
function merge(t: number) {
  const grow = glide(t, MERGES, 1)
  const go = io(lin(t, 30.55, 0.4))
  const RIDE = 1.4
  // they land on the hits
  const starts = [29, 29.5, 30, 30.25].map((at) => at - RIDE)
  const home = starts.map((s) => glide(t, s + RIDE - 0.2, 0.5))
  const landed = starts.filter((s) => t >= b(s + RIDE)).length
  part(1 - go, () => {
    for (const l of lanes) l.draw(grow, "rgba(255,255,255,.22)", 6)
    part(grow, () => say("your checks", "400 34px Plex", MUTED, GATE, 248))
    LANES.forEach((y, i) => {
      const [who, title] = PARTS[i]!
      const s = starts[i]!
      const ride = io(lin(t, s, RIDE))
      const lane = lanes[i]!
      lane.draw(ride, TINT[who] ?? WHITE, 9)
      const p = lane.at(ride)
      const e = glide(t, MERGES + i * 0.05, 0.9)
      part(e * (1 - lin(t, s, 0.35)), () => say(title, "500 50px Plex", WHITE, 300, y - 22, "left"), (1 - e) * 40)
      part(grow, () => {
        g.fillStyle = "#1b2230"
        g.strokeStyle = "rgba(255,255,255,.6)"
        g.lineWidth = 5
        g.beginPath()
        g.arc(GATE, y, 30, 0, TAU)
        g.fill()
        g.stroke()
      })
      // Codex comes over from the review
      const k = glide(t, MERGES, 1)
      const from = i === 1 ? EYES : undefined
      const inside = clamp((ride - 0.86) / 0.14)
      const size = (from ? mix(from[2], 108, k) : 108 * e) * (1 - inside)
      logo(who, from ? mix(from[0], p.x, k) : p.x, from ? mix(from[1], p.y, k) : p.y, size)
      // the check closes behind it
      check(GATE, y, 34 * clamp(glide(t, s + RIDE * 0.56, 0.5)))
    })
    // main, as Git draws it: it swells with every branch that lands
    const swell = home.reduce((v, h, i) => v + 0.05 * h + 0.06 * Math.sin(lin(t, starts[i]! + RIDE - 0.2, 0.6) * Math.PI), 1)
    part(
      grow,
      () => {
        g.save()
        g.translate(1690 - 60, MAIN - 60)
        g.scale(5, 5)
        g.strokeStyle = WHITE
        g.lineWidth = 2
        g.lineCap = "round"
        g.stroke(new Path2D("M6 3v12M18 9a9 9 0 0 1-9 9"))
        g.beginPath()
        g.arc(18, 6, 3, 0, TAU)
        g.moveTo(9, 18)
        g.arc(6, 18, 3, 0, TAU)
        g.stroke()
        g.restore()
      },
      0,
      0,
      swell,
      1690,
      MAIN,
    )
    part(grow, () => {
      say("main", "600 64px Plex", WHITE, 1690, 750)
      say(`${landed} of 4 merged`, "500 42px Plex", landed === 4 ? GREEN : MUTED, 1690, 815)
    })
  })
}

// 7. every agent's name rolls by, and it stops on Baton
const NAME = "600 270px Plex"
const REEL: Agent[] = ["claude", "codex", "gemini", "opencode", "cursor", "copilot", "kimi", "goose", "mistral", "amp", "junie", "cline", "kiro"]
const LANDS = 35
const ROLLS = 30.8
function finale(t: number) {
  // one long pull: it picks up speed and eases onto the last name
  const x = lin(t, ROLLS, LANDS + 0.3 - ROLLS)
  const roll = (REEL.length + 0.9) * (x < 0.45 ? x ** 2 / 0.45 : 1 - (1 - x) ** 2 / 0.55) - 0.9
  const k = glide(t, LANDS - 0.55, 1.5)
  const step = 236
  const y0 = 600
  REEL.forEach((who, i) => {
    const y = y0 + (i - roll) * step
    const far = Math.abs(y - y0) / 400
    if (far >= 1) return
    const near = 1 - far
    const s = mix(0.72, 1, near)
    const font = "600 140px Plex"
    const wide = word(AGENTS[who][1], font, WHITE).w
    part(
      near ** 1.4 * (1 - clamp(k * 2)) * clamp(lin(t, ROLLS, 0.4)),
      () => {
        logo(who, 960 - (wide + 50) / 2, y, 160)
        say(AGENTS[who][1], font, WHITE, 960 - (wide + 210) / 2 + 210, y + 48, "left")
      },
      0,
      0,
      s,
      960,
      y,
    )
  })
  // Baton is the last on the reel, and grows into its place
  g.font = NAME
  const tall = g.measureText("B").actualBoundingBoxAscent
  const tile = tall * 1.42
  const gap = 58
  const wide = word("Baton", NAME, WHITE).w
  const left = 960 - (tile + gap + wide) / 2
  const base = 565
  const y = mix(y0 + (REEL.length - roll) * step, base - tall / 2, k)
  const near = clamp(1 - Math.abs(y - y0) / 400)
  part(
    Math.max(near ** 1.4, k),
    () => {
      logo("baton", left + tile / 2, y, tile)
      say("Baton", NAME, WHITE, left + tile + gap, y + tall / 2, "left")
    },
    0,
    0,
    mix(0.52, 1, k),
    960,
    y,
  )
  const l = glide(t, LANDS + 0.35, 1.1)
  part(l, () => say("Run your coding agents as one team", "500 72px Plex", WHITE, 960, 755 + (1 - l) * 40))
  const u = glide(t, LANDS + 0.6, 1.1)
  part(u, () => say("github.com/k6w/baton", "400 42px Mono", MUTED, 960, 845 + (1 - u) * 40))
}

/** [from, to, scene]: each brings its own things in and takes them out. */
const SCENES: [number, number, (t: number) => void][] = [
  [-9, OPENS, agents],
  [OPENS, SENT, compose],
  [SENT, APP, cards],
  [APP, 19.6, app],
  [OVER, READS, ask],
  [READS, 28, review],
  [MERGES, 31, merge],
  [ROLLS, 99, finale],
]

function render(t: number) {
  shown = 1
  g.globalAlpha = 1
  behind(sharp)
  g.drawImage(veil, 0, 0, W, H)
  for (const [from, to, draw] of SCENES) if (t >= b(from) && t < b(to)) draw(t)
  for (const [from, to, line, cues = {}] of LINES) {
    if (t < b(from) || t >= b(to)) continue
    // word by word, each rising into place
    const leave = io(lin(t, to - 0.25, 0.25))
    const all = line.split(" ").map((c) => ({ c, w: word(c, "600 100px Plex", WHITE).w }))
    let x = 960 - (all.reduce((v, o) => v + o.w, 0) + 27 * (all.length - 1)) / 2
    let at: number = from
    all.forEach(({ c, w }, i) => {
      at = cues[i] ?? (i ? at + 0.09 : at)
      const n = glide(t, at, 0.9)
      part(clamp(n * 1.4) * (1 - leave), () => say(c, "600 100px Plex", WHITE, x, 160 + (1 - n) * 44 - leave * 16, "left"))
      x += w + 27
    })
  }
}

const film = document.getElementById("film") as HTMLCanvasElement
// half floats: adding exposures up in 8 bits loses the light
const stage = film.getContext("2d", { alpha: false, colorType: "float16" } as CanvasRenderingContext2DSettings) as G
const SHOTS = 6
const SHUTTER = 0.5 / 60
function seek(t: number) {
  now = t
  // what the app shows changes on a frame, never inside one
  let end = t + SHUTTER
  for (const [c] of RECORDING) if (t < b(c) - 1e-6 && end >= b(c)) end = b(c) - 1e-4
  for (let i = 0; i < SHOTS; i++) {
    render(mix(t, end, i / SHOTS))
    stage.globalAlpha = 1 / (i + 1)
    stage.drawImage(sheet, 0, 0)
  }
}

async function main() {
  await Promise.all(["400 40px Plex", "500 72px Plex", "600 96px Plex", "700 72px Plex", "400 30px Mono", "500 42px Mono"].map((f) => document.fonts.load(f)))
  const bg = await image("/assets/media/backdrop.jpg")
  sharp = bg
  soft = canvas(960, 540, (k) => {
    k.filter = "blur(26px) saturate(1.4)"
    k.drawImage(bg, -60, -34, 1080, 608)
  })
  veil = canvas(W, H, (k) => {
    const l = k.createRadialGradient(W / 2, H / 2, 300, W / 2, H / 2, 1150)
    l.addColorStop(0, "rgba(6,8,14,.4)")
    l.addColorStop(1, "rgba(6,8,14,.72)")
    k.fillStyle = l
    k.fillRect(0, 0, W, H)
  })
  g.imageSmoothingQuality = "high"
  await loadLogos()
  recorded = await Promise.all((window as unknown as { RECORDED: string[] }).RECORDED.map((f) => image(`/video/${f}`)))
  Object.assign(window, { seek, ready: true })
}
main().catch((e) => Object.assign(window, { failed: String(e?.stack ?? e) }))
