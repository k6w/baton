import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { killProcessTree } from "@batonsh/protocol"
import { tempWorkspace } from "../../testkit/src/index.ts"
import { treeSpawner } from "./spawn.ts"

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until(cond: () => boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(50)
  }
}

/** A "CLI" that starts a long-lived grandchild (a dev server, a Bash shell…) and records its pid. */
function parentScript(dir: string): { script: string; pidFile: string } {
  const pidFile = join(dir, "grandchild.pid")
  const script = join(dir, "parent.js")
  writeFileSync(
    script,
    `const { spawn } = require("node:child_process")
// Windows: libuv/Bun put children in a kill-on-close job, so only a detached descendant (a
// daemonizing dev server, a Start-Process child) outlives the CLI there. POSIX: any child does.
const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: process.platform === "win32", windowsHide: true })
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid))
process.stderr.write("parent up\\n")
setInterval(() => {}, 1000)
`,
  )
  return { script, pidFile }
}

describe("treeSpawner", () => {
  test("baseline: killing only the CLI leaves its grandchild running", async () => {
    const { script, pidFile } = parentScript(tempWorkspace())
    const p = spawn(process.execPath, [script], { stdio: "ignore", windowsHide: true })
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0)
    const gc = Number(readFileSync(pidFile, "utf8"))
    p.kill("SIGKILL")
    await until(() => p.exitCode !== null || p.signalCode !== null)
    await Bun.sleep(300)
    expect(alive(gc)).toBe(true)
    process.kill(gc, "SIGKILL")
  }, 20_000)

  test("kill() stops the CLI's whole process tree, once; stderr is forwarded", async () => {
    const { script, pidFile } = parentScript(tempWorkspace())
    const stderr: string[] = []
    let kills = 0
    const spawner = treeSpawner({
      stderr: (s) => stderr.push(s),
      killTree: (pid, sig, proc) => {
        kills++
        killProcessTree(pid, sig, proc)
      },
    })
    const ac = new AbortController()
    const p = spawner({ command: process.execPath, args: [script], env: { ...process.env }, signal: ac.signal })
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0)
    const gc = Number(readFileSync(pidFile, "utf8"))
    expect(alive(gc)).toBe(true)
    const exited = new Promise((r) => p.once("exit", r))
    expect(p.kill("SIGTERM")).toBe(true)
    ac.abort() // the SDK's forwarded abort arriving afterwards must not run taskkill again
    await exited
    await until(() => !alive(gc), 5_000)
    expect(kills).toBe(1)
    expect(p.killed).toBe(true)
    expect(stderr.join("")).toContain("parent up")
  }, 20_000)

  test("onExit reports the CLI's own exit (close() then won't signal a pid that may be reused)", async () => {
    let exited = false
    const spawner = treeSpawner({
      onExit: () => {
        exited = true
      },
    })
    const p = spawner({ command: process.execPath, args: ["-e", "0"], env: { ...process.env }, signal: new AbortController().signal })
    await new Promise((r) => p.once("exit", r))
    expect(exited).toBe(true)
  }, 20_000)

  test("POSIX: a CLI that ignores SIGTERM gets SIGKILL after the grace; each signal goes once", async () => {
    const signals: string[] = []
    const spawner = treeSpawner({
      posix: true,
      killGraceMs: 150,
      // SIGTERM ignored (nothing happens); SIGKILL ends it
      killTree: (pid, sig) => {
        signals.push(sig)
        if (sig === "SIGKILL" && pid) process.kill(pid, "SIGKILL")
      },
    })
    const p = spawner({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], env: { ...process.env }, signal: new AbortController().signal })
    const exited = new Promise((r) => p.once("exit", r))
    p.kill("SIGTERM")
    p.kill("SIGTERM")
    expect(signals).toEqual(["SIGTERM"])
    await exited
    expect(signals).toEqual(["SIGTERM", "SIGKILL"])
    // and an explicit SIGKILL after SIGTERM is not swallowed
    const signals2: string[] = []
    const p2 = treeSpawner({
      posix: true,
      killGraceMs: 60_000,
      killTree: (pid, sig) => {
        signals2.push(sig)
        if (sig === "SIGKILL" && pid) process.kill(pid, "SIGKILL")
      },
    })({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], env: { ...process.env }, signal: new AbortController().signal })
    const exited2 = new Promise((r) => p2.once("exit", r))
    p2.kill("SIGTERM")
    p2.kill("SIGKILL")
    await exited2
    expect(signals2).toEqual(["SIGTERM", "SIGKILL"])
  }, 20_000)

  test("the SDK's abort signal stops the tree", async () => {
    const { script, pidFile } = parentScript(tempWorkspace())
    const ac = new AbortController()
    const p = treeSpawner()({ command: process.execPath, args: [script], env: { ...process.env }, signal: ac.signal })
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0)
    const gc = Number(readFileSync(pidFile, "utf8"))
    const exited = new Promise((r) => p.once("exit", r))
    ac.abort()
    await exited
    await until(() => !alive(gc), 5_000)
  }, 20_000)

  test("exit is reported after stderr drains, so the last stderr text is seen on exit", async () => {
    const dir = tempWorkspace()
    const script = join(dir, "late-stderr.js")
    // the CLI exits at once; a descendant sharing its stderr writes the error text 100 ms later
    writeFileSync(
      script,
      `const { spawn } = require("node:child_process")
spawn(process.execPath, ["-e", "setTimeout(() => process.stderr.write('No conversation found with session ID: x'), 100)"], { stdio: ["ignore", "ignore", "inherit"], detached: process.platform === "win32", windowsHide: true })
process.exit(1)
`,
    )
    const stderr: string[] = []
    const p = treeSpawner({ stderr: (s) => stderr.push(s), stderrGraceMs: 3000 })({
      command: process.execPath,
      args: [script],
      env: { ...process.env },
      signal: new AbortController().signal,
    })
    expect(p.exitCode).toBeNull()
    const seen = await new Promise<string>((r) => p.once("exit", () => r(stderr.join(""))))
    expect(seen).toBe("No conversation found with session ID: x")
    expect(p.exitCode).toBe(1)
  }, 20_000)

  test("exit is still reported when a descendant keeps stderr open (grace period)", async () => {
    const dir = tempWorkspace()
    const script = join(dir, "held-stderr.js")
    writeFileSync(
      script,
      `const { spawn } = require("node:child_process")
const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { stdio: ["ignore", "ignore", "inherit"], detached: process.platform === "win32", windowsHide: true })
require("node:fs").writeFileSync(${JSON.stringify(join(dir, "held.pid"))}, String(c.pid))
process.exit(0)
`,
    )
    const p = treeSpawner()({ command: process.execPath, args: [script], env: { ...process.env }, signal: new AbortController().signal })
    const t0 = Date.now()
    const code = await new Promise((r) => p.once("exit", (c) => r(c)))
    expect(code).toBe(0)
    expect(Date.now() - t0).toBeLessThan(3000)
    try {
      process.kill(Number(readFileSync(join(dir, "held.pid"), "utf8")), "SIGKILL")
    } catch {}
  }, 20_000)
})
