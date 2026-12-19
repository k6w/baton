import { describe, expect, test } from "bun:test"
import type { AgentEvent } from "@batonsh/protocol"
import { quotaFromRateLimit } from "./rate-limits.ts"
import { ClaudeTranslator } from "./translator.ts"

const rl = (info: Record<string, unknown>) => ({ type: "rate_limit_event", rate_limit_info: info, uuid: "u", session_id: "s1" })
const of = <T extends AgentEvent["type"]>(ev: AgentEvent[], t: T) => ev.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === t)
const result = (cost: number, input: number, output: number, session = "s1") => ({
  type: "result",
  subtype: "success",
  is_error: false,
  total_cost_usd: cost,
  usage: {},
  modelUsage: { "claude-x": { inputTokens: input, outputTokens: output, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, contextWindow: 200_000 } },
  session_id: session,
})

describe("claude rate_limit_event → quota.updated", () => {
  test("utilization (0..1) of the named window, reset in ms", () => {
    expect(quotaFromRateLimit({ status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.83, resetsAt: 1_800_000_000 }, false)).toEqual({
      vendor: "Claude",
      windows: [{ id: "five_hour", usedPct: 83, windowMins: 300, resetsAt: 1_800_000_000_000 }],
      status: "warning",
    })
  })

  test("a refusal is a used-up window; extra usage covering it is only a warning", () => {
    expect(quotaFromRateLimit({ status: "rejected", rateLimitType: "seven_day" }, false)).toMatchObject({
      status: "limited",
      windows: [{ id: "seven_day", usedPct: 100 }],
    })
    expect(quotaFromRateLimit({ status: "rejected", rateLimitType: "seven_day" }, true)?.status).toBe("warning")
  })

  test("no number, nothing shown", () => {
    expect(quotaFromRateLimit({ status: "allowed" }, false)).toBeUndefined()
  })

  test("the translator emits it alongside its notices", () => {
    const tr = new ClaudeTranslator({ cwd: "/w" })
    const ev = tr.handle(rl({ status: "allowed", rateLimitType: "five_hour", utilization: 0.4 }))
    expect(of(ev, "quota.updated")[0]?.data.windows[0]?.usedPct).toBe(40)
  })
})

describe("claude /clear (conversation_reset)", () => {
  test("spend carries over the CLI's restarted totals, the context empties and the new session id is followed", () => {
    const tr = new ClaudeTranslator({ cwd: "/w" })
    tr.handle({ type: "system", subtype: "init", session_id: "s1", model: "claude-x" })
    tr.handle(result(0.5, 1000, 100))
    const reset = tr.handle({ type: "conversation_reset", new_conversation_id: "c2", uuid: "u", session_id: "s1", trigger: "clear" })
    expect(of(reset, "usage.updated")[0]?.data).toMatchObject({ input: 1000, output: 100, costUsd: 0.5, contextTokens: 0 })
    // the CLI's next messages carry the new session: it becomes the one to resume
    const next = tr.handle({ type: "system", subtype: "init", session_id: "s2", model: "claude-x" })
    expect(of(next, "agent.session").map((e) => e.data.sessionId)).toEqual(["s2"])
    expect(tr.sessionId).toBe("s2")
    // the CLI restarted its totals at the clear: Baton's keep counting from where they were
    const after = of(tr.handle(result(0.1, 200, 20, "s2")), "usage.updated")[0]?.data
    expect(after).toMatchObject({ input: 1200, output: 120 })
    expect(after?.costUsd).toBeCloseTo(0.6)
  })

  test("without a reset, totals pass through unchanged", () => {
    const tr = new ClaudeTranslator({ cwd: "/w" })
    expect(of(tr.handle(result(0.2, 300, 30)), "usage.updated")[0]?.data).toMatchObject({ input: 300, output: 30, costUsd: 0.2 })
  })
})
