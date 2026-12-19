import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { query } from "@anthropic-ai/claude-agent-sdk"
import type { SessionConfig } from "@batonsh/protocol"
import { LIVE } from "../../testkit/src/index.ts"
import claudeAdapter from "./index.ts"
import { baseOptions, buildMcpServers, mcpConfigOverrideWarning, resolveBinary } from "./options.ts"
import { privateMcpFile, removePrivateMcpFile, sweepStaleMcpDirs } from "./private-mcp.ts"

const cfg = (mcpServers: SessionConfig["mcpServers"]): SessionConfig => ({ agentId: "a", name: "w", cwd: "/tmp", mcpServers, approval: "ask" })

test("the user's stdio, http and sse servers reach the SDK next to the bus", () => {
  const out = buildMcpServers(
    cfg([
      { name: "baton", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer t" } },
      { name: "fs", type: "stdio", command: "npx", args: ["-y", "fs-mcp"], env: { ROOT: "/x" } },
      { name: "bare", type: "stdio", command: "srv" },
      { name: "old", type: "sse", url: "https://o/sse" },
    ]),
  )
  expect(out).toEqual({
    baton: { type: "http", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer t" } },
    fs: { type: "stdio", command: "npx", args: ["-y", "fs-mcp"], env: { ROOT: "/x" } },
    bare: { type: "stdio", command: "srv" },
    old: { type: "sse", url: "https://o/sse" },
  })
  expect(baseOptions(cfg([]), "claude").mcpServers).toBeUndefined()
})

test("baseOptions: user servers go by file path (0600), never as JSON on the command line", () => {
  const o = baseOptions(
    cfg([
      { name: "baton", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer t" } },
      { name: "fs", type: "stdio", command: "srv", env: { TOKEN: "tok_secret" } },
    ]),
    "claude",
  )
  expect(Object.keys(o.mcpServers ?? {})).toEqual(["baton"])
  const file = o.extraArgs?.["mcp-config"] as string
  expect(JSON.stringify(o.extraArgs)).not.toContain("tok_secret")
  // Windows has no POSIX modes (it reports 0o666); the file is private through its per-user folder there
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(file, "utf8")).mcpServers.fs.env).toEqual({ TOKEN: "tok_secret" })
  removePrivateMcpFile("a")
  expect(existsSync(file)).toBe(false)
  // no servers at all (older callers) is fine
  expect(baseOptions({ ...cfg([]), mcpServers: undefined as unknown as SessionConfig["mcpServers"] }, "claude").mcpServers).toBeUndefined()
  // the user's own extra args still come through
  expect(baseOptions({ ...cfg([]), args: ["--foo", "bar"] }, "claude").extraArgs).toEqual({ foo: "bar" })
})

test("a profile's own --mcp-config is warned about once (it replaces the user's servers)", () => {
  const user = [{ name: "fs", type: "stdio" as const, command: "srv" }]
  expect(mcpConfigOverrideWarning({ args: ["--mcp-config", "/x.json"], mcpServers: [{ name: "baton", url: "http://b" }] })).toBeUndefined()
  expect(mcpConfigOverrideWarning({ args: ["--verbose"], mcpServers: user })).toBeUndefined()
  expect(mcpConfigOverrideWarning({ args: ["--mcp-config=/x.json"], mcpServers: user })).toContain("--mcp-config")
  expect(mcpConfigOverrideWarning({ args: ["--mcp-config=/x.json"], mcpServers: user })).toBeUndefined()
})

test("stale private MCP folders are swept: a dead process's and old unowned ones, never a live one's", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-sweep-"))
  const dead = join(root, "baton-claude-mcp-999999999-abc")
  const live = join(root, `baton-claude-mcp-${process.pid}-abc`)
  const oldUnowned = join(root, "baton-claude-mcp-xyz")
  const newUnowned = join(root, "baton-claude-mcp-qrs")
  const other = join(root, "something-else")
  for (const d of [dead, live, oldUnowned, newUnowned, other]) mkdirSync(d)
  const twoDaysAgo = (Date.now() - 48 * 3600_000) / 1000
  utimesSync(oldUnowned, twoDaysAgo, twoDaysAgo)
  expect(sweepStaleMcpDirs(root)).toBe(2)
  expect([dead, live, oldUnowned, newUnowned, other].map(existsSync)).toEqual([false, true, false, true, true])
  // the folder this process writes carries its pid, so another daemon's sweep leaves it alone
  const file = privateMcpFile("sweep-test", { fs: { command: "srv" } })
  expect(file).toContain(`baton-claude-mcp-${process.pid}-`)
  removePrivateMcpFile("sweep-test")
})

test("Claude says which transports it takes", () => {
  expect(claudeAdapter.capabilities().mcpTransports).toEqual(["stdio", "http", "sse"])
})

/**
 * The real CLI merges the SDK's inline `--mcp-config <json>` (the bus) with ours by path (the user's
 * servers): both must connect. Verified with Claude Code 2.1.353 (2026-12-19). Run: BATON_LIVE=1.
 * Stops at the init message, before any model call.
 */
const live = LIVE ? test : test.skip
live(
  "live: the bus (SDK option) and a user server (private file) both connect",
  async () => {
    const binary = resolveBinary()
    if (!binary) throw new Error("claude not installed")
    const fixture = join(import.meta.dir, "..", "..", "..", "daemon", "src", "fixtures", "mcp-echo-server.ts")
    const srv = (name: string) => ({ name, type: "stdio" as const, command: process.execPath, args: [fixture], env: { ECHO_TOKEN: "s3cret" } })
    const options = baseOptions({ ...cfg([srv("baton"), srv("echo")]), agentId: `live-${Date.now()}`, cwd: tmpdir() }, binary)
    async function* prompt() {
      yield { type: "user" as const, message: { role: "user" as const, content: "reply ok" }, parent_tool_use_id: null, session_id: "" }
      await new Promise(() => {})
    }
    const q = query({ prompt: prompt(), options })
    let servers: { name: string; status: string }[] = []
    for await (const m of q) {
      if (m.type === "system" && m.subtype === "init") {
        servers = m.mcp_servers
        break
      }
    }
    q.close()
    expect(servers.filter((s) => s.name === "baton" || s.name === "echo").map((s) => [s.name, s.status])).toEqual([
      ["baton", "connected"],
      ["echo", "connected"],
    ])
  },
  60_000,
)
