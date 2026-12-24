import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { BatonConfig, projectUiOverrides } from "@batonsh/kernel"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { App } from "./App.tsx"
import { InitOverlay, TIPS, tipAt } from "./components/Learn.tsx"
import { exportThemeFile, filterThemes } from "./components/Looks.tsx"
import { UiContext } from "./context.ts"
import { CHORD_PENDING, Keymap } from "./keymap.ts"
import { contextLimit, contextPct } from "./models.ts"
import { doctorChecks, hintShows, lineDiff, restoreFiles, snapshotDiff, snapshotFiles } from "./onboarding.ts"
import { createUiState, layerPrefs, loadPrefs, prefsPath, savePrefs, spinnerOf, type UiState, withSpinnerColor } from "./state.ts"

// whole-app tests: 5 s is too tight on a busy machine
setDefaultTimeout(30_000)

let d: Daemon
let client: BatonClient
let live: LiveRun
let root: string

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  root = mkdtempSync(join(tmpdir(), "baton-chrome-"))
  mkdirSync(join(root, ".baton"))
  d = await startDaemon({ projectRoot: root, ephemeral: true, socketPath: join(root, "c.sock"), overrides: { bus: { heartbeat_s: 0 } } })
  client = await BatonClient.open(d.socketPath)
  // the daemon looks for the installed agents 1.5 s after its start, which holds up this process (it runs in it):
  // now, not in the middle of a test
  await client.call("agents.detect", {})
  live = await client.live()
})

afterAll(async () => {
  await live?.stop()
  client?.close()
  await d?.stop()
})

export async function mountApp(opts: { width?: number; height?: number; ui?: Record<string, unknown>; setup?: (ui: UiState) => void } = {}) {
  const remote = (await client.call("config.get", {})).config as BatonConfig
  const config = { ...remote, ui: { ...remote.ui, fps: 120, ...opts.ui } } as BatonConfig
  const ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton"), persist: false })
  opts.setup?.(ui)
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: opts.width ?? 120, height: opts.height ?? 36 },
  )
  const frame = async () => {
    await Bun.sleep(40)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  await frame()
  return {
    t,
    ui,
    frame,
    dispose() {
      ui.dispose()
      t.renderer.destroy()
    },
  }
}

describe("shared contract", () => {
  test("input.* keys go to the composer while typing; without one they do their global job", async () => {
    const got: string[] = []
    let take = true
    const m = await mountApp()
    m.ui.setComposerAction((id) => {
      got.push(id)
      return take
    })
    m.t.mockInput.pressKey("r", { ctrl: true })
    m.t.mockInput.pressKey("g", { ctrl: true })
    m.t.mockInput.pressKey("s", { ctrl: true })
    m.t.mockInput.pressKey("z", { ctrl: true })
    await m.frame()
    expect(got).toEqual(["input.historySearch", "input.editor", "input.stash", "input.undoClear"])
    expect(m.ui.overlay()).toBe(null)
    // the composer declines: ctrl+r opens the run history as before
    take = false
    m.t.mockInput.pressKey("r", { ctrl: true })
    await m.frame()
    expect(m.ui.overlay()).toBe("history")
    m.ui.setOverlay(null)
    await m.frame()
    // no composer registered at all: ctrl+s still opens settings
    m.ui.setComposerAction(undefined)
    m.t.mockInput.pressKey("s", { ctrl: true })
    await m.frame()
    expect(m.ui.overlay()).toBe("settings")
    m.dispose()
  })

  test("/streamer: masks the lead pane and the status bar at once, shows STREAMER, /streamer off restores", async () => {
    const m = await mountApp({ width: 130, height: 36 })
    // a !! shell run shows in the lead pane: its output carries an email, an IP and the home path
    m.ui.setShellRuns([
      {
        kind: "tool",
        id: "sh_test",
        toolKind: "execute",
        name: "Bash",
        title: "!! cat notes",
        status: "completed",
        input: { command: "cat notes" },
        output: `owner jane.doe@example.com at 10.20.30.40 in ${homedir()}/secret-project`,
        exitCode: 0,
        diffs: [],
        ts: Date.now(),
      } as never,
    ])
    let f = await m.frame()
    expect(f).toContain("jane.doe@example.com")
    expect(f).not.toContain("STREAMER")
    await m.t.mockInput.typeText("/streamer on")
    m.t.mockInput.pressEnter()
    f = await m.frame()
    expect(m.ui.prefs.streamer).toBe(true)
    expect(f).toContain("◉ STREAMER")
    expect(f).not.toContain("jane.doe")
    expect(f).not.toContain("10.20.30.40")
    expect(f).not.toContain(homedir())
    expect(f).toContain("•••@•••")
    await m.t.mockInput.typeText("/streamer off")
    m.t.mockInput.pressEnter()
    f = await m.frame()
    expect(m.ui.prefs.streamer).toBe(false)
    expect(f).toContain("jane.doe@example.com")
    expect(f).not.toContain("STREAMER")
    m.dispose()
  })

  test("ctrl+o toggles verbose, alt+t opens the todos popup", async () => {
    const m = await mountApp()
    expect(m.ui.prefs.verbose).toBe(false)
    m.t.mockInput.pressKey("o", { ctrl: true })
    await m.frame()
    expect(m.ui.prefs.verbose).toBe(true)
    m.t.mockInput.pressKey("t", { meta: true })
    const f = await m.frame()
    expect(m.ui.overlay()).toBe("todos")
    expect(f).toContain("Todos")
    m.dispose()
  })

  test("zoom.* commands reach the zoom view's handler", () => {
    const km = new Keymap()
    expect(km.resolve({ name: "]", sequence: "]" }, ["zoom", "global"])).toBe("zoom.nextTool")
    expect(km.resolve({ name: "[", sequence: "[" }, ["zoom", "global"])).toBe("zoom.prevTool")
    expect(km.resolve({ name: "e" }, ["zoom", "global"])).toBe("zoom.expandAll")
    expect(km.resolve({ name: "return" }, ["zoom", "global"])).toBe("zoom.toggleTool")
    expect(km.resolve({ name: "o", ctrl: true }, ["grid", "global"])).toBe("view.verbose")
    expect(km.resolve({ name: "r", ctrl: true }, ["grid", "global"])).toBe("history.open")
    expect(km.conflicts()).toEqual([])
  })

  test("new prefs come from config", () => {
    const ui = createUiState({
      run: live.state,
      config: BatonConfig.parse({ ui: { vim: true, syntax: false, verbose: true } }),
      theme: loadTheme("baton"),
      persist: false,
    })
    expect([ui.prefs.vim, ui.prefs.syntax, ui.prefs.verbose]).toEqual([true, false, true])
    ui.dispose()
  })
})

describe("status line", () => {
  test("status_command output becomes {custom}; {vim} follows the composer", async () => {
    const script = join(root, "status.js")
    writeFileSync(script, `const j = JSON.parse(await Bun.stdin.text()); console.log("\x1b[35mHELLO " + j.run.repo)`)
    const m = await mountApp({ ui: { status_left: "[{custom}] {vim}", status_command: `bun "${script}"`, status_command_interval_ms: 250, vim: true } })
    let f = ""
    const end = Date.now() + 15_000
    while (!f.includes("[HELLO ") && Date.now() < end) f = await m.frame()
    expect(f).toContain("[HELLO ")
    expect(f).toContain("INSERT")
    m.ui.setVimMode("normal")
    f = await m.frame()
    expect(f).toContain("NORMAL")
    m.dispose()
  })
})

describe("per-project UI", () => {
  test("project [ui] wins over saved runtime prefs; saved prefs win over global config", () => {
    const base = createUiState({
      run: live.state,
      config: BatonConfig.parse({ ui: { theme: "nord", layout: "grid" } }),
      theme: loadTheme("baton"),
      persist: false,
    }).prefs
    const { prefs, source } = layerPrefs({ ...base }, { theme: "dracula", layout: "wide", density: "compact" }, { theme: "nord" })
    expect(prefs.theme).toBe("nord")
    expect(source.theme).toBe("project")
    expect(prefs.layout).toBe("wide")
    expect(source.layout).toBe("you")
    // a project style pins its shapes too
    const styled = layerPrefs({ ...base }, { frame: "bar" }, { style: "modern" })
    expect(styled.prefs.frame).toBe(base.frame)
    expect(styled.source.frame).toBe("project")
  })

  test("project overrides come from .baton/config.toml and config.local.toml; ui.remember = project saves to .baton/ui.json", () => {
    const proj = mkdtempSync(join(tmpdir(), "baton-proj-"))
    mkdirSync(join(proj, ".baton"))
    writeFileSync(
      join(proj, ".baton", "config.toml"),
      `[ui]
theme = "nord"
layout = "list"
`,
    )
    writeFileSync(
      join(proj, ".baton", "config.local.toml"),
      `[ui]
layout = "wide"
`,
    )
    expect(projectUiOverrides(proj, {})).toEqual({ theme: "nord", layout: "wide" })
    expect(projectUiOverrides(proj, { BATON_UI__DENSITY: "compact" }).density).toBe("compact")
    savePrefs({ theme: "dracula" })
    savePrefs({ layout: "focus" }, proj)
    expect(existsSync(prefsPath(proj))).toBe(true)
    expect(loadPrefs(proj)).toEqual({ theme: "dracula", layout: "focus" })
    expect(loadPrefs()).toEqual({ theme: "dracula" })
  })
})

describe("context %", () => {
  test("only reported numbers count; the limit falls back to the model's window", () => {
    expect(contextLimit("claude-opus-5-5")).toBe(200_000)
    expect(contextLimit("unknown-thing")).toBeUndefined()
    // no estimate from session token totals: nothing reported, nothing shown
    expect(contextPct({ model: "sonnet", usage: { input: 100_000, cachedInput: 24_000 } })).toBeUndefined()
    // no reported window: no number (never one guessed from the model name)
    expect(contextPct({ model: "sonnet", usage: { input: 0, cachedInput: 0, contextTokens: 124_000 } })).toBeUndefined()
    expect(contextPct({ model: "x", usage: { input: 5, cachedInput: 0, contextTokens: 50, contextLimit: 200 } })).toBe(25)
    expect(contextPct({ usage: { input: 0, cachedInput: 0, contextPct: 140 } })).toBe(100)
    expect(contextPct({ model: "nope", usage: { input: 10, cachedInput: 0, contextTokens: 10 } })).toBeUndefined()
  })
})

describe("keys", () => {
  test("leader chords: <leader> p is ctrl+x then p; a wrong second key cancels", () => {
    const km = new Keymap({ "app.palette": ["ctrl+p", "<leader> p"] }, { leader: "ctrl+x" })
    expect(km.resolve({ name: "x", ctrl: true }, ["grid", "global"])).toBe(CHORD_PENDING)
    expect(km.pending).toBe("ctrl+x")
    expect(km.resolve({ name: "p" }, ["grid", "global"])).toBe("app.palette")
    expect(km.pending).toBeUndefined()
    expect(km.resolve({ name: "x", ctrl: true }, ["grid", "global"])).toBe(CHORD_PENDING)
    expect(km.resolve({ name: "q" }, ["grid", "global"])).toBeUndefined()
    expect(km.display("<leader> p")).toBe("ctrl+x p")
    // no leader: <leader> bindings are ignored, not bound to a literal "<leader>"
    expect(new Keymap({ "app.palette": "<leader> p" }).resolve({ name: "p" }, ["grid", "global"])).toBeUndefined()
    expect(km.usedBy("ctrl+p", "grid")).toEqual(["app.palette"])
  })

  test("the chord shows in the hint bar and runs its command", async () => {
    const m = await mountApp({ ui: { leader: "ctrl+x" }, setup: (ui) => ui.setKeys({ "costs.open": "<leader> c" }, "ctrl+x") })
    m.ui.setFocus({ kind: "agent", agentId: "none" })
    m.t.mockInput.pressKey("x", { ctrl: true })
    const f = await m.frame()
    expect(f).toContain("ctrl+x …")
    expect(f).toContain("Costs")
    m.t.mockInput.pressKey("c")
    await m.frame()
    expect(m.ui.overlay()).toBe("costs")
    m.dispose()
  })

  test("keybinding editor: rebind, add, unbind, reset — written to [keys] and applied live", async () => {
    const m = await mountApp({ width: 130, height: 40 })
    const cfg = () => (existsSync(join(root, ".baton", "config.toml")) ? readFileSync(join(root, ".baton", "config.toml"), "utf8") : "")
    m.ui.setOverlay("settings")
    await m.frame()
    expect(m.ui.overlay()).toBe("settings")
    m.t.mockInput.pressTab() // sections
    m.t.mockInput.pressArrow("up") // wraps to the last section: Keys
    m.t.mockInput.pressArrow("right")
    let f = await m.frame()
    expect(f).toContain("Keys")
    expect(f).toContain("Command palette")
    // first row = Command palette: enter, then the new key
    m.t.mockInput.pressEnter()
    f = await m.frame()
    expect(f).toContain("press a key")
    m.t.mockInput.pressKey("u", { ctrl: true })
    await m.frame()
    expect(m.ui.keymap.keysFor("app.palette")).toEqual(["ctrl+u"])
    expect(cfg()).toMatch(/\[keys\][\s\S]*"app\.palette" = \[\s*"ctrl\+u"\s*\]/)
    // a: add a second key, which clashes with the costs overlay
    m.t.mockInput.pressKey("a")
    await m.frame()
    m.t.mockInput.pressKey("e", { ctrl: true })
    f = await m.frame()
    expect(m.ui.keymap.keysFor("app.palette")).toEqual(["ctrl+u", "ctrl+e"])
    expect(f).toContain("costs.open")
    // backspace unbinds, r resets to the default
    m.t.mockInput.pressBackspace()
    await m.frame()
    expect(m.ui.keymap.keysFor("app.palette")).toEqual([])
    m.t.mockInput.pressKey("r")
    await m.frame()
    expect(m.ui.keymap.keysFor("app.palette")).toEqual(["ctrl+p", "ctrl+k"])
    expect(cfg()).not.toContain("app.palette")
    m.dispose()
  })
})

describe("theme picker", () => {
  test("filter by typing, dark/light tabs, code and diff sample", async () => {
    const m = await mountApp({ width: 130, height: 40 })
    m.ui.setOverlay("theme")
    let f = await m.frame()
    expect(f).toContain("type to filter")
    expect(f).toContain("export function")
    expect(f).toContain("src/auth.ts")
    for (const ch of "nord") m.t.mockInput.pressKey(ch)
    f = await m.frame()
    expect(f).toContain("filter: nord")
    expect(m.ui.theme().name).toContain("nord")
    m.t.mockInput.pressBackspace()
    m.t.mockInput.pressBackspace()
    m.t.mockInput.pressBackspace()
    m.t.mockInput.pressBackspace()
    m.t.mockInput.pressTab() // dark
    m.t.mockInput.pressTab() // light
    f = await m.frame()
    expect(m.ui.theme().appearance).toBe("light")
    m.t.mockInput.pressEscape()
    await m.frame()
    expect(m.ui.overlay()).toBe(null)
    expect(m.ui.theme().name).toBe("baton")
    m.dispose()
  })

  test("filterThemes and /theme export", () => {
    const list = [{ name: "nord", appearance: "dark" as const }, { name: "nord-light", appearance: "light" as const }, { name: "baton" }]
    expect(filterThemes(list, "NORD", "all").map((t) => t.name)).toEqual(["nord", "nord-light"])
    expect(filterThemes(list, "", "dark").map((t) => t.name)).toEqual(["nord", "baton"])
    expect(filterThemes(list, "", "light").map((t) => t.name)).toEqual(["nord-light"])
    const proj = mkdtempSync(join(tmpdir(), "baton-export-"))
    const a = exportThemeFile(loadTheme("nord"), proj)
    const b = exportThemeFile(loadTheme("nord"), proj)
    expect(a.name).toBe("nord-custom")
    expect(b.name).toBe("nord-custom-2")
    const file = JSON.parse(readFileSync(a.path, "utf8"))
    expect(file.theme.syntaxKeyword).toMatch(/^#/)
    // the exported file loads back as the same colours
    const back = loadTheme("nord-custom", { dirs: { project: join(proj, ".baton", "themes"), opencode: false } })
    expect(back.text).toBe(loadTheme("nord").text)
    expect(back.appearance).toBe("dark")
  })
})

describe("cards", () => {
  test("card_header, card_status and the new card_fields", async () => {
    const g = await client.spawn({ adapter: "mock", name: "carded", options: { speed: 0, steps: [] } })
    const a = live.state.agents.get(g.agentId)!
    a.planEntries = [
      { content: "Write docs", status: "in_progress" },
      { content: "Ship", status: "pending" },
    ]
    const m = await mountApp({
      width: 140,
      height: 40,
      ui: { card_header: "{name} ~ {adapter}", card_status: "todo {todo}", card_fields: ["elapsed", "todo"] },
    })
    const f = await m.frame()
    if (process.env.BATON_PRINT) console.log(f)
    expect(f).toContain("carded ~ mock")
    expect(f).toContain("todo ▸ Write docs · 0/2")
    expect(f).toMatch(/elapsed: \d+s/)
    m.dispose()
    await client.kill(g.agentId)
  })
})

describe("hint bar", () => {
  test("auto retires a hint after 3 uses; always keeps it; never hides the bar", async () => {
    expect(hintShows("auto", { "settings.open": 3 }, "settings.open")).toBe(false)
    expect(hintShows("auto", { "settings.open": 2 }, "settings.open")).toBe(true)
    expect(hintShows("always", { "settings.open": 9 }, "settings.open")).toBe(true)
    expect(hintShows("auto", {}, undefined)).toBe(true)
    expect(BatonConfig.parse({ ui: { hints: false } }).ui.hints).toBe("never")
    expect(BatonConfig.parse({ ui: { hints: true } }).ui.hints).toBe("auto")
    const m = await mountApp({ width: 170 })
    const hintRow = async () => (await m.frame()).split("\n").at(-3) ?? ""
    expect(await hintRow()).toContain("settings")
    for (let i = 0; i < 3; i++) m.ui.noteUse("settings.open")
    expect(await hintRow()).not.toContain("settings")
    expect(await hintRow()).toContain("palette")
    m.dispose()
    const n = await mountApp({ ui: { hints: "never" } })
    expect(await n.frame()).not.toContain("shift+tab autonomy")
    n.dispose()
  })

  test("contextual modes: vim normal, history search, completion", async () => {
    const m = await mountApp({ ui: { vim: true } })
    m.ui.setVimMode("normal")
    let f = await m.frame()
    expect(f).toContain("dd delete line")
    m.ui.setVimMode("insert")
    m.ui.setInputMode("history")
    f = await m.frame()
    expect(f).toContain("older match")
    m.ui.setInputMode(undefined)
    m.ui.setInput("/the")
    f = await m.frame()
    expect(f).toContain("tab complete")
    m.dispose()
  })
})

describe("onboarding", () => {
  test("doctorChecks: marks and fix-it keys", () => {
    const checks = doctorChecks({
      env: { TERM_PROGRAM: "WezTerm" },
      platform: "linux",
      has: (c) => c !== "git",
      layers: [{ name: "global", path: "/x/config.toml" }],
      errors: ["config ui.fps: too big — ignored"],
      untrusted: [{ path: "plugins" }],
      initialized: false,
      adapters: [
        { id: "claude", displayName: "Claude", installed: true, version: "2.1", auth: "ok" },
        { id: "codex", displayName: "Codex", installed: true, auth: "missing", authHint: "run `codex login`" },
        { id: "gemini", displayName: "Gemini", installed: false, auth: "unknown" },
      ],
    })
    const by = (re: RegExp) => checks.find((c) => re.test(c.text))
    expect(by(/COLORTERM/)?.fix).toMatchObject({ kind: "copy", value: "export COLORTERM=truecolor" })
    expect(by(/git is not on PATH/)?.level).toBe("bad")
    expect(by(/claude v2.1 · logged in/)?.level).toBe("ok")
    expect(by(/codex · not logged in/)?.fix).toMatchObject({ kind: "copy", value: "codex login" })
    expect(checks.some((c) => c.text.includes("gemini"))).toBe(false)
    expect(by(/not set up/)?.fix?.kind).toBe("init")
    expect(by(/held back/)?.fix?.value).toBe("baton trust")
    expect(by(/not connected/)?.group).toBe("Daemon")
  })

  test("snapshot diff and restore", () => {
    const dir = mkdtempSync(join(tmpdir(), "baton-snap-"))
    mkdirSync(join(dir, ".baton"))
    writeFileSync(join(dir, "AGENTS.md"), "a\nb\n")
    const before = snapshotFiles(dir)
    writeFileSync(join(dir, "AGENTS.md"), "a\nc\n")
    writeFileSync(join(dir, ".baton", "config.toml"), "[ui]\n")
    const changes = snapshotDiff(before, snapshotFiles(dir))
    expect(changes.map((c) => [c.file, c.kind])).toEqual([
      ["AGENTS.md", "changed"],
      [".baton/config.toml", "created"],
    ])
    expect(changes[0]!.lines).toEqual(["  a", "- b", "+ c"])
    restoreFiles(dir, before)
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe("a\nb\n")
    expect(existsSync(join(dir, ".baton", "config.toml"))).toBe(false)
    expect(lineDiff("", "x")).toEqual(["+ x"])
  })

  test("/doctor opens the checks modal", async () => {
    const m = await mountApp({ width: 120, height: 40 })
    m.ui.setInput("")
    m.ui.setOverlay("doctor")
    let f = ""
    const end = Date.now() + 10_000
    while (!f.includes("Agents") && Date.now() < end) f = await m.frame()
    expect(f).toContain("Doctor")
    expect(f).toContain("Terminal")
    expect(f).toContain("Config")
    expect(f).toContain("Daemon")
    m.t.mockInput.pressEscape()
    await m.frame()
    expect(m.ui.overlay()).toBe(null)
    m.dispose()
  })

  test("/init shows what it wrote; discard puts the files back, keep keeps them", async () => {
    // a stand-in for `baton init`: writes AGENTS.md and a config
    const script = join(root, "fake-init.js")
    writeFileSync(
      script,
      `const fs = require("node:fs"); fs.mkdirSync(".baton", { recursive: true }); fs.writeFileSync("AGENTS.md", "# Agents\\n"); fs.writeFileSync(".baton/config.toml", "[orchestrator]\\nagent = \\"mock\\"\\n")`,
    )
    const configBefore = existsSync(join(root, ".baton", "config.toml")) ? readFileSync(join(root, ".baton", "config.toml"), "utf8") : undefined
    const run = async (key: string) => {
      const ui = createUiState({
        client,
        run: live.state,
        config: (await client.call("config.get", {})).config as BatonConfig,
        theme: loadTheme("baton"),
        persist: false,
      })
      const t = await testRender(
        () => (
          <UiContext.Provider value={ui}>
            <InitOverlay command={[process.execPath, script]} onClose={() => ui.setOverlay(null)} />
          </UiContext.Provider>
        ),
        { width: 110, height: 36 },
      )
      let f = ""
      const end = Date.now() + 15_000
      while (!f.includes("k keep") && Date.now() < end) {
        await Bun.sleep(50)
        await t.renderOnce()
        f = t.captureCharFrame()
      }
      expect(f).toContain("AGENTS.md")
      expect(f).toContain("+ # Agents")
      t.mockInput.pressKey(key)
      await Bun.sleep(30)
      ui.dispose()
      t.renderer.destroy()
    }
    await run("d")
    expect(existsSync(join(root, "AGENTS.md"))).toBe(false)
    expect(existsSync(join(root, ".baton", "config.toml")) ? readFileSync(join(root, ".baton", "config.toml"), "utf8") : undefined).toBe(configBefore)
    await run("k")
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe("# Agents\n")
    rmSync(join(root, "AGENTS.md"))
    if (configBefore === undefined) rmSync(join(root, ".baton", "config.toml"))
    else writeFileSync(join(root, ".baton", "config.toml"), configBefore)
  })

  test("tips rotate and the palette stays as the last line", async () => {
    expect(tipAt(0, 0)).toBe(0)
    expect(tipAt(0, 20_000)).toBe(1)
    expect(tipAt(TIPS.length - 1, 20_000)).toBe(0)
    const m = await mountApp()
    const f = await m.frame()
    expect(f).toMatch(/tip {2}\S/)
    expect(f).toContain("for everything else")
    m.dispose()
  })
})

describe("spinner", () => {
  test("a spinner table becomes your own spinner; spinner_color takes a token or hex", () => {
    const cfg = BatonConfig.parse({ ui: { spinner: { frames: ["◐", "◓", "◑", "◒"], interval: 120 }, spinner_color: "accent" } })
    expect(cfg.ui.spinner).toBe("custom")
    expect(cfg.ui.spinner_frames).toEqual(["◐", "◓", "◑", "◒"])
    expect(spinnerOf(cfg.ui.spinner, cfg.ui)).toEqual({ frames: ["◐", "◓", "◑", "◒"], interval: 120 })
    expect(spinnerOf("moon", cfg.ui).frames.length).toBeGreaterThan(1)
    expect(spinnerOf("custom", {}).frames).toEqual(spinnerOf("star", {}).frames)
    const t = loadTheme("baton")
    expect(withSpinnerColor(t, "accent").spinner).toBe(t.accent)
    expect(withSpinnerColor(t, "#ABCDEF").spinner).toBe("#abcdef")
    expect(withSpinnerColor(t, "nope").spinner).toBe(t.spinner)
    const ui = createUiState({ run: live.state, config: cfg, theme: t, persist: false })
    expect(ui.spinnerFrames()).toEqual(["◐", "◓", "◑", "◒"])
    expect(ui.theme().spinner).toBe(t.accent)
    ui.dispose()
  })
})

describe("composer modes reach the chrome", () => {
  test("vim normal mode shows in {vim} and the hint bar; ctrl+r shows the history-search hints", async () => {
    const m = await mountApp({ width: 160, ui: { vim: true, status_left: "mode {vim}" } })
    let f = await m.frame()
    expect(f).toContain("mode INSERT")
    m.t.mockInput.pressEscape()
    f = await m.frame()
    expect(m.ui.vimMode()).toBe("normal")
    expect(f).toContain("mode NORMAL")
    expect(f).toContain("dd delete line")
    m.t.mockInput.pressKey("i")
    await m.frame()
    expect(m.ui.vimMode()).toBe("insert")
    // something in the history to search
    for (const ch of "/layout grid") m.t.mockInput.pressKey(ch)
    await m.frame()
    m.t.mockInput.pressEnter()
    await m.frame()
    m.t.mockInput.pressKey("r", { ctrl: true })
    f = await m.frame()
    expect(m.ui.inputMode()).toBe("history")
    expect(f).toContain("older match")
    m.dispose()
  })
})
