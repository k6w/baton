/**
 * The terminal app on a long run: attaching, streaming, typing, zooming, idling, memory.
 * A real daemon (own process, in-memory log) holds the run; the client, RunState and App are the
 * real ones, drawn by OpenTUI's test renderer with its own render loop at the configured fps.
 *
 *   bun packages/tui/bench/long.bench.tsx [items=10000]      (about 40 s)
 *
 * BENCH_SRC=<dir> / BENCH_SDK=<client.ts> run another copy of the app / the client (A/B against a baseline).
 *
 * Times are this process's. `cpu` numbers are CPU time (steadier than wall time on a busy machine).
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const tmp = mkdtempSync(join(tmpdir(), "baton-long-"))
process.env.BATON_CONFIG_DIR = join(tmp, "cfg")
process.env.BATON_STATE_DIR = join(tmp, "state")
process.env.BATON_NO_WELCOME = "1"

const { heapStats } = await import("bun:jsc")
const { loadConfig } = await import("@batonsh/kernel")
const { loadTheme } = await import("@batonsh/themes")
const { connect } = (await import(process.env.BENCH_SDK ?? "@batonsh/sdk")) as typeof import("@batonsh/sdk")
const { testRender } = await import("@opentui/solid")
const SRC = process.env.BENCH_SRC ?? "../src"
const { App } = (await import(`${SRC}/App.tsx`)) as typeof import("../src/App.tsx")
const { UiContext } = (await import(`${SRC}/context.ts`)) as typeof import("../src/context.ts")
const { createUiState } = (await import(`${SRC}/state.ts`)) as typeof import("../src/state.ts")
const { LEAD, longRun, numbered, streamMessage, WORKERS } = await import("./long-run.ts")

const ITEMS = Number(process.argv[2] ?? 10_000)
const root = join(tmp, "project")
await Bun.write(join(root, ".baton", "config.toml"), "")
const out: Record<string, number> = { items: ITEMS }
const round = (n: number, d = 1) => +n.toFixed(d)
const mem = (label: string) => {
  Bun.gc(true)
  out[`${label}HeapMB`] = round(heapStats().heapSize / 1e6)
  out[`${label}RssMB`] = round(process.memoryUsage().rss / 1e6)
}
const cpuMs = (from: NodeJS.CpuUsage) => {
  const c = process.cpuUsage(from)
  return (c.user + c.system) / 1000
}
const pct = (xs: number[], p: number) => round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0)

const daemon = Bun.spawn([process.execPath, join(import.meta.dir, "long-daemon.ts"), root, String(ITEMS)], {
  stdout: "pipe",
  stderr: "inherit",
  windowsHide: true,
  env: process.env,
})
process.on("exit", () => daemon.kill())
for await (const chunk of daemon.stdout) {
  if (new TextDecoder().decode(chunk).includes('"ready"')) break
}

// ── attach: connect → the whole run applied → first full screen ──
mem("start")
const a0 = performance.now()
const client = await connect({ cwd: root, socketPath: join(root, "t.sock"), autostart: false, clientName: "tui" })
const live = await client.live({ wait: false })
const run = live.state
const { config } = loadConfig({ projectRoot: root })
const ui = createUiState({ client, run, config, theme: loadTheme(config.ui.theme, { appearance: "dark" }), persist: false })
// what runTui does while the past still comes in
if (live.caughtUp === false) ui.setLoading(0)
let frames = 0
const t = await testRender(
  () => (
    <UiContext.Provider value={ui}>
      <App onExit={() => {}} />
    </UiContext.Provider>
  ),
  { width: 200, height: 60, targetFps: config.ui.fps },
)
await t.renderOnce()
out.firstScreenMs = round(performance.now() - a0)
await live.ready
ui.setLoading?.(undefined)
ui.bump()
const shown = () => {
  try {
    return t.captureCharFrame().includes(`${ITEMS - 1}`)
  } catch {
    return false // a frame is on its way out: look again
  }
}
while (!shown()) {
  await Bun.sleep(5)
  await t.renderOnce()
}
out.wholeRunShownMs = round(performance.now() - a0)
t.renderer.on("frame", () => frames++)
await Bun.sleep(500)
mem("attached")

// the event loop's longest stalls = how long a key press can wait
const lag = () => {
  const xs: number[] = []
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    xs.push(Math.max(0, now - last - 5))
    last = now
  }, 5)
  return () => {
    clearInterval(timer)
    return xs
  }
}

// ── streaming: every agent writes at once, ~700 events/s, while keys are typed ──
let seq = run.lastSeq
const feed = (events: Iterable<Parameters<typeof numbered>[0] extends Iterable<infer T> ? T : never>) => {
  const es = numbered(events, seq)
  seq += es.length
  return es.map((e) => ({ ...e, runId: run.runId, ts: Date.now() }))
}
const apply = (e: ReturnType<typeof feed>[number]) => {
  run.apply(e)
  ui.bump()
}
async function stream(label: string, seconds: number, type: boolean) {
  const queues = [LEAD, ...WORKERS].map((id) =>
    feed(
      streamMessage(
        id,
        `${label}_${id}`,
        Array.from(
          { length: 40 },
          (_, i) => `Paragraph ${i} of **${label}** with \`code\` and prose that wraps.\n\n\`\`\`ts\nconst a${i} = 1\n\`\`\`\n\n`,
        ).join(""),
        20,
      ),
    ),
  )
  for (const q of queues) q.pop() // still streaming when the clock stops
  const keys: number[] = []
  frames = 0
  const stop = lag()
  const c0 = process.cpuUsage()
  const t0 = performance.now()
  let n = 0
  let typed = ""
  for (let i = 0; performance.now() - t0 < seconds * 1000; i++) {
    for (const q of queues) {
      const e = q[i]
      if (!e) continue
      apply(e)
      n++
    }
    if (type && i % 10 === 5) {
      // a key press, until its frame is on the screen
      const k0 = performance.now()
      const key = String.fromCharCode(97 + (((i / 10) | 0) % 26))
      typed += key
      t.mockInput.pressKey(key)
      const f = frames
      const seen = new Promise<void>((r) => t.renderer.once("frame", () => r()))
      await Promise.race([seen, Bun.sleep(1000)])
      if (frames > f) keys.push(performance.now() - k0)
    } else await Bun.sleep(10)
  }
  const wall = performance.now() - t0
  const lags = stop()
  out[`${label}CpuPerEventMs`] = round(cpuMs(c0) / n, 2)
  out[`${label}CpuPct`] = round((cpuMs(c0) / wall) * 100)
  out[`${label}Fps`] = round((frames / wall) * 1000)
  out[`${label}StallP95Ms`] = pct(lags, 0.95)
  out[`${label}StallMaxMs`] = pct(lags, 1)
  if (type) {
    out[`${label}KeyP50Ms`] = pct(keys, 0.5)
    out[`${label}KeyP95Ms`] = pct(keys, 0.95)
    await Bun.sleep(200)
    out[`${label}KeysLost`] = typed.length - ui.input().length
    ui.setInput("")
  }
}
await stream("stream", 6, true)

// ── typing with nothing streaming ──
{
  const keys: number[] = []
  for (let i = 0; i < 40; i++) {
    const c0 = process.cpuUsage()
    const seen = new Promise<void>((r) => t.renderer.once("frame", () => r()))
    t.mockInput.pressKey("x")
    await Promise.race([seen, Bun.sleep(500)])
    keys.push(cpuMs(c0))
  }
  out.typingCpuPerKeyMs = round(keys.reduce((a, b) => a + b, 0) / keys.length)
  ui.setInput("")
}

// ── busy but silent: only spinners and clocks move ──
async function idle(label: string, seconds: number) {
  await Bun.sleep(300)
  frames = 0
  const c0 = process.cpuUsage()
  await Bun.sleep(seconds * 1000)
  out[`${label}Fps`] = round(frames / seconds)
  out[`${label}CpuPct`] = round(cpuMs(c0) / (seconds * 10))
}
await idle("thinking", 3)

// ── one agent zoomed: opening it, then streaming into it ──
{
  const z0 = performance.now()
  ui.setZoomed("w1")
  await t.renderOnce()
  out.zoomOpenMs = round(performance.now() - z0)
  await stream("zoomStream", 4, false)
  const r0 = performance.now()
  t.resize(180, 56)
  await t.renderOnce()
  out.resizeMs = round(performance.now() - r0)
  // every tool call open, and nothing happening: this must go quiet
  await Bun.sleep(300)
  const x0 = performance.now()
  ui.zoomAction()?.("zoom.expandAll")
  await t.renderOnce()
  out.expandAllMs = round(performance.now() - x0)
  const stop = lag()
  await idle("expanded", 5)
  out.expandedStallMaxMs = pct(stop(), 1)
  out.expandedRssMB = round(process.memoryUsage().rss / 1e6)
  const f0 = performance.now()
  t.resize(200, 60)
  ui.setZoomed(null)
  await t.renderOnce()
  out.unzoomMs = round(performance.now() - f0)
}

// ── everyone done: nothing should be drawn ──
for (const id of [LEAD, ...WORKERS])
  apply(
    feed([
      { agentId: id, type: "turn.completed", data: { turnId: `t_${id}` } },
      { agentId: id, type: "agent.status", data: { status: "ready" } },
    ])[0]!,
  )
for (const a of run.agents.values()) a.status = "ready"
ui.bump()
await Bun.sleep(1200)
await idle("idle", 3)

// ── memory after another long stretch of work in the same session ──
let k = 0
for (const x of longRun(Math.min(ITEMS, 5000), root)) {
  if (x.type === "agent.spawned") continue
  // new items: ids of their own
  const d = x.data as { messageId?: string; toolCallId?: string }
  if (d.messageId) d.messageId = `again_${d.messageId}`
  if (d.toolCallId) d.toolCallId = `again_${d.toolCallId}`
  apply(feed([x])[0]!)
  if (++k % 200 === 0) await Bun.sleep(1)
}
await Bun.sleep(500)
mem("after")
out.feedItems = [...run.feeds.values()].reduce((s, f) => s + f.items.length, 0)

console.log(JSON.stringify(out, null, 1))
ui.dispose()
t.renderer.destroy()
client.close()
daemon.kill()
await daemon.exited
try {
  rmSync(tmp, { recursive: true, force: true })
} catch {}
process.exit(0)
