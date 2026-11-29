import { expect, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { editInEditor, editorCommand, splitCommand } from "./editor.ts"

test("command splitting keeps quoted paths", () => {
  expect(splitCommand(`"C:/Program Files/Vim/vim.exe" -n`)).toEqual(["C:/Program Files/Vim/vim.exe", "-n"])
  expect(splitCommand("code  --wait")).toEqual(["code", "--wait"])
  expect(splitCommand("ed ''")).toEqual(["ed", ""])
})

test("editor precedence: ui.editor, $VISUAL, $EDITOR, then a platform default", () => {
  const none = () => null
  expect(editorCommand({ configured: "hx", env: { VISUAL: "vim", EDITOR: "nano" }, which: none })).toEqual(["hx"])
  expect(editorCommand({ env: { VISUAL: "vim", EDITOR: "nano" }, which: none })).toEqual(["vim"])
  expect(editorCommand({ env: { EDITOR: "nano" }, which: none })).toEqual(["nano"])
  // GUI editors are told to wait
  expect(editorCommand({ env: { EDITOR: "code" }, which: none })).toEqual(["code", "--wait"])
  expect(editorCommand({ env: { EDITOR: "subl -w" }, which: none })).toEqual(["subl", "-w"])
  expect(editorCommand({ env: {}, platform: "win32", which: none })).toEqual(["notepad"])
  expect(editorCommand({ env: {}, platform: "win32", which: (n) => (n === "code" ? "code" : null) })).toEqual(["code", "--wait"])
  expect(editorCommand({ env: {}, platform: "linux", which: (n) => (n === "vi" ? "/bin/vi" : null) })).toEqual(["vi"])
  expect(editorCommand({ env: {}, platform: "linux", which: none })).toBeUndefined()
})

test("edit round trip: suspends, runs the editor on a temp .md file, resumes, reads it back", async () => {
  const calls: string[] = []
  const renderer = { suspend: () => void calls.push("suspend"), resume: () => void calls.push("resume") }
  const out = await editInEditor("draft", {
    renderer,
    argv: ["fake-editor"],
    spawn: async (argv) => {
      const file = argv.at(-1)!
      calls.push(`run ${argv[0]} ${file.endsWith(".md")}`)
      expect(readFileSync(file, "utf8")).toBe("draft")
      writeFileSync(file, "edited\r\nline two\n\n")
      return 0
    },
  })
  expect(out).toBe("edited\nline two")
  expect(calls).toEqual(["suspend", "run fake-editor true", "resume"])
})

test("a failing editor leaves the draft and still resumes", async () => {
  let resumed = false
  const renderer = {
    suspend: () => {},
    resume: () => {
      resumed = true
    },
  }
  await expect(editInEditor("d", { renderer, argv: ["x"], spawn: async () => 1 })).rejects.toThrow("exited with code 1")
  expect(resumed).toBe(true)
  await expect(editInEditor("d", { argv: [], spawn: async () => 0, editor: { env: {}, platform: "linux", which: () => null } })).rejects.toThrow(
    "no editor found",
  )
})
