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

const text = (s: { chunks: { text: string; fg?: unknown; bg?: unknown; attributes?: number }[] }) => s.chunks.map((c) => [c.text, c.fg, c.bg, c.attributes])

test("toStyled: cached rows and results match a fresh conversion, and change with width, height and rows", () => {
  const rows = [
    L("hello"),
    { segs: [{ text: "a very long row that will be clipped", fg: "#ff0000", bold: true }] },
    { bg: "#112233", segs: [{ text: "diff" }] },
  ]
  const a = toStyled(rows, 12)
  expect(toStyled(rows, 12)).toBe(a) // same rows, same size: the same StyledText (no repaint)
  const fresh = toStyled(rows.slice(), 12)
  expect(text(fresh)).toEqual(text(a))
  expect(toStyled(rows, 20)).not.toBe(a)
  expect(text(toStyled(rows, 20)).length).toBeGreaterThan(0)
  expect(toStyled(rows, 12, 5)).not.toBe(toStyled(rows, 12))
  // an array changed in place must not be served stale
  rows.push(L("more"))
  expect(text(toStyled(rows, 12)).map((c) => c[0])).toContain("more")
  // narrower then wider again: rows re-clip correctly both ways
  const w6 = text(toStyled([rows[1]!], 6))
    .map((c) => c[0])
    .join("")
  const w40 = text(toStyled([rows[1]!], 40))
    .map((c) => c[0])
    .join("")
  expect(w6.length).toBe(6)
  expect(w40.startsWith("a very long row that will be clipped")).toBe(true)
})

test("ScrollLines draws the same frame as one Txt while the tail grows and shrinks", async () => {
  const { BLOCK_ROWS, ScrollLines } = await import("./ScrollLines.tsx")
  const make = (n: number) => Array.from({ length: n }, (_, i) => L(`row ${i}`))
  const [lines, setLines] = createSignal(make(BLOCK_ROWS * 2 + 5))
  const H = BLOCK_ROWS * 3
  const one = await testRender(() => <Txt value={toStyled(lines(), 12)} />, { width: 14, height: H })
  const blocks = await testRender(() => <ScrollLines lines={lines()} width={12} height={H} fixed />, { width: 14, height: H })
  const frames = async () => {
    await one.renderOnce()
    await blocks.renderOnce()
    return [one.captureCharFrame(), blocks.captureCharFrame()]
  }
  let [a, b] = await frames()
  expect(b).toBe(a)
  // stream: the tail grows, then shrinks below a block boundary
  const kept = lines()
  setLines([...kept, L("new row")])
  ;[a, b] = await frames()
  expect(b).toBe(a)
  expect(b).toContain("new row")
  setLines(make(BLOCK_ROWS - 3))
  ;[a, b] = await frames()
  expect(b).toBe(a)
  expect(b).not.toContain(`row ${BLOCK_ROWS}`)
  one.renderer.destroy()
  blocks.renderer.destroy()
})
