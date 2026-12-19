/**
 * Command palette previews: what merge / kill / autonomy / fork / reject would do, read from a real
 * daemon running mock agents in git worktrees (and nothing changed by reading), plus the palette
 * drawn with its preview pane at 120×40 and without it at 80×24.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { BatonConfig, RunState } from "@batonsh/kernel"
import { BatonClient, type LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { CommandPalette, type PaletteItem, PREVIEW_DELAY_MS } from "./components/Overlays.tsx"
import { UiContext } from "./context.ts"
import { extraPaletteItems, previewFor } from "./palette-items.ts"
import { agentDoc, autonomyDoc, forkDoc, hunkDoc, mergeDoc, type PreviewDoc } from "./palette-preview.ts"
import { createUiState, type UiState } from "./state.ts"
import { teamRun } from "./team-fixture.ts"

// the daemon hook starts a daemon and two worktrees (several git calls each): 5 s is too tight on a busy machine
setDefaultTimeout(30_000)

const text = (d: PreviewDoc) => [d.title, ...d.rows.map((r) => ("segs" in r ? r.segs.map((s) => s.text).join("") : r.text))].join("\n")
const sh = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  })
async function until(pred: () => boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(15)
  }
}

beforeAll(() => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_NO_WELCOME = "1"
})

describe("previews from the daemon (mock adapter)", () => {
  let d: Daemon
  let client: BatonClient
  let live: LiveRun
  let ui: UiState
  let fixer: string
  let other: string
  const dirs = { global: join(tmpdir(), "no-themes") }

  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "baton-palette-"))
    sh(root, "init", "-q", "-b", "main")
    writeFileSync(join(root, "app.ts"), "export const greeting = 'helo'\n")
    sh(root, "add", "-A")
    sh(root, "commit", "-q", "-m", "init")
    d = await startDaemon({
      projectRoot: root,
      ephemeral: true,
      socketPath: join(root, "p.sock"),
      overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { review: "off" } },
    })
    client = await BatonClient.open(d.socketPath)
    live = await client.live()
    const a = await client.spawn({ adapter: "mock", name: "fixer", label: "typo", options: { speed: 0 } })
    const b = await client.spawn({ adapter: "mock", name: "rival", options: { speed: 0 } })
    fixer = a.agentId
    other = b.agentId
    writeFileSync(join(live.state.workspaces.get(fixer)!.path, "app.ts"), "export const greeting = 'hello'\n")
    writeFileSync(join(live.state.workspaces.get(other)!.path, "app.ts"), "export const greeting = 'hi there'\n")
    await d.runtime.collab.refresh(fixer)
    await d.runtime.collab.refresh(other)
    await until(() => (live.state.workspaces.get(fixer)?.files.length ?? 0) === 1 && (live.state.workspaces.get(other)?.files.length ?? 0) === 1)
    const config = (await client.call("config.get", {})).config as never
    ui = createUiState({ client, run: live.state, config, theme: loadTheme("baton"), persist: false })
  })
  afterAll(async () => {
    ui?.dispose()
    await live?.stop()
    client?.close()
    await d?.stop()
  })

  const load = async (id: string) => {
    const fn = previewFor(ui, id, dirs)
    expect(fn).toBeDefined()
    return text(await fn!(new AbortController().signal))
  }

  test("merge: files and stat, house rules, predicted conflicts, the commit message", async () => {
    const before = d.runtime.store.query({ runId: d.runtime.runId }).length
    const s = await load(`merge:${fixer}`)
    expect(s).toContain("Merge fixer")
    expect(s).toContain("1 file  +1 −1")
    expect(s).toContain("app.ts +1 −1")
    expect(s).toContain("House rules: none configured")
    expect(s).toContain("Conflicts with rival: app.ts")
    expect(s).toContain("baton: fixer — typo")
    // reading changed nothing: no event, the file still unmerged
    expect(d.runtime.store.query({ runId: d.runtime.runId }).length).toBe(before)
    expect(live.state.workspaces.get(fixer)?.merge).toBeUndefined()
  })

  test("kill / sleep / message: state, delivery, and the worktree that stays", async () => {
    const kill = await load(`kill:${fixer}`)
    expect(kill).toContain("Kill fixer")
    expect(kill).toContain("1 unmerged file: stopping keeps the worktree")
    const msg = await load(`msg:${fixer}`)
    expect(msg).toContain("It's idle: your message starts a new turn.")
    const sleep = await load(`sleep:${fixer}`)
    expect(sleep).toContain("Closes the session to free memory")
    expect(d.runtime.agents.get(fixer)?.sleeping).toBeUndefined()
  })

  test("autonomy: what the new level auto-approves and who switches", async () => {
    const yolo = await load("autonomy:yolo")
    expect(yolo).toContain("Autonomy: YOLO")
    expect(yolo).toMatch(/risky commands \(git push, rm -rf\)\s+auto-approved/)
    const ask = await load("autonomy:ask")
    expect(ask).toMatch(/file edits\s+asks you/)
    expect(ask).toMatch(/reads and searches\s+auto-approved/)
    const normal = await load("autonomy:normal")
    expect(normal).toContain("This is the current level: nothing changes.")
    expect(d.runtime.autonomy).toBe("normal")
  })

  test("fork: which workers, native or summary, from which event", async () => {
    const items = extraPaletteItems(ui, { submit: () => {}, toast: () => {} })
    const fork = items.find((i) => i.id.startsWith("fork:now:"))
    expect(fork).toBeDefined()
    const s = text(await fork!.preview!(new AbortController().signal))
    expect(s).toContain(`From event #${live.state.lastSeq}`)
    expect(s).toContain("2 new workers")
    expect(s).toContain("fixer-fork ← fixer (mock) from a transcript summary")
    expect(s).toContain("rival-fork ← rival (mock)")
    expect(d.runtime.state.workers().some((w) => w.name.endsWith("-fork"))).toBe(false)
  })

  test("reject hunk: the hunk that would be reverted, and running it reverts exactly that", async () => {
    const toasts: string[] = []
    const items = extraPaletteItems(ui, { submit: () => {}, toast: (m) => void toasts.push(m) })
    const rej = items.find((i) => i.id === `reject:${other}:app.ts`)!
    const s = text(await rej.preview!(new AbortController().signal))
    expect(s).toContain("Reverts this hunk in rival's worktree (hunk 1 of 1)")
    expect(s).toContain("-export const greeting = 'helo'")
    expect(s).toContain("+export const greeting = 'hi there'")
    rej.run()
    await until(() => toasts.length > 0)
    expect(toasts).toEqual(["rejected a hunk in app.ts — reverted in rival's worktree"])
    expect(readFileSync(join(live.state.workspaces.get(other)!.path, "app.ts"), "utf8")).toContain("greeting = 'helo'")
  })
})

describe("the palette with its preview pane", () => {
  const doc: PreviewDoc = mergeDoc("codex-1", {
    mode: "worktree",
    branch: "baton/codex-1",
    files: [
      { path: "src/auth.ts", added: 12, removed: 3 },
      { path: "src/auth.test.ts", added: 40, removed: 0 },
    ],
    added: 52,
    removed: 3,
    message: "baton: codex-1 — auth tests",
    rules: "broken",
    violations: ["src/auth.test.ts: over the 30-line limit"],
    conflicts: [{ with: "claude-1", files: ["src/auth.ts"] }],
  })
  const items = (ran: string[]): PaletteItem[] => [
    { id: "merge:x", label: "Merge: codex-1", run: () => ran.push("merge"), preview: () => doc },
    { id: "kill:x", label: "Kill: codex-1", run: () => ran.push("kill") },
    { id: "theme", label: "Choose theme…", keys: "ctrl+t", run: () => ran.push("theme") },
  ]
  async function mount(width: number, height: number, ran: string[] = []) {
    const st = new RunState()
    for (const e of teamRun()) st.apply(e)
    const config = BatonConfig.parse({ ui: { icons: "ascii", hints: "never", animations: false } })
    const ui = createUiState({ run: st, config, theme: loadTheme("baton", { appearance: "dark" }), persist: false })
    let closed = 0
    const t = await testRender(
      () => (
        <UiContext.Provider value={ui}>
          <CommandPalette items={items(ran)} onClose={() => closed++} />
        </UiContext.Provider>
      ),
      { width, height },
    )
    const frame = async () => {
      await Bun.sleep(PREVIEW_DELAY_MS + 40)
      await t.renderOnce()
      return t.captureCharFrame()
    }
    return {
      t,
      frame,
      closed: () => closed,
      dispose: () => {
        ui.dispose()
        t.renderer.destroy()
      },
    }
  }

  test("120×40: the preview sits beside the list; tab hides it; enter runs", async () => {
    const ran: string[] = []
    const m = await mount(120, 40, ran)
    let f = await m.frame()
    expect(f).toContain("Merge codex-1")
    expect(f).toContain("Conflicts with claude-1: src/auth.ts")
    expect(f).toContain("baton: codex-1 — auth tests")
    expect(f).toContain("tab hide preview")
    expect(f).toMatchSnapshot()
    m.t.mockInput.pressArrow("down")
    f = await m.frame()
    expect(f).toContain("No preview for this entry")
    m.t.mockInput.pressTab()
    f = await m.frame()
    expect(f).not.toContain("No preview for this entry")
    expect(f).toContain("tab show preview")
    m.t.mockInput.pressArrow("up")
    m.t.mockInput.pressEnter()
    await m.frame()
    expect(ran).toEqual(["merge"])
    expect(m.closed()).toBe(1)
    m.dispose()
  })

  test("80×24: too narrow, the preview hides", async () => {
    const m = await mount(80, 24)
    const f = await m.frame()
    expect(f).toContain("Merge: codex-1")
    expect(f).not.toContain("baton: codex-1 — auth tests")
    expect(f).not.toContain("preview")
    expect(f).toMatchSnapshot()
    m.dispose()
  })

  test("a newer selection cancels the older load", async () => {
    const signals: AbortSignal[] = []
    const slow: PaletteItem[] = ["a", "b"].map((id) => ({
      id,
      label: `Item ${id}`,
      run: () => {},
      preview: (signal) => {
        signals.push(signal)
        return new Promise<PreviewDoc>((r) => setTimeout(() => r({ title: `done ${id}`, rows: [] }), 300))
      },
    }))
    const st = new RunState()
    const ui = createUiState({ run: st, config: BatonConfig.parse({}), theme: loadTheme("baton"), persist: false })
    const t = await testRender(
      () => (
        <UiContext.Provider value={ui}>
          <CommandPalette items={slow} onClose={() => {}} />
        </UiContext.Provider>
      ),
      { width: 120, height: 40 },
    )
    await Bun.sleep(PREVIEW_DELAY_MS + 30)
    t.mockInput.pressArrow("down")
    await Bun.sleep(PREVIEW_DELAY_MS + 400)
    await t.renderOnce()
    const f = t.captureCharFrame()
    expect(signals[0]?.aborted).toBe(true)
    expect(f).toContain("done b")
    expect(f).not.toContain("done a")
    ui.dispose()
    t.renderer.destroy()
  })
})

test("pure docs: shared workspace, busy agent that queues, pending autonomy, empty fork, missing hunk", () => {
  expect(text(mergeDoc("x", { mode: "shared", files: [], added: 0, removed: 0, message: "", rules: "none", violations: [], conflicts: [] }))).toContain(
    "already there",
  )
  const busy = text(
    agentDoc("message", {
      name: "gem",
      status: "busy",
      running: true,
      busy: true,
      sleeping: false,
      delivery: "queue",
      canSteer: false,
      queuedInputs: 2,
      inbox: 0,
      background: 0,
      processes: [],
    }),
  )
  expect(busy).toContain("2 messages from you not delivered yet")
  expect(busy).toContain("It will queue")
  const kill = text(
    agentDoc("kill", {
      name: "gem",
      status: "busy",
      running: true,
      busy: true,
      sleeping: false,
      delivery: "queue",
      canSteer: false,
      queuedInputs: 0,
      inbox: 1,
      background: 0,
      processes: [{ pid: 4242, name: "node", rss: 200 * 1048576 }],
    }),
  )
  expect(kill).toContain("Ends the turn in progress")
  expect(kill).toContain("Undelivered messages are dropped.")
  expect(kill).toContain("4242  node  200 MB")
  const auto = text(
    autonomyDoc("auto", "blurb", {
      mode: "auto",
      current: "normal",
      live: [],
      pending: ["gem"],
      unchanged: [],
      decided: [{ agent: "gem", title: "Bash(ls)", decision: "allow" }],
      rules: [],
    }),
  )
  expect(auto).toContain("gem: Bash(ls) → approved now")
  expect(auto).toContain("Keep their sandbox until restarted: gem")
  expect(text(forkDoc({ seq: 3, agents: [] }))).toContain("nothing would start")
  expect(text(hunkDoc("a", "x.ts", ""))).toContain("No hunk 1 in x.ts")
})
