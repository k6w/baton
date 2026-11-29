import { describe, expect, test } from "bun:test"
import { mixHex, pairChangedLines, tokenize, wordDiff } from "./word-diff.ts"

const marked = (s: { text: string; changed: boolean }[]) => s.map((x) => (x.changed ? `[${x.text}]` : x.text)).join("")

describe("wordDiff", () => {
  test("tokens are words, whitespace runs and punctuation", () => {
    expect(tokenize("foo(bar,  1)")).toEqual(["foo", "(", "bar", ",", "  ", "1", ")"])
  })

  test("marks only the changed word on each side", () => {
    const r = wordDiff("export const greeting = 'helo'", "export const greeting = 'hello'")
    expect(marked(r.del)).toBe("export const greeting = '[helo]'")
    expect(marked(r.add)).toBe("export const greeting = '[hello]'")
  })

  test("adjacent changed words become one highlight", () => {
    const r = wordDiff("let a = old value here", "let a = new thing here")
    expect(marked(r.add)).toBe("let a = [new thing] here")
  })

  test("unrelated lines are marked as fully changed", () => {
    const r = wordDiff("return x", "import { y } from 'z'")
    expect(r.del).toEqual([{ text: "return x", changed: true }])
    expect(r.add).toEqual([{ text: "import { y } from 'z'", changed: true }])
  })

  test("concatenating spans gives back the line", () => {
    const r = wordDiff("a.b(c, d) // note", "a.b(c, e) // notes")
    expect(r.del.map((s) => s.text).join("")).toBe("a.b(c, d) // note")
    expect(r.add.map((s) => s.text).join("")).toBe("a.b(c, e) // notes")
  })

  test("empty side", () => {
    expect(wordDiff("", "x")).toEqual({ del: [], add: [{ text: "x", changed: true }] })
  })
})

describe("pairChangedLines", () => {
  test("pairs the i-th removed with the i-th added line in each block", () => {
    expect(pairChangedLines(["ctx", "del", "del", "add", "ctx", "del", "add", "add", "add"])).toEqual([-1, 3, -1, 1, -1, 6, 5, -1, -1])
  })

  test("adds without removals stay unpaired", () => {
    expect(pairChangedLines(["add", "ctx", "del"])).toEqual([-1, -1, -1])
  })
})

test("mixHex", () => {
  expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080")
  expect(mixHex("transparent", "#ffffff", 0.5)).toBeUndefined()
})
