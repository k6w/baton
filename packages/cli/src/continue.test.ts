import { expect, test } from "bun:test"
import { lastRun, type RunListing, runLabel, runToContinue } from "./continue.ts"

const run = (o: Partial<RunListing> & { runId: string; startedAt: number }): RunListing => ({
  title: o.runId,
  agents: 1,
  added: 0,
  removed: 0,
  current: false,
  ...o,
})

test("plain baton continues the latest run when its lead was left up", () => {
  const runs = [
    run({ runId: "now", startedAt: 30, current: true, agents: 0 }),
    run({ runId: "b", startedAt: 20, unfinished: true }),
    run({ runId: "a", startedAt: 10, unfinished: true }),
  ]
  expect(runToContinue(runs)?.runId).toBe("b")
})

test("a finished latest run (its lead stopped) starts fresh, even if an older one is unfinished", () => {
  const runs = [
    run({ runId: "now", startedAt: 30, current: true, agents: 0 }),
    run({ runId: "b", startedAt: 20 }),
    run({ runId: "a", startedAt: 10, unfinished: true }),
  ]
  expect(runToContinue(runs)).toBeUndefined()
})

test("a daemon still running this project with agents: nothing to continue (the run goes on)", () => {
  const runs = [run({ runId: "now", startedAt: 30, current: true, agents: 2 }), run({ runId: "b", startedAt: 20, unfinished: true })]
  expect(runToContinue(runs)).toBeUndefined()
})

test("lastRun goes by time, not by the list's pinned-first order; empty runs are skipped", () => {
  const runs = [run({ runId: "old-pinned", startedAt: 1, pinned: true }), run({ runId: "empty", startedAt: 9, agents: 0 }), run({ runId: "new", startedAt: 5 })]
  expect(lastRun(runs)?.runId).toBe("new")
})

test("runLabel: the user's name wins over the title", () => {
  expect(runLabel({ title: "fix login", name: "Login" })).toBe("Login")
  expect(runLabel({ title: "fix login" })).toBe("fix login")
})

test("lastRun: the run this daemon already continued is the last one (--continue must not go back to the one before)", () => {
  const runs = [run({ runId: "now", startedAt: 10, lastActiveAt: 40, current: true, agents: 2 }), run({ runId: "b", startedAt: 20, lastActiveAt: 30 })]
  expect(lastRun(runs)?.runId).toBe("now")
})

test("an old run resumed later is the latest: activity counts, not when it was started", () => {
  const runs = [run({ runId: "b", startedAt: 20, lastActiveAt: 25 }), run({ runId: "a", startedAt: 10, lastActiveAt: 30, unfinished: true })]
  expect(runToContinue(runs)?.runId).toBe("a")
})
