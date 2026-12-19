import { expect, test } from "bun:test"
import { RunState } from "@batonsh/kernel"
import type { BatonClient } from "@batonsh/sdk"
import { completions, REMOTE_COMMANDS } from "./completion.ts"
import { effortLevelsFor, modelsFor } from "./models.ts"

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

test("/effort offers the levels the agent supports, the lead's before it exists, and says when there are none", async () => {
  const eclient = {
    call: async (_m: string, p: { adapter: string }) => ({ models: [], efforts: p.adapter === "effort-vendor" ? ["low", "high"] : [] }),
  } as unknown as BatonClient
  const econfig = { ...(config as object), orchestrator: { agent: "effort-vendor", model: "big-1" } } as never
  const run = new RunState()
  run.leadEffort = "high"
  expect(completions("/effort ", run, econfig, eclient).map((c) => c.label)).toContain("orchestrator")
  modelsFor(eclient, "effort-vendor")
  for (let i = 0; i < 50 && effortLevelsFor(eclient, "effort-vendor").length === 0; i++) await Bun.sleep(10)
  const c = completions("/effort orchestrator ", run, econfig, eclient)
  expect(c.map((x) => x.label)).toEqual(["low", "high"])
  expect(c.find((x) => x.label === "high")?.detail).toBe("current")
  expect(completions("/effort orchestrator h", run, econfig, eclient).map((x) => x.replace)).toEqual(["/effort orchestrator high"])
  run.agents.set("a1", { agentId: "a1", name: "plain-1", adapter: "no-effort", status: "ready" } as never)
  modelsFor(eclient, "no-effort")
  await Bun.sleep(30)
  expect(completions("/effort plain-1 ", run, econfig, eclient)[0]?.label).toBe("not supported")
})
