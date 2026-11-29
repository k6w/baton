import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addNote, BatonConfig, loadConfig, loadRoles, loadSkills, notesBlock, readNotes, readSkill, searchNotes, trustEntries } from "@batonsh/kernel"
import type { AdapterContext, AgentAdapter, AgentEvent, AgentSession, BatonEvent, SessionConfig } from "@batonsh/protocol"
import { buildMcpServer } from "./mcp.ts"
import { applyFeatures, loadPlaybook } from "./playbooks.ts"
import { PolicyEngine } from "./policy.ts"
import { Runtime } from "./runtime.ts"

interface Fake {
  cfg: SessionConfig
  emit: (e: AgentEvent) => void
  prompts: string[]
  approvals: string[]
}

function fakeAdapter(sessions: Map<string, Fake>): AgentAdapter {
  return {
    id: "fake",
    displayName: "Fake",
    family: "exec",
    binaries: [],
    detect: async () => ({ installed: true, auth: "ok", protocols: ["exec"] }),
    capabilities: () => ({
      steer: false,
      interrupt: true,
      resume: false,
      fork: false,
      diff: false,
      usage: true,
      cost: true,
      permissions: true,
      mcp: true,
      models: [],
    }),
    async start(cfg, ctx: AdapterContext): Promise<AgentSession> {
      const f: Fake = { cfg, emit: ctx.emit, prompts: [], approvals: [cfg.approval] }
      sessions.set(cfg.name, f)
      return {
        async prompt(input) {
          f.prompts.push(input.text)
          ctx.emit({ type: "turn.started", data: { turnId: `t${f.prompts.length}`, prompt: input.text } })
        },
        async interrupt() {},
        async respondPermission() {},
        async setApproval(mode) {
          f.approvals.push(mode)
        },
        resumeId: () => undefined,
        async close() {},
      }
    },
  }
}

const runtimes: Runtime[] = []
let root = ""
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "baton-roles-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
})
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

function setup(over: Record<string, unknown> = {}) {
  const sessions = new Map<string, Fake>()
  // team notes are opt-in; these tests cover them, so they start on
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" }, features: { notes: true }, ...over })
  const rt = new Runtime({ projectRoot: root, config })
  rt.registry.register(fakeAdapter(sessions))
  runtimes.push(rt)
  return { rt, fake: (n: string) => sessions.get(n) as Fake }
}

const endTurn = (f: Fake, text = "done") => {
  f.emit({ type: "message.completed", data: { messageId: `m${Math.random()}`, role: "assistant", text } })
  f.emit({ type: "turn.completed", data: { turnId: "t", stopReason: "end_turn" } })
}

function writeSkill(name: string, desc: string, body: string, extra?: Record<string, string>) {
  const dir = join(root, ".baton", "skills", name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${desc}\n---\n${body}\n`)
  for (const [f, c] of Object.entries(extra ?? {})) writeFileSync(join(dir, f), c)
}

describe("catalog", () => {
  test("built-in roles, project role files and config entries merge (later wins, field by field)", () => {
    mkdirSync(join(root, ".baton", "roles"), { recursive: true })
    writeFileSync(
      join(root, ".baton", "roles", "api.md"),
      "---\ndescription: Owns the HTTP API\naccess: write\nacceptance: bun test api\nskills: [rest]\n---\nYou own src/api.",
    )
    writeFileSync(join(root, ".baton", "roles", "tester.md"), "---\nacceptance: bun test\n---\n")
    // a repo's role file can't run its acceptance command before `baton trust`
    expect(loadRoles(root, BatonConfig.parse({})).get("api")?.acceptance).toBeUndefined()
    const held = loadConfig({ projectRoot: root, env: {} }).untrusted
    expect(held.map((e) => e.path).sort()).toEqual([".baton/roles/api.md acceptance", ".baton/roles/tester.md acceptance"])
    trustEntries(root, held)
    expect(loadConfig({ projectRoot: root, env: {} }).untrusted).toEqual([])
    const roles = loadRoles(root, BatonConfig.parse({ roles: { tester: { model: "fast" }, ops: { prompt: "Deploys.", description: "Ops" } } }))
    expect(roles.get("reviewer")?.access).toBe("read-only")
    expect(roles.get("api")).toMatchObject({
      description: "Owns the HTTP API",
      acceptance: "bun test api",
      skills: ["rest"],
      prompt: "You own src/api.",
      source: "project",
    })
    // the project file adds an acceptance check, config a model; the built-in prompt stays
    expect(roles.get("tester")).toMatchObject({ acceptance: "bun test", model: "fast", source: "config" })
    expect(roles.get("tester")?.prompt).toContain("tester")
    expect(roles.get("ops")?.prompt).toBe("Deploys.")
  })

  test("skills: .baton/skills and .claude/skills, with description and file list", () => {
    writeSkill("rest", "Our REST conventions", "Use snake_case.", { "examples.md": "x" })
    mkdirSync(join(root, ".claude", "skills", "deploy"), { recursive: true })
    writeFileSync(join(root, ".claude", "skills", "deploy", "SKILL.md"), "# Deploy\nShip it with make deploy.\n")
    const skills = loadSkills(root, BatonConfig.parse({}))
    expect(skills.get("rest")?.description).toBe("Our REST conventions")
    expect(skills.get("deploy")?.description).toBe("Ship it with make deploy.")
    expect(readSkill(skills.get("rest")!)).toContain("Use snake_case.")
    expect(readSkill(skills.get("rest")!)).toContain("- examples.md")
    expect(loadSkills(root, BatonConfig.parse({ skills: { claude: false } })).has("deploy")).toBe(false)
  })

  test("built-in skills ship embedded, sit below every folder, and can be switched off", () => {
    const skills = loadSkills(root, BatonConfig.parse({}))
    for (const name of ["design-taste", "visual-qa", "ui-evidence"]) {
      const s = skills.get(name)
      expect(s).toMatchObject({ source: "builtin", dir: `builtin:${name}` })
      expect(s?.description.length).toBeGreaterThan(20)
      // full text comes from the embedded markdown, without the frontmatter
      const text = readSkill(s!)
      expect(text.startsWith(`# Skill: ${name}\n\n`)).toBe(true)
      expect(text).not.toContain("description:")
    }
    expect(readSkill(skills.get("design-taste")!)).toContain("seamless")
    expect(readSkill(skills.get("visual-qa")!)).toContain("390")
    expect(readSkill(skills.get("visual-qa")!)).toContain("changes_requested")
    expect(readSkill(skills.get("ui-evidence")!)).toContain("Not verified")
    expect(loadSkills(root, BatonConfig.parse({ skills: { builtin: false } })).has("design-taste")).toBe(false)
  })

  test("a project, personal or .claude skill with a built-in's name replaces it", () => {
    writeSkill("design-taste", "Our house style", "Use the brand book.")
    mkdirSync(join(process.env.BATON_CONFIG_DIR!, "skills", "visual-qa"), { recursive: true })
    writeFileSync(join(process.env.BATON_CONFIG_DIR!, "skills", "visual-qa", "SKILL.md"), "---\ndescription: My QA\n---\nOnly 390.\n")
    mkdirSync(join(root, ".claude", "skills", "ui-evidence"), { recursive: true })
    writeFileSync(join(root, ".claude", "skills", "ui-evidence", "SKILL.md"), "---\ndescription: Claude evidence\n---\nPaths only.\n")
    const skills = loadSkills(root, BatonConfig.parse({}))
    expect(skills.get("design-taste")).toMatchObject({ source: "project", description: "Our house style" })
    expect(readSkill(skills.get("design-taste")!)).toContain("Use the brand book.")
    expect(readSkill(skills.get("design-taste")!)).not.toContain("seamless")
    expect(skills.get("visual-qa")).toMatchObject({ source: "user", description: "My QA" })
    expect(skills.get("ui-evidence")).toMatchObject({ source: "claude", description: "Claude evidence" })
    // with .claude skills off the built-in one shows through again
    expect(loadSkills(root, BatonConfig.parse({ skills: { claude: false } })).get("ui-evidence")?.source).toBe("builtin")
  })

  test("frontend starts with the UI skills; visual-qa is a read-only reviewer that answers with submit_review", () => {
    const roles = loadRoles(root, BatonConfig.parse({}))
    const fe = roles.get("frontend")!
    expect(fe.skills).toEqual(["design-taste", "motion", "ui-testing", "visual-qa", "ui-evidence"])
    expect(fe.access).toBeUndefined()
    expect(fe.prompt).toContain("1440, 1024, 768 and 390")
    const qa = roles.get("visual-qa")!
    expect(qa).toMatchObject({ access: "read-only", tier: "medium", source: "builtin", skills: ["visual-qa", "design-taste"] })
    expect(qa.prompt).toContain("submit_review")
    expect(qa.prompt).toContain("changes_requested")
    // every skill a built-in role names exists as a built-in skill
    const skills = loadSkills(root, BatonConfig.parse({}))
    for (const r of roles.values()) for (const s of r.skills ?? []) expect(skills.get(s)?.source, `${r.name} → ${s}`).toBe("builtin")
  })

  test("team notes: append, dedupe, search, and the block new workers get", () => {
    expect(addNote(root, "codex-1", "The API uses snake_case")).toBe(true)
    expect(addNote(root, "claude-1", "the api uses SNAKE_CASE")).toBe(false)
    addNote(root, "claude-1", "Integration tests need DB_URL")
    expect(readNotes(root).map((n) => n.author)).toEqual(["codex-1", "claude-1"])
    expect(searchNotes(root, "db url").map((n) => n.text)).toEqual(["Integration tests need DB_URL"])
    expect(notesBlock(root, 1)).toContain("Integration tests need DB_URL")
    expect(notesBlock(root, 1)).not.toContain("snake_case")
    expect(readFileSync(join(root, ".baton", "notes.md"), "utf8")).toContain("# Team notes")
  })
})

describe("read-only access", () => {
  test("edits are denied even in yolo; reads and commands follow the policy", () => {
    const p = new PolicyEngine("balanced", [])
    p.setAccess("a", "read-only")
    p.setAutonomy("yolo")
    const req = (kind: "edit" | "read" | "execute") => ({ agentId: "a", agentName: "r", adapter: "x", title: "T", kind })
    expect(p.decide(req("edit"))).toBe("deny")
    expect(p.decide(req("read"))).toBe("allow")
    expect(p.decide(req("execute"))).toBe("allow")
    p.forgetAgent("a")
    expect(p.decide(req("edit"))).toBe("allow")
  })
})

describe("spawning with a spec", () => {
  test("role + instructions + skills + notes shape the system prompt; read-only caps the approval", async () => {
    writeSkill("rest", "Our REST conventions", "Use snake_case.")
    addNote(root, "codex-1", "Integration tests need DB_URL")
    const { rt, fake } = setup()
    const info = await rt.spawn({ adapter: "fake", name: "r", role: "reviewer", instructions: "Focus on the auth module.", skills: ["rest", "nope"] })
    const sp = fake("r").cfg.systemPrompt ?? ""
    expect(sp).toContain("## Your role: reviewer")
    expect(sp).toContain("## Read-only")
    expect(sp).toContain("## Instructions for you\nFocus on the auth module.")
    expect(sp).toContain("- rest: Our REST conventions")
    expect(sp).toContain("Integration tests need DB_URL")
    expect(info).toMatchObject({ role: "reviewer", access: "read-only", skills: ["code-review", "rest"] })
    expect(fake("r").cfg.approval).toBe("ask")
    // the autonomy dial can't lift it
    await rt.setAutonomy("yolo")
    expect(fake("r").approvals.at(-1)).toBe("ask")
    expect(rt.state.feed(info.agentId).items.length >= 0).toBe(true)
  })

  test("a visual-qa worker is read-only and starts with its built-in skills", async () => {
    const { rt, fake } = setup()
    const info = await rt.spawn({ adapter: "fake", name: "qa", role: "visual-qa" })
    const sp = fake("qa").cfg.systemPrompt ?? ""
    expect(sp).toContain("## Your role: visual-qa")
    expect(sp).toContain("## Read-only")
    expect(sp).toContain("- visual-qa: Screenshot a web UI")
    expect(sp).toContain("- design-taste: ")
    expect(info).toMatchObject({ role: "visual-qa", access: "read-only", skills: ["visual-qa", "design-taste"] })
    expect(fake("qa").cfg.approval).toBe("ask")
  })

  test("explicit write access on a read-only role is an error, not silently mixed; read-only or no access is fine", async () => {
    const { rt } = setup()
    await expect(rt.spawn({ adapter: "fake", name: "sec", role: "security", access: "write" })).rejects.toThrow(/role "security" is read-only/)
    expect(rt.findAgent("sec")).toBeUndefined()
    expect((await rt.spawn({ adapter: "fake", name: "sec2", role: "security", access: "read-only" })).access).toBe("read-only")
    expect((await rt.spawn({ adapter: "fake", name: "t", role: "tester", access: "write" })).access).toBeUndefined()
  })

  test("a role's skills missing because built-in skills are off aren't reported; skills asked for by name are", async () => {
    const warnings = (rt: Runtime) =>
      rt.store
        .query({ runId: rt.runId, types: ["log"] })
        .map((e) => (e as BatonEvent<"log">).data.message)
        .filter((m) => m.includes("unknown skills"))
    const off = setup({ skills: { builtin: false } }).rt
    await off.spawn({ adapter: "fake", name: "qa", role: "visual-qa" })
    expect(warnings(off)).toEqual([])
    await off.spawn({ adapter: "fake", name: "qa2", role: "visual-qa", skills: ["nope"] })
    expect(warnings(off)).toEqual([expect.stringContaining("unknown skills: nope")])
    const none = setup({ features: { notes: true, skills: false } }).rt
    await none.spawn({ adapter: "fake", name: "qa", role: "visual-qa", skills: ["nope"] })
    expect(warnings(none)).toEqual([])
  })

  test("a role supplies the adapter, and files are claimed for the worker", async () => {
    const { rt } = setup({ roles: { api: { adapter: "fake", description: "API" } } })
    const info = await rt.spawn({ adapter: "", role: "api", name: "w", files: ["src/api/**"] })
    expect(info.adapter).toBe("fake")
    const other = await rt.spawn({ adapter: "fake", name: "x" })
    expect(rt.collab.claim(other.agentId, ["src/api/routes.ts"]).ok).toBe(false)
  })

  test("acceptance: pass → result says so; fail → the worker retries, then the lead hears it failed", async () => {
    const { rt, fake } = setup({ policy: { preset: "yolo" } })
    const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true })
    endTurn(fake("orchestrator"))
    const ok = await rt.spawn({ adapter: "fake", name: "ok", parentId: lead.agentId, prompt: "work", acceptance: "exit 0" })
    endTurn(fake("ok"))
    const leadText = () => [...fake("orchestrator").prompts, ...(rt.agents.get(lead.agentId)?.inbox.map((m) => m.body) ?? [])].join("\n")
    for (let i = 0; i < 100 && !leadText().includes("acceptance ✓"); i++) await Bun.sleep(20)
    expect(leadText()).toContain("acceptance ✓ `exit 0` passed")
    expect(rt.state.feed(ok.agentId).items.some((x) => x.kind === "tool" && x.title === "Acceptance: exit 0")).toBe(true)

    await rt.spawn({ adapter: "fake", name: "bad", parentId: lead.agentId, prompt: "work", acceptance: "echo nope && exit 3" })
    for (let round = 0; round < 3; round++) {
      endTurn(fake("bad"))
      for (let i = 0; i < 100 && fake("bad").prompts.length < round + 2 && !leadText().includes("still failing"); i++) await Bun.sleep(20)
    }
    expect(fake("bad").prompts.filter((p) => p.includes("acceptance check failed")).length).toBe(2)
    for (let i = 0; i < 100 && !leadText().includes("still failing"); i++) await Bun.sleep(20)
    expect(leadText()).toContain("result failed")
    expect(leadText()).toContain("acceptance ✗ `echo nope && exit 3` still failing")
  })
})

describe("MCP tools", () => {
  test("list_roles, list_skills / load_skill, note / recall", async () => {
    writeSkill("rest", "Our REST conventions", "Use snake_case.")
    const { rt } = setup({ orchestrator: { agent: "fake" } })
    const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true })
    const server = buildMcpServer(rt, rt.agents.get(lead.agentId)!)
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const tools = (
        server as unknown as {
          _registeredTools: Record<string, { handler?: (a: unknown, x: unknown) => unknown; callback?: (a: unknown, x: unknown) => unknown }>
        }
      )._registeredTools
      const t = tools[name]
      const fn = t?.handler ?? t?.callback
      if (!fn) throw new Error(`no tool ${name}`)
      const r = (await fn(args, {})) as { content: { text: string }[] }
      return r.content.map((c) => c.text).join("")
    }
    expect(await call("list_roles")).toContain("tester:")
    expect(await call("list_roles")).toContain("reviewer: ")
    expect(await call("list_skills")).toContain("rest: Our REST conventions")
    expect(await call("load_skill", { name: "rest" })).toContain("Use snake_case.")
    // supporting files: listed by load_skill, read with load_skill(name, file), never outside the skill
    writeSkill("rest", "Our REST conventions", "Use snake_case.", { "examples.md": "GET /users" })
    expect(await call("load_skill", { name: "rest" })).toContain('load_skill("rest", "<file>")')
    expect(await call("load_skill", { name: "rest", file: "examples.md" })).toBe("GET /users")
    expect(await call("load_skill", { name: "rest/examples.md" })).toBe("GET /users")
    expect(await call("load_skill", { name: "rest", file: "../../package.json" })).toContain("has no file")
    expect(await call("load_skill", { name: "debugging", file: "references/feedback-loops.md" })).toContain("bisect")
    // spawn_agent without skills points the lead at the ones that fit the task
    const spawned = await call("spawn_agent", { adapter: "fake", task: "Fix the crash in the parser and add a regression test" })
    expect(spawned).toContain("skills that may fit")
    expect(spawned).toContain("debugging")
    expect(await call("spawn_agent", { adapter: "fake", task: "Fix the crash in the parser", skills: ["debugging"] })).not.toContain("may fit")
    expect(await call("spawn_agent", { adapter: "fake", task: "Fix the crash in the parser", role: "debugger" })).not.toContain("may fit")
    expect(await call("note", { text: "Use bun, not npm" })).toBe("noted")
    expect(await call("recall", { query: "bun" })).toContain("Use bun, not npm")
    expect(await call("pick_agent", { task: "add tests for the parser" })).toContain("suggested role: tester")
  })
})

describe("slash commands", () => {
  test("/spawn <role>, /roles, /skills, /notes add, /team", async () => {
    const { handleInput } = await import("./input.ts")
    writeSkill("rest", "Our REST conventions", "Use snake_case.")
    const { rt } = setup({
      defaults: { worker: "fake" },
      teams: {
        qa: [
          { role: "tester", adapter: "fake", count: 2 },
          { role: "reviewer", adapter: "fake" },
        ],
      },
    })
    const r = await handleInput(rt, "/spawn tester fake 2 auth tests")
    expect(r.routedTo).toHaveLength(2)
    const a = rt.findAgent(r.routedTo[0] as string)
    expect(a?.info).toMatchObject({ role: "tester", label: "auth tests", adapter: "fake" })
    const solo = await handleInput(rt, "/spawn reviewer")
    expect(rt.findAgent(solo.routedTo[0] as string)?.info).toMatchObject({ role: "reviewer", access: "read-only", label: "reviewer" })
    expect((await handleInput(rt, "/roles")).output).toContain("security")
    expect((await handleInput(rt, "/skills")).output).toContain("rest")
    expect((await handleInput(rt, "/notes add Use bun, not npm", { who: "dana" })).output).toContain("noted")
    expect((await handleInput(rt, "/notes")).output).toContain("Use bun, not npm")
    expect(readNotes(root)[0]?.author).toBe("dana")
    const team = await handleInput(rt, "/team qa")
    expect(team.routedTo).toHaveLength(3)
    expect((await handleInput(rt, "/team")).output).toContain("qa")
  })
})

describe("feature switches", () => {
  const OFF = { features: { roles: false, skills: false, acceptance: false, notes: false } }
  const tools = (server: unknown) => Object.keys((server as { _registeredTools: Record<string, { inputSchema?: unknown }> })._registeredTools)

  test("notes are opt-in: off by default, everything else on", () => {
    expect(BatonConfig.parse({}).features).toEqual({ roles: true, skills: true, acceptance: true, notes: false, ui_evidence: true })
    expect(BatonConfig.parse({}).ui.markdown).toBe(true)
  })

  test("switched off, agents never hear of them: no prompt text, no tools, spawn fields ignored", async () => {
    writeSkill("rest", "Our REST conventions", "Use snake_case.")
    addNote(root, "codex-1", "Integration tests need DB_URL")
    const { rt, fake } = setup({ ...OFF, orchestrator: { agent: "fake" }, policy: { preset: "yolo" } })
    const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true })
    const leadPrompt = fake("orchestrator").cfg.systemPrompt ?? ""
    for (const word of ["list_roles", "list_skills", "recall(", "acceptance?", "role?"]) expect(leadPrompt).not.toContain(word)
    expect(leadPrompt).toContain("spawn_agent(adapter?, task?, label?, instructions?, files?, access?")

    const server = buildMcpServer(rt, rt.agents.get(lead.agentId)!)
    const names = tools(server)
    for (const t of ["list_roles", "list_skills", "load_skill", "note", "recall"]) expect(names).not.toContain(t)
    expect(names).toContain("spawn_agent")
    expect(names).toContain("pick_agent")

    const info = await rt.spawn({ adapter: "fake", name: "w", role: "reviewer", skills: ["rest"], acceptance: "exit 3", parentId: lead.agentId, prompt: "x" })
    const sp = fake("w").cfg.systemPrompt ?? ""
    for (const word of ["## Your role", "## Read-only", "## Skills", "## Done means", "Team notes", "load_skill", "note("]) expect(sp).not.toContain(word)
    expect(info.access).toBeUndefined()
    expect(info.acceptance).toBeUndefined()
    expect(info.skills).toBeUndefined()
  })

  test("/features lists and switches them (written to .baton/config.toml); /roles explains how to turn on", async () => {
    const { handleInput } = await import("./input.ts")
    const { rt } = setup(OFF)
    expect((await handleInput(rt, "/roles")).output).toContain("/features roles on")
    expect((await handleInput(rt, "/notes")).output).toContain("/features notes on")
    expect((await handleInput(rt, "/features")).output).toContain("✗ notes")
    expect((await handleInput(rt, "/features notes on")).output).toContain("Team notes: on")
    expect(rt.config.features.notes).toBe(true)
    expect(readFileSync(join(root, ".baton", "config.toml"), "utf8")).toContain("notes = true")
    await handleInput(rt, "/features roles")
    expect(rt.config.features.roles).toBe(true)
    expect((await handleInput(rt, "/roles")).output).toContain("tester")
    await expect(handleInput(rt, "/features nope on")).rejects.toThrow("no feature")
  })

  test("playbooks keep {{#x}} parts only when x is on, {{^x}} only when off", () => {
    expect(applyFeatures("a{{#notes}} b{{/notes}}{{^notes}} c{{/notes}}", { notes: true })).toBe("a b")
    expect(applyFeatures("a{{#notes}} b{{/notes}}{{^notes}} c{{/notes}}", {})).toBe("a c")
    const all = loadPlaybook("orchestrator", root)
    expect(all).toContain("list_roles()")
    expect(all).not.toContain("{{")
    expect(loadPlaybook("worker", root, { skills: true })).toContain("load_skill")
    expect(loadPlaybook("worker", root, {})).not.toContain("load_skill")
  })
})
