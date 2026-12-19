import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { projectPaths } from "@batonsh/kernel"
import { stopDaemon } from "./client.ts"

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
    const script = join(root, "fake-daemon.js") // the name says "daemon", as a real one's command line does
    writeFileSync(script, STUBBORN)
    const proc = Bun.spawn([process.execPath, script, lock, childFile], { stdio: ["ignore", "ignore", "ignore"] })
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
    const other = Bun.spawn(["sleep", "300"], { stdio: ["ignore", "ignore", "ignore"] }) // an unrelated program that reused the pid
    cleanup.push(other.pid)
    writeFileSync(join(run, "daemon.lock"), `${other.pid}:stale`)

    const res = await stopDaemon(root, undefined, { forceAfterMs: 300 })

    expect(res.forced).toBe(false)
    expect(alive(other.pid)).toBe(true)
  })
})
