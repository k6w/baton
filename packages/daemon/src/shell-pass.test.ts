import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { handleInput } from "./input.ts"
import { parseShellPass } from "./shell-pass.ts"

let daemon: Daemon
const root = mkdtempSync(join(tmpdir(), "baton-shellpass-"))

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
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, policy: { preset: "strict" } },
  })
})

afterAll(async () => {
  await daemon?.stop()
})

test("parseShellPass: dollar + space only", () => {
  expect(parseShellPass("$ ls -la")).toBe("ls -la")
  expect(parseShellPass("  $   echo hi  ")).toBe("echo hi")
  expect(parseShellPass("$")).toBe("")
  expect(parseShellPass("$5 budget")).toBeUndefined()
  expect(parseShellPass("pay $ now")).toBeUndefined()
  expect(parseShellPass("!!ls")).toBeUndefined()
})

test("$ command runs in the project root, shows its output, and never reaches an agent", async () => {
  const client = await BatonClient.open(daemon.socketPath, "tui")
  const r = await client.submit(`$ "${process.execPath}" -p "require('fs').readdirSync('.').join(' ')"`)
  expect(r.command).toBe("shell")
  expect(r.routedTo).toEqual([])
  expect(r.shell?.exitCode).toBe(0)
  expect(r.shell?.output).toContain("marker.txt")
  const fail = await client.submit("$ git definitely-not-a-command")
  expect(fail.shell?.exitCode).not.toBe(0)
  const logs = daemon.runtime.store.query({ types: ["log"] }).map((e) => (e.type === "log" ? e.data.message : ""))
  expect(logs.some((m) => m.includes("ran $ ") && m.includes("allowed"))).toBe(true)
  expect([...daemon.runtime.state.agents.values()].some((a) => a.isOrchestrator)).toBe(false)
  expect((await failure(client.submit("$"))).message).toMatch(/usage/)
  client.close()
})

test("a timeout stops it", async () => {
  const { runUserShell } = await import("./input.ts")
  const r = await runUserShell(daemon.runtime, `"${process.execPath}" -e "setTimeout(()=>{},60000)"`, { timeoutMs: 300, prefix: "$ " })
  expect(r.timedOut).toBe(true)
  expect(r.output).toContain("timed out")
})

test("!shell (ctrl+c) cancels a running command", async () => {
  const client = await BatonClient.open(daemon.socketPath, "tui")
  const running = client.submit(`$ "${process.execPath}" -e "setTimeout(()=>{},60000)"`)
  await Bun.sleep(400)
  const c = await client.submit("!shell")
  expect(c.command).toContain("cancelled 1")
  const r = await running
  expect(r.shell?.exitCode).toBeNull()
  expect(r.shell?.output).toContain("cancelled")
  client.close()
})

test("MCP clients and scripts get no shell; the web view only with [remote] commands allowing it", async () => {
  const mcp = await BatonClient.open(daemon.socketPath, "mcp")
  expect((await failure(mcp.submit("$ git --version"))).message).toMatch(/only run from Baton in your terminal/)
  mcp.close()
  const rt = daemon.runtime
  expect((await failure(handleInput(rt, "$ git --version", { origin: "remote" }))).message).toMatch(/\[remote\] commands/)
  rt.config.remote.commands.push("shell")
  try {
    const r = await handleInput(rt, "$ git --version", { origin: "remote" })
    expect(r.shell?.output).toContain("git version")
  } finally {
    rt.config.remote.commands.pop()
  }
})

test("@file mentions are appended to what the agent gets, not to what the user sees", async () => {
  const rt = daemon.runtime as unknown as { promptAgent: (id: string, text: string, o?: unknown) => Promise<unknown> }
  const prompts: string[] = []
  const orig = rt.promptAgent.bind(rt)
  rt.promptAgent = async (id, text, o) => {
    prompts.push(text)
    return orig(id, text, o)
  }
  try {
    const r = await handleInput(daemon.runtime, "read @marker.txt please", {})
    const inputId = r.inputIds?.[0]
    const ev = daemon.runtime.store.query({ types: ["input.pending"] }).find((e) => e.type === "input.pending" && e.data.inputId === inputId)
    expect(ev?.type === "input.pending" && ev.data.text).toBe("read @marker.txt please")
    expect(prompts.some((t) => t.startsWith("read @marker.txt please") && t.includes('<file path="marker.txt">\nhere\n</file>'))).toBe(true)
  } finally {
    rt.promptAgent = orig
  }
})

test("!! commands are cancelled by !shell too", async () => {
  const client = await BatonClient.open(daemon.socketPath, "tui")
  const running = client.submit(`!!"${process.execPath}" -e "setTimeout(()=>{},60000)"`)
  await Bun.sleep(400)
  expect((await client.submit("!shell")).command).toContain("cancelled 1")
  expect((await running).shell?.output).toContain("cancelled")
  client.close()
})

test("a leading @file from a client that doesn't quote it goes to the lead; mentions inside inlined blocks are ignored", async () => {
  const r = await handleInput(daemon.runtime, "@marker.txt summarise", {})
  expect(r.routedTo.length).toBe(1)
  const { mentionedPaths } = await import("./file-mentions.ts")
  expect(mentionedPaths('see @a/b.ts\n\n<file path="a/b.ts">\nmore @x/y.ts\n</file>')).toEqual(["a/b.ts"])
})
