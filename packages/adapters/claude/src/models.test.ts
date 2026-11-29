import { afterEach, describe, expect, test } from "bun:test"
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk"
import { claudeAdapter } from "./index.ts"
import { cachedModels, FALLBACK_MODELS, probeModels, readModels, resetModelCache, toDetails } from "./models.ts"

const INFOS = [
  {
    value: "default",
    displayName: "Default (recommended)",
    description: "Opus",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
  },
  { value: "sonnet", displayName: "Sonnet", description: "Everyday", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "turbo"] },
  { value: "haiku", displayName: "Haiku", description: "Fast", supportsEffort: false, supportedEffortLevels: ["low"] },
  { value: "sonnet", displayName: "dupe", description: "" },
] as unknown as ModelInfo[]

afterEach(() => resetModelCache())

describe("claude models", () => {
  test("toDetails keeps ids once, known effort levels only, none for models without effort", () => {
    expect(toDetails(INFOS)).toEqual([
      { id: "default", displayName: "Default (recommended)", description: "Opus", efforts: ["low", "medium", "high", "xhigh", "max"] },
      { id: "sonnet", displayName: "Sonnet", description: "Everyday", efforts: ["low", "medium", "high"] },
      { id: "haiku", displayName: "Haiku", description: "Fast" },
    ])
  })

  test("a session's answer is remembered; an empty or failed one is not", async () => {
    expect(await readModels({ supportedModels: async () => [] })).toBeUndefined()
    expect(cachedModels()).toBeUndefined()
    expect(await readModels({ supportedModels: () => Promise.reject(new Error("no")) })).toBeUndefined()
    expect(await readModels({ supportedModels: () => new Promise(() => {}) }, 20)).toBeUndefined()
    await readModels({ supportedModels: async () => INFOS })
    expect(cachedModels()?.map((m) => m.id)).toEqual(["default", "sonnet", "haiku"])
  })

  test("the probe asks a promptless CLI once (shared), then closes it; a cached list skips it", async () => {
    let started = 0
    let closed = 0
    const stub = () => {
      started++
      return {
        supportedModels: async () => {
          await Bun.sleep(10)
          return INFOS
        },
        close: () => {
          closed++
        },
      }
    }
    const [a, b] = await Promise.all([probeModels("claude", { query: stub }), probeModels("claude", { query: stub })])
    expect(a?.map((m) => m.id)).toEqual(["default", "sonnet", "haiku"])
    expect(b).toEqual(a as never)
    expect(started).toBe(1)
    expect(closed).toBe(1)
    await probeModels("claude", { query: stub })
    expect(started).toBe(1)
  })

  test("a probe that fails leaves the fallback to the adapter", async () => {
    const broken = () => {
      throw new Error("spawn failed")
    }
    expect(await probeModels("claude", { query: broken })).toBeUndefined()
    expect(FALLBACK_MODELS).toEqual(["sonnet", "opus", "haiku"])
  })

  test("the adapter reports the live list (ids and efforts) once a session has read it", async () => {
    expect(claudeAdapter.capabilities().models).toEqual(FALLBACK_MODELS)
    await readModels({ supportedModels: async () => INFOS })
    expect(claudeAdapter.capabilities().models).toEqual(["default", "sonnet", "haiku"])
    const d = await claudeAdapter.modelDetails?.({ installed: true, auth: "ok", protocols: [] })
    expect(d?.find((m) => m.id === "sonnet")?.efforts).toEqual(["low", "medium", "high"])
    expect(await claudeAdapter.listModels?.({ installed: true, auth: "ok", protocols: [] })).toEqual(["default", "sonnet", "haiku"])
  })
})
