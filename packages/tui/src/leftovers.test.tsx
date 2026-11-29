/** Programs agents left running: the inbox item (end all / keep all / choose / remember) and the /mem section. */
import { afterEach, expect, test } from "bun:test"
import { attentionItems, BatonConfig, RunState } from "@batonsh/kernel"
import type { BatonEvent, ResourcesSnapshot } from "@batonsh/protocol"
import type { BatonClient } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { MemoryView } from "./components/Memory.tsx"
import { Inbox } from "./components/Overlays.tsx"
import { UiContext } from "./context.ts"
import { leftoverDecision, leftoverKey, newLeftoverForm } from "./leftovers.ts"
import { memRows } from "./memory.ts"
import { createUiState } from "./state.ts"

const MB = 1024 ** 2
const NOW = Date.now()
const PROCS = [
  { pid: 600, name: "blender", rss: 1200 * MB, started: NOW - 12 * 60_000 },
  { pid: 700, name: "node", rss: 150 * MB, started: NOW - 5 * 60_000, ports: [5173] },
  { pid: 701, name: "esbuild", rss: 40 * MB },
]

function run(): RunState {
  const st = new RunState()
  let seq = 0
  const ev = (type: string, data: unknown, agentId?: string) =>
    st.apply({ id: `e${++seq}`, seq, ts: NOW, runId: "r1", ...(agentId ? { agentId } : {}), type, data } as unknown as BatonEvent)
  ev("run.started", { cwd: "/proj", mode: "orchestrator" })
  ev("agent.spawned", { agentId: "a1", name: "codex-1", adapter: "codex", cwd: "/wt/codex-1" }, "a1")
  ev("agent.exited", { code: 0, reason: "killed" }, "a1")
  ev("leftovers.found", { batchId: "lo1", agent: "codex-1", procs: PROCS }, "a1")
  return st
}

test("the choose card: toggle end / keep per program, remember a program, apply", () => {
  const st = run()
  const f = newLeftoverForm(st.leftovers.get("lo1")!)
  // everything is kept until picked
  expect(leftoverDecision(f)).toEqual({ batchId: "lo1", end: [], remember: [] })
  leftoverKey(f, "down")
  leftoverKey(f, "space")
  leftoverKey(f, "r")
  leftoverKey(f, "down")
  leftoverKey(f, "x")
  leftoverKey(f, "up")
  leftoverKey(f, "up")
  leftoverKey(f, "r")
  expect(leftoverKey(f, "return")).toEqual({ kind: "submit", end: [700, 701], remember: ["node", "blender"] })
  expect(leftoverKey(f, "escape")).toEqual({ kind: "back" })
})

test("the inbox item reads 'codex-1 left 3 programs running' with name, memory, age and port", () => {
  const st = run()
  const items = attentionItems(st).filter((i) => i.kind === "leftovers")
  expect(items).toHaveLength(1)
  expect(items[0]?.title).toBe("codex-1 left 3 programs running")
  expect(items[0]?.detail).toBe("blender 1.2 GB, 12 min · node 150 MB, 5 min, :5173 · esbuild 40 MB")
  // an exited agent with leftovers is not also "failed" (killed is a normal stop)
  expect(attentionItems(st).map((i) => i.kind)).toEqual(["leftovers"])
  // decided: gone from the inbox
  st.apply({
    id: "x",
    seq: 99,
    ts: NOW,
    runId: "r1",
    agentId: "a1",
    type: "leftovers.resolved",
    data: { batchId: "lo1", ended: [], kept: [600, 700, 701], by: "user" },
  } as unknown as BatonEvent)
  expect(attentionItems(st)).toHaveLength(0)
})

const disposers: (() => void)[] = []
afterEach(() => {
  for (const d of disposers.splice(0)) d()
})

async function mountInbox() {
  const calls: { method: string; params: { batchId: string; end: number[]; remember: string[] } }[] = []
  const client = {
    call: async (method: string, params: { batchId: string; end: number[]; remember: string[] }) => {
      calls.push({ method, params })
      return { ended: params.end, kept: [], failed: [] }
    },
  } as unknown as BatonClient
  const ui = createUiState({
    run: run(),
    config: BatonConfig.parse({ ui: { icons: "ascii" } }),
    theme: loadTheme("baton", { appearance: "dark" }),
    persist: false,
    client,
  })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <Inbox onClose={() => {}} onJump={() => {}} />
      </UiContext.Provider>
    ),
    { width: 110, height: 34 },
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
  return { t, calls, frame }
}

test("inbox: one item, e ends all", async () => {
  const m = await mountInbox()
  const f = await m.frame()
  expect(f).toContain("codex-1 left 3 programs running")
  expect(f).toContain("blender 1.2 GB, 12 min")
  expect(f).toContain(":5173")
  expect(f).toContain("e end all")
  m.t.mockInput.pressKey("e")
  await m.frame()
  expect(m.calls).toEqual([{ method: "leftovers.resolve", params: { batchId: "lo1", end: [600, 700, 701], remember: [] } }])
})

test("inbox: K keeps all", async () => {
  const m = await mountInbox()
  await m.frame()
  m.t.mockInput.pressKey("K", { shift: true })
  await m.frame()
  expect(m.calls[0]?.params).toEqual({ batchId: "lo1", end: [], remember: [] })
})

test("inbox: c chooses — space toggles, r remembers, enter applies", async () => {
  const m = await mountInbox()
  await m.frame()
  m.t.mockInput.pressKey("c")
  let f = await m.frame()
  expect(f).toContain("[keep]")
  m.t.mockInput.pressKey(" ")
  m.t.mockInput.pressKey("r")
  f = await m.frame()
  expect(f).toContain("[end]")
  expect(f).toContain("remember: always end blender")
  expect(m.calls).toHaveLength(0)
  m.t.mockInput.pressEnter()
  await m.frame()
  expect(m.calls[0]?.params).toEqual({ batchId: "lo1", end: [600], remember: ["blender"] })
})

const SNAP: ResourcesSnapshot = {
  at: 1,
  free: 5 * 1024 ** 3,
  total: 14 * 1024 ** 3,
  minFreeGib: 1.5,
  daemon: 100 * MB,
  baton: 400 * MB,
  agents: [
    { agentId: "a2", name: "claude-2", status: "ready", rss: 300 * MB, count: 1, top: [{ pid: 5500, name: "claude", rss: 300 * MB, root: true }], history: [] },
  ],
  leftovers: [
    { pid: 600, name: "blender", rss: 1200 * MB, started: NOW - 60_000, agentId: "a1", agent: "codex-1" },
    { pid: 700, name: "node", rss: 150 * MB, ports: [5173], agentId: "a1", agent: "codex-1", pending: true },
  ],
}

test("/mem: 'Left running by agents' lists kept programs; k ends one after a confirm", async () => {
  expect(memRows(SNAP).map((r) => r.kind)).toEqual(["agent", "proc", "leftover", "leftover"])
  const calls: { method: string; params: unknown }[] = []
  const client = {
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === "leftovers.end") return { ok: true, name: "blender" }
      return SNAP
    },
  } as unknown as BatonClient
  const ui = createUiState({
    run: new RunState(),
    config: BatonConfig.parse({ ui: { icons: "ascii" } }),
    theme: loadTheme("baton", { appearance: "dark" }),
    persist: false,
    client,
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
  let f = await frame()
  expect(f).toContain("Left running by agents")
  expect(f).toContain("blender 1.2 GB")
  expect(f).toContain("from codex-1")
  expect(f).toContain("waiting in the inbox")
  t.mockInput.pressArrow("down")
  t.mockInput.pressArrow("down")
  await frame()
  t.mockInput.pressKey("k")
  f = await frame()
  expect(f).toContain("End blender (pid 600, 1.2 GB), left running by codex-1?")
  t.mockInput.pressKey("y")
  await frame()
  await frame()
  expect(calls.find((c) => c.method === "leftovers.end")?.params).toEqual({ pid: 600 })
})
