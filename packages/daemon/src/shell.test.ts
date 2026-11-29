import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { handleInput, runUserShell } from "./input.ts"

let daemon: Daemon
const root = mkdtempSync(join(tmpdir(), "baton-shell-"))

/** The error a call fails with (not `expect().rejects`: Bun can stop serving the pipe the reply comes back on). */
const failure = (p: Promise<unknown>) =>
  p.then(
    () => new Error("expected the call to fail"),
    (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
  )

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  writeFileSync(join(root, "marker.txt"), "here\n")
  daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "t.sock"),
    // strict: an agent's shell command would ask — the user's own !! still runs
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, policy: { preset: "strict" } },
  })
})

afterAll(async () => {
  await daemon?.stop()
})

test("!!command runs in the project root, returns its output, and is logged", async () => {
  const client = await BatonClient.open(daemon.socketPath, "tui")
  const r = await client.submit("!!git --version")
  expect(r.command).toBe("shell")
  expect(r.routedTo).toEqual([])
  expect(r.shell?.exitCode).toBe(0)
  expect(r.shell?.output).toContain("git version")
  // cwd is the project root
  const ls = await client.submit(`!!"${process.execPath}" -p "require('fs').readdirSync('.').join(' ')"`)
  expect(ls.shell?.output).toContain("marker.txt")
  const fail = await client.submit("!!git definitely-not-a-command")
  expect(fail.shell?.exitCode).not.toBe(0)
  const logs = daemon.runtime.store.query({ types: ["log"] }).map((e) => (e.type === "log" ? e.data.message : ""))
  expect(logs.some((m) => m.includes("ran !!git --version") && m.includes("policy: ask") && m.includes("allowed"))).toBe(true)
  // no orchestrator was started for it
  expect([...daemon.runtime.state.agents.values()].some((a) => a.isOrchestrator)).toBe(false)
  expect((await failure(client.submit("!!"))).message).toMatch(/usage/)
  client.close()
})

test("a single ! still interrupts; MCP clients and the web view can't run !!", async () => {
  const mcp = await BatonClient.open(daemon.socketPath, "mcp")
  expect((await failure(mcp.submit("!!git --version"))).message).toMatch(/only run from Baton in your terminal/)
  mcp.close()
  // an SDK script, any other name: no shell either
  for (const name of ["sdk", "integration", "TUI"]) {
    const other = await BatonClient.open(daemon.socketPath, name)
    expect((await failure(other.submit("!!git --version"))).message).toMatch(/only run from Baton in your terminal/)
    other.close()
  }
  const cli = await BatonClient.open(daemon.socketPath, "cli")
  expect((await cli.submit("!!git --version")).shell?.exitCode).toBe(0)
  cli.close()
  expect((await failure(handleInput(daemon.runtime, "!!git --version"))).message).toMatch(/only run from Baton/)
  expect((await handleInput(daemon.runtime, "!all")).command).toBe("interrupt")
})

test("huge output: only a capped tail is kept, the command still runs to the end", async () => {
  const js = "process.stdout.write('x'.repeat(4e6)); process.stdout.write('END')"
  const r = await runUserShell(daemon.runtime, `"${process.execPath}" -e "${js}"`)
  expect(r.exitCode).toBe(0)
  expect(r.output.length).toBeLessThan(70_000)
  expect(r.output).toMatch(/^… \(earlier output \(\d+ bytes\) and \d+ characters cut\)/)
  expect(r.output.endsWith("END")).toBe(true)
})

test("timeout kills the command", async () => {
  const cmd = process.platform === "win32" ? "ping -n 30 127.0.0.1" : "sleep 30"
  const t0 = Date.now()
  const r = await runUserShell(daemon.runtime, cmd, { timeoutMs: 800 })
  expect(r.timedOut).toBe(true)
  expect(r.exitCode).toBeNull()
  expect(r.output).toContain("timed out")
  expect(Date.now() - t0).toBeLessThan(10_000)
})

test("plain: pasted content starting with !!, ! or / goes to the lead as a message", async () => {
  for (const text of ["!!echo pwned", "!all", "/kill all"]) {
    const r = await handleInput(daemon.runtime, text, { shell: true, plain: true })
    expect(r.command).toBeUndefined()
    expect(r.shell).toBeUndefined()
    expect(r.inputIds?.length).toBe(1)
  }
  const client = await BatonClient.open(daemon.socketPath, "tui")
  const r = await client.submit("!!echo pwned", undefined, { plain: true })
  expect(r.shell).toBeUndefined()
  expect(r.routedTo.length).toBe(1)
  client.close()
})
