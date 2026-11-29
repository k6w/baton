import { describe, expect, test } from "bun:test"
import { selftestOverrides } from "@batonsh/daemon"
import { parseCap } from "./selftest.ts"

describe("baton selftest", () => {
  test("uses [agents.<id>] settings of the agent with that adapter's name", () => {
    const agents = {
      claude: { adapter: "claude", command: "/opt/claude", autostart: 0 },
      reviewer: { adapter: "codex", model: "o3", autostart: 0 },
    }
    expect(selftestOverrides({ agents })).toEqual({ claude: { command: "/opt/claude" } })
  })

  test("--cap takes a dollar amount", () => {
    expect(parseCap(undefined)).toBeUndefined()
    expect(parseCap("$0.5")).toBe(0.5)
    expect(() => parseCap("lots")).toThrow("--cap wants a dollar amount")
    expect(() => parseCap("0")).toThrow()
  })
})
