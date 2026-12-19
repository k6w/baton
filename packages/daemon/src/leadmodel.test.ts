import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "./daemon.ts"
import { handleInput } from "./input.ts"

setDefaultTimeout(30_000)
let d: Daemon

beforeEach(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-leadmodel-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "m.sock"),
    overrides: {
      orchestrator: { agent: "lead", model: "mock-fast" },
      agents: { lead: { adapter: "mock", options: { speed: 0 } } },
      bus: { heartbeat_s: 0 },
      workspace: { isolation: "shared" },
      policy: { preset: "yolo" },
    },
  })
})
afterEach(() => d?.stop())

test("/model orchestrator <model> before the first prompt: shown as pending, then the lead starts with it", async () => {
  const rt = d.runtime
  expect(rt.orchestrator()).toBeUndefined()

  const r = await handleInput(rt, "/model orchestrator mock-smart")
  expect(r.output).toContain("mock-smart")
  expect(rt.state.leadModel).toBe("mock-smart")
  expect(rt.state.snapshot().leadModel).toBe("mock-smart")

  await handleInput(rt, "hello")
  const lead = rt.state.agents.get(rt.state.orchestratorId!)
  expect(lead?.model).toBe("mock-smart")
  expect(rt.state.leadModel).toBeUndefined()
})

test("the picker alias `lead` works too, and the last choice wins", async () => {
  await handleInput(d.runtime, "/model lead mock-smart")
  await handleInput(d.runtime, "/model orchestrator mock-fast")
  await handleInput(d.runtime, "hello")
  expect(d.runtime.state.agents.get(d.runtime.state.orchestratorId!)?.model).toBe("mock-fast")
})

test("without a pending choice the configured orchestrator model is used", async () => {
  await handleInput(d.runtime, "hello")
  expect(d.runtime.state.agents.get(d.runtime.state.orchestratorId!)?.model).toBe("mock-fast")
})

test("/model for another missing agent still errors", async () => {
  await expect(handleInput(d.runtime, "/model nobody x")).rejects.toThrow('no agent "nobody"')
})
