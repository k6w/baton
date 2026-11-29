import { expect, test } from "bun:test"
import { digest } from "@batonsh/kernel"
import { AwayTracker, digestAfterS, digestLines, loadDigest, shouldShowDigest } from "./digest.ts"
import { T0, teamRun } from "./team-fixture.ts"

const events = teamRun()

test("card lines from the kernel digest: what waits first, then failures, then merges", () => {
  const d = digest(events, T0 + 35_000)
  const lines = digestLines(d)
  expect(lines.map((l) => `${l.key} ${l.text}`)).toEqual([
    "1 1 question waiting for you (lead)",
    "2 claude-2 failed: merge failed: tests failed",
    "3 merged: codex-1 (1 file)",
  ])
  expect(lines[1]!.jump).toEqual({ kind: "agent", agentId: "a2" })
  expect(lines[0]!.jump).toEqual({ kind: "questions" })
})

test("loadDigest: daemon first, local events as the fallback", async () => {
  const fromDaemon = await loadDigest(T0, { call: async () => ({ digest: { ...digest(events, T0), headline: "from daemon" } }) })
  expect(fromDaemon?.headline).toBe("from daemon")
  const local = await loadDigest(T0 + 35_000, {
    call: async () => {
      throw new Error("unknown method")
    },
    events: () => events,
  })
  expect(local?.merged.map((m) => m.agent)).toEqual(["codex-1"])
  expect(await loadDigest(0, {})).toBeUndefined()
})

test("settings read defensively", () => {
  expect(digestAfterS(undefined)).toBe(300)
  expect(digestAfterS({ digest_after_s: "x" })).toBe(300)
  expect(digestAfterS({ digest_after_s: 0 })).toBe(0)
  expect(digestAfterS({ digest_after_s: 60 })).toBe(60)
})

test("shown only after the threshold, and only when something happened", () => {
  expect(shouldShowDigest(299_000, 300, { empty: false })).toBe(false)
  expect(shouldShowDigest(300_000, 300, { empty: false })).toBe(true)
  expect(shouldShowDigest(900_000, 300, { empty: true })).toBe(false)
  expect(shouldShowDigest(900_000, 0, { empty: false })).toBe(false)
})

test("AwayTracker keeps the first blur", () => {
  const a = new AwayTracker()
  a.blur(1000)
  a.blur(5000)
  expect(a.away).toBe(true)
  expect(a.focus(400_000, 300)).toBe(1000)
  expect(a.away).toBe(false)
  a.blur(0)
  expect(a.focus(10_000, 300)).toBeUndefined()
})
