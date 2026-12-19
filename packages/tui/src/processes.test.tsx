/** The process view (/ps): pure helpers, the rendered view, ending a process, streamer masking. */
import { afterEach, expect, test } from "bun:test"
import { BatonConfig, RunState } from "@batonsh/kernel"
import type { ProcessesSnapshot } from "@batonsh/protocol"
import type { BatonClient } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { LOCAL_COMMANDS } from "./completion.ts"
import { ProcessesView } from "./components/Processes.tsx"
import { UiContext } from "./context.ts"
import { DEFAULT_COMMANDS } from "./keymap.ts"
import { fmtAge, PS_POLL_MS, psRows, setPsFilter } from "./processes.ts"
import { createUiState } from "./state.ts"
import { teamRun } from "./team-fixture.ts"

const MB = 1024 ** 2
const NOW = Date.now()

const SNAP: ProcessesSnapshot = {
  at: 1,
  agents: [
    {
      agentId: "a1",
      name: "codex-1",
      status: "busy",
      cliRss: 500 * MB,
      procs: [
        { pid: 4410, ppid: 4400, name: "node", rss: 900 * MB, cpu: 12.5, started: NOW - 5 * 60_000, ports: [3000], cmd: "node server.js --port 3000" },
        { pid: 4404, ppid: 4400, name: "python", rss: 150 * MB, started: NOW - 20_000, cmd: "python -m http.server" },
      ],
    },
    { agentId: "a2", name: "claude-2", status: "ready", cliRss: 300 * MB, procs: [] },
  ],
}

const disposers: (() => void)[] = []
afterEach(() => {
  setPsFilter(undefined)
  for (const d of disposers.splice(0)) d()
})

async function mount(client: Partial<BatonClient>) {
  const st = new RunState()
  for (const e of teamRun()) st.apply(e)
  const ui = createUiState({
    run: st,
    config: BatonConfig.parse({ ui: { icons: "ascii" } }),
    theme: loadTheme("baton", { appearance: "dark" }),
    persist: false,
    client: client as BatonClient,
  })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <ProcessesView onClose={() => {}} />
      </UiContext.Provider>
    ),
    { width: 120, height: 24 },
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

test("fmtAge and rows: only processes are selectable, never an agent header", () => {
  expect(fmtAge(20_000)).toBe("20s")
  expect(fmtAge(5 * 60_000)).toBe("5m")
  expect(fmtAge(3 * 3600_000)).toBe("3h")
  expect(fmtAge(3 * 86400_000)).toBe("3d")
  expect(psRows(SNAP).map((r) => r.pid)).toEqual([4410, 4404])
  expect(psRows(undefined)).toEqual([])
  expect(PS_POLL_MS).toBeGreaterThanOrEqual(10_000)
})

test("/ps, /processes and the zoom key are registered", () => {
  expect("ps" in LOCAL_COMMANDS && "processes" in LOCAL_COMMANDS).toBe(true)
  expect(DEFAULT_COMMANDS.find((c) => c.id === "zoom.processes")?.context).toBe("zoom")
})

test("lists pid, command, memory, cpu, age and port per agent; the agent's CLI is not a row", async () => {
  const calls: { method: string; params: unknown }[] = []
  const m = await mount({
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      return SNAP
    },
  } as unknown as Partial<BatonClient>)
  const f = await m.frame()
  expect(calls[0]).toEqual({ method: "processes.list", params: { watch: true } })
  expect(f).toContain("codex-1")
  expect(f).toContain("4410")
  expect(f).toContain("900 MB")
  expect(f).toContain("13%")
  expect(f).toContain("5m")
  expect(f).toContain(":3000")
  expect(f).toContain("node server.js --port 3000")
  expect(f).toContain("its CLI 500 MB, not listed")
  expect(f).toContain("nothing running below its CLI")
})

test("an agent filter is passed to the daemon", async () => {
  setPsFilter("codex-1")
  const calls: { method: string; params: unknown }[] = []
  const m = await mount({
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      return SNAP
    },
  } as unknown as Partial<BatonClient>)
  await m.frame()
  expect(calls[0]?.params).toEqual({ watch: true, agent: "codex-1" })
})

test("k asks first; y ends that process tree through process.kill, any other key cancels", async () => {
  const calls: { method: string; params: unknown }[] = []
  const m = await mount({
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === "process.kill") return { ok: true, name: "node" }
      return SNAP
    },
  } as unknown as Partial<BatonClient>)
  await m.frame()
  m.t.mockInput.pressKey("k")
  const f = await m.frame()
  expect(f).toContain("End node (pid 4410, 900 MB) and its children in codex-1's tree?")
  m.t.mockInput.pressKey("n")
  await m.frame()
  expect(calls.some((c) => c.method === "process.kill")).toBe(false)
  m.t.mockInput.pressArrow("down")
  await m.frame()
  m.t.mockInput.pressKey("k")
  await m.frame()
  m.t.mockInput.pressKey("y")
  await m.frame()
  await m.frame()
  expect(calls.find((c) => c.method === "process.kill")?.params).toEqual({ agentId: "a1", pid: 4404 })
})

test("streamer mode masks the command line", async () => {
  const snap: ProcessesSnapshot = {
    ...SNAP,
    agents: [
      { ...(SNAP.agents[0] as ProcessesSnapshot["agents"][number]), procs: [{ pid: 9, ppid: 1, name: "node", rss: MB, cmd: "node run.js mail=a@b.io" }] },
    ],
  }
  const m = await mount({ call: async () => snap } as unknown as Partial<BatonClient>)
  m.ui.setPrefs("streamer", true)
  const f = await m.frame()
  expect(f).not.toContain("a@b.io")
  expect(f).toContain("node run.js")
  m.ui.setPrefs("streamer", false)
})
