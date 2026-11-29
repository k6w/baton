/** Fork from replay: `f` on the replay bar forks the team at the replay's position (run.fork over the control socket). */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import type { BatonEvent } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { forkPoint, ReplayBar } from "./components/ReplayBar.tsx"
import { UiContext } from "./context.ts"
import { Replay, replayState } from "./replay.ts"
import { createUiState } from "./state.ts"

let d: Daemon
let client: BatonClient
let events: BatonEvent[]
beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-fork-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "f.sock"),
    demo: { workers: 2, speed: 0.05 },
    overrides: { workspace: { isolation: "shared" } },
  })
  const { handleInput } = await import("@batonsh/daemon")
  await handleInput(d.runtime, "fix the typo in the README")
  const end = Date.now() + 15_000
  while (d.runtime.state.workers().length < 2 && Date.now() < end) await Bun.sleep(50)
  await Bun.sleep(500)
  events = d.runtime.store.query({ runId: d.runtime.runId })
  client = await BatonClient.open(d.socketPath, "test")
})
afterAll(async () => {
  client?.close()
  await d?.stop()
})

test("forkPoint: the last applied event", () => {
  expect(forkPoint({ events, index: 0 })).toEqual({ runId: events[0]!.runId, seq: events[0]!.seq })
  expect(forkPoint({ events, index: 3 })).toEqual({ runId: events[2]!.runId, seq: events[2]!.seq })
  expect(forkPoint({ events: [], index: 0 })).toBeUndefined()
})

test("f on the replay bar forks the workers alive at that moment", async () => {
  const replay = new Replay(events, replayState(events), "fork me")
  replay.seek(events.length)
  const config = d.runtime.config
  const ui = createUiState({
    client,
    run: replay.state,
    config: { ...config, ui: { ...config.ui, fps: 120 } },
    theme: loadTheme("baton"),
    persist: false,
    replay,
  })
  const t = await testRender(
    () => (
      <UiContext.Provider value={ui}>
        <ReplayBar replay={replay} width={120} onExit={() => {}} />
      </UiContext.Provider>
    ),
    { width: 120, height: 4 },
  )
  await t.renderOnce()
  expect(t.captureCharFrame()).toContain("fork")
  const before = d.runtime.state.workers().length
  t.mockInput.pressKey("f")
  const end = Date.now() + 15_000
  while (d.runtime.state.workers().length < before + 2 && Date.now() < end) await Bun.sleep(50)
  const forks = d.runtime.state.workers().filter((a) => a.name.endsWith("-fork"))
  expect(forks.length).toBe(2)
  // mock can't fork its sessions: they start from a transcript summary
  expect(forks.every((a) => a.label?.startsWith("fork"))).toBe(true)
  await Bun.sleep(50)
  expect(ui.toasts().some((x) => x.text.includes("from a summary"))).toBe(true)
  replay.dispose()
  ui.dispose()
  t.renderer.destroy()
})

test("agent.takeover / agent.handback over the control socket", async () => {
  const w = d.runtime.state.workers().find((a) => !a.name.endsWith("-fork"))!
  const end = Date.now() + 15_000
  while (d.runtime.state.agents.get(w.agentId)?.status !== "ready" && Date.now() < end) await Bun.sleep(50)
  const info = await client.call("agent.takeover", { agentId: w.agentId })
  expect(info.name).toBe(w.name)
  expect(info.sessionId).toBeTruthy()
  expect(d.runtime.state.agents.get(w.agentId)?.status).toBe("sleeping")
  expect(await client.call("agent.handback", { agentId: w.agentId })).toEqual({ ok: true })
})
