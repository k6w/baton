import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startDaemon } from "@batonsh/daemon"
import { killTreeBelow } from "@batonsh/protocol"
import { BatonClient, connect, stopDaemon } from "@batonsh/sdk"
import { appLog, errorPage, openForPage, openProject, runApp } from "./app.ts"

test("the error page escapes what it shows and quotes the end of the log, secrets out", () => {
  const dir = mkdtempSync(join(tmpdir(), "baton-app-"))
  const log = join(dir, "x.log")
  writeFileSync(log, `old\n${"line\n".repeat(30)}<b>boom</b> ANTHROPIC_API_KEY=sk-ant-api03-${"a".repeat(40)}\n`)
  const html = errorPage({ title: "<i>", text: 'a "b" & c', logs: [log, join(dir, "none.log")] })
  expect(html).toContain("&lt;i&gt;")
  expect(html).toContain("&lt;b&gt;boom")
  expect(html).not.toContain("sk-ant-api03")
  expect(html).not.toContain("old\n")
  expect(html).not.toContain("none.log")
  rmSync(dir, { recursive: true, force: true })
})

test("with no project yet it says so in a page and the log, and fails", async () => {
  const before = process.env.BATON_STATE_DIR
  const dir = mkdtempSync(join(tmpdir(), "baton-app-"))
  process.env.BATON_STATE_DIR = dir
  try {
    expect(await runApp(undefined, { "no-open": true }, { daemonCommand: () => [] })).toBe(1)
    expect(readFileSync(appLog(), "utf8")).toContain("No project yet")
    expect(existsSync(join(dir, "app", "error.html"))).toBe(true)
  } finally {
    if (before === undefined) delete process.env.BATON_STATE_DIR
    else process.env.BATON_STATE_DIR = before
    rmSync(dir, { recursive: true, force: true })
  }
})

test("opening a project a terminal runs doesn't keep it up when that terminal closes, even with an agent at work", async () => {
  const before = { state: process.env.BATON_STATE_DIR, config: process.env.BATON_CONFIG_DIR }
  const dir = mkdtempSync(join(tmpdir(), "baton-app-"))
  process.env.BATON_STATE_DIR = join(dir, "state")
  process.env.BATON_CONFIG_DIR = join(dir, "config")
  const root = join(dir, "p")
  mkdirSync(join(root, ".baton"), { recursive: true })
  writeFileSync(join(root, ".baton", "config.toml"), "")
  const d = await startDaemon({
    projectRoot: root,
    sessionBound: true,
    sessionGraceMs: 200,
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, resources: { min_free_gib: 0 } },
  })
  let stopped = false
  const stop = d.control.stop.bind(d.control)
  d.control.stop = (c) => {
    stopped = true
    stop(c)
  }
  try {
    const tui = await BatonClient.open(d.socketPath, "tui")
    const w = await d.runtime.spawn({ adapter: "mock", name: "w", options: { speed: 0 } })
    ;(d.runtime.agents.get(w.agentId) as { busy: boolean }).busy = true
    const opened = await openProject(root, { daemonCommand: () => [] })
    await opened.settled
    expect(opened.started).toBe(false)
    expect(opened.url).toContain("http://127.0.0.1:")
    tui.close()
    for (let i = 0; i < 1000 && !stopped; i++) await Bun.sleep(10)
    expect(stopped).toBe(true)
  } finally {
    await d.stop()
    for (const [k, v] of Object.entries({ BATON_STATE_DIR: before.state, BATON_CONFIG_DIR: before.config }))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  }
}, 30_000)

test("the switcher takes the link from a process of its own, or says why there is none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "baton-app-"))
  const fake = (code: string) => {
    const f = join(dir, `${Math.random().toString(36).slice(2)}.ts`)
    writeFileSync(f, code)
    return [process.execPath, f]
  }
  const slow = fake('console.log("compacting…"); console.log("http://127.0.0.1:1/#p=AB"); await Bun.sleep(1500)')
  expect(await openForPage(dir, slow)).toEqual({ url: "http://127.0.0.1:1/#p=AB" })
  expect(openForPage(dir, fake('console.error("baton: no luck"); process.exit(1)'))).rejects.toThrow("no luck")
}, 30_000)

test("a project opened from the switcher outlives a forced stop of the daemon that opened it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "baton-app-"))
  const root = join(dir, "p")
  mkdirSync(join(root, ".baton"), { recursive: true })
  writeFileSync(join(root, ".baton", "config.toml"), '[orchestrator]\nagent = "mock"\n')
  const before = { state: process.env.BATON_STATE_DIR, config: process.env.BATON_CONFIG_DIR }
  process.env.BATON_STATE_DIR = join(dir, "state")
  process.env.BATON_CONFIG_DIR = join(dir, "config")
  try {
    // this process stands in for the first daemon
    const { url } = await openForPage(root, [process.execPath, join(import.meta.dir, "main.ts")])
    // the process in between exits right after giving the link
    await Bun.sleep(3000)
    await killTreeBelow(process.pid)
    expect((await fetch(new URL("/", url))).status).toBe(200)
  } finally {
    const client = await connect({ cwd: root, autostart: false, clientName: "cli" }).catch(() => undefined)
    if (client) await stopDaemon(root, client)
    for (const [k, v] of Object.entries({ BATON_STATE_DIR: before.state, BATON_CONFIG_DIR: before.config }))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  }
}, 90_000)
