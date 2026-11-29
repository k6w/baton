/** Layout presets in the app: each built-in drawn at 120×40 and 80×24, switching, save / delete, keys. */
import { afterEach, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig, BUILTIN_LAYOUT_PRESETS, loadConfig, RunState } from "@batonsh/kernel"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { UiContext } from "./context.ts"
import { DEFAULT_COMMANDS, Keymap } from "./keymap.ts"
import { applyLayoutPreset, currentPreset, cycleLayoutPreset, deleteLayoutPreset, layoutLabel, saveLayoutPreset } from "./layout-presets.ts"
import { createUiState, loadSavedLayouts, type UiState } from "./state.ts"
import { teamRun } from "./team-fixture.ts"

const disposers: (() => void)[] = []
afterEach(() => {
  for (const d of disposers.splice(0)) d()
})

beforeAll(() => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_NO_WELCOME = "1"
})

function runState(projectRoot = "") {
  const st = new RunState()
  for (const e of teamRun()) st.apply(e)
  if (projectRoot) st.projectRoot = projectRoot
  return st
}

async function mount(opts: { width: number; height: number; ui?: Record<string, unknown>; root?: string; persist?: boolean }) {
  const config = BatonConfig.parse({ ui: { icons: "ascii", hints: "never", animations: false, status_left: "layout {layout}", ...opts.ui } })
  const ui = createUiState({ run: runState(opts.root), config, theme: loadTheme("baton", { appearance: "dark" }), persist: opts.persist ?? false })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: opts.width, height: opts.height },
  )
  disposers.push(() => {
    ui.dispose()
    t.renderer.destroy()
  })
  const frame = async () => {
    await Bun.sleep(30)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  return { t, ui, frame }
}

/** Column of the first match of `re` on any line, with its row. */
function find(f: string, re: RegExp): { row: number; col: number } | undefined {
  const lines = f.split("\n")
  for (let row = 0; row < lines.length; row++) {
    const m = re.exec(lines[row]!)
    if (m) return { row, col: m.index }
  }
  return undefined
}

/** The frame is exactly the terminal: as many rows as it is high, none wider than it is wide. */
function framesIntact(f: string, width: number, height: number) {
  const lines = f.split("\n").filter((_, i, a) => i < a.length - (a.at(-1) === "" ? 1 : 0))
  expect(lines.length).toBe(height)
  for (const l of lines) expect(Bun.stringWidth(l)).toBeLessThanOrEqual(width)
}

for (const [w, h] of [
  [120, 40],
  [80, 24],
] as const) {
  for (const name of Object.keys(BUILTIN_LAYOUT_PRESETS)) {
    test(`preset ${name} at ${w}x${h}: drawn without overlap`, async () => {
      const { ui, frame } = await mount({ width: w, height: h, ui: { layout_preset: name } })
      expect(currentPreset(ui).name).toBe(name)
      const f = await frame()
      if (process.env.BATON_PRINT) console.log(f)
      framesIntact(f, w, h)
      // the status bar is the last row and shows the preset
      const rows = f.split("\n")
      expect(rows.slice(-3).join("\n")).toContain(layoutLabel(ui))
      if (name === "review") {
        const changes = find(f, /± changes/)
        const inbox = find(f, /⚑ inbox/)
        expect(changes).toBeDefined()
        expect(inbox).toBeDefined()
        // the inbox is docked to the right of the changes pane, both below / beside the lead
        expect(inbox!.col).toBeGreaterThan(changes!.col)
        expect(f).toContain("codex-1")
        // its approval shows in the docked inbox
        expect(f).toContain("lead asks")
      }
      if (name === "watch") {
        const tl = find(f, /≡ timeline/)
        expect(tl).toBeDefined()
        expect(tl!.row).toBe(0)
        // the cards are still there, below
        expect(f).toContain("claude-2")
      }
      if (name === "focus") {
        expect(f).not.toContain("─ CX codex-1")
        expect(f).not.toContain("⚑ inbox")
      }
      if (name === "default") {
        expect(f).not.toContain("⚑ inbox")
        expect(f).not.toContain("≡ timeline")
        expect(f).toContain("codex-1")
      }
      // deterministic parts of the drawing: frame skeleton (titles + borders) per preset
      const skeleton = f
        .split("\n")
        .map((l) => l.replace(/[^─│┌┐└┘╭╮╰╯±⚑≡◎]/g, " ").trimEnd())
        .join("\n")
      expect(skeleton).toMatchSnapshot()
    })
  }
}

test("switching: alt+p cycles presets, /layout <name> and /layout base", async () => {
  const { t, ui, frame } = await mount({ width: 120, height: 40 })
  expect(currentPreset(ui).name).toBe("default")
  expect(layoutLabel(ui)).toBe("grid")
  t.mockInput.pressKey("p", { meta: true })
  let f = await frame()
  expect(ui.prefs.layout_preset).toBe("review")
  expect(f).toContain("⚑ inbox")
  t.mockInput.pressKey("p", { meta: true })
  f = await frame()
  expect(ui.prefs.layout_preset).toBe("watch")
  expect(f).toContain("≡ timeline")
  expect(cycleLayoutPreset(ui, -1)?.name).toBe("review")
  // unknown → default is used, nothing breaks
  expect(applyLayoutPreset(ui, "nope")).toBeUndefined()
  ui.setPrefs("layout_preset", "nope")
  f = await frame()
  expect(currentPreset(ui).name).toBe("default")
  expect(f).toContain("codex-1")
})

test("/layout save writes [ui.layouts.<name>] keeping comments, loads back, /layout delete removes it", async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-layouts-"))
  mkdirSync(join(root, ".baton"), { recursive: true })
  const cfg = join(root, ".baton", "config.toml")
  writeFileSync(cfg, '# my project\n[ui]\ntheme = "baton" # keep\n')
  const { ui, frame } = await mount({ width: 120, height: 40, root })
  applyLayoutPreset(ui, "watch")
  ui.setPrefs("layout", "wide")
  const r = saveLayoutPreset(ui, "night", root)
  expect(r.path).toBe(cfg)
  const text = readFileSync(cfg, "utf8")
  expect(text).toContain("# my project")
  expect(text).toContain("# keep")
  expect(text).toContain("[ui.layouts.night]")
  expect(ui.prefs.layout_preset).toBe("night")
  const loaded = loadConfig({ projectRoot: root }).config.ui.layouts.night
  expect(loaded).toMatchObject({ base: "wide", lead: "compact", dock: "timeline", dock_side: "top" })
  await frame()
  expect(() => saveLayoutPreset(ui, "Bad Name", root)).toThrow()
  expect(() => deleteLayoutPreset(ui, "watch", root)).toThrow(/built in/)
  // an own "review" overrides the built-in; deleting it brings the built-in back
  saveLayoutPreset(ui, "review", root)
  expect(currentPreset(ui).source).toBe("yours")
  expect(deleteLayoutPreset(ui, "review", root).restored).toBe(true)
  expect(currentPreset(ui)).toMatchObject({ name: "review", source: "builtin" })
  deleteLayoutPreset(ui, "night", root)
  expect(readFileSync(cfg, "utf8")).not.toContain("night")
  expect(readFileSync(cfg, "utf8")).toContain("# keep")
  expect(ui.config.ui.layouts.night).toBeUndefined()
})

test('with ui.remember = "project", presets go to .baton/ui.json and come back on the next start', async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-layouts-"))
  mkdirSync(join(root, ".baton"), { recursive: true })
  const first = await mount({ width: 120, height: 40, root, ui: { remember: "project" }, persist: true })
  applyLayoutPreset(first.ui, "review")
  const r = saveLayoutPreset(first.ui, "mine", root)
  expect(r.path).toBe(join(root, ".baton", "ui.json"))
  expect(existsSync(join(root, ".baton", "config.toml"))).toBe(false)
  expect(loadSavedLayouts(root).mine).toMatchObject({ body: "changes", dock: "inbox" })
  // a later pref save keeps the presets
  first.ui.persistPrefs()
  const saved = JSON.parse(readFileSync(join(root, ".baton", "ui.json"), "utf8"))
  expect(saved.layout_preset).toBe("mine")
  expect(saved.layouts.mine).toBeDefined()
  // next start: the preset is there and active
  const second = await mount({ width: 120, height: 40, root, ui: { remember: "project" }, persist: true })
  expect(currentPreset(second.ui)).toMatchObject({ name: "mine", source: "yours" })
  const f = await second.frame()
  expect(f).toContain("⚑ inbox")
})

test("keymap: alt+p is free (no conflicts), and every layout command is in the palette registry", () => {
  const km = new Keymap()
  expect(km.conflicts()).toEqual([])
  expect(km.usedBy("alt+p", "global", "layout.preset")).toEqual([])
  expect(km.keysFor("layout.preset")).toEqual(["alt+p"])
  expect(DEFAULT_COMMANDS.some((c) => c.id === "layout.pick")).toBe(true)
})

test("startup preset from ui.layout_preset", async () => {
  const { ui }: { ui: UiState } = await mount({ width: 80, height: 24, ui: { layout_preset: "focus" } })
  expect(currentPreset(ui).name).toBe("focus")
  expect(layoutLabel(ui)).toBe("focus")
})
