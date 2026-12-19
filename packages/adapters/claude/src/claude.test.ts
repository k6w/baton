import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentEvent, SessionConfig } from "@batonsh/protocol"
import { contractSuite, LIVE, startHarness, tempWorkspace } from "../../testkit/src/index.ts"
import { claudeAdapter } from "./index.ts"
import { carrySession, projectSlug } from "./session.ts"

describe("claude adapter contract", () => {
  contractSuite(claudeAdapter, { test, expect }, { model: "haiku" })
})

describe("claude adapter", () => {
  test("capabilities", () => {
    expect(claudeAdapter.capabilities()).toMatchObject({ steer: true, interrupt: true, permissions: true, mcp: true, models: ["sonnet", "opus", "haiku"] })
  })

  const live = LIVE ? test : test.skip
  live(
    "live: permission request round-trip and resume id",
    async () => {
      const cwd = tempWorkspace({ "a.txt": "one\n" })
      const h = await startHarness(claudeAdapter, { cwd, model: "haiku", approval: "ask" })
      try {
        await h.session.prompt({ text: "Run the shell command `echo baton-ok` with the Bash tool, then reply DONE." })
        await h.waitTurn()
        expect(h.ofType("permission.requested").length).toBeGreaterThan(0)
        expect(h.ofType("permission.resolved")[0]?.data.by).toBe("user")
        const bash = h.ofType("tool.update").find((e) => e.data.summary === "baton-ok")
        expect(bash?.data.status).toBe("completed")
        expect(h.session.resumeId()).toBeTruthy()
        expect(h.ofType("usage.updated").at(-1)?.data.costUsd).toBeGreaterThan(0)
      } finally {
        await h.close()
      }
    },
    240_000,
  )
})

/** The stream-json fake CLI speaks Claude Code's stdio protocol; wrap it as an executable. */
function fakeClaude(): string {
  const dir = tempWorkspace()
  const bin = join(dir, "fake-claude")
  const fake = join(import.meta.dir, "../../stream-json/src/fixtures/fake-cli.ts")
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`)
  chmodSync(bin, 0o755)
  return bin
}

describe("claude adapter lifecycle (fake CLI)", () => {
  // skipped on Windows: the fake CLI is a shell script
  test.skipIf(process.platform === "win32")(
    "CLI crash mid-turn fails the turn before agent.exited; later prompts reject",
    async () => {
      const h = await startHarness(claudeAdapter, { cwd: tempWorkspace(), approval: "ask", command: fakeClaude(), env: { FAKE_DIALECT: "claude" } })
      try {
        await h.session.prompt({ text: "crash now" })
        await h.waitFor("agent.exited", undefined, 10_000)
        const types = h.events.map((e) => e.type)
        expect(h.ofType("turn.completed")[0]?.data.stopReason).toBe("error")
        expect(h.ofType("turn.interrupted")).toHaveLength(0)
        expect(types.indexOf("turn.completed")).toBeLessThan(types.indexOf("agent.exited"))
        expect(h.ofType("agent.exited")).toHaveLength(1)
        const started = h.ofType("turn.started").length
        await expect(h.session.prompt({ text: "again" })).rejects.toThrow("not running")
        await expect(h.session.steer?.({ text: "again" })).rejects.toThrow("not running")
        expect(h.ofType("turn.started")).toHaveLength(started)
        expect(h.ofType("agent.status").at(-1)?.data.status).toBe("exited")
        const t = Date.now()
        await h.session.close()
        expect(Date.now() - t).toBeLessThan(1_000)
      } finally {
        await h.close()
      }
    },
    20_000,
  )

  test("a failed start removes the private file with the user's MCP servers", async () => {
    const mine = () => readdirSync(tmpdir()).filter((n) => n.startsWith(`baton-claude-mcp-${process.pid}-`))
    const before = new Set(mine())
    const cfg = {
      agentId: "mcp-fail",
      name: "a",
      cwd: tempWorkspace(),
      mcpServers: [{ name: "fs", type: "stdio", command: "srv", env: { TOKEN: "tok" } }],
      approval: "ask",
      command: fakeClaude(),
      env: { FAKE_DIALECT: "claude", FAKE_EXIT_ON_START: "3" },
    }
    await expect(claudeAdapter.start(cfg as unknown as SessionConfig, { emit: () => {}, log: () => {}, signal: new AbortController().signal })).rejects.toThrow(
      "failed to start",
    )
    const left = mine().filter((n) => !before.has(n))
    expect(left.filter((n) => existsSync(join(tmpdir(), n)))).toEqual([])
  }, 20_000)

  test("CLI dying during initialize fails start() without ready/exit events", async () => {
    const events: AgentEvent[] = []
    const cfg = {
      agentId: "a",
      name: "a",
      cwd: tempWorkspace(),
      mcpServers: [],
      approval: "ask",
      command: fakeClaude(),
      env: { FAKE_DIALECT: "claude", FAKE_EXIT_ON_START: "3" },
    }
    const t = Date.now()
    await expect(
      claudeAdapter.start(cfg as unknown as SessionConfig, { emit: (e) => events.push(e), log: () => {}, signal: new AbortController().signal }),
    ).rejects.toThrow("failed to start")
    expect(Date.now() - t).toBeLessThan(10_000)
    const statuses = events.flatMap((e) => (e.type === "agent.status" ? [e.data.status] : []))
    expect(statuses).not.toContain("ready")
    expect(events.filter((e) => e.type === "agent.exited")).toHaveLength(0)
  }, 20_000)

  // skipped on Windows: the fake CLI is a shell script
  test.skipIf(process.platform === "win32")(
    "a normal turn still completes and reports ready",
    async () => {
      const h = await startHarness(claudeAdapter, { cwd: tempWorkspace(), approval: "ask", command: fakeClaude(), env: { FAKE_DIALECT: "claude" } })
      try {
        await h.session.prompt({ text: "ping" })
        await h.waitTurn(10_000)
        expect(h.ofType("turn.completed")[0]?.data.stopReason).toBe("end_turn")
      } finally {
        await h.close()
      }
    },
    20_000,
  )
})

describe("resume after the worktree moved", () => {
  const ID = "0b9e3c7a-1111-4222-8333-944455556666"
  const fake = join(import.meta.dir, "fixtures", "resume-fake.ts")

  function setup(withTranscriptElsewhere: boolean) {
    const config = tempWorkspace()
    const cwd = tempWorkspace()
    if (withTranscriptElsewhere) {
      mkdirSync(join(config, "projects", "C--old-worktree"), { recursive: true })
      writeFileSync(join(config, "projects", "C--old-worktree", `${ID}.jsonl`), '{"type":"user","sessionId":"x"}\n')
    }
    const argvLog = join(config, "argv.log")
    const cfg = {
      cwd,
      approval: "ask" as const,
      command: fake,
      resumeId: ID,
      env: { FAKE_DIALECT: "claude", CLAUDE_CONFIG_DIR: config, FAKE_ARGV_LOG: argvLog },
    }
    const argvs = () =>
      readFileSync(argvLog, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as string[])
    return { config, cwd, cfg, argvs }
  }

  test("carrySession copies the transcript into the new cwd's project folder, once", () => {
    const { config, cwd } = setup(true)
    const slug = projectSlug(cwd) as string
    const copied = carrySession(ID, cwd, config)
    expect(copied).toBe(join(config, "projects", slug, `${ID}.jsonl`))
    expect(readFileSync(copied as string, "utf8")).toBe('{"type":"user","sessionId":"x"}\n')
    expect(carrySession(ID, cwd, config)).toBeUndefined()
    expect(carrySession("not-there", cwd, config)).toBeUndefined()
    expect(carrySession("../../etc", cwd, config)).toBeUndefined()
  })

  test("projectSlug matches Claude Code's folder naming", () => {
    const cwd = tempWorkspace()
    expect(projectSlug(cwd)).toBe(realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, "-"))
  })

  test("a transcript recorded under the old cwd is carried over and resumed", async () => {
    const { cfg, argvs } = setup(true)
    const h = await startHarness(claudeAdapter, cfg)
    try {
      expect(argvs()).toHaveLength(1)
      expect(argvs()[0]).toContain(`--resume=${ID}`)
      expect(h.session.resumeId()).toBe(ID)
    } finally {
      await h.close()
    }
  }, 30_000)

  test("an unknown session falls back to a new session with a warning", async () => {
    const { cfg, argvs } = setup(false)
    const h = await startHarness(claudeAdapter, cfg)
    try {
      const runs = argvs()
      expect(runs).toHaveLength(2)
      expect(runs[0]).toContain(`--resume=${ID}`)
      expect(runs[1]?.some((a) => a.startsWith("--resume"))).toBe(false)
      expect(h.events.some((e) => e.type === "log" && e.data.level === "warn" && e.data.message.includes(ID))).toBe(true)
      await h.session.prompt({ text: "ping" })
      await h.waitTurn(10_000)
      expect(h.ofType("turn.completed")[0]?.data.stopReason).toBe("end_turn")
    } finally {
      await h.close()
    }
  }, 30_000)

  test("other start failures are not retried", async () => {
    const { cfg, argvs } = setup(false)
    const events: AgentEvent[] = []
    await expect(
      claudeAdapter.start(
        { agentId: "a", name: "a", mcpServers: [], ...cfg, env: { ...cfg.env, FAKE_EXIT_ON_START: "3" }, resumeId: undefined } as unknown as SessionConfig,
        {
          emit: (e) => events.push(e),
          log: () => {},
          signal: new AbortController().signal,
        },
      ),
    ).rejects.toThrow("failed to start")
    expect(argvs()).toHaveLength(1)
  }, 20_000)
})
