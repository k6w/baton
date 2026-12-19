import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { loginCommand } from "@batonsh/kernel"
import { type Daemon, startDaemon } from "./daemon.ts"
import { doctorReport, formatDoctor } from "./doctor.ts"
import { stripAnsi } from "./inapp-cli.ts"
import { handleInput } from "./input.ts"

setDefaultTimeout(60_000)

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))
const oldPath = process.env.PATH

/** A `claude` on PATH that only prints a version: no real login, no real credentials. */
function fakeClaude(): string {
  const bin = tmp("baton-bin-")
  const f = join(bin, process.platform === "win32" ? "claude.cmd" : "claude")
  writeFileSync(f, process.platform === "win32" ? "@echo 2.0.0\r\n" : '#!/bin/sh\necho "2.0.0 (Claude Code)"\n')
  chmodSync(f, 0o755)
  return bin
}

let d: Daemon
let root: string
beforeEach(async () => {
  process.env.BATON_CONFIG_DIR = tmp("baton-cfg-")
  process.env.BATON_STATE_DIR = tmp("baton-state-")
  process.env.HOME = tmp("baton-home-")
  process.env.PATH = `${fakeClaude()}${delimiter}${oldPath}`
  root = tmp("baton-inapp-")
  Bun.spawnSync(["git", "init", "-q"], { cwd: root })
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "m.sock"),
    overrides: { orchestrator: { agent: "lead" }, agents: { lead: { adapter: "mock", options: { speed: 0 } } }, bus: { heartbeat_s: 0 } },
  })
})
afterEach(async () => {
  process.env.PATH = oldPath
  await d?.stop()
})

describe("/doctor", () => {
  test("prints the same checks as `baton doctor`, as plain text, with this session as the daemon", async () => {
    const out = (await handleInput(d.runtime, "/doctor")).output!
    expect(stripAnsi(out)).toBe(out)
    for (const part of ["doctor", `project ${root}`, "Runtime", "Terminal", "Agents", "Config", "Memory", "Daemon", "running (this session)"])
      expect(out).toContain(part)
    expect(out).toContain("project not set up yet")
    expect(out).toContain("/init")
  })

  test("doctorReport is data: sections with levels (the CLI colors them)", async () => {
    const r = await doctorReport({ root, version: "9.9.9", agents: [], daemon: { level: "ok", text: "not running" } })
    expect(r.title).toBe("baton 9.9.9 doctor")
    expect(r.sections.map((s) => s.title)).toEqual(["Runtime", "Terminal", "Agents", "Config", "Memory", "Disk", "Daemon"])
    expect(formatDoctor(r)).toContain("not running")
  })
})

describe("/init", () => {
  test("sets the project up without asking anything, and never overwrites", async () => {
    const out = (await handleInput(d.runtime, "/init")).output!
    expect(out).not.toContain("\x1b[")
    expect(out).toContain("created:")
    expect(existsSync(join(root, "AGENTS.md"))).toBe(true)
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n")
    expect(existsSync(join(root, ".baton", "config.toml"))).toBe(true)
    writeFileSync(join(root, "AGENTS.md"), "mine\n")
    const again = (await handleInput(d.runtime, "/init")).output!
    expect(again).toContain("already set up")
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe("mine\n")
  })
})

describe("/login", () => {
  test("the sign-in command comes from detect or the agent's hint", () => {
    expect(loginCommand({ login: ["codex", "login"] })).toEqual(["codex", "login"])
    expect(loginCommand({ authHint: "run `cursor-agent login`" })).toEqual(["cursor-agent", "login"])
    expect(loginCommand({ authHint: "run `baton login x`" })).toBeUndefined()
    expect(loginCommand({})).toBeUndefined()
  })

  test("without a terminal it names the exact command; unknown or missing agents are errors", async () => {
    const out = (await handleInput(d.runtime, "/login claude")).output!
    expect(out).toContain("interactive terminal")
    expect(out).toMatch(/\n {2}\S*claude\S* \S+/)
    expect(out).toContain("baton login claude")
    await expect(handleInput(d.runtime, "/login nonesuch")).rejects.toThrow("isn't installed")
  })

  test("with no agent it lists the ones that can sign in", async () => {
    const out = (await handleInput(d.runtime, "/login")).output!
    expect(out).toContain("claude")
    expect(out).toContain("/login <agent>")
  })
})
