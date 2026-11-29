import { expect, test } from "bun:test"
import { appendLog, conflictsSince, editSection, findSection, lastEditOf, parsePlan, planSummary, seedPlan, whoDoesWhat } from "./plan-doc.ts"

test("seed: goal, approach from the tasks, empty decisions and questions, who does what, a log", () => {
  const text = seedPlan({
    title: "Rate-limit the login",
    tasks: [
      { taskId: "t1", title: "Add the limiter", owner: "codex-1", state: "working" },
      { taskId: "t2", title: "Tests", deps: ["t1"] },
    ],
  })
  expect(text.startsWith("# PLAN — Rate-limit the login\n")).toBe(true)
  expect(parsePlan(text).sections.map((s) => s.title)).toEqual(["Goal", "Approach", "Decisions", "Open questions", "Who does what", "Log"])
  expect(findSection(text, "goal")?.body).toBe("Rate-limit the login")
  expect(findSection(text, "Approach")?.body).toBe("1. Add the limiter\n2. Tests")
  expect(findSection(text, "Who does what")?.body).toBe("- **t1** Add the limiter — codex-1 (working)\n- **t2** Tests — unassigned · after t1")
  expect(findSection(text, "Decisions")?.body).toBe("_(none yet)_")
})

test("edit: replace, append (over the placeholder), new sections land before the Log, a repeated heading is dropped", () => {
  let text = seedPlan({ title: "x" })
  text = editSection(text, "decisions", "- use a token bucket", "append")
  expect(findSection(text, "Decisions")?.body).toBe("- use a token bucket")
  text = editSection(text, "Decisions", "- per IP, 5/min", "append")
  expect(findSection(text, "Decisions")?.body).toBe("- use a token bucket\n- per IP, 5/min")
  text = editSection(text, "Decisions", "## Decisions\n- just one", "replace")
  expect(findSection(text, "Decisions")?.body).toBe("- just one")
  text = editSection(text, "Risks", "- the cache", "replace")
  const titles = parsePlan(text).sections.map((s) => s.title)
  expect(titles.at(-1)).toBe("Log")
  expect(titles.at(-2)).toBe("Risks")
  // headings in code fences are not sections
  text = editSection(text, "Approach", "```md\n## not a section\n```", "replace")
  expect(parsePlan(text).sections.some((s) => s.title === "not a section")).toBe(false)
})

test("log lines are attributed and timed", () => {
  const at = new Date(2026, 10, 29, 9, 5).getTime()
  const text = appendLog(seedPlan(), "codex-1", "the API  is\nsnake_case", at)
  expect(findSection(text, "Log")?.body).toBe("- 09:05 codex-1: the API is snake_case")
})

test("conflicts: only a change to the same section (or the whole doc) since the base", () => {
  const edits = [
    { version: 1, section: "*", by: "lead", at: 1, op: "seed" as const },
    { version: 2, section: "Decisions", by: "a", at: 2, op: "replace" as const },
    { version: 3, section: "Log", by: "b", at: 3, op: "note" as const },
  ]
  expect(conflictsSince(edits, 1, "decisions")?.by).toBe("a")
  expect(conflictsSince(edits, 1, "Open questions")).toBeUndefined()
  expect(conflictsSince(edits, 2, "Decisions")).toBeUndefined()
  expect(conflictsSince(edits, 0, "Open questions")?.version).toBe(1)
  expect(lastEditOf({ text: seedPlan(), edits }, "Goal")?.by).toBe("lead")
  expect(lastEditOf({ text: seedPlan(), edits }, "Decisions")?.by).toBe("a")
})

test("summary: goal, approach, decisions and questions that say something; clipped", () => {
  const text = editSection(seedPlan({ title: "Ship it" }), "Decisions", "- bun only", "replace")
  const s = planSummary(text)
  expect(s).toContain("### Goal\nShip it")
  expect(s).toContain("### Decisions\n- bun only")
  expect(s).not.toContain("Open questions")
  expect(s).not.toContain("Log")
  expect(planSummary(editSection(text, "Goal", "x".repeat(3000), "replace"), 200).length).toBeLessThanOrEqual(200)
  expect(whoDoesWhat([])).toBe("_(none yet)_")
})
