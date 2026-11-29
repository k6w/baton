import { expect, test } from "bun:test"
import { dateTerms, filterRuns } from "./history-filter.ts"

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime()
const runs = [
  { runId: "run_a", startedAt: at(2026, 11, 28), title: "Fix the login button", adapters: ["claude"], agentNames: ["fixer", "reviewer"] },
  { runId: "run_b", startedAt: at(2026, 10, 3), title: "Add dark mode", adapters: ["codex"], agentNames: ["painter"], name: "theme work" },
  { runId: "run_c", startedAt: at(2026, 9, 14), title: "Refactor login flow", adapters: ["claude", "codex"], agentNames: ["mover"], pinned: true },
]
const ids = (q: string) => filterRuns(runs, q).map((r) => r.runId)

test("empty query keeps everything, pinned first", () => {
  expect(ids("")).toEqual(["run_c", "run_a", "run_b"])
})

test("matches task text, run name, agent names, adapters", () => {
  expect(ids("login")).toEqual(["run_c", "run_a"])
  expect(ids("THEME")).toEqual(["run_b"])
  expect(ids("painter")).toEqual(["run_b"])
  expect(ids("codex")).toEqual(["run_c", "run_b"])
})

test("every word must match somewhere", () => {
  expect(ids("login fixer")).toEqual(["run_a"])
  expect(ids("login painter")).toEqual([])
})

test("dates: ISO, month names, day/month", () => {
  expect(ids("2026-11-28")).toEqual(["run_a"])
  expect(ids("oct")).toEqual(["run_b"])
  expect(ids("september 14")).toEqual(["run_c"])
  expect(dateTerms(at(2026, 11, 28))).toContain("28/11/2026")
})
