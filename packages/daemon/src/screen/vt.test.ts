import { describe, expect, test } from "bun:test"
import { encodeKeys, VtScreen } from "./vt.ts"

describe("VtScreen", () => {
  test("prints, wraps and scrolls", () => {
    const s = new VtScreen(5, 3)
    s.write("abcdefg\r\nxy\r\nz\r\nlast")
    expect(s.lines()).toEqual(["xy", "z", "last"])
  })

  test("cursor moves and erase", () => {
    const s = new VtScreen(10, 3)
    s.write("hello\x1b[2;3Hmid\x1b[1;1H\x1b[2K\x1b[3;1Hxx\x1b[1D!")
    expect(s.lines()).toEqual(["", "  mid", "x!"])
    s.write("\x1b[2J")
    expect(s.text()).toBe("")
  })

  test("colors and attributes land in cells", () => {
    const s = new VtScreen(10, 2)
    s.write("\x1b[1;31mR\x1b[0m\x1b[38;5;200mP\x1b[48;2;1;2;3mT\x1b[7mI")
    const row = s.cells()[0] ?? []
    expect(row[0]).toMatchObject({ ch: "R", fg: 1, bold: true })
    expect(row[1]).toMatchObject({ ch: "P", fg: 200 })
    expect(row[2]).toMatchObject({ ch: "T", bg: "#010203" })
    expect(row[3]?.inverse).toBe(true)
  })

  test("alternate screen keeps the main one", () => {
    const s = new VtScreen(10, 2)
    s.write("main")
    s.write("\x1b[?1049h\x1b[Halt")
    expect(s.lines()[0]).toBe("alt")
    s.write("\x1b[?1049l")
    expect(s.lines()[0]).toBe("main")
  })

  test("scroll region, split sequences, OSC title, DSR reply", () => {
    const s = new VtScreen(6, 4)
    let reply = ""
    s.reply = (r) => {
      reply += r
    }
    s.write("top\r\n1\r\n2\r\nbot")
    s.write("\x1b[2;3r\x1b[3;1H\n")
    expect(s.lines()).toEqual(["top", "2", "", "bot"])
    s.write("\x1b]0;my ti")
    s.write("tle\x07\x1b[")
    s.write("6n")
    expect(s.title).toBe("my title")
    expect(reply).toBe("\x1b[3;1R")
  })
})

describe("encodeKeys", () => {
  test("named keys and chords", () => {
    expect(encodeKeys("q{Enter}")).toBe("q\r")
    expect(encodeKeys("{Ctrl+C}{up}{Tab}{Esc}")).toBe("\x03\x1b[A\t\x1b")
    expect(encodeKeys("{Alt+x}")).toBe("\x1bx")
    expect(encodeKeys("{{}a}")).toBe("{a}")
    expect(encodeKeys("{nope}")).toBe("{nope}")
  })
})
