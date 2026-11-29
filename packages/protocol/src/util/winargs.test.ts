import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { argvProblem, flattenArg, isBatchFile, parseShimTarget, unshim, WIN_ARGV_PROMPT_MAX } from "./winargs.ts"

const CMD_SHIM_EXE = `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@x\\tool\\bin\\tool.exe"   %*\r\n`
const CMD_SHIM_JS = `@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@x\\tool\\cli.js" %*\r\n`
const OLD_SHIM_JS = `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\tool\\bin\\tool.js" %*\r\n) ELSE (\r\n  node  "%~dp0\\node_modules\\tool\\bin\\tool.js" %*\r\n)\r\n`
const dir = "C:\\npm"

describe("windows argv", () => {
  test("argvProblem: line breaks only matter for batch files; length always on Windows", () => {
    expect(argvProblem("C:\\npm\\claude.cmd", ["a\nb"], true)).toBe("newline")
    expect(argvProblem("C:\\npm\\run.BAT", ["a\r\nb"], true)).toBe("newline")
    expect(argvProblem("C:\\bin\\claude.exe", ["a\nb"], true)).toBeUndefined()
    expect(argvProblem("C:\\npm\\claude.cmd", ["one line"], true)).toBeUndefined()
    expect(argvProblem("C:\\bin\\claude.exe", ["x".repeat(WIN_ARGV_PROMPT_MAX + 1)], true)).toBe("length")
    expect(argvProblem("/usr/bin/claude.cmd", ["a\nb", "x".repeat(40_000)], false)).toBeUndefined()
    expect(isBatchFile("a.cmd") && isBatchFile("a.Bat") && !isBatchFile("a.exe")).toBe(true)
  })

  test("parseShimTarget reads npm shims (exe and node script, both styles)", () => {
    expect(parseShimTarget(CMD_SHIM_EXE, join(dir, "tool.cmd"))).toEqual({ kind: "exe", path: join(dir, "node_modules\\@x\\tool\\bin\\tool.exe") })
    expect(parseShimTarget(CMD_SHIM_JS, join(dir, "tool.cmd"))).toEqual({ kind: "node", path: join(dir, "node_modules\\@x\\tool\\cli.js") })
    expect(parseShimTarget(OLD_SHIM_JS, join(dir, "tool.cmd"))).toEqual({ kind: "node", path: join(dir, "node_modules\\tool\\bin\\tool.js") })
    expect(parseShimTarget("@echo off\r\nfoo %*", join(dir, "other.cmd"))).toBeUndefined()
  })

  test("unshim prefers the exe; a node script only when needed and node is found", () => {
    const files: Record<string, string> = { [join(dir, "a.cmd")]: CMD_SHIM_EXE, [join(dir, "b.cmd")]: CMD_SHIM_JS }
    const io = { read: (p: string) => files[p] ?? "", exists: () => true, node: () => "C:\\node\\node.exe" }
    expect(unshim(join(dir, "a.cmd"), false, io)).toEqual([join(dir, "node_modules\\@x\\tool\\bin\\tool.exe")])
    expect(unshim(join(dir, "b.cmd"), false, io)).toBeUndefined()
    // node.exe next to the shim wins
    expect(unshim(join(dir, "b.cmd"), true, io)).toEqual([join(dir, "node.exe"), join(dir, "node_modules\\@x\\tool\\cli.js")])
    const noLocal = { ...io, exists: (p: string) => !p.endsWith("node.exe") }
    expect(unshim(join(dir, "b.cmd"), true, noLocal)).toEqual(["C:\\node\\node.exe", join(dir, "node_modules\\@x\\tool\\cli.js")])
    expect(unshim(join(dir, "b.cmd"), true, { ...noLocal, node: () => undefined })).toBeUndefined()
    // the target must exist; non-shims stay
    expect(unshim(join(dir, "a.cmd"), false, { ...io, exists: () => false })).toBeUndefined()
    expect(unshim("C:\\bin\\tool.exe", true, io)).toBeUndefined()
  })

  test("flattenArg makes one clipped line", () => {
    expect(flattenArg("a\nb\r\nc")).toBe("a b c")
    const f = flattenArg("x".repeat(100), 50)
    expect(f.length).toBe(50)
    expect(f.endsWith("[truncated]")).toBe(true)
  })
})
