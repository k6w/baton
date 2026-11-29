/** The memory view (/mem): pure helpers, the rendered view, and its actions against a fake client. */
import { afterEach, expect, test } from "bun:test"
import { BatonConfig, RunState } from "@batonsh/kernel"
import type { ResourcesSnapshot } from "@batonsh/protocol"
import type { BatonClient } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { cardValues } from "./card-fields.ts"
import { MemoryView } from "./components/Memory.tsx"
import { renderTemplate } from "./components/StatusBar.tsx"
import { UiContext } from "./context.ts"
import { DEFAULT_COMMANDS } from "./keymap.ts"
import { fmtMem, MemoryPoller, memoryInUse, memPressure, memRows, memSpark } from "./memory.ts"
import { createUiState } from "./state.ts"
import { teamRun } from "./team-fixture.ts"

const MB = 1024 ** 2
const GIB = 1024 ** 3

const SNAP: ResourcesSnapshot = {
  at: 1,
  free: 5 * GIB,
  total: 14 * GIB,
  minFreeGib: 1.5,
  daemon: 120 * MB,
  baton: 120 * MB + 1900 * MB + 300 * MB,
  agents: [
    {
      agentId: "a1",
      name: "codex-1",
      status: "busy",
      rss: 1900 * MB,
      count: 5,
      top: [
        { pid: 4410, name: "msedge", rss: 900 * MB },
        { pid: 4400, name: "codex", rss: 500 * MB, root: true },
        { pid: 4402, name: "node", rss: 300 * MB },
        { pid: 4404, name: "python", rss: 150 * MB },
        { pid: 4405, name: "uv", rss: 50 * MB },
      ],
      history: [1200 * MB, 1500 * MB, 1900 * MB],
    },
    {
      agentId: "a2",
      name: "claude-2",
      status: "ready",
      rss: 300 * MB,
      count: 1,
      top: [{ pid: 5500, name: "claude", rss: 300 * MB, root: true }],
      history: [300 * MB],
    },
    { agentId: "a3", name: "sleepy", status: "sleeping", rss: 0, count: 0, top: [], history: [], noProcess: true },
  ],
}

test("fmtMem, memSpark, memPressure", () => {
  expect(fmtMem(340 * MB)).toBe("340 MB")
  expect(fmtMem(1.24 * GIB)).toBe("1.2 GB")
  expect(fmtMem(12.4 * GIB)).toBe("12 GB")
  expect(fmtMem(0)).toBe("0 MB")
  expect(memSpark([1, 2, 4, 8], 6)).toBe("  ▂▃▅█")
  expect(memSpark([], 3)).toBe("   ")
  expect(memPressure({ free: 5 * GIB, minFreeGib: 1.5 })).toBe("ok")
  expect(memPressure({ free: 2 * GIB, minFreeGib: 1.5 })).toBe("low")
  expect(memPressure({ free: 1 * GIB, minFreeGib: 1.5 })).toBe("critical")
  expect(memPressure({ free: 0, minFreeGib: 0 })).toBe("ok")
})

test("memRows: each agent then its biggest processes (at most 4)", () => {
  const rows = memRows(SNAP)
  expect(rows.map((r) => (r.kind === "agent" ? r.agentId : r.pid))).toEqual(["a1", 4410, 4400, 4402, 4404, "a2", 5500, "a3"])
})

test("memoryInUse: {mem} in a template or card field mem", () => {
  const ui = BatonConfig.parse({}).ui
  expect(memoryInUse(ui)).toBe(false)
  expect(memoryInUse({ ...ui, status_right: "{cost} · {mem}" })).toBe(true)
  expect(memoryInUse({ ...ui, card_fields: ["model", "mem"] })).toBe(true)
})

test("alt+m is bound to mem.open and to nothing else", () => {
  const owners = DEFAULT_COMMANDS.filter((c) => c.keys.includes("alt+m"))
  expect(owners.map((c) => c.id)).toEqual(["mem.open"])
})

test("{mem} status variable and card field mem", () => {
  const st = new RunState()
  for (const e of teamRun()) st.apply(e)
  const a = st.agents.get("a1")
  expect(a).toBeDefined()
  if (!a) return
  expect(cardValues(a, st, Date.now(), SNAP).mem).toBe("1.9 GB · 5 procs")
  expect(cardValues(a, st, Date.now()).mem).toBeUndefined()
  const segs = renderTemplate("{cost} {mem}", { mem: { text: `mem ${fmtMem(SNAP.baton)}` } }, "#fff")
  expect(segs.map((s) => s.text).join("")).toContain("mem 2.3 GB")
})

test("MemoryPoller polls while started, never twice at once, and stops", async () => {
  let calls = 0
  let release: (() => void) | undefined
  const got: ResourcesSnapshot[] = []
  const p = new MemoryPoller(
    () =>
      new Promise<ResourcesSnapshot>((r) => {
        calls++
        release = () => r(SNAP)
      }),
    (s) => got.push(s),
    20,
  )
  p.start()
  expect(p.running).toBe(true)
  await Bun.sleep(70)
  expect(calls).toBe(1)
  release?.()
  await Bun.sleep(40)
  expect(got).toHaveLength(1)
  expect(calls).toBeGreaterThanOrEqual(2)
  p.stop()
  expect(p.running).toBe(false)
})

const disposers: (() => void)[] = []
afterEach(() => {
  for (const d of disposers.splice(0)) d()
})

async function mount(client?: Partial<BatonClient>) {
  const st = new RunState()
  for (const e of teamRun()) st.apply(e)
  const ui = createUiState({
    run: st,
    config: BatonConfig.parse({ ui: { icons: "ascii" } }),
    theme: loadTheme("baton", { appearance: "dark" }),
    persist: false,
    client: client as BatonClient | undefined,
  })
  ui.setMemory(SNAP)
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <MemoryView onClose={() => {}} />
      </UiContext.Provider>
    ),
    { width: 110, height: 30 },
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

test("memory view: per-agent totals, sparkline, top processes, machine free/total", async () => {
  const m = await mount()
  const f = await m.frame()
  expect(f).toContain("Memory")
  expect(f).toContain("5.0 GB free of 14 GB")
  expect(f).toContain("baton 2.3 GB")
  expect(f).toContain("codex-1")
  expect(f).toContain("1.9 GB")
  expect(f).toContain("msedge")
  expect(f).toContain("pid 4410")
  expect(f).toContain("agent CLI")
  expect(f).toContain("sleeping")
  expect(f).toMatchSnapshot()
})

test("memory view: s sleeps the agent (idle sleep path), k asks before ending a helper, never the CLI", async () => {
  const calls: { method: string; params: unknown }[] = []
  const client = {
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === "agent.sleep") return { ok: true }
      if (method === "process.kill") return { ok: true, name: "msedge" }
      return SNAP
    },
    kill: async (agentId: string) => {
      calls.push({ method: "agent.kill", params: { agentId } })
      return { ok: true }
    },
  } as unknown as Partial<BatonClient>
  const m = await mount(client)
  await m.frame()
  m.t.mockInput.pressKey("s")
  await m.frame()
  await m.frame()
  expect(calls.find((c) => c.method === "agent.sleep")?.params).toEqual({ agentId: "a1" })
  // down → msedge (a helper): k asks, n cancels, k + y ends it
  m.t.mockInput.pressArrow("down")
  await m.frame()
  m.t.mockInput.pressKey("k")
  let f = await m.frame()
  expect(f).toContain("End msedge (pid 4410, 900 MB)")
  m.t.mockInput.pressKey("n")
  await m.frame()
  expect(calls.some((c) => c.method === "process.kill")).toBe(false)
  m.t.mockInput.pressKey("k")
  await m.frame()
  m.t.mockInput.pressKey("y")
  await m.frame()
  await m.frame()
  expect(calls.find((c) => c.method === "process.kill")?.params).toEqual({ agentId: "a1", pid: 4410 })
  // down → codex (the agent's own CLI): k refuses, nothing to confirm
  m.t.mockInput.pressArrow("down")
  await m.frame()
  m.t.mockInput.pressKey("k")
  f = await m.frame()
  expect(f).not.toContain("End codex")
  expect(calls.filter((c) => c.method === "process.kill")).toHaveLength(1)
  // x stops the agent, after a confirm
  m.t.mockInput.pressKey("x")
  f = await m.frame()
  expect(f).toContain("Stop codex-1?")
  m.t.mockInput.pressKey("y")
  await m.frame()
  await m.frame()
  expect(calls.find((c) => c.method === "agent.kill")?.params).toEqual({ agentId: "a1" })
})
