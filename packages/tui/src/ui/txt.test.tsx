import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { segs, toStyled } from "./styled.ts"
import { Txt } from "./Txt.tsx"

const L = (s: string) => ({ segs: [{ text: s }] })

test("Txt replaces content wholesale when it shrinks (no stale lines)", async () => {
  const variants = [[L("loading")], [L("a1"), L("a2"), L("a3")], [L("b1")], [L("c1"), L("c2")]]
  const [n, setN] = createSignal(0)
  const t = await testRender(
    () => (
      <box flexDirection="column">
        <Txt value={toStyled(variants[n()]!, 10)} />
        <Txt value={toStyled([L("---")], 10)} />
      </box>
    ),
    { width: 12, height: 8 },
  )
  const expected = [
    ["loading", "---"],
    ["a1", "a2", "a3", "---"],
    ["b1", "---"],
    ["c1", "c2", "---"],
  ]
  for (let i = 0; i < variants.length; i++) {
    setN(i)
    await t.renderOnce()
    const rows = t
      .captureCharFrame()
      .split("\n")
      .map((r) => r.trim())
      .filter(Boolean)
    expect(rows).toEqual(expected[i]!)
  }
  t.renderer.destroy()
})

test("C1 controls and escape codes in agent text never reach the terminal (toStyled and segs)", () => {
  const evil = "name\x9b2J\x9d0;pwned\x07\x1b[31mred\x85end"
  const text = (s: { chunks: { text: string }[] }) => s.chunks.map((c) => c.text).join("")
  for (const out of [text(toStyled([L(evil)], 40)), text(segs({ text: evil }, { text: "two\nlines" }))]) {
    expect(out).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/)
    expect(out).toContain("name")
    expect(out).toContain("red")
    expect(out).toContain("end")
    expect(out).not.toContain("pwned")
  }
  expect(text(segs({ text: "two\nlines" }))).toBe("two\nlines")
})
