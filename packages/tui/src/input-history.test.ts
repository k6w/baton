import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { composerConfig, HistoryCursor, historyFile, historyFor, InputHistory } from "./input-history.ts"

const tmp = () => mkdtempSync(join(tmpdir(), "baton-hist-"))

test("entries persist across instances, newest first, deduplicated", () => {
  const file = join(tmp(), "h.jsonl")
  const a = new InputHistory(file, 100)
  a.add("one")
  a.add("two")
  a.add("one")
  a.add("  ")
  expect(a.entries()).toEqual(["one", "two"])
  const b = new InputHistory(file, 100)
  expect(b.entries()).toEqual(["one", "two"])
})

test("multi-line entries survive the file round trip", () => {
  const file = join(tmp(), "h.jsonl")
  new InputHistory(file).add("line 1\nline 2")
  expect(new InputHistory(file).at(0)).toBe("line 1\nline 2")
})

test("capped at size and compacted on disk", () => {
  const file = join(tmp(), "h.jsonl")
  const h = new InputHistory(file, 4)
  for (let i = 0; i < 10; i++) h.add(`m${i}`)
  expect(h.entries()).toEqual(["m9", "m8", "m7", "m6"])
  const lines = readFileSync(file, "utf8").trim().split("\n")
  expect(lines.length).toBeLessThanOrEqual(6)
  expect(new InputHistory(file, 4).entries()).toEqual(["m9", "m8", "m7", "m6"])
})

test("corrupt lines are skipped", () => {
  const file = join(tmp(), "h.jsonl")
  writeFileSync(file, `{"t":"ok"}\nnot json\n{"x":1}\n`)
  expect(new InputHistory(file).entries()).toEqual(["ok"])
})

test("reverse search: substring, newest first, continue from the next index", () => {
  const h = new InputHistory(undefined)
  for (const t of ["/merge all", "fix the build", "/merge codex-1", "hello"]) h.add(t)
  const first = h.search("merg")
  expect(first).toEqual({ index: 1, text: "/merge codex-1" })
  expect(h.search("MERG", first!.index + 1)).toEqual({ index: 3, text: "/merge all" })
  expect(h.search("merg", 4)).toBeUndefined()
  expect(h.search("", 0)?.text).toBe("hello")
})

test("history file per project root, or one global file", () => {
  process.env.BATON_STATE_DIR = tmp()
  const a = historyFile("/work/app")
  const b = historyFile("/work/other")
  expect(a).not.toBe(b)
  expect(a).toContain("app-")
  expect(historyFile("/work/app", "global")).toEndWith("global.jsonl")
  expect(historyFor("/work/app")).toBe(historyFor("/work/app"))
})

test("cursor: ↑ walks older, ↓ walks back and restores the draft", () => {
  const h = new InputHistory(undefined)
  h.add("old")
  h.add("new")
  const c = new HistoryCursor(() => h)
  expect(c.down()).toBeUndefined()
  expect(c.up("my draft")).toBe("new")
  expect(c.up("new")).toBe("old")
  expect(c.up("old")).toBeUndefined()
  expect(c.down()).toBe("new")
  expect(c.down()).toBe("my draft")
  expect(c.index).toBe(-1)
})

test("composer config: defaults and loose parsing", () => {
  expect(composerConfig(undefined)).toEqual({ historySize: 1000, historyScope: "project", editor: "", pasteCollapseLines: 10, mentionsExpand: false })
  expect(composerConfig({ history_size: 50, history_scope: "global", editor: "hx", paste_collapse_lines: 0, mentions_expand: true })).toEqual({
    historySize: 50,
    historyScope: "global",
    editor: "hx",
    pasteCollapseLines: 0,
    mentionsExpand: true,
  })
  expect(composerConfig({ history_size: -1, history_scope: "x" }).historySize).toBe(1000)
})
