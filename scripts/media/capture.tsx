/**
 * Captures the real terminal app off-screen for the README and site media: a `baton demo` daemon
 * (simulated agents, no tokens) and the real <App>, mounted in OpenTUI's test renderer and driven
 * with its mock keyboard. Nothing is typed into a real terminal and no window is opened.
 *
 *   bun scripts/media/capture.tsx <plan> <out-dir>     plans: video, views, web
 *
 * Writes <out-dir>/<plan>.jsonl: one frame per line, `{ t, name?, cols, rows, lines }`, where each
 * line is a list of `[text, fg, bg, attributes, width]` spans. `scripts/media/render.ts` turns the
 * frames into PNGs and video. `web` photographs the web view of the same demo in a headless browser
 * instead, straight to PNG. Config and state live in fresh temp dirs, never your own.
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
import { createUiState } from "../../packages/tui/src/state.ts"
import { openPage } from "./shoot.ts"

const [plan = "video", outDir = join(tmpdir(), "baton-media-frames")] = process.argv.slice(2)
const COLS = Number(process.env.MEDIA_COLS) || 150
const ROWS = Number(process.env.MEDIA_ROWS) || 44
const base = process.env.MEDIA_ROOT ?? join(tmpdir(), "baton-media")

// a small project to work on, so the @file popup has something to match
const root = join(base, "my-app")
rmSync(base, { recursive: true, force: true })
const FILES: Record<string, string> = {
  "package.json": '{ "name": "my-app", "private": true, "scripts": { "test": "bun test" } }\n',
  "README.md": "# my-app\n",
  "src/app.ts": 'import { router } from "./server/routes.ts"\nexport default router\n',
  "src/auth/login.ts": "export async function login() {}\n",
  "src/auth/redirect.ts": "export function afterLogin(url: URL) { return '/dashboard' }\n",
  "src/auth/session.ts": "export const session = new Map()\n",
  "src/components/LoginButton.tsx": "export const LoginButton = () => null\n",
  "src/components/LoginForm.tsx": "export const LoginForm = () => null\n",
  "src/server/routes.ts": "export const router = {}\n",
  "src/theme/tokens.ts": "export const tokens = {}\n",
  "tests/login.spec.ts": "",
  "tests/button.spec.ts": "",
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
// your own MCP servers (~/.claude.json) would be named in the lead's conversation
process.env.BATON_CLAUDE_HOME = base

const daemon = await startDaemon({
  projectRoot: root,
  ephemeral: true,
  socketPath: join(base, "media.sock"),
  demo: { workers: 4, speed: Number(process.env.MEDIA_SPEED) || 1, showcase: true },
  overrides: { project: { name: "my-app" }, orchestrator: { model: "simulated" } },
})
const client = await BatonClient.open(daemon.socketPath, "tui", "you")
const live = await client.live()
const remote = (await client.call("config.get", {})).config as ReturnType<typeof loadConfig>["config"]
const config = { ...remote, ui: { ...remote.ui, theme: "baton", fps: 60 } } as typeof remote
const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton", { appearance: "dark" }), persist: false, me: "you" })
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
const out = join(outDir, `${plan}.jsonl`)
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

/** Render now and append the frame (named frames are the stills). */
async function snap(name?: string) {
  await t.renderOnce()
  const f = t.captureSpans()
  const lines = f.lines.map((l) => l.spans.map((s) => [s.text, hex(s.fg), hex(s.bg), s.attributes, s.width]))
  appendFileSync(out, `${JSON.stringify({ t: Date.now() - t0, ...(name ? { name } : {}), cols: f.cols, rows: f.rows, lines })}\n`)
  if (name) console.log(`still ${name} at ${((Date.now() - t0) / 1000).toFixed(1)} s`)
}

/** Keep recording frames (10 a second) while waiting for a condition or a time. */
let recording = plan === "video"
async function wait(ms: number, until?: () => boolean) {
  const end = Date.now() + ms
  while (Date.now() < end && !until?.()) {
    await allowApprovals()
    if (recording) await snap()
    else await t.renderOnce()
    await Bun.sleep(recording ? 70 : 40)
  }
}
const question = () => [...live.state.questions.values()][0]
const merged = () => [...live.state.workspaces.values()].filter((w) => w.merge?.status === "merged").length

async function type(text: string) {
  for (const ch of text) {
    keys.pressKey(ch)
    await wait(45 + Math.random() * 40)
  }
}

/** Allow a pending approval once it has been on screen a moment, as you would: ctrl+y opens the inbox on it, a allows it. */
let approver = true
let approving = false
let seenAt = 0
async function allowApprovals() {
  if (approving || !approver || ui.overlay() !== null || live.state.approvals.size === 0) {
    if (!approving) seenAt = 0
    return
  }
  if (!seenAt) seenAt = Date.now()
  if (Date.now() - seenAt < 1500) return
  approving = true
  keys.pressKey("y", { ctrl: true })
  await wait(900)
  // the inbox ignores a key right after its list changed: press again if it's still there
  for (let i = 0; i < 3 && ui.overlay() !== null && live.state.approvals.size > 0; i++) {
    keys.pressKey("a")
    await wait(500)
  }
  for (let i = 0; i < 2 && ui.overlay() !== null; i++) {
    keys.pressEscape()
    await wait(250)
  }
  seenAt = 0
  approving = false
}

/** Answer the inbox's question card: approach 1, screens 1 and 3. `pause` paces it for the video. */
async function answerQuestion(pause: number) {
  keys.pressEnter()
  await wait(pause)
  keys.pressKey("1")
  await wait(pause)
  keys.pressEnter()
  await wait(pause)
  keys.pressKey("1")
  await wait(pause / 2)
  keys.pressKey("3")
  await wait(pause)
  if (plan === "video") await snap("inbox-multi")
  keys.pressEnter()
  await wait(pause)
  // back out of the inbox: the open card, then the list
  for (let i = 0; i < 3 && ui.overlay() !== null; i++) {
    keys.pressEscape()
    await wait(pause / 2)
  }
}

if (plan === "video") {
  approver = false
  await wait(1200)
  await type("fix the login redirect and add a test, ask me")
  await wait(500)
  keys.pressEnter()
  // workers start; the first one asks before it starts
  await wait(15000, () => !!question())
  await wait(2200)
  await snap("grid-question")
  keys.pressKey("a", { ctrl: true })
  await wait(1800)
  await snap("inbox")
  await answerQuestion(700)
  approver = true
  await wait(5000)
  await snap("grid")
  // review and merge land as workers finish
  await wait(40000, () => merged() >= 4)
  await wait(2500)
  await snap("grid-merged")
  await wait(1000)
} else if (plan === "views") {
  recording = false
  await type("fix the login redirect and add a test, ask me")
  keys.pressEnter()
  await wait(15000, () => !!question())
  await wait(1500)
  keys.pressKey("a", { ctrl: true })
  await wait(600)
  await snap("inbox")
  await answerQuestion(250)
  await wait(4500)
  await snap("grid-mid")
  // the composer's @file popup with fuzzy matches, then ctrl+r history search
  await type("@login")
  await wait(600)
  await snap("composer-file")
  for (let i = 0; i < 6; i++) keys.pressBackspace()
  await wait(300)
  keys.pressKey("r", { ctrl: true })
  await wait(400)
  await type("red")
  await wait(400)
  await snap("composer-history")
  keys.pressEscape()
  await wait(300)
  // the conflict radar while the changes are still unmerged
  approver = false
  keys.pressKey("r", { meta: true })
  await wait(800)
  await snap("radar")
  keys.pressEscape()
  await wait(300)
  approver = true
  await wait(30000, () => merged() >= 2)
  await wait(1500)
  // zoom a finished worker: its transcript with a code block, tool calls and the todo list
  approver = false
  keys.pressTab()
  await wait(300)
  keys.pressTab()
  await wait(300)
  await snap("grid-focus")
  keys.pressKey("z")
  await wait(800)
  await snap("zoom")
  keys.pressKey("G", { shift: true })
  await wait(400)
  await snap("zoom-bottom")
  keys.pressEscape()
  await wait(400)
  approver = true
  await wait(30000, () => merged() >= 4)
  await wait(1500)
  approver = false
  keys.pressKey("l", { meta: true })
  await wait(800)
  await snap("timeline")
  keys.pressEscape()
  await wait(400)
  await wait(800)
  await snap("grid-done")
} else if (plan === "web") {
  recording = false
  approver = false
  await type("fix the login redirect and add a test, ask me")
  keys.pressEnter()
  await wait(15000, () => !!question())
  const { openUrl } = await client.call("remote.start", {})
  const [desktop, phone] = await Promise.all([openPage(openUrl, 1440, 900, 2), openPage(openUrl, 412, 915, 2, true)])
  const save = async (page: typeof desktop, name: string) => {
    await wait(700)
    writeFileSync(join(outDir, `${name}.png`), await page.shot())
    console.log(`still ${name} at ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  }
  try {
    // a first visit asks for a name: give it one and start again (the page has kept its token)
    for (const p of [desktop, phone]) {
      await p.until("document.querySelector('.gate, #scroll')")
      await p.evaluate(`(localStorage.setItem("baton:name", '"you"'), setTimeout(() => location.reload(), 0), 0)`)
    }
    await wait(1500)
    for (const p of [desktop, phone]) await p.until("document.querySelector('#scroll') && !document.querySelector('.gate')")
    const go = (p: typeof desktop, route: string) => p.evaluate(`(location.hash = "#/${route}", dispatchEvent(new PopStateEvent("popstate")))`)
    await Promise.all([go(desktop, "inbox"), go(phone, "inbox")])
    await wait(600)
    await desktop.evaluate(`[...document.querySelectorAll("#scroll button, #scroll label")].find((e) => /CSS variables/.test(e.textContent))?.click()`)
    await save(desktop, "web-desktop")
    await save(phone, "web-inbox")
    keys.pressKey("a", { ctrl: true })
    await wait(500)
    await answerQuestion(200)
    const claude = [...live.state.agents.values()].find((a) => a.name === "claude-1")
    await go(phone, `agent/${claude?.agentId}`)
    await wait(3500)
    await phone.evaluate(`document.querySelector("textarea").focus()`)
    await phone.evaluate(`document.execCommand("insertText", false, "also cover the //evil.com case")`)
    await save(phone, "web-phone")
  } finally {
    await Promise.all([desktop.close(), phone.close()])
  }
}

off()
ui.dispose()
t.renderer.destroy()
await live.stop()
client.close()
await daemon.stop()
rmSync(base, { recursive: true, force: true })
process.exit(0)
