/**
 * The team's PLAN in the TUI: the rendered lines (snapshot, who-edited-what highlights), the "plan"
 * dock kind in a layout preset updating live, the overlay (alt+n, /planmd) and `e` saving an
 * $EDITOR edit as the user's.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { DOCK_PANES, findSection, LayoutPreset, type PlanDocView, seedPlan } from "@batonsh/kernel"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { planEditor } from "./components/PlanDoc.tsx"
import { UiContext } from "./context.ts"
import { DEFAULT_COMMANDS, Keymap } from "./keymap.ts"
import { PLAN_FRESH_MS, planDocLines, planHeadline } from "./plan-doc.ts"
import { createUiState } from "./state.ts"

// a real daemon + the app under the test renderer: more than bun's 5 s default on CI runners
setDefaultTimeout(60_000)

let d: Daemon
let client: BatonClient
let live: LiveRun
let root: string

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_NO_WELCOME = "1"
  root = mkdtempSync(join(tmpdir(), "baton-plan-tui-"))
  d = await startDaemon({ projectRoot: root, ephemeral: true, socketPath: join(root, "p.sock"), overrides: { bus: { heartbeat_s: 0 } } })
  d.runtime.setTitle("Rate-limit the login", "user")
  d.runtime.planDoc.seed("lead")
  client = await BatonClient.open(d.socketPath, "tui")
  live = await client.live()
  const end = Date.now() + 8000
  while (!live.state.planDoc && Date.now() < end) await Bun.sleep(20)
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await d?.stop()
})

const theme = loadTheme("baton", { appearance: "dark" })
const rows = (lines: { segs: { text: string }[] }[]) =>
  lines.map((l) =>
    l.segs
      .map((s) => s.text)
      .join("")
      .trimEnd(),
  )

test("lines: sections with who changed them last; a fresh change gets a bar in its author's color (snapshot)", () => {
  const T = 1_700_000_000_000
  const doc: PlanDocView = {
    version: 3,
    text: seedPlan({ title: "Rate-limit the login", tasks: [{ taskId: "t1", title: "Add the limiter", owner: "codex-1" }] }).replace(
      "## Decisions\n\n_(none yet)_",
      "## Decisions\n\n- **token bucket**, 5/min per IP",
    ),
    edits: [
      { version: 1, section: "*", by: "lead", at: T - 60 * 60_000, op: "seed" },
      { version: 2, section: "Open questions", by: "claude-2", at: T - 30 * 60_000, op: "replace" },
      { version: 3, section: "Decisions", by: "codex-1", at: T - 2 * 60_000, op: "replace" },
    ],
  }
  const color = (by: string) => (by === "codex-1" ? "#ff0000" : "#00ff00")
  const lines = planDocLines(doc, { theme, width: 60, now: T, color })
  const text = rows(lines)
  expect(text).toMatchSnapshot()
  const head = lines.find((l) => l.segs.some((s) => s.text === "Decisions"))!
  // the fresh one: a bar in codex-1's color and its tag, the newest change in that color too
  expect(head.segs[0]).toMatchObject({ text: "▌", fg: "#ff0000" })
  expect(head.segs.at(-1)).toMatchObject({ text: "codex-1 · 2m", fg: "#ff0000", bold: true })
  // stale ones: no bar, the tag muted
  const q = lines.find((l) => l.segs.some((s) => s.text === "Open questions"))!
  expect(q.segs[0]!.text).toBe(" ")
  expect(q.segs.at(-1)!.text).toBe("claude-2 · 30m")
  expect(text.some((l) => l.includes("token bucket"))).toBe(true)
  expect(PLAN_FRESH_MS).toBeGreaterThan(2 * 60_000)
  expect(planHeadline(doc, T)).toBe("v3 · codex-1 edited Decisions 2m ago")
  expect(rows(planDocLines(undefined, { theme, width: 60, now: T }))[0]).toBe("No PLAN yet.")
})

test("the dock kind and the key: plan is a dock pane, alt+n collides with nothing", () => {
  expect(DOCK_PANES).toContain("plan")
  expect(LayoutPreset.parse({ dock: "plan" }).dock).toBe("plan")
  expect(LayoutPreset.parse({ body: "plan" }).body).toBe("plan")
  const km = new Keymap()
  expect(km.conflicts()).toEqual([])
  const c = DEFAULT_COMMANDS.find((x) => x.id === "plandoc.open")!
  expect(c.keys).toEqual(["alt+n"])
  expect(km.usedBy("alt+n", "global", "plandoc.open")).toEqual([])
})

async function mountApp(uiPrefs: Record<string, unknown> = {}) {
  const remote = (await client.call("config.get", {})).config as never as Parameters<typeof createUiState>[0]["config"]
  const config = { ...remote, ui: { ...remote.ui, fps: 120, icons: "ascii" as const, ...uiPrefs } }
  const ui = createUiState({ client, run: live.state, config, theme, persist: false })
  const off = live.onEvent(() => ui.bump())
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 140, height: 40 },
  )
  const frame = async () => {
    await Bun.sleep(40)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  const until = async (ok: (f: string) => boolean, n = 150) => {
    let f = await frame()
    for (let i = 0; i < n && !ok(f); i++) f = await frame()
    return f
  }
  await frame()
  return {
    t,
    ui,
    frame,
    until,
    dispose() {
      off()
      ui.dispose()
      t.renderer.destroy()
    },
  }
}

test('a layout preset docks the PLAN (dock = "plan"); it follows edits live', async () => {
  const m = await mountApp({ layouts: { planned: { dock: "plan", dock_side: "right", dock_size: 40 } }, layout_preset: "planned" })
  try {
    let f = await m.until((x) => x.includes("✎ plan") && x.includes("Decisions"))
    expect(f).toContain("✎ plan")
    expect(f).toContain("Rate-limit the login")
    const v = d.runtime.planDoc.read().version
    d.runtime.planDoc.edit({ section: "Decisions", text: "- sliding window", base: v, by: "lead" })
    f = await m.until((x) => x.includes("sliding window"))
    expect(f).toContain("sliding window")
    expect(f).toMatch(/lead · \d+s/)
  } finally {
    m.dispose()
  }
})

test("alt+n and /planmd open the PLAN; e saves your $EDITOR edit as a user edit", async () => {
  // the "editor": rewrites the Open questions of the text it is given
  const seen: string[] = []
  planEditor.edit = async (text) => {
    seen.push(text)
    return text.replace(/## Open questions\n\n[^#]*/, "## Open questions\n\n- Redis or memory? (asked by you)\n\n")
  }
  const m = await mountApp()
  try {
    m.t.mockInput.pressKey("n", { meta: true })
    let f = await m.until((x) => x.includes("PLAN · v"))
    expect(m.ui.overlay()).toBe("planmd")
    expect(f).toContain("e edit in $EDITOR")
    expect(f).toContain("Who does what")
    const before = d.runtime.planDoc.read().version
    m.t.mockInput.pressKey("e")
    const end = Date.now() + 20_000
    while (d.runtime.planDoc.read().version === before && Date.now() < end) await Bun.sleep(50)
    const doc = d.runtime.planDoc.read()
    expect(seen[0]).toContain("## Who does what")
    expect(doc.version).toBe(before + 1)
    expect(findSection(doc.text, "Open questions")?.body).toBe("- Redis or memory? (asked by you)")
    expect(doc.edits.at(-1)).toMatchObject({ section: "*", op: "user" })
    f = await m.until((x) => x.includes("asked by you"))
    expect(f).toContain("asked by you")
    m.t.mockInput.pressEscape()
    await m.frame()
    expect(m.ui.overlay()).toBe(null)
    await m.t.mockInput.typeText("/planmd")
    await m.frame()
    m.t.mockInput.pressEnter()
    await m.until(() => m.ui.overlay() === "planmd")
    expect(m.ui.overlay()).toBe("planmd")
  } finally {
    m.dispose()
  }
})
