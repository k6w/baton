/**
 * TUI streaming benchmark: replays a heavy synthetic stream (a lead + several workers, thousands of
 * message chunks and tool updates) through RunState and the real App, and times the work done per
 * rendered frame — the time the UI thread is busy, i.e. how long a keypress can wait.
 *
 *   bun packages/tui/bench/stream.bench.tsx [workers=6] [events=6000] [eventsPerFrame=40]
 *
 * BENCH_SRC=<dir> runs another copy of src (A/B against a baseline on a busy machine).
 * Also counts text nodes re-encoded (TextRenderable content assignments) and their chunks per frame.
 */
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-bench-cfg-"))
process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-bench-state-"))

const { loadConfig, RunState } = await import("@batonsh/kernel")
const { loadTheme } = await import("@batonsh/themes")
const { testRender } = await import("@opentui/solid")
const SRC = process.env.BENCH_SRC ?? "../src"
const { App } = await import(`${SRC}/App.tsx`)
const { UiContext } = await import(`${SRC}/context.ts`)
const { createUiState } = await import(`${SRC}/state.ts`)
const { TextRenderable } = await import("@opentui/core")

// count content assignments that change the text (the setter returns early on the same object)
let sets = 0
let chunksSet = 0
const desc = Object.getOwnPropertyDescriptor(TextRenderable.prototype, "content")!
Object.defineProperty(TextRenderable.prototype, "content", {
  ...desc,
  set(v: { chunks?: unknown[] }) {
    if (desc.get!.call(this) !== v) {
      sets++
      chunksSet += v?.chunks?.length ?? 0
    }
    desc.set!.call(this, v)
  },
})
const { streamEvents } = await import("./events.ts")

const WORKERS = Number(process.argv[2] ?? 6)
const EVENTS = Number(process.argv[3] ?? 6000)
const PER_FRAME = Number(process.argv[4] ?? 40)

const root = mkdtempSync(join(tmpdir(), "baton-bench-"))
const { config: base } = loadConfig({ projectRoot: root })
const config = { ...base, ui: { ...base.ui, fps: 1000 } }
const run = new RunState()
const ui = createUiState({ run, config, theme: loadTheme(config.ui.theme, { appearance: "dark" }), persist: false })
const t = await testRender(
  () => (
    <UiContext.Provider value={ui}>
      <App onExit={() => {}} />
    </UiContext.Provider>
  ),
  { width: 200, height: 60 },
)

const events = streamEvents({ workers: WORKERS, events: EVENTS, root })
const frames: number[] = []
let applyMs = 0
sets = 0
chunksSet = 0
for (let i = 0; i < events.length; i += PER_FRAME) {
  const a0 = performance.now()
  for (const e of events.slice(i, i + PER_FRAME)) {
    run.apply(e)
    ui.bump()
  }
  applyMs += performance.now() - a0
  // CPU time (not wall time): the throttled version signal fires in a timer (Solid re-derives
  // there), then the frame is painted — both block keyboard input
  const c0 = process.cpuUsage()
  await Bun.sleep(12)
  await t.renderOnce()
  const c = process.cpuUsage(c0)
  frames.push((c.user + c.system) / 1000)
}
const setsPerFrame = sets / frames.length
const chunksPerFrame = chunksSet / frames.length
// typing while streaming: one keystroke = input signal change + one frame
const keys: number[] = []
for (let i = 0; i < 50; i++) {
  const k0 = performance.now()
  ui.setInput(`hello ${i}`)
  await t.renderOnce()
  keys.push(performance.now() - k0)
}

const sorted = [...frames].sort((a, b) => a - b)
const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!.toFixed(2)
const sum = frames.reduce((a, b) => a + b, 0)
const ks = [...keys].sort((a, b) => a - b)
console.log(
  JSON.stringify({
    workers: WORKERS,
    events: events.length,
    frames: frames.length,
    applyMs: +applyMs.toFixed(1),
    renderTotalMs: +sum.toFixed(1),
    frameMeanMs: +(sum / frames.length).toFixed(2),
    frameP50: +pct(0.5),
    frameP95: +pct(0.95),
    frameMax: +pct(1),
    keyFrameP50: +ks[Math.floor(ks.length / 2)]!.toFixed(2),
    textSetsPerFrame: +setsPerFrame.toFixed(1),
    chunksPerFrame: Math.round(chunksPerFrame),
  }),
)
ui.dispose()
t.renderer.destroy()
process.exit(0)
