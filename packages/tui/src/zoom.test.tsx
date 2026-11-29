import { beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventStore, loadConfig, RunState } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { ZoomView } from "./components/ZoomView.tsx"
import { UiContext } from "./context.ts"
import { createUiState } from "./state.ts"

beforeAll(() => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
})

type Data<T extends BatonEvent["type"]> = Extract<BatonEvent, { type: T }>["data"]

/** A run with one agent whose feed has a thought, two Bash calls and a todo list. */
function fixture() {
  const store = new EventStore()
  const run = store.createRun("/tmp")
  const state = new RunState()
  store.subscribe((e) => state.apply(e))
  const add = <T extends BatonEvent["type"]>(type: T, data: Data<T>) => store.append(run, { type, data } as never, { agentId: "a" })
  add("agent.spawned", { agentId: "a", name: "claude-1", adapter: "claude", cwd: "/tmp" })
  add("message.completed", { messageId: "t1", role: "thought", text: "planning the change" })
  add("plan.updated", {
    entries: [
      { content: "Read config", status: "completed" },
      { content: "Fix redirect", status: "in_progress" },
    ],
  })
  for (const [id, cmd] of [
    ["c1", "bun test"],
    ["c2", "git status"],
  ] as const) {
    add("tool.call", { toolCallId: id, kind: "execute", name: "Bash", title: `Bash(${cmd})`, status: "in_progress" })
    const output = Array.from({ length: 5 }, (_, i) => `${cmd} out ${i}`).join("\n")
    add("tool.update", { toolCallId: id, status: "completed", content: [{ type: "terminal", terminalId: id, command: cmd, output, exitCode: 0 }] })
  }
  add("message.completed", { messageId: "m1", role: "assistant", text: "Done:\n\n```ts\nconst ok = true\n```" })
  return state
}

async function mount(prefs: Record<string, unknown> = {}) {
  const run = fixture()
  const { config } = loadConfig({ projectRoot: "/tmp" })
  const ui = createUiState({ run, config: { ...config, ui: { ...config.ui, fps: 120, ...prefs } }, theme: loadTheme("baton"), persist: false })
  ui.setZoomed("a")
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <ZoomView agentId="a" width={90} height={40} />
      </UiContext.Provider>
    ),
    { width: 90, height: 40 },
  )
  const frame = async () => {
    await Bun.sleep(20)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  return { t, ui, frame, act: (id: string) => ui.zoomAction()?.(id) }
}

test("zoom: tool calls are collapsed; ] / [ move a ▌ cursor, enter expands one, e expands all", async () => {
  const m = await mount()
  let f = await m.frame()
  expect(f).toContain("Bash(bun test)")
  expect(f).toContain("bun test out 0 (+4 lines, enter)")
  expect(f).not.toContain("bun test out 3")
  // the todo list and the thought row
  expect(f).toContain("Update Todos 1/2")
  expect(f).toContain("☐ Fix redirect")
  expect(f).toMatch(/✻ Thought/)
  // highlighted code block with its header
  expect(f).toContain("┌ ts ─")
  expect(f).toContain("│ const ok = true")
  m.act("zoom.prevTool") // nothing selected: the newest call
  f = await m.frame()
  expect(f).toMatch(/▌● Bash\(git status\)/)
  m.act("zoom.prevTool")
  f = await m.frame()
  expect(f).toMatch(/▌● Bash\(bun test\)/)
  m.act("zoom.toggleTool")
  f = await m.frame()
  expect(f).toContain("bun test out 4")
  expect(f).not.toContain("git status out 4")
  m.act("zoom.toggleTool")
  f = await m.frame()
  expect(f).not.toContain("bun test out 4")
  m.act("zoom.expandAll")
  f = await m.frame()
  expect(f).toContain("bun test out 4")
  expect(f).toContain("git status out 4")
  m.t.renderer.destroy()
})

test("zoom: verbose shows thoughts in full, raw input and every line; the title says so", async () => {
  const m = await mount({ verbose: true })
  const f = await m.frame()
  expect(f).toContain("· verbose")
  expect(f).toContain("✻ planning the change")
  expect(f).toContain("git status out 4")
  m.t.renderer.destroy()
})

test("zoom: the agent's checkpoint shows in its feed and its age in the header", async () => {
  const store = new EventStore()
  const runId = store.createRun("/tmp")
  const run = new RunState()
  store.subscribe((e) => run.apply(e))
  store.append(runId, { type: "agent.spawned", data: { agentId: "a", name: "claude-1", adapter: "claude", cwd: "/tmp" } }, { agentId: "a" })
  store.append(runId, { type: "agent.checkpoint", data: { note: "Goal: fix the redirect\nNext: add a test" } }, { agentId: "a" })
  const { config } = loadConfig({ projectRoot: "/tmp" })
  const ui = createUiState({ run, config: { ...config, ui: { ...config.ui, fps: 120 } }, theme: loadTheme("baton"), persist: false })
  ui.setZoomed("a")
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <ZoomView agentId="a" width={120} height={20} />
      </UiContext.Provider>
    ),
    { width: 120, height: 20 },
  )
  await Bun.sleep(20)
  await t.renderOnce()
  const f = t.captureCharFrame()
  expect(f).toContain("checkpoint: Goal: fix the redirect")
  expect(f).toContain("ckpt now")
  t.renderer.destroy()
})
