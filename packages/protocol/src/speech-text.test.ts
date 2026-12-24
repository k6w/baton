import { expect, test } from "bun:test"
import { placeSpeech, type SpokenText } from "./speech-text.ts"

/** A message box: `|` is the cursor. */
function box(start: string) {
  let cursor = start.indexOf("|")
  let text = start.replace("|", "")
  let spoken: SpokenText | undefined
  return {
    say(said: string) {
      const r = placeSpeech(spoken, text, cursor, said)
      spoken = r.spoken
      text = r.box
      cursor = r.cursor
      return `${text.slice(0, cursor)}|${text.slice(cursor)}`
    },
    edit(to: string) {
      cursor = to.indexOf("|")
      text = to.replace("|", "")
    },
  }
}

test("words grow and are corrected in place, spaced from what is around them", () => {
  const b = box("fix|the bug")
  expect(b.say("")).toBe("fix|the bug")
  expect(b.say("hell")).toBe("fix hell |the bug")
  expect(b.say("Hello there")).toBe("fix Hello there |the bug")
  expect(b.say("Hello")).toBe("fix Hello |the bug")
  // cancelled: as if nothing was said
  expect(b.say("")).toBe("fix|the bug")
  const c = box("say |.")
  expect(c.say("hi")).toBe("say hi|.")
})

test("typing around the words moves them; the cursor stays where the person put it", () => {
  const b = box("|")
  b.say("one two")
  b.edit("Note:| one two")
  expect(b.say("one two three")).toBe("Note:| one two three")
  b.edit("Note: one two three, ok|")
  expect(b.say("one two three four")).toBe("Note: one two three four, ok|")
})

test("changed words are the person's own: only what is said after goes in, at the cursor", () => {
  const b = box("|")
  b.say("ship it to morrow")
  b.edit("ship it tomorrow|")
  expect(b.say("ship it to morrow please")).toBe("ship it tomorrow please|")
  expect(b.say("ship it to morrow please and thanks")).toBe("ship it tomorrow please and thanks|")
  // deleted: it doesn't come back
  b.edit("|")
  expect(b.say("ship it to morrow please and thanks")).toBe("|")
  expect(b.say("ship it to morrow please and thanks again")).toBe("again|")
})

test("the same word elsewhere in the box is never taken for the spoken one", () => {
  const b = box("Fix the parser: |")
  expect(b.say("the")).toBe("Fix the parser: the|")
  b.edit("Fix the parser: |")
  expect(b.say("the end")).toBe("Fix the parser: end|")
  expect(b.say("")).toBe("Fix the parser: |")
  // a space typed where there was one already: still one
  const c = box("a|")
  c.say("b")
  c.edit("a | b")
  expect(c.say("b c")).toBe("a |b c")
})
