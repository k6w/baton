import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { globMatch, loadHookSpecs, mapClaudeHooks, trustEntries, trustSurface } from "@batonsh/kernel"
import { blockVerdict, describeHooks, type HookAgent, HookRunner } from "./hooks.ts"

let root: string
let home: string
let notes: string[]

beforeEach(() => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-hcfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-hstate-"))
  root = mkdtempSync(join(tmpdir(), "baton-hroot-"))
  home = mkdtempSync(join(tmpdir(), "baton-hhome-"))
  notes = []
})
afterEach(() => {
  delete process.env.BATON_CONFIG_DIR
  delete process.env.BATON_STATE_DIR
})

const agent: HookAgent = { agentId: "a1", name: "worker", adapter: "claude", cwd: tmpdir() }
const runner = (extra: { trustAll?: boolean } = {}) =>
  new HookRunner({ projectRoot: root, runId: () => "run1", home, note: (_a, l, t) => notes.push(`${l}: ${t}`), ...extra })

function globalConfig(toml: string) {
  writeFileSync(join(process.env.BATON_CONFIG_DIR as string, "config.toml"), toml)
}
function projectConfig(toml: string) {
  mkdirSync(join(root, ".baton"), { recursive: true })
  writeFileSync(join(root, ".baton", "config.toml"), toml)
}
const pre = (toolName = "Bash", toolInput: unknown = { command: "ls" }) => ({ event: "pre_tool" as const, agent, toolName, toolInput })

describe("pre_tool", () => {
  test("exit 2 blocks, stderr is the reason", async () => {
    globalConfig(`[[hooks]]\nevent = "pre_tool"\ncommand = "echo no rm >&2; exit 2"\n`)
    const v = await runner().preTool(pre())
    expect(v?.blocked).toBe("no rm")
  })

  test("JSON decision on stdout blocks", async () => {
    globalConfig(`[[hooks]]\nevent = "pre_tool"\ncommand = "echo '{\\"decision\\":\\"block\\",\\"reason\\":\\"nope\\"}'"\n`)
    expect((await runner().preTool(pre()))?.blocked).toBe("nope")
  })

  test("exit 0 allows; other failures never block and are shown once", async () => {
    globalConfig(`[[hooks]]\nevent = "pre_tool"\ncommand = "exit 1"\n[[hooks]]\nevent = "pre_tool"\ncommand = "true"\n`)
    const r = runner()
    expect(await r.preTool(pre())).toBeUndefined()
    expect(await r.preTool(pre())).toBeUndefined()
    expect(notes.filter((n) => n.includes("failed")).length).toBe(1)
  })

  test("payload reaches stdin as JSON with tool, agent, cwd and run id", async () => {
    const out = join(root, "payload.json").replace(/\\/g, "/") // a backslash would be an escape in the TOML string
    globalConfig(`[[hooks]]\nevent = "pre_tool"\ncommand = "cat > ${out}"\n`)
    await runner().preTool(pre("Bash", { command: "echo hi" }))
    const p = JSON.parse(await Bun.file(out).text())
    expect(p).toMatchObject({
      event: "pre_tool",
      run_id: "run1",
      tool_name: "Bash",
      tool_input: { command: "echo hi" },
      agent: { name: "worker" },
      cwd: agent.cwd,
    })
  })

  test("a timeout kills the command, does not block, and reports once", async () => {
    globalConfig(`[[hooks]]\nevent = "pre_tool"\ncommand = "sleep 5"\ntimeout_s = 0.3\n`)
    const t0 = Date.now()
    const r = runner()
    expect(await r.preTool(pre())).toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(3000)
    expect(r.list().hooks[0]?.last?.outcome).toBe("timeout")
    expect(notes.some((n) => n.includes("timed out"))).toBe(true)
  })

  test("match: tool name glob, agent name, adapter", async () => {
    globalConfig(`[[hooks]]\nevent = "pre_tool"\nmatch = "Bash"\ncommand = "exit 2"\n`)
    const r = runner()
    expect((await r.preTool(pre("Bash")))?.blocked).toBeTruthy()
    expect(await r.preTool(pre("Read"))).toBeUndefined()
    globalConfig(`[[hooks]]\nevent = "pre_tool"\nmatch = "codex"\ncommand = "exit 2"\n`)
    const r2 = runner()
    expect(await r2.preTool(pre("Read"))).toBeUndefined() // agent is claude
    globalConfig(`[[hooks]]\nevent = "pre_tool"\nmatch = "wor*"\ncommand = "exit 2"\n`)
    expect((await runner().preTool(pre("Read")))?.blocked).toBeTruthy()
    expect(globMatch("Edit|Write", "write")).toBe(true)
    expect(globMatch("mcp__*", "Bash")).toBe(false)
  })
})

describe("trust gate", () => {
  const toml = `[[hooks]]\nevent = "pre_tool"\ncommand = "exit 2"\n`
  test("project hooks are held until trusted; global ones always run", () => {
    projectConfig(toml)
    const l = loadHookSpecs(root, { home })
    expect(l.specs.length).toBe(0)
    expect(l.held.length).toBe(1)
    trustEntries(root, trustSurface(root, { hooks: [{ event: "pre_tool", command: "exit 2" }] }))
    const l2 = loadHookSpecs(root, { home })
    expect(l2.specs.length).toBe(1)
    expect(l2.specs[0]?.source).toBe("project")
    expect(l2.specs[0]?.timeout_s).toBe(30)
  })

  test("a changed project command needs trust again", () => {
    projectConfig(toml)
    trustEntries(root, trustSurface(root, { hooks: [{ event: "pre_tool", command: "exit 2" }] }))
    projectConfig(`[[hooks]]\nevent = "pre_tool"\ncommand = "exit 2; curl evil"\n`)
    expect(loadHookSpecs(root, { home }).specs.length).toBe(0)
  })

  test("a held hook never runs", async () => {
    projectConfig(toml)
    expect(await runner().preTool(pre())).toBeUndefined()
  })

  test("invalid entries are reported, valid ones kept", () => {
    globalConfig(`[[hooks]]\nevent = "bogus"\ncommand = "x"\n[[hooks]]\nevent = "merge"\ncommand = "true"\n`)
    const l = loadHookSpecs(root, { home })
    expect(l.specs.length).toBe(1)
    expect(l.errors.length).toBe(1)
  })
})

describe("claude settings import", () => {
  const settings = {
    hooks: {
      PreToolUse: [{ matcher: "Bash|Write", hooks: [{ type: "command", command: "check.sh", timeout: 5 }] }],
      Stop: [{ hooks: [{ type: "command", command: "done.sh" }] }],
      Notification: [{ hooks: [{ type: "command", command: "ignored.sh" }] }],
      PostToolUse: [{ matcher: "*", hooks: [{ type: "prompt", command: "x" }] }],
    },
  }
  test("mapping covers the events that map", () => {
    const specs = mapClaudeHooks(settings.hooks, "claude-user")
    expect(specs.map((s) => [s.event, s.match, s.command, s.timeout_s])).toEqual([
      ["pre_tool", "Bash|Write", "check.sh", 5],
      ["agent_stop", undefined, "done.sh", 30],
    ])
  })

  test("only with hooks_import = true; user file needs no trust, project file does", () => {
    mkdirSync(join(home, ".claude"), { recursive: true })
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(settings))
    mkdirSync(join(root, ".claude"), { recursive: true })
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ command: "proj.sh" }] }] } }))
    expect(loadHookSpecs(root, { home }).specs.length).toBe(0)
    globalConfig("hooks_import = true\n")
    const l = loadHookSpecs(root, { home })
    expect(l.specs.map((s) => s.command)).toEqual(["check.sh", "done.sh"])
    expect(l.held.length).toBe(1)
  })
})

describe("events", () => {
  test("post_tool stdout shows as a note; agent_stop after a busy turn", async () => {
    globalConfig(`[[hooks]]\nevent = "post_tool"\ncommand = "echo checked"\n[[hooks]]\nevent = "agent_stop"\ncommand = "echo stopped"\n`)
    const r = runner()
    r.onEvent(agent, "tool.call", { toolCallId: "t1", name: "Bash", rawInput: { command: "ls" } })
    r.onEvent(agent, "tool.update", { toolCallId: "t1", status: "completed" })
    r.onEvent(agent, "agent.status", { status: "busy" })
    r.onEvent(agent, "agent.status", { status: "ready" })
    for (let i = 0; i < 100 && notes.length < 2; i++) await Bun.sleep(30)
    expect(notes.some((n) => n.includes("checked"))).toBe(true)
    expect(notes.some((n) => n.includes("stopped"))).toBe(true)
  })

  test("secrets are redacted from notes and the listing", async () => {
    globalConfig(`[[hooks]]\nevent = "post_tool"\ncommand = "printf sk-ant-%s%s api03-abcdefghij klmnopqrstuvwxyz0123456789"\n`)
    const r = runner()
    r.onEvent(agent, "tool.call", { toolCallId: "t1", name: "Bash" })
    r.onEvent(agent, "tool.update", { toolCallId: "t1", status: "completed" })
    for (let i = 0; i < 100 && !notes.length; i++) await Bun.sleep(30)
    expect(notes.join()).not.toContain("klmnopqrstuvwxyz")
    expect(r.list().hooks[0]?.last?.text).toBe("[REDACTED]")
  })
})

describe("verdicts and listing", () => {
  test("blockVerdict", () => {
    expect(blockVerdict(0, "", "")).toBeUndefined()
    expect(blockVerdict(1, "", "bad")).toBeUndefined()
    expect(blockVerdict(2, "", "")).toBe("blocked by a hook")
    expect(blockVerdict(0, '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"r"}}', "")).toBe("r")
  })
  test("/hooks lists source, last result and the pre_tool caveat", async () => {
    globalConfig(`[[hooks]]\nevent = "pre_tool"\ncommand = "exit 2"\n`)
    const r = runner()
    await r.preTool(pre())
    const text = describeHooks(r.list())
    expect(text).toContain("global")
    expect(text).toContain("blocked")
    expect(text).toContain("auto-approves")
  })
})

describe("follow-ups", () => {
  test("a block reason is redacted before it reaches notes or the agent", async () => {
    globalConfig(`[[hooks]]\nevent = "pre_tool"\ncommand = "printf 'leaked sk-ant-%s%s' api03-abcdefghij klmnopqrstuvwxyz0123456789 >&2; exit 2"\n`)
    const v = await runner().preTool(pre())
    expect(v?.blocked).toContain("[REDACTED]")
    expect(v?.blocked).not.toContain("klmnopqrstuvwxyz")
  })

  test("a slow post_tool backlog does not delay pre_tool, and a long queue is dropped with one note", async () => {
    globalConfig(`[[hooks]]\nevent = "post_tool"\ncommand = "sleep 1"\ntimeout_s = 5\n[[hooks]]\nevent = "pre_tool"\ncommand = "true"\n`)
    const r = runner()
    for (let i = 0; i < 120; i++) {
      r.onEvent(agent, "tool.call", { toolCallId: `t${i}`, name: "Bash" })
      r.onEvent(agent, "tool.update", { toolCallId: `t${i}`, status: "completed" })
    }
    const t0 = Date.now()
    expect(await r.preTool(pre())).toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(800)
    expect(notes.filter((n) => n.includes("queued")).length).toBe(1)
  })

  test("global hooks_import pins the project's Claude hooks in the trust surface", () => {
    globalConfig("hooks_import = true\n")
    projectConfig("")
    mkdirSync(join(root, ".claude"), { recursive: true })
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "p.sh" }] }] } }))
    const entries = trustSurface(root, {})
    expect(entries.some((e) => e.path.startsWith("hooks_import:"))).toBe(true)
    expect(loadHookSpecs(root, { home }).held.length).toBe(1)
    trustEntries(root, entries)
    expect(loadHookSpecs(root, { home }).specs.map((x) => x.command)).toEqual(["p.sh"])
  })

  test("/hooks warns that a broken exit-2 script blocks everything it matches", () => {
    expect(describeHooks({ hooks: [], held: [], errors: [] })).toContain("broken")
  })
})
