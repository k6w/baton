import { expect, test } from "bun:test"
import { BatonConfig, SETTINGS } from "./index.ts"

test("every effort setting points at a real agent setting (and model setting), and the keys are in the config", () => {
  const keys = new Set(SETTINGS.map((s) => s.key))
  const efforts = SETTINGS.filter((s) => s.type.kind === "effort")
  expect(efforts.map((s) => s.key).sort()).toEqual(["defaults.effort", "orchestrator.effort", "workspace.reviewer_effort"])
  for (const s of efforts) {
    if (s.type.kind !== "effort") continue
    expect(keys.has(s.type.adapterKey)).toBe(true)
    if (s.type.modelKey) expect(keys.has(s.type.modelKey)).toBe(true)
  }
  const parsed = BatonConfig.parse({
    orchestrator: { effort: "high" },
    defaults: { effort: "low" },
    workspace: { reviewer_effort: "medium" },
    agents: { x: { adapter: "mock", effort: "max" } },
    roles: { r: { effort: "xhigh" } },
  })
  expect([parsed.orchestrator.effort, parsed.defaults.effort, parsed.workspace.reviewer_effort, parsed.agents.x?.effort, parsed.roles.r?.effort]).toEqual([
    "high",
    "low",
    "medium",
    "max",
    "xhigh",
  ])
})
