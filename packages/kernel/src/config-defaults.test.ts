import { expect, test } from "bun:test"
import { BatonConfig } from "./config.ts"

test("each parsed config gets its own default objects (one config's edits never leak into another)", () => {
  const a = BatonConfig.parse({})
  const b = BatonConfig.parse({})
  a.mcp.servers.leak = { command: "x" }
  a.styles.leak = { instructions: "x" }
  a.agents.leak = { adapter: "mock" } as (typeof a.agents)[string]
  expect(b.mcp.servers).toEqual({})
  expect(b.styles.leak).toBeUndefined()
  expect(b.agents.leak).toBeUndefined()
  expect(BatonConfig.parse({}).mcp.servers).toEqual({})
})
