import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { projectPaths } from "@batonsh/kernel"
import { isDaemonCommand, stopDaemon } from "./client.ts"

/** A daemon that will not stop: it ignores SIGTERM, never exits, and has started an agent-like child of its own. */
const STUBBORN = `
const { spawn } = require("node:child_process")
const { writeFileSync } = require("node:fs")
const [lock, childFile] = process.argv.slice(2)
process.on("SIGTERM", () => {})
const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore" }) // its own process group, like an agent
writeFileSync(childFile, String(child.pid))
writeFileSync(lock, process.pid + ":stubborn")
setInterval(() => {}, 1000)
`

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const cleanup: number[] = []
afterEach(() => {
  for (const p of cleanup.splice(0)) {
    try {
      process.kill(p, "SIGKILL")
    } catch {}
  }
})

describe("stopDaemon", () => {
  test("a daemon that will not stop is killed together with everything it started", async () => {
    const root = mkdtempSync(join(tmpdir(), "baton-stop-"))
    const run = projectPaths(root).run
    mkdirSync(run, { recursive: true })
    const lock = join(run, "daemon.lock")
    const childFile = join(root, "child.pid")
    const script = join(root, "fake-daemon.js")
    writeFileSync(script, STUBBORN)
    // its command line ends like a real daemon's: `… daemon --root <dir>`
    const proc = Bun.spawn([process.execPath, script, lock, childFile, "daemon", "--root", root], { stdio: ["ignore", "ignore", "ignore"] })
    for (let i = 0; i < 100 && !existsSync(lock); i++) await Bun.sleep(50)
    const daemonPid = Number(readFileSync(lock, "utf8").split(":")[0])
    const childPid = Number(readFileSync(childFile, "utf8"))
    cleanup.push(daemonPid, childPid)
    expect(daemonPid).toBe(proc.pid)
    expect(alive(childPid)).toBe(true)

    const res = await stopDaemon(root, undefined, { forceAfterMs: 400 })

    expect(res).toEqual({ stopped: true, forced: true })
    expect(alive(daemonPid)).toBe(false)
    expect(alive(childPid)).toBe(false)
  })

  test("with no daemon there is nothing to wait for", async () => {
    const root = mkdtempSync(join(tmpdir(), "baton-stop-"))
    expect(await stopDaemon(root, undefined, { forceAfterMs: 400 })).toEqual({ stopped: true, forced: false })
  })

  test("a pid in the lock that is not a baton daemon is never killed", async () => {
    const root = mkdtempSync(join(tmpdir(), "baton-stop-"))
    const run = projectPaths(root).run
    mkdirSync(run, { recursive: true })
    // an unrelated program that reused the pid (bun itself: `sleep` is not on every Windows PATH)
    const other = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] })
    cleanup.push(other.pid)
    writeFileSync(join(run, "daemon.lock"), `${other.pid}:stale`)

    const res = await stopDaemon(root, undefined, { forceAfterMs: 300 })

    expect(res.forced).toBe(false)
    expect(alive(other.pid)).toBe(true)
  })
})

test("a daemon's command line is `… daemon --root <dir>` (or a bare `… daemon`), not anything that mentions the word", () => {
  expect(isDaemonCommand("/usr/local/bin/baton daemon --root /home/me/proj")).toBe(true)
  expect(isDaemonCommand("bun /x/packages/cli/src/main.ts daemon --root /p --session")).toBe(true)
  expect(isDaemonCommand("baton daemon")).toBe(true)
  expect(isDaemonCommand("vim /etc/daemon.conf")).toBe(false)
  expect(isDaemonCommand("node fake-daemon.js")).toBe(false)
  expect(isDaemonCommand("ssh-agent -D daemon-mode")).toBe(false)
  expect(isDaemonCommand("less notes/daemon --rooted")).toBe(false)
})
