import { expect, test } from "bun:test"
import { cleanTitle, titleFromTask } from "./title.ts"

test("titleFromTask: the first sentence, without trailing punctuation", () => {
  expect(titleFromTask("fix the login redirect. Then add a test for it.")).toBe("fix the login redirect")
  expect(titleFromTask("  why is the build slow?\nmore details here")).toBe("why is the build slow")
  expect(titleFromTask("\n\nAdd dark mode")).toBe("Add dark mode")
})

test("titleFromTask: drops a leading slash command, @mentions and markup", () => {
  expect(titleFromTask("@codex-1, refactor the `auth` module")).toBe("refactor the auth module")
  expect(titleFromTask("/recipe tdd parse dates in the CSV importer")).toBe("tdd parse dates in the CSV importer")
  expect(titleFromTask("ask @claude-2 to **review** the parser")).toBe("ask to review the parser")
  expect(titleFromTask("```\ncode only\n```")).toBe("")
  expect(titleFromTask("/quit")).toBe("")
})

test("titleFromTask: long tasks are cut at a word boundary to ~60 characters", () => {
  const t = titleFromTask("Analyze the repository and see if we can take anything interesting from it and make it into the product that is actually helpful")
  expect(t.length).toBeLessThanOrEqual(60)
  expect(t.endsWith("…")).toBe(true)
  expect(t).toStartWith("Analyze the repository and see if we can take anything")
  // one long word is cut mid-word rather than left empty
  expect(titleFromTask("x".repeat(100)).length).toBe(60)
})

test("titleFromTask: deterministic", () => {
  const task = "resume the video thing, why is it taking 1.5h for a few minutes of clip?"
  expect(titleFromTask(task)).toBe(titleFromTask(task))
  expect(titleFromTask(task)).toBe("resume the video thing, why is it taking 1.5h for a few…")
})

test("cleanTitle: one line, trimmed, capped", () => {
  expect(cleanTitle("  Login\n redirect  fix ")).toBe("Login redirect fix")
  expect(cleanTitle("a".repeat(100)).length).toBe(80)
})
