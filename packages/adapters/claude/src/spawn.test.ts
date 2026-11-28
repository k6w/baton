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
})
