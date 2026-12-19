import { expect, test } from "bun:test"
import { RunState } from "@batonsh/kernel"
import type { BatonClient } from "@batonsh/sdk"
import { completions, REMOTE_COMMANDS } from "./completion.ts"
import { modelsFor } from "./models.ts"

const config = { agents: {}, orchestrator: { agent: "fake-vendor", model: "big-1" }, features: {} } as never
const client = {
  call: async (m: string, p: { adapter: string }) => {
    expect(m).toBe("agents.models")
    return { models: p.adapter === "fake-vendor" ? ["big-1", "small-2"] : [] }
  },
} as unknown as BatonClient

test("/new is offered as a command", () => {
  expect(REMOTE_COMMANDS.new).toContain("/new")
  expect(completions("/ne", new RunState(), config).map((c) => c.label)).toContain("/new")
  expect(completions("/new ", new RunState(), config).map((c) => c.label)).toContain("force")
})

test("with no agents yet, /model offers the orchestrator and, after it, the configured lead adapter's models", async () => {
  const run = new RunState()
  expect(completions("/model ", run, config).map((c) => c.label)).toContain("orchestrator")

  modelsFor(client, "fake-vendor")
  for (let i = 0; i < 50 && modelsFor(client, "fake-vendor").length === 0; i++) await Bun.sleep(10)
  const c = completions("/model orchestrator ", run, config, client)
  expect(c.map((x) => x.label)).toEqual(["big-1", "small-2"])
  expect(c.find((x) => x.label === "big-1")?.detail).toBe("current")
  expect(completions("/model lead sm", run, config, client).map((x) => x.replace)).toEqual(["/model lead small-2"])
})

test("a pending lead model counts as the current one", async () => {
  const run = new RunState()
  run.leadModel = "small-2"
  modelsFor(client, "fake-vendor")
  for (let i = 0; i < 50 && modelsFor(client, "fake-vendor").length === 0; i++) await Bun.sleep(10)
  const c = completions("/model orchestrator ", run, config, client)
  expect(c.find((x) => x.label === "small-2")?.detail).toBe("current")
})
