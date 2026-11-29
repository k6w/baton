import { expect, test } from "bun:test"
import { fuzzyFilter, fuzzyMatch, highlightRuns } from "./fuzzy.ts"

test("subsequence matching, case-insensitive", () => {
  expect(fuzzyMatch("mrg", "merge")).toBeDefined()
  expect(fuzzyMatch("MRG", "merge")).toBeDefined()
  expect(fuzzyMatch("gm", "merge")).toBeUndefined()
  expect(fuzzyMatch("mergee", "merge")).toBeUndefined()
  expect(fuzzyMatch("", "anything")).toEqual({ score: 0, positions: [] })
})

test("positions point at the matched characters", () => {
  expect(fuzzyMatch("mrg", "merge")?.positions).toEqual([0, 2, 3])
  // prefers the word start `app` over the `a` in `src`... there is none; picks `a` of app
  expect(fuzzyMatch("sap", "src/app.tsx")?.positions).toEqual([0, 4, 5])
})

test("prefix and word starts outrank scattered matches", () => {
  const ranked = fuzzyFilter(["remerge", "merge", "my-range"], "mer", (s) => s).map((r) => r.item)
  expect(ranked[0]).toBe("merge")
  const files = fuzzyFilter(["packages/tui/src/App.tsx", "src/app.ts", "docs/mapping.md"], "app", (s) => s).map((r) => r.item)
  expect(files[0]).toBe("src/app.ts")
  expect(files).toContain("docs/mapping.md")
})

test("prefers a later word start when the rest still fits", () => {
  // "ts" should hit the extension .ts rather than the "t" inside "status"
  const m = fuzzyMatch("ts", "status.ts")!
  expect(m.positions).toEqual([7, 8])
})

test("empty query keeps the input order", () => {
  expect(fuzzyFilter(["b", "a", "c"], "", (s) => s).map((r) => r.item)).toEqual(["b", "a", "c"])
})

test("highlightRuns groups hits", () => {
  expect(highlightRuns("merge", [0, 2, 3])).toEqual([
    { text: "m", hit: true },
    { text: "e", hit: false },
    { text: "rg", hit: true },
    { text: "e", hit: false },
  ])
  // offset: positions are relative to a label that starts after a prefix
  expect(highlightRuns("/merge", [0], 1)[1]).toEqual({ text: "m", hit: true })
})
