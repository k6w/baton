import { describe, expect, test } from "bun:test"
import { RunState } from "@batonsh/kernel"
import type { QuotaView } from "@batonsh/protocol"
import { loadTheme } from "@batonsh/themes"
import { contextMeter, contextMeterSegs, formatReset, quotaLines, quotaText, quotaWindowText, windowName } from "./context-meter.ts"
import { contextPct } from "./models.ts"

const t = loadTheme("baton", { appearance: "dark" })
const text = (segs: { text: string }[]) => segs.map((s) => s.text).join("")

describe("context meter", () => {
  test("reads the reported tokens and window", () => {
    expect(contextMeter({ usage: { contextTokens: 84_000, contextLimit: 200_000 } })).toEqual({ pct: 42, tone: "normal" })
    expect(text(contextMeterSegs({ usage: { contextTokens: 84_000, contextLimit: 200_000 } }, t))).toBe("ctx 42%")
  })

  test("warning tone above 80 %, error from 95 %", () => {
    expect(contextMeter({ usage: { contextTokens: 80, contextLimit: 100 } })?.tone).toBe("normal")
    expect(contextMeter({ usage: { contextTokens: 81, contextLimit: 100 } })?.tone).toBe("warning")
    expect(contextMeter({ usage: { contextTokens: 97, contextLimit: 100 } })?.tone).toBe("error")
    const segs = contextMeterSegs({ usage: { contextTokens: 90, contextLimit: 100 } }, t)
    expect(segs.at(-1)).toMatchObject({ text: "90%", fg: t.warning })
  })

  test("hidden when unknown: never a guessed window", () => {
    expect(contextMeter({ usage: {} })).toBeUndefined()
    expect(contextMeter(undefined)).toBeUndefined()
    // tokens but no window: the model name is not used to guess one
    expect(contextMeter({ usage: { contextTokens: 120_000 } })).toBeUndefined()
    expect(contextPct({ model: "claude-sonnet-5-5", usage: { input: 0, cachedInput: 0, contextTokens: 120_000 } })).toBeUndefined()
    expect(contextMeterSegs({ usage: { contextTokens: 5 } }, t)).toEqual([])
  })

  test("clamps to 0..100", () => {
    expect(contextMeter({ usage: { contextTokens: 300, contextLimit: 200 } })?.pct).toBe(100)
  })

  test("follows usage.updated through the run state", () => {
    const s = new RunState()
    s.apply({ type: "agent.spawned", agentId: "a1", data: { agentId: "a1", name: "w", adapter: "mock", cwd: "/" }, seq: 1, ts: 1, runId: "r", v: 1 } as never)
    expect(contextMeter(s.agents.get("a1"))).toBeUndefined()
    s.apply({
      type: "usage.updated",
      agentId: "a1",
      data: { input: 1, cachedInput: 0, output: 1, reasoning: 0, contextTokens: 170_000, contextLimit: 200_000, source: "reported", mode: "cumulative" },
      seq: 2,
      ts: 2,
      runId: "r",
      v: 1,
    } as never)
    expect(contextMeter(s.agents.get("a1"))).toEqual({ pct: 85, tone: "warning" })
  })
})

describe("quota lines", () => {
  const now = new Date(2026, 11, 19, 12, 0).getTime()
  const codex: QuotaView = {
    vendor: "Codex",
    windows: [
      { id: "secondary", usedPct: 12, windowMins: 10_080 },
      { id: "primary", usedPct: 62.4, windowMins: 300, resetsAt: new Date(2026, 11, 19, 18, 27).getTime() },
    ],
    ts: now,
  }

  test("window names from label, known ids or length", () => {
    expect(windowName({ id: "primary", usedPct: 1, windowMins: 300 })).toBe("5 h window")
    expect(windowName({ id: "x", usedPct: 1, windowMins: 10_080 })).toBe("weekly window")
    expect(windowName({ id: "five_hour", usedPct: 1 })).toBe("5 h window")
    expect(windowName({ id: "x", usedPct: 1, label: "Opus" })).toBe("Opus")
  })

  test("Codex: 62% of 5 h window, resets 18:27 (shortest window first)", () => {
    expect(quotaText(codex, now)).toBe("Codex: 62% of 5 h window, resets 18:27 · 12% of weekly window")
  })

  test("a reset in the past is left out; later days get a weekday or date", () => {
    expect(quotaWindowText({ id: "p", usedPct: 5, windowMins: 300, resetsAt: now - 1000 }, now)).toBe("5% of 5 h window")
    expect(formatReset(new Date(2026, 11, 21, 9, 5).getTime(), now)).toBe("Mon 09:05")
    expect(formatReset(new Date(2027, 0, 30, 9, 5).getTime(), now)).toBe("Jan 30")
  })

  test("a refused vendor says so, in the error tone", () => {
    const lines = quotaLines([{ ...codex, status: "limited" }], now, t)
    expect(text(lines.at(-1)!.segs)).toContain("limit reached")
    expect(lines.at(-1)!.segs[0]?.fg).toBe(t.error)
  })

  test("nothing shown when no adapter reported any", () => {
    expect(quotaLines([], now, t)).toEqual([])
    expect(quotaLines([{ vendor: "Claude", windows: [], ts: now }], now, t)).toEqual([])
  })

  test("a section heading then one row per vendor, sorted", () => {
    const lines = quotaLines([codex, { vendor: "Claude", windows: [{ id: "five_hour", usedPct: 30 }], ts: now }], now, t)
    expect(lines.map((l) => text(l.segs))).toEqual(["", "Rate limits", "  Claude: 30% of 5 h window", `  ${quotaText(codex, now)}`])
  })
})
