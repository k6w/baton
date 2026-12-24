import { expect, test } from "bun:test"
import { loadTheme } from "@batonsh/themes"
import { width } from "../lines.ts"
import { carrotMark, LOGOS, logoLines, logoSize, pickLogo, watermark } from "./logo.ts"

test("every size is a clean rectangle of block characters", () => {
  for (const [size, rows] of Object.entries(LOGOS)) {
    if (size === "sm") continue
    const w = logoSize(size as keyof typeof LOGOS).width
    for (const r of rows) {
      expect(r).toMatch(/^[█▀▄ ]+$/)
      expect(width(r.trimEnd())).toBeLessThanOrEqual(w)
    }
  }
  expect(logoSize("lg")).toEqual({ width: 47, height: 6 })
  expect(logoSize("xl")).toEqual({ width: 94, height: 12 })
  expect(logoSize("md").height).toBe(3)
  // xl is lg at twice the size, pixel for pixel
  expect(LOGOS.xl[0]!.slice(0, 4)).toBe("████")
})

test("pickLogo: the largest that fits, at 80×24 and 200×60 lead panes", () => {
  // an empty lead at 80×24 has ~76 columns and ~12 free rows: the 6-row wordmark
  expect(pickLogo(76, 12)).toBe("lg")
  // at 200×60, ~196 columns and ~40 rows: the big one
  expect(pickLogo(196, 40)).toBe("xl")
  expect(pickLogo(40, 5)).toBe("md")
  expect(pickLogo(20, 5)).toBe("sm")
  expect(pickLogo(95, 40)).toBe("lg") // xl needs 94 + a margin each side
  expect(pickLogo(4, 1)).toBeUndefined()
})

test("logoLines centers the art and colors every row", () => {
  const lines = logoLines("lg", 67, "#123456")
  expect(lines).toHaveLength(6)
  for (const l of lines) {
    expect(l.segs[0]!.text).toBe(" ".repeat(10))
    expect(l.segs[1]!.fg).toBe("#123456")
  }
  const shaded = logoLines("md", 30, (r) => (r === 0 ? "#000001" : "#000002"))
  expect(shaded[0]!.segs[1]!.fg).toBe("#000001")
  expect(shaded[2]!.segs[1]!.fg).toBe("#000002")
  expect(
    logoLines("sm", 20, "#ffffff", "#ff0000")[0]!
      .segs.map((s) => s.text)
      .join(""),
  ).toContain("━━● baton")
})

test("watermark: faint, vertically centered in the free rows, tagline when there is room, nothing when cramped", () => {
  const t = loadTheme("baton", { appearance: "dark" })
  const w = watermark(t, 76, 14)
  const art = w.filter((l) => l.segs.some((s) => /█/.test(s.text)))
  expect(art.length).toBe(6)
  for (const l of art) expect(l.segs.find((s) => /█/.test(s.text))!.fg).toBe(t.textFaint)
  expect(w.some((l) => l.segs.some((s) => s.text.includes("every coding agent")))).toBe(true)
  const above = w.findIndex((l) => l.segs.some((s) => /█/.test(s.text)))
  expect(above).toBeGreaterThanOrEqual(1)
  expect(w.length).toBeLessThanOrEqual(14)
  expect(watermark(t, 76, 3)).toEqual([])
  expect(watermark(t, 10, 30)).toEqual([])
})

test("carrotMark: the largest lockup that fits, its cells left blank, centered; undefined when cramped", () => {
  const t = loadTheme("baton", { appearance: "dark" })
  expect(carrotMark(t, 146, 30)!.spot).toMatchObject({ width: 24, height: 12 })
  expect(carrotMark(t, 76, 12)!.spot).toMatchObject({ width: 16, height: 8 })
  expect(carrotMark(t, 76, 9)!.spot).toMatchObject({ width: 12, height: 6 })
  expect(carrotMark(t, 41, 9)!.spot).toMatchObject({ width: 12, height: 6 })
  expect(carrotMark(t, 76, 7)).toBeUndefined()
  expect(carrotMark(t, 40, 30)).toBeUndefined()
  for (const free of [8, 9, 12, 30]) {
    const { lines, spot } = carrotMark(t, 76, free)!
    expect(lines.length).toBeLessThanOrEqual(free)
    for (const line of lines.slice(spot.top, spot.top + spot.height)) {
      const [pad] = line.segs
      if (pad) expect(pad.text.length).toBeGreaterThanOrEqual(spot.left + spot.width)
      if (pad) expect(pad.text.trim()).toBe("")
    }
  }
})
