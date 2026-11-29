import { expect, test } from "bun:test"
import { isHandback, paneSize, takeoverCommand, takeoverMode } from "./takeover.ts"

const t = { adapter: "claude", sessionId: "abc", cwd: "/wt/claude-2", name: "claude-2" }

test("resume commands per adapter, in the worktree", () => {
  expect(takeoverCommand(t)).toEqual({ argv: ["claude", "--resume", "abc"], cwd: "/wt/claude-2" })
  expect(takeoverCommand({ ...t, adapter: "codex" })).toEqual({ argv: ["codex", "resume", "abc"], cwd: "/wt/claude-2" })
  expect(takeoverCommand(t, { binary: "C:/bin/claude.exe" })).toMatchObject({ argv: ["C:/bin/claude.exe", "--resume", "abc"] })
})

test("explains what can't be taken over", () => {
  expect(takeoverCommand({ ...t, adapter: "mock" })).toMatchObject({ error: expect.stringContaining("no CLI") })
  expect(takeoverCommand({ ...t, sessionId: undefined })).toMatchObject({ error: expect.stringContaining("no session") })
})

test("mode, hand-back key, pane size", () => {
  expect(takeoverMode({ takeover: "attach" })).toBe("attach")
  expect(takeoverMode({})).toBe("embedded")
  expect(takeoverMode(undefined)).toBe("embedded")
  expect(isHandback(new Uint8Array([0x61, 0x1d]))).toBe(true)
  expect(isHandback(new Uint8Array([0x61]))).toBe(false)
  expect(paneSize(120, 40)).toEqual({ cols: 118, rows: 36 })
  expect(paneSize(10, 3)).toEqual({ cols: 20, rows: 5 })
})
