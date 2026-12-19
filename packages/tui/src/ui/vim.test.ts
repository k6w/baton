import { expect, test } from "bun:test"
import { type VimState, vimGlyph, vimKey } from "../vim.ts"

/** Run keys from `text` with the cursor at `|`; returns the text with `|` at the cursor, and the state. */
function run(start: string, keys: string[], from: VimState = { mode: "normal" }) {
  let cursor = start.indexOf("|")
  let text = start.replace("|", "")
  let state = from
  for (const k of keys) {
    const r = vimKey(state, text, cursor, k)
    state = r.state
    text = r.text
    cursor = r.cursor
  }
  return { text: `${text.slice(0, cursor)}|${text.slice(cursor)}`, mode: state.mode, state }
}

test("gg and G jump to the first and last line", () => {
  expect(run("one\ntwo\nth|ree", ["g", "g"]).text).toBe("|one\ntwo\nthree")
  expect(run("o|ne\ntwo\nthree", ["G"]).text).toBe("one\ntwo\n|three")
  // a lone g does nothing and doesn't swallow the next key's meaning
  expect(run("a|b", ["g", "l"]).text).toBe("a|b")
})

test("yy then p puts the line below; P above", () => {
  expect(run("a|a\nbb", ["y", "y", "p"]).text).toBe("aa\n|aa\nbb")
  expect(run("aa\nb|b", ["y", "y", "P"]).text).toBe("aa\n|bb\nbb")
})

test("yw / dw fill the register that p pastes after the cursor", () => {
  expect(run("|foo bar", ["y", "w", "$", "p"]).text).toBe("foo barfoo| ")
  expect(run("|foo bar", ["d", "w", "$", "p"]).text).toBe("barfoo| ")
  expect(run("|abc", ["x", "p"]).text).toBe("b|ac")
  expect(run("|abc", ["p"]).text).toBe("|abc")
})

test("dd on a line fills the register; p brings it back", () => {
  expect(run("|one\ntwo", ["d", "d", "p"]).text).toBe("two\n|one")
})

test("u undoes changes, one at a time, including a whole insert", () => {
  expect(run("|foo bar", ["x", "x", "u"]).text).toBe("|oo bar")
  expect(run("|foo bar", ["x", "x", "u", "u"]).text).toBe("|foo bar")
  expect(run("|foo bar", ["d", "d", "u"]).text).toBe("|foo bar")
  // typing in insert mode isn't seen by the reducer: `u` after esc goes back to before `i`
  const ins = vimKey({ mode: "normal" }, "foo", 0, "i")
  expect(ins.state.mode).toBe("insert")
  const typed = vimKey(ins.state, "xyzfoo", 3, "escape")
  expect(typed.state.mode).toBe("normal")
  expect(vimKey(typed.state, "xyzfoo", 2, "u").text).toBe("foo")
  // nothing to undo: no change, still consumed
  const none = vimKey({ mode: "normal" }, "foo", 1, "u")
  expect(none.text).toBe("foo")
  expect(none.handled).toBe(true)
})

test("the core motions and edits still work next to the new keys", () => {
  expect(run("|foo bar", ["w"]).text).toBe("foo |bar")
  expect(run("foo |bar", ["b"]).text).toBe("|foo bar")
  expect(run("|foo bar", ["e"]).text).toBe("fo|o bar")
  expect(run("fo|o", ["0"]).text).toBe("|foo")
  expect(run("|foo", ["$"]).text).toBe("fo|o")
  expect(run("|foo bar", ["c", "w", "X"]).mode).toBe("insert")
  expect(run("|foo bar", ["c", "w"]).text).toBe("| bar")
  expect(run("ab|c", ["a"]).text).toBe("abc|")
  expect(run("a|b", ["A"]).mode).toBe("insert")
  expect(run("a|b", ["o"]).text).toBe("ab\n|")
})

test("esc leaves insert mode; the mode marker follows", () => {
  const r = vimKey({ mode: "insert" }, "abc", 3, "escape")
  expect(r.state.mode).toBe("normal")
  expect(r.cursor).toBe(2)
  expect(vimGlyph(r.state)).toBe("N❯ ")
  expect(vimGlyph({ mode: "insert" })).toBe("I❯ ")
  // insert mode leaves every other key to the text box (history, completion, enter keep working)
  expect(vimKey({ mode: "insert" }, "abc", 1, "x").handled).toBe(false)
  expect(vimKey({ mode: "normal" }, "abc", 1, "return").handled).toBe(false)
  expect(vimKey({ mode: "normal" }, "abc", 1, "ctrl:c").handled).toBe(false)
})

test("i then esc without typing leaves no no-op undo entry", () => {
  const ins = vimKey({ mode: "normal" }, "foo", 1, "x")
  const i = vimKey(ins.state, ins.text, 0, "i")
  const esc = vimKey(i.state, i.text, 0, "escape")
  expect(esc.state.undo?.length).toBe(1)
  expect(vimKey(esc.state, esc.text, 0, "u").text).toBe("foo")
})
