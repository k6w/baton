import "./testing/env.ts"
import { afterAll, describe, expect, test } from "bun:test"
import type { SessionConfig } from "@batonsh/protocol"
import { type Harness, startHarness, tempWorkspace } from "../../testkit/src/index.ts"
import { nativeAdapter } from "./index.ts"
import { isQuotaError, isRetryable, quotaMessage, retryAfterMs, retryDelay } from "./retry.ts"
import { type FakeLLM, type FakeScript, fakeLLM } from "./testing/fake-llm.ts"

const servers: { stop(): void }[] = []
afterAll(() => {
  for (const s of servers) s.stop()
})

function llm(script: FakeScript): FakeLLM {
  const s = fakeLLM(script)
  servers.push(s)
  return s
}

async function start(fake: FakeLLM, cfg: Partial<SessionConfig> & { cwd: string }): Promise<Harness> {
  return startHarness(nativeAdapter, {
    model: "gpt-4o-mini",
    provider: { id: "fake", kind: "openai-compatible", baseUrl: fake.baseUrl, apiKey: "test-key" },
    approval: "yolo",
    ...cfg,
  })
}

const thoughts = (h: Harness) =>
  h
    .ofType("message.completed")
    .filter((e) => e.data.role === "thought")
    .map((e) => e.data.text)

describe("retries", () => {
  test("429 and 503 are retried with backoff, then the turn completes", async () => {
    const fake = llm([
      { error: { status: 429, message: "Rate limit reached for requests per min" } },
      { error: { status: 503, message: "overloaded" } },
      { text: "made it" },
    ])
    const h = await start(fake, { cwd: tempWorkspace(), options: { retryBaseMs: 10 } })
    try {
      await h.session.prompt({ text: "hi" })
      await h.waitTurn(10_000)
      expect(fake.requests).toHaveLength(3)
      expect(h.ofType("turn.completed")[0]?.data.stopReason).toBe("end_turn")
      expect(h.ofType("error")).toHaveLength(0)
      expect(thoughts(h).filter((t) => t.includes("retrying"))).toHaveLength(2)
    } finally {
      await h.close()
    }
  })

  test("gives up after maxRetries with the provider's message", async () => {
    const fake = llm(() => ({ error: { status: 500, message: "internal boom" } }))
    const h = await start(fake, { cwd: tempWorkspace(), options: { retryBaseMs: 5, maxRetries: 2 } })
    try {
      await h.session.prompt({ text: "hi" })
      await h.waitTurn(10_000)
      expect(fake.requests).toHaveLength(3)
      expect(h.ofType("error")[0]?.data.message).toContain("internal boom")
      expect(h.ofType("turn.completed")[0]?.data.stopReason).toBe("error")
    } finally {
      await h.close()
    }
  })

  test("quota errors are not retried and say 'usage limit'; 401 says unauthorized", async () => {
    const fake = llm([
      { error: { status: 429, message: "You exceeded your current quota, please check your plan and billing details." } },
      { error: { status: 401, message: "Incorrect API key provided" } },
    ])
    const h = await start(fake, { cwd: tempWorkspace(), options: { retryBaseMs: 5 } })
    try {
      await h.session.prompt({ text: "hi" })
      await h.waitTurn(10_000)
      expect(fake.requests).toHaveLength(1)
      expect(h.ofType("error")[0]?.data.message).toMatch(/^fake usage limit reached .*exceeded your current quota/)
      await h.session.prompt({ text: "again" })
      await h.waitFor("error", (e) => e.data.message.includes("401"), 10_000)
      expect(h.ofType("error")[1]?.data.message).toContain("unauthorized")
    } finally {
      await h.close()
    }
  })

  test("interrupt during a backoff wait ends the turn at once", async () => {
    const fake = llm(() => ({ error: { status: 429, message: "slow down" } }))
    const h = await start(fake, { cwd: tempWorkspace(), options: { retryBaseMs: 30_000 } })
    try {
      await h.session.prompt({ text: "hi" })
      await h.waitFor("message.completed", (e) => e.data.role === "thought", 10_000)
      const t0 = Date.now()
      await h.session.interrupt()
      await h.waitFor("turn.interrupted", undefined, 5000)
      expect(Date.now() - t0).toBeLessThan(2000)
      expect(fake.requests).toHaveLength(1)
    } finally {
      await h.close()
    }
  })

  test("classification and delays", () => {
    const api = (statusCode: number, message: string, responseHeaders?: Record<string, string>) => ({ statusCode, message, responseHeaders })
    expect(isRetryable(api(429, "rate limited"))).toBe(true)
    expect(isRetryable(api(529, "overloaded_error"))).toBe(true)
    expect(isRetryable(api(400, "bad request"))).toBe(false)
    expect(isRetryable(new Error("fetch failed"))).toBe(true)
    expect(isRetryable(new Error("ECONNRESET"))).toBe(true)
    expect(isQuotaError(api(402, "pay up"))).toBe(true)
    expect(isQuotaError(api(400, "Your credit balance is too low to access the Anthropic API"))).toBe(true)
    expect(isQuotaError({ statusCode: 429, message: "x", responseBody: '{"error":{"code":"insufficient_quota"}}' })).toBe(true)
    expect(isQuotaError(api(429, "Rate limit reached for gpt-4o on tokens per min"))).toBe(false)
    expect(quotaMessage(api(402, "pay up"), "openrouter")).toContain("openrouter usage limit reached")
    expect(retryAfterMs(api(429, "x", { "Retry-After": "3" }))).toBe(3000)
    expect(retryAfterMs(api(429, "x", { "retry-after-ms": "250" }))).toBe(250)
    expect(retryAfterMs(api(429, "x", { "retry-after": new Date(10_000).toUTCString() }), 4_000)).toBe(6000)
    const p = { maxRetries: 3, baseMs: 100, maxDelayMs: 1000 }
    expect(retryDelay(api(429, "x"), 0, p, () => 0.5)).toBe(100)
    expect(retryDelay(api(429, "x"), 2, p, () => 0.5)).toBe(400)
    expect(retryDelay(api(429, "x"), 3, p)).toBeUndefined()
    expect(retryDelay(api(429, "x", { "retry-after": "120" }), 0, p)).toBe(1000)
    expect(retryDelay(api(400, "x"), 0, p)).toBeUndefined()
  })
})

describe("context accounting", () => {
  test("usage.updated carries contextTokens (last prompt + output) and contextLimit", async () => {
    const fake = llm([
      { toolCalls: [{ name: "list_dir", args: {} }], usage: { prompt: 1200, completion: 30 } },
      { text: "done", usage: { prompt: 1500, completion: 40 } },
    ])
    const h = await start(fake, { cwd: tempWorkspace({ "a.txt": "x" }), options: { contextTokens: 50_000 } })
    try {
      await h.session.prompt({ text: "look" })
      await h.waitTurn(10_000)
      const u = h.ofType("usage.updated").map((e) => e.data)
      expect(u.map((x) => x.contextTokens)).toEqual([1230, 1540])
      expect(u.every((x) => x.contextLimit === 50_000)).toBe(true)
      expect(u.at(-1)).toMatchObject({ input: 2700, output: 70 })
    } finally {
      await h.close()
    }
  })
})
