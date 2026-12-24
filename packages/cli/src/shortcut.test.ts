import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { desktopEntry, infoPlist, isOurApp, keptEnv, posixScript, stableCommand, windowsScript } from "./shortcut.ts"

describe("the shortcut's script", () => {
  /** Runs the JScript with a fake Windows Script Host. */
  const run = (js: string, exit: number | Error) => {
    const env: Record<string, string> = {}
    const ran: unknown[][] = []
    const popups: string[] = []
    const shell = {
      // `env("X") = "y"` is JScript only: rewritten below
      Environment: () => env,
      Run: (...a: unknown[]) => {
        ran.push(a)
        if (exit instanceof Error) throw exit
        return exit
      },
      Popup: (t: string) => popups.push(t),
    }
    new Function("ActiveXObject", js.replace(/^env\((".*?")\) = /gm, "env[$1] = "))(function Shell() {
      return shell
    })
    return { env, ran, popups }
  }
  const js = windowsScript(["C:\\Users\\Zoë\\bin\\baton.exe"], { BATON_STATE_DIR: "C:\\état" }, "C:\\log.txt")

  test("Windows: plain ASCII, hidden window, waits for the result", () => {
    expect(/^[\x00-\x7e]*$/.test(js)).toBe(true)
    const r = run(js, 0)
    expect(r.ran).toEqual([['"C:\\Users\\Zoë\\bin\\baton.exe" "web" "--app"', 0, true]])
    expect(r.env).toEqual({ BATON_STATE_DIR: "C:\\état" })
    expect(r.popups).toEqual([])
  })
  test("Windows: a message box when nothing else said what went wrong", () => {
    expect(run(js, 1).popups[0]).toContain("C:\\log.txt")
    expect(run(js, 3).popups).toEqual([])
    expect(run(js, new Error("not found")).popups[0]).toContain("--install-shortcut")
  })

  test.skipIf(process.platform === "win32")("POSIX: quotes survive the shell", () => {
    const sh = posixScript(["printf", "it's"], { PATH: process.env.PATH ?? "" }, "/tmp/baton-shortcut-test/l og", "linux")
    expect(Bun.spawnSync(["sh", "-c", sh]).exitCode).toBe(0)
  })
  test("POSIX: each argument is quoted and the shell's PATH is kept", () => {
    const sh = posixScript(["/opt/it's/baton"], { PATH: "/a b:/c" }, "/s/app/launcher.log", "darwin")
    expect(sh).toContain("export PATH='/a b:/c'")
    expect(sh).toContain(`'/opt/it'\\''s/baton' 'web' '--app'`)
    expect(sh).toContain("osascript")
  })
})

test("only Baton's own folders are carried over, and PATH where a menu has a bare one", () => {
  const env = { PATH: "/x", SECRET: "s", BATON_NO_OPEN: "1", BATON_STATE_DIR: "/st", BATON_AGENT_ID: "a" }
  expect(keptEnv(env, "win32")).toEqual({ BATON_STATE_DIR: "/st" })
  expect(keptEnv(env, "darwin")).toEqual({ BATON_STATE_DIR: "/st", PATH: "/x" })
})

test("the command is the binary, or bun and its entry file", () => {
  expect(stableCommand([process.execPath], process.execPath)).toEqual([process.execPath])
  expect(stableCommand(["/v1/baton"], "/other/baton")).toEqual(["/v1/baton"])
  expect(stableCommand(["bun", "main.ts"], "/x/baton")).toEqual(["bun", "main.ts"])
})

test("a .desktop entry escapes its Exec line", () => {
  const e = desktopEntry("/home/a b/$x/100%/open.sh", "/i.png")
  expect(e).toContain('Exec=/bin/sh "/home/a b/\\\\$x/100%%/open.sh"')
  expect(e).toContain("Terminal=false")
})

test("another Baton.app is not ours", () => {
  const dir = mkdtempSync(join(tmpdir(), "baton-app-"))
  const app = join(dir, "Baton.app")
  expect(isOurApp(app)).toBe(true)
  mkdirSync(join(app, "Contents"), { recursive: true })
  expect(isOurApp(app)).toBe(false)
  writeFileSync(join(app, "Contents", "Info.plist"), infoPlist("1.0.0"))
  expect(isOurApp(app)).toBe(true)
  rmSync(dir, { recursive: true, force: true })
})
