/**
 * Captures every screen of the terminal app off-screen, for design review: the welcome screen, the
 * empty lead, the agent grid with its bus, the lead selected, and every overlay. Same approach as
 * capture.tsx (a `baton demo` daemon, the real <App> in OpenTUI's test renderer, mock keyboard);
 * nothing is typed into a real terminal and no window is opened.
 *
 *   bun scripts/media/screens.tsx <out-dir>        MEDIA_COLS / MEDIA_ROWS set the size (120 × 40)
 *
 * Writes <out-dir>/screens.jsonl (one named frame per line); `scripts/media/render.ts` turns it into HTML.
 */
import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { startDaemon } from "../../packages/daemon/src/index.ts"
import type { loadConfig } from "../../packages/kernel/src/index.ts"
import { BatonClient } from "../../packages/sdk/src/index.ts"
import { loadTheme } from "../../packages/themes/src/index.ts"
import { App } from "../../packages/tui/src/App.tsx"
import { UiContext } from "../../packages/tui/src/context.ts"
import { createUiState, type Overlay } from "../../packages/tui/src/state.ts"

const [outDir = join(tmpdir(), "baton-screens")] = process.argv.slice(2)
const COLS = Number(process.env.MEDIA_COLS) || 120
const ROWS = Number(process.env.MEDIA_ROWS) || 40
const THEME = process.env.MEDIA_THEME ?? "baton"
const base = process.env.MEDIA_ROOT ?? join(tmpdir(), `baton-screens-${COLS}x${ROWS}`)

const root = join(base, "my-app")
rmSync(base, { recursive: true, force: true })
const FILES: Record<string, string> = {
  "package.json": '{ "name": "my-app", "private": true, "scripts": { "test": "bun test" } }\n',
  "README.md": "# my-app\n",
  "src/app.ts": 'import { router } from "./server/routes.ts"\nexport default router\n',
  "src/auth/login.ts": "export async function login() {}\n",
  "src/auth/redirect.ts": "export function afterLogin(url: URL) { return '/dashboard' }\n",
  "src/server/routes.ts": "export const router = {}\n",
  "tests/login.spec.ts": "",
}
for (const [f, body] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, f)), { recursive: true })
  writeFileSync(join(root, f), body)
}
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=you", "-c", "user.email=you@example.com", ...args], { cwd: root, stdio: "ignore", windowsHide: true })
git("init", "-q", "-b", "main")
git("add", ".")
git("commit", "-q", "-m", "init")

process.env.BATON_CONFIG_DIR = mkdtempSync(join(base, "config-"))
process.env.BATON_STATE_DIR = mkdtempSync(join(base, "state-"))
process.env.BATON_USER = "you"

const daemon = await startDaemon({
  projectRoot: root,
  ephemeral: true,
  socketPath: join(base, "screens.sock"),
  demo: { workers: 3, speed: Number(process.env.MEDIA_SPEED) || 2, showcase: true },
  overrides: { project: { name: "my-app" }, orchestrator: { model: "simulated" } },
})
const client = await BatonClient.open(daemon.socketPath, "tui", "you")
const live = await client.live()
const remote = (await client.call("config.get", {})).config as ReturnType<typeof loadConfig>["config"]
const config = { ...remote, ui: { ...remote.ui, theme: THEME, fps: 60 } } as typeof remote
const ui = createUiState({ client, run: live.state, config, theme: loadTheme(THEME, { appearance: "dark" }), persist: false, me: "you" })
const off = live.onEvent(() => ui.bump())
const t = await testRender(
  () => (
    <UiContext.Provider value={ui}>
      <App onExit={() => {}} />
    </UiContext.Provider>
  ),
  { width: COLS, height: ROWS },
)
const keys = t.mockInput

mkdirSync(outDir, { recursive: true })
const out = join(outDir, "screens.jsonl")
writeFileSync(out, "")
const t0 = Date.now()
const hex = (c: RGBA) =>
  c.a === 0
    ? ""
    : `#${[c.r, c.g, c.b]
        .map((v) =>
          Math.round(v * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`

async function snap(name: string) {
  await t.renderOnce()
  const f = t.captureSpans()
  const lines = f.lines.map((l) => l.spans.map((s) => [s.text, hex(s.fg), hex(s.bg), s.attributes, s.width]))
  appendFileSync(out, `${JSON.stringify({ t: Date.now() - t0, name, cols: f.cols, rows: f.rows, lines })}\n`)
  console.log(`still ${name}`)
}
async function wait(ms: number, until?: () => boolean) {
  const end = Date.now() + ms
  while (Date.now() < end && !until?.()) {
    await t.renderOnce()
    await Bun.sleep(40)
  }
}
async function type(text: string) {
  for (const ch of text) {
    keys.pressKey(ch)
    await wait(20)
  }
}
async function overlay(o: Overlay, name = String(o), settle = 500) {
  ui.setOverlay(o)
  await wait(settle)
  await snap(name)
  ui.setOverlay(null)
  await wait(150)
}
const question = () => [...live.state.questions.values()][0]
const merged = () => [...live.state.workspaces.values()].filter((w) => w.merge?.status === "merged").length

await wait(600)
await snap("lead-empty")
await overlay("welcome")
await overlay("palette")
await overlay("help")
await overlay("settings")
await overlay("theme")
await overlay("style")
await overlay("layouts")
await overlay("doctor", "doctor", 1500)
await overlay("guide")
await overlay("inbox", "inbox-empty")

// MEDIA_QUICK=1: only the screens before a task (welcome, empty lead, settings, pickers)
if (!process.env.MEDIA_QUICK) await rest()
async function rest() {
  await type("fix the login redirect and add a test, ask me")
  keys.pressEnter()
  await wait(20000, () => !!question())
  await wait(800)
  await snap("grid-question")
  await overlay("inbox", "inbox-question")
  await wait(4000)
  await snap("grid")
  // the lead selected like a card
  ui.setFocus({ kind: "agent", agentId: live.state.orchestratorId! })
  await wait(300)
  await snap("lead-selected")
  ui.setFocus({ kind: "input" })
  await wait(200)
  const first = live.state.workers()[0]
  if (first) {
    ui.setFocus({ kind: "agent", agentId: first.agentId })
    await wait(200)
    await snap("card-focused")
    ui.setPeekAgent(first.agentId)
    await overlay("peek")
    ui.setFocus({ kind: "input" })
  }
  await overlay("radar")
  await overlay("timeline")
  await overlay("talk")
  await overlay("todos")
  await overlay("history")
  await overlay("costs")
  // answer the question so the run can finish
  if (question()) {
    ui.setOverlay("inbox")
    await wait(400)
    keys.pressEnter()
    await wait(200)
    keys.pressKey("1")
    await wait(150)
    keys.pressEnter()
    await wait(200)
    keys.pressKey("1")
    await wait(150)
    keys.pressEnter()
    await wait(300)
    ui.setOverlay(null)
  }
  await wait(40000, () => {
    // approve whatever asks
    for (const p of live.state.approvals.values()) {
      const opt = p.options.find((o) => o.kind === "allow_once")
      void client.respond(p.agentId, p.requestId, opt?.optionId ?? null).catch(() => undefined)
    }
    return merged() >= 1 || [...live.state.workspaces.values()].some((w) => w.merge?.status !== undefined)
  })
  await wait(3000)
  await snap("grid-later")
  await overlay("changes")
  const ws = [...live.state.workspaces.values()].find((w) => w.mode === "worktree")
  if (ws) {
    ui.setDiffAgent(ws.agentId)
    await overlay("diff", "diff", 1200)
  }
  await overlay("tasks")
  await overlay("mem", "mem", 1200)
  await overlay("digest")
  await overlay("scores")
  await overlay("recipes")
  await overlay("web")
  await overlay("compare")
  const res = [...live.state.bus].reverse().find((m) => m.kind === "result")
  if (res) {
    ui.setFullResult({ messageId: res.messageId, from: res.from, ts: res.ts, body: res.body } as never)
    await overlay("result")
  }
  await overlay("init")
}

off()
ui.dispose()
t.renderer.destroy()
await live.stop()
client.close()
await daemon.stop()
rmSync(base, { recursive: true, force: true })
process.exit(0)
