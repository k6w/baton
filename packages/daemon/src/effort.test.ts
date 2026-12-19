import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveEffort } from "@batonsh/protocol"
import { type Daemon, startDaemon } from "./daemon.ts"
import { handleInput } from "./input.ts"

setDefaultTimeout(30_000)
let d: Daemon

async function boot(overrides: Record<string, unknown> = {}) {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-effort-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "m.sock"),
    overrides: {
      orchestrator: { agent: "lead" },
      defaults: { worker: "w" },
      agents: {
        lead: { adapter: "mock", options: { speed: 0 } },
        w: { adapter: "mock", options: { speed: 0 } },
        deep: { adapter: "mock", effort: "high", options: { speed: 0 } },
      },
      bus: { heartbeat_s: 0 },
      workspace: { isolation: "shared" },
      policy: { preset: "yolo" },
      ...overrides,
    },
  })
}
afterEach(() => d?.stop())

const infoOf = (name: string) => d.runtime.state.agents.get(d.runtime.findAgent(name)!.info.agentId)!

describe("resolveEffort", () => {
  test("accepts a level the agent lists, any case", () => {
    expect(resolveEffort("HIGH", ["low", "high"])).toEqual({ level: "high" })
  })
  test("says why when the agent has no effort setting or not that level", () => {
    expect(resolveEffort("high", undefined).problem).toContain("no effort setting")
    expect(resolveEffort("max", ["low", "high"]).problem).toContain("low, high")
  })
  test("nothing asked, nothing resolved", () => {
    expect(resolveEffort(undefined, ["low"])).toEqual({})
    expect(resolveEffort("  ", ["low"])).toEqual({})
  })
})

describe("/effort", () => {
  beforeEach(() => boot())

  test("changes a running agent's effort at once when its adapter can, and shows it on the agent", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    const r = await handleInput(rt, `/effort ${name} high`)
    expect(r.output).toBe(`${name}: effort high`)
    expect(infoOf(name!).effort).toBe("high")
  })

  test("refuses a level the agent doesn't have, naming the agent", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    await expect(handleInput(rt, `/effort ${name} max`)).rejects.toThrow(/not supported by .*low, medium, high/)
    expect(infoOf(name!).effort).toBeUndefined()
  })

  test("before the lead exists the choice is kept, applies when it starts, and survives /new", async () => {
    const rt = d.runtime
    const r = await handleInput(rt, "/effort orchestrator low")
    expect(r.output).toContain("low")
    expect(rt.state.leadEffort).toBe("low")
    await handleInput(rt, "first")
    expect(rt.state.agents.get(rt.state.orchestratorId!)?.effort).toBe("low")
    expect(rt.state.leadEffort).toBeUndefined()

    await handleInput(rt, "/new")
    await handleInput(rt, "/effort lead high")
    await handleInput(rt, "second")
    expect(rt.state.agents.get(rt.state.orchestratorId!)?.effort).toBe("high")
  })

  test("without arguments it lists every agent's effort", async () => {
    const rt = d.runtime
    await handleInput(rt, "/effort orchestrator medium")
    const r = await handleInput(rt, "/effort")
    expect(r.output).toContain("orchestrator (not started): medium")
  })
})

describe("effort is checked against the model", () => {
  beforeEach(() => boot())

  test("a model with fewer levels refuses the higher ones, /effort and spawn alike; a model with more takes them", async () => {
    const rt = d.runtime
    const fast = await rt.spawn({ adapter: "w", model: "mock-fast" })
    await expect(handleInput(rt, `/effort ${fast.name} high`)).rejects.toThrow(/low, medium/)
    expect((await handleInput(rt, `/effort ${fast.name} medium`)).output).toBe(`${fast.name}: effort medium`)
    expect((await rt.spawn({ adapter: "w", model: "mock-fast", effort: "high" })).effort).toBeUndefined()
    const smart = await rt.spawn({ adapter: "w", model: "mock-smart", effort: "high" })
    expect(smart.effort).toBe("high")
  })
})

describe("/model re-checks the effort", () => {
  beforeEach(() => boot())

  test("a model that doesn't take the current level clears it with a one-line note; one that does keeps it", async () => {
    const rt = d.runtime
    const smart = await rt.spawn({ adapter: "w", model: "mock-smart", effort: "high" })
    const kept = await handleInput(rt, `/model ${smart.name} mock-smart`)
    expect(kept.output).toBeUndefined()
    expect(infoOf(smart.name).effort).toBe("high")
    const r = await handleInput(rt, `/model ${smart.name} mock-fast`)
    expect(r.output).toContain("doesn't support effort high")
    expect(infoOf(smart.name).effort || undefined).toBeUndefined()
  })
})

describe("effort at spawn", () => {
  test("explicit > profile > defaults; roles and settings supply it when nothing is asked", async () => {
    await boot({ defaults: { worker: "w", effort: "low" }, orchestrator: { agent: "lead", effort: "medium" } })
    const rt = d.runtime
    await handleInput(rt, "hi")
    expect(rt.state.agents.get(rt.state.orchestratorId!)?.effort).toBe("medium") // orchestrator.effort
    const plain = await rt.spawn({ adapter: "w" })
    expect(plain.effort).toBe("low") // defaults.effort goes to the default worker agent
    const profile = await rt.spawn({ adapter: "deep" })
    expect(profile.effort).toBe("high") // the profile's own effort, not the default's
    const asked = await rt.spawn({ adapter: "deep", effort: "medium" })
    expect(asked.effort).toBe("medium") // explicit wins
  })

  test("an unsupported level starts the agent without it and says so", async () => {
    await boot()
    const rt = d.runtime
    const info = await rt.spawn({ adapter: "w", effort: "max" })
    expect(info.effort).toBeUndefined()
    const warned = rt.store.query({ runId: rt.runId, agentId: info.agentId, types: ["log"] }).some((e) => JSON.stringify(e.data).includes("effort max"))
    expect(warned).toBe(true)
  })

  test("a role's effort applies to its workers", async () => {
    await boot({ roles: { thinker: { description: "thinks hard", effort: "high" } } })
    const info = await d.runtime.spawn({ adapter: "w", role: "thinker" })
    expect(info.effort).toBe("high")
  })
})
