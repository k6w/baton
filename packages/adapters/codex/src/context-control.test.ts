import { describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { AgentEvent, SessionConfig } from "@batonsh/protocol"
import { tempWorkspace } from "../../testkit/src/index.ts"
import { quotaFromRead, quotaFromSnapshot } from "./rate-limits.ts"
import { CodexSession } from "./session.ts"

const FAKE = join(import.meta.dir, "fixtures", "fake-app-server.ts")

function fakeBin(): string {
  const dir = tempWorkspace()
  if (process.platform === "win32") {
    const bin = join(dir, "fake-codex.cmd")
    writeFileSync(bin, `@echo off\r\nset FAKE_MODE=normal\r\n"${process.execPath}" "${FAKE}" %*\r\n`)
    return bin
  }
  const bin = join(dir, "fake-codex")
  writeFileSync(bin, `#!/bin/sh\nFAKE_MODE=normal exec "${process.execPath}" "${FAKE}"\n`)
  chmodSync(bin, 0o755)
  return bin
}

async function started() {
  const events: AgentEvent[] = []
  const ctx = { emit: (e: AgentEvent) => events.push(e), log: () => {}, signal: new AbortController().signal }
  const cfg = { agentId: "a", name: "a", cwd: tempWorkspace(), mcpServers: [], approval: "auto", options: { shellDiffs: false } } as unknown as SessionConfig
  const s = new CodexSession(cfg, ctx as never, { bin: fakeBin() })
  await s.start()
  return { s, events }
}
const until = async (cond: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await Bun.sleep(10)
  expect(cond()).toBe(true)
}
const usages = (events: AgentEvent[]) => events.flatMap((e) => (e.type === "usage.updated" ? [e.data] : []))

// recorded from codex-cli 0.162.1 (free plan, out of quota)
const RECORDED = {
  limitId: "codex",
  limitName: null,
  normalModelSlug: null,
  primary: { usedPercent: 100, windowDurationMins: 43200, resetsAt: 1798561672 },
  secondary: null,
  credits: { hasCredits: false, unlimited: false, balance: null },
  individualLimit: null,
  spendControlReached: false,
  planType: "free",
  rateLimitReachedType: "rate_limit_reached",
} as const

describe("codex rate limits → quota.updated", () => {
  test("the recorded read: one 30-day window, used up, reset in ms", () => {
    const q = quotaFromSnapshot(RECORDED as never)!
    expect(q).toEqual({
      vendor: "Codex",
      windows: [{ id: "primary", usedPct: 100, windowMins: 43200, resetsAt: 1798561672_000 }],
      status: "limited",
      plan: "free",
    })
  })

  test("a sparse rolling update keeps to what it says", () => {
    const q = quotaFromSnapshot({
      ...RECORDED,
      planType: null,
      rateLimitReachedType: null,
      primary: { usedPercent: 62, windowDurationMins: 300, resetsAt: null },
      secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: null },
    } as never)!
    expect(q.windows.map((w) => [w.id, w.usedPct, w.windowMins])).toEqual([
      ["primary", 62, 300],
      ["secondary", 12, 10080],
    ])
    expect(q.plan).toBeUndefined()
  })

  test("other metered buckets are named and kept apart", () => {
    const q = quotaFromRead({
      rateLimits: { ...RECORDED, rateLimitReachedType: null },
      rateLimitsByLimitId: {
        other: {
          ...RECORDED,
          limitId: "other",
          limitName: "Spark",
          rateLimitReachedType: null,
          primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: null },
        },
      },
    } as never)!
    expect(q.windows.find((w) => w.id === "other.primary")).toMatchObject({ usedPct: 5, label: "Spark 5 h window" })
  })

  test("nothing reported, nothing emitted", () => {
    expect(quotaFromSnapshot(null)).toBeUndefined()
    expect(quotaFromSnapshot({ ...RECORDED, primary: null, rateLimitReachedType: undefined } as never)).toBeUndefined()
  })
})

describe("codex session: quota, context, /compact, /clear", () => {
  test("reads the account's rate limits at start", async () => {
    const { s, events } = await started()
    try {
      await until(() => events.some((e) => e.type === "quota.updated"))
      const q = events.find((e) => e.type === "quota.updated")
      expect(q?.type === "quota.updated" && q.data.status).toBe("limited")
    } finally {
      await s.close()
    }
  })

  test("token usage reports the context in use and the model's window", async () => {
    const { s, events } = await started()
    try {
      await s.prompt({ text: "hi" })
      await until(() => usages(events).some((u) => u.contextTokens !== undefined))
      expect(usages(events).at(-1)).toMatchObject({ contextTokens: 50_000, contextLimit: 200_000 })
    } finally {
      await s.close()
    }
  })

  test("/compact runs Codex's compaction turn; prompts sent meanwhile wait for it", async () => {
    const { s, events } = await started()
    try {
      await s.compact()
      await s.prompt({ text: "after" })
      await until(() => events.filter((e) => e.type === "turn.completed").length === 2)
      const starts = events.flatMap((e) => (e.type === "turn.started" ? [e.data.prompt] : []))
      expect(starts).toEqual(["/compact", "after"])
      expect(usages(events).find((u) => u.contextTokens === 8_000)).toBeDefined()
    } finally {
      await s.close()
    }
  })

  test("/clear moves to a new thread, reports an empty context and keeps the spend", async () => {
    const { s, events } = await started()
    try {
      await s.prompt({ text: "one" })
      await until(() => events.some((e) => e.type === "turn.completed"))
      const spent = usages(events).at(-1)!
      expect(s.resumeId()).toBe("thr_main")
      await s.clear()
      expect(s.resumeId()).toBe("thr_2")
      expect(events.some((e) => e.type === "agent.session" && e.data.sessionId === "thr_2")).toBe(true)
      expect(usages(events).at(-1)).toMatchObject({ contextTokens: 0, output: spent.output })
      // the new thread's turns count on top of what was spent before
      await s.prompt({ text: "two" })
      await until(() => events.filter((e) => e.type === "turn.completed").length === 2)
      const last = usages(events).at(-1)!
      expect(last.output ?? 0).toBeGreaterThan(spent.output ?? 0)
      expect(last.contextTokens).toBe(50_000)
    } finally {
      await s.close()
    }
  })
})
