import { expect, test } from "bun:test"
import { nextWord, prevWord, type VimState, vimGlyph, vimKey } from "./vim.ts"

/** Run keys from `text` with the cursor at `|`; returns the text with `|` at the cursor, and the mode. */
function run(start: string, keys: string[], mode: VimState["mode"] = "normal") {
  let cursor = start.indexOf("|")
  let text = start.replace("|", "")
  let state: VimState = { mode }
  const handled: boolean[] = []
  let history: string | undefined
  for (const k of keys) {
    const r = vimKey(state, text, cursor, k)
    state = r.state
    text = r.text
    cursor = r.cursor
    handled.push(r.handled)
    history = r.history ?? history
  }
  return { text: `${text.slice(0, cursor)}|${text.slice(cursor)}`, mode: state.mode, handled, history }
}

test("word motions", () => {
  expect(nextWord("foo bar", 0)).toBe(4)
  expect(nextWord("foo.bar", 0)).toBe(3)
  expect(prevWord("foo bar", 6)).toBe(4)
  expect(prevWord("foo bar", 4)).toBe(0)
  expect(run("|foo bar baz", ["w", "w"]).text).toBe("foo bar |baz")
  expect(run("foo bar ba|z", ["b", "b"]).text).toBe("foo |bar baz")
  expect(run("|foo bar", ["e"]).text).toBe("fo|o bar")
})

test("h l 0 $ stay on the line", () => {
  expect(run("a\nb|cd\ne", ["h", "h"]).text).toBe("a\n|bcd\ne")
  expect(run("a\nb|cd\ne", ["l", "l", "l"]).text).toBe("a\nbc|d\ne")
  expect(run("a\nbc|d\ne", ["0"]).text).toBe("a\n|bcd\ne")
  expect(run("a\n|bcd\ne", ["$"]).text).toBe("a\nbc|d\ne")
})

test("j k move between lines and fall through to history at the edges", () => {
  expect(run("abc\nde|f", ["k"]).text).toBe("ab|c\ndef")
  expect(run("ab|c\nx", ["j"]).text).toBe("abc\n|x")
  expect(run("ab|c", ["k"]).history).toBe("up")
  expect(run("ab|c", ["j"]).history).toBe("down")
})

test("x dd D cw edit", () => {
  expect(run("a|bc", ["x"]).text).toBe("a|c")
  expect(run("ab|c", ["x"]).text).toBe("a|b")
  expect(run("one\ntw|o\nthree", ["d", "d"]).text).toBe("one\n|three")
  expect(run("one\ntw|o", ["d", "d"]).text).toBe("on|e")
  expect(run("foo |bar baz", ["d", "w"]).text).toBe("foo |baz")
  expect(run("foo |bar baz", ["D"]).text).toBe("foo| ")
  const cw = run("foo |bar baz", ["c", "w"])
  expect(cw.text).toBe("foo | baz")
  expect(cw.mode).toBe("insert")
  expect(run("foo |bar", ["c", "c"]).text).toBe("|")
})

test("i a A I o O enter insert mode at the right place", () => {
  expect(run("a|bc", ["i"])).toMatchObject({ text: "a|bc", mode: "insert" })
  expect(run("a|bc", ["a"]).text).toBe("ab|c")
  expect(run("a|bc\nd", ["A"]).text).toBe("abc|\nd")
  expect(run("  a|bc", ["I"]).text).toBe("  |abc")
  expect(run("a|bc\nd", ["o"]).text).toBe("abc\n|\nd")
  expect(run("x\na|bc", ["O"]).text).toBe("x\n|\nabc")
})

test("insert mode leaves keys to the text box; esc goes to normal one left", () => {
  const r = run("ab|c", ["q", "escape"], "insert")
  expect(r.handled).toEqual([false, true])
  expect(r).toMatchObject({ text: "a|bc", mode: "normal" })
  // esc in normal mode is the composer's (clear / interrupt)
  expect(run("a|b", ["escape"]).handled).toEqual([false])
})

test("unknown characters are swallowed in normal mode, named keys pass through", () => {
  expect(run("a|b", ["z", "return"]).handled).toEqual([true, false])
  expect(run("a|b", ["d", "z"])).toMatchObject({ text: "a|b", mode: "normal" })
})

test("prompt glyph", () => {
  expect(vimGlyph({ mode: "normal" })).toBe("N❯ ")
  expect(vimGlyph({ mode: "insert" })).toBe("I❯ ")
})
