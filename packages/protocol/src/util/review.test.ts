import { describe, expect, test } from "bun:test"
import { formatReviewBlock, reviewAddressed, reviewDiffLines, reviewLocation } from "./review.ts"

const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1..2 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -10,4 +10,5 @@ export function f() {",
  " const a = 1",
  "-const b = 2",
  "+const b = 3",
  "+const c = 4",
  " return a",
  "\\ No newline at end of file",
  "diff --git a/old.txt b/old.txt",
  "deleted file mode 100644",
  "--- a/old.txt",
  "+++ /dev/null",
  "@@ -1,1 +0,0 @@",
  "-bye",
  "",
].join("\n")

describe("diff lines", () => {
  test("numbers new-side lines, old-side for removals; deleted files keep their path", () => {
    expect(reviewDiffLines(PATCH)).toEqual([
      { path: "src/app.ts", kind: "ctx", n: 10, text: "const a = 1" },
      { path: "src/app.ts", kind: "del", n: 11, text: "const b = 2" },
      { path: "src/app.ts", kind: "add", n: 11, text: "const b = 3" },
      { path: "src/app.ts", kind: "add", n: 12, text: "const c = 4" },
      { path: "src/app.ts", kind: "ctx", n: 13, text: "return a" },
      { path: "old.txt", kind: "del", n: 1, text: "bye" },
    ])
  })
})

describe("review block", () => {
  test("file:line, ranges, removed lines; quoted with the diff sign; sorted by file and line", () => {
    const block = formatReviewBlock(
      [
        {
          path: "src/app.ts",
          lines: [
            { kind: "add", n: 11, text: "const b = 3" },
            { kind: "add", n: 12, text: "const c = 4" },
          ],
          text: "why two constants?",
        },
        { path: "old.txt", lines: [{ kind: "del", n: 1, text: "bye" }], text: "keep this file" },
        { path: "src/app.ts", lines: [{ kind: "ctx", n: 10, text: "const a = 1" }], text: "rename a\nto alpha" },
      ],
      "  also add a test ",
    )
    expect(block).toBe(
      [
        "Review of your changes (3 comments) — address each one, then reply with what you changed:",
        "",
        "old.txt:1 (removed)",
        "  > - bye",
        "  keep this file",
        "",
        "src/app.ts:10",
        "  >   const a = 1",
        "  rename a",
        "  to alpha",
        "",
        "src/app.ts:11-12",
        "  > + const b = 3",
        "  > + const c = 4",
        "  why two constants?",
        "",
        "Overall: also add a test",
      ].join("\n"),
    )
  })

  test("one comment, no note; empty comments are dropped", () => {
    const block = formatReviewBlock([
      { path: "a.ts", lines: [{ kind: "add", n: 3, text: "x" }], text: "use y" },
      { path: "a.ts", lines: [{ kind: "add", n: 4, text: "z" }], text: "   " },
    ])
    expect(block.split("\n")[0]).toBe("Review of your changes (1 comment) — address each one, then reply with what you changed:")
    expect(block).not.toContain("Overall")
    expect(block).not.toContain(":4")
  })

  test("long lines are cut, tabs expanded; long ranges keep their first and last lines", () => {
    const long = "x".repeat(400)
    const lines = Array.from({ length: 20 }, (_, i) => ({ kind: "add", n: i + 1, text: i === 0 ? long : `\tline ${i + 1}` }))
    const block = formatReviewBlock([{ path: "big.ts", lines, text: "split this" }])
    expect(block).toContain("big.ts:1-20")
    const first = block.split("\n").find((l) => l.includes("xxx")) as string
    expect(first.endsWith("…")).toBe(true)
    expect(first.length).toBeLessThan(170)
    expect(block).toContain("  > +   line 2")
    expect(block).toContain("  > … 14 more lines")
    expect(block).toContain("  > +   line 20")
    expect(block).not.toContain("line 10\n")
  })

  test("location label", () => {
    expect(reviewLocation({ path: "a", lines: [{ kind: "add", n: 5 }] })).toBe("a:5")
    expect(
      reviewLocation({
        path: "a",
        lines: [
          { kind: "del", n: 5 },
          { kind: "add", n: 5 },
          { kind: "add", n: 6 },
        ],
      }),
    ).toBe("a:5-6")
    expect(reviewLocation({ path: "a", lines: [] })).toBe("a")
  })
})

describe("addressed?", () => {
  const now = reviewDiffLines(PATCH)
  test("unchanged lines (even shifted) are not addressed; changed or reverted ones are", () => {
    expect(reviewAddressed({ path: "src/app.ts", lines: [{ kind: "add", text: "const c = 4" }] }, now)).toBe(false)
    expect(reviewAddressed({ path: "src/app.ts", lines: [{ kind: "add", text: "const a = 1" }] }, now)).toBe(false)
    expect(reviewAddressed({ path: "src/app.ts", lines: [{ kind: "add", text: "const c = 5" }] }, now)).toBe(true)
    expect(reviewAddressed({ path: "src/app.ts", lines: [{ kind: "del", text: "const a = 1" }] }, now)).toBe(true)
    expect(reviewAddressed({ path: "gone.ts", lines: [{ kind: "add", text: "x" }] }, now)).toBe(true)
  })
})
