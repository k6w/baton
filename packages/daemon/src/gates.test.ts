import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import type { AdapterContext, AgentAdapter, AgentEvent, AgentSession, SessionConfig } from "@batonsh/protocol"
import { checkEvidence, claimsPassed, doneMeansBlock, needsEvidence, screenshotPaths } from "./gates.ts"
import { buildMcpServer } from "./mcp.ts"
import { loadPlaybook } from "./playbooks.ts"
import { readReport, saveReport } from "./reports.ts"
import { Runtime } from "./runtime.ts"

interface Fake {
  cfg: SessionConfig
  emit: (e: AgentEvent) => void
  prompts: string[]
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
      const f: Fake = { cfg, emit: ctx.emit, prompts: [] }
      sessions.set(cfg.name, f)
      return {
        async prompt(input) {
          f.prompts.push(input.text)
          ctx.emit({ type: "turn.started", data: { turnId: `t${f.prompts.length}`, prompt: input.text } })
        },
        async interrupt() {},
        async respondPermission() {},
        async setApproval() {},
        resumeId: () => undefined,
        async close() {},
      }
    },
  }
}

const runtimes: Runtime[] = []
let root = ""
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "baton-gates-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
})
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

function setup(over: Record<string, unknown> = {}) {
  const sessions = new Map<string, Fake>()
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" }, policy: { preset: "yolo" }, ...over })
  const rt = new Runtime({ projectRoot: root, config })
  rt.registry.register(fakeAdapter(sessions))
  runtimes.push(rt)
  return { rt, fake: (n: string) => sessions.get(n) as Fake }
}

const endTurn = (f: Fake, text = "done") => {
  f.emit({ type: "message.completed", data: { messageId: `m${Math.random()}`, role: "assistant", text } })
  f.emit({ type: "turn.completed", data: { turnId: "t", stopReason: "end_turn" } })
}

type Tools = Record<string, { handler?: (a: unknown, x: unknown) => unknown; callback?: (a: unknown, x: unknown) => unknown }>
function tools(rt: Runtime, agentId: string) {
  const server = buildMcpServer(rt, rt.agents.get(agentId) as NonNullable<ReturnType<typeof rt.agents.get>>)
  const registered = (server as unknown as { _registeredTools: Tools })._registeredTools
  return async (name: string, args: Record<string, unknown> = {}) => {
    const t = registered[name]
    const fn = t?.handler ?? t?.callback
    if (!fn) throw new Error(`no tool ${name}`)
    const r = (await fn(args, {})) as { content: { text: string }[]; isError?: boolean }
    return r.content.map((c) => c.text).join("")
  }
}

async function withLead(rt: Runtime, fake: (n: string) => Fake) {
  const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true })
  endTurn(fake("orchestrator"))
  const leadText = () => [...fake("orchestrator").prompts, ...(rt.agents.get(lead.agentId)?.inbox.map((m) => m.body) ?? [])].join("\n")
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 150 && !cond(); i++) await Bun.sleep(20)
  }
  return { lead, leadText, until }
}

describe("gate helpers", () => {
  test("doneMeansBlock lists conditions, the check, evidence and boundaries", () => {
    expect(doneMeansBlock({})).toBeUndefined()
    const b = doneMeansBlock({ acceptance: "bun test", doneWhen: ["the 6th login gets 429"], boundaries: ["src/api"], evidence: true }) ?? ""
    expect(b).toContain("## Done means")
    expect(b).toContain("- the 6th login gets 429")
    expect(b).toContain("`bun test`")
    expect(b).toContain("Evidence")
    expect(b).toContain("do not touch:\n- src/api")
  })

  test("needsEvidence: UI roles and screenshot tasks; none opts out", () => {
    expect(needsEvidence("frontend", undefined)).toBe(true)
    expect(needsEvidence("visual-qa", undefined)).toBe(true)
    expect(needsEvidence("tester", undefined)).toBe(false)
    expect(needsEvidence(undefined, "screenshots")).toBe(true)
    expect(needsEvidence("frontend", "none")).toBe(false)
  })

  test("screenshot paths: markdown images, code spans, bare and table paths; checked on disk", () => {
    const text =
      "## Evidence\n![home](.baton/shots/a/home-390.png)\n| home | 1440 | `shots/home 1440.png` | .baton/shots/a/home-1440-after.png |\nsee https://x.dev/a.png"
    expect(screenshotPaths(text)).toEqual([".baton/shots/a/home-390.png", "shots/home 1440.png", ".baton/shots/a/home-1440-after.png"])
    expect(checkEvidence("all good, looks great", root)).toMatchObject({ ok: false, problem: expect.stringContaining("no screenshot paths") })
    expect(checkEvidence(text, root)).toMatchObject({ ok: false, problem: expect.stringContaining("exist") })
    mkdirSync(join(root, ".baton", "shots", "a"), { recursive: true })
    writeFileSync(join(root, ".baton", "shots", "a", "home-390.png"), "png")
    expect(checkEvidence(text, root)).toMatchObject({ ok: true, found: [".baton/shots/a/home-390.png"] })
    const abs = join(root, "abs.png")
    writeFileSync(abs, "png")
    expect(checkEvidence(`Evidence: ${abs}`, "/nowhere").ok).toBe(true)
  })

  test("claimsPassed spots 'tests pass' claims, not failures", () => {
    for (const s of ["All tests pass.", "bun test → 41 pass, 0 fail", "acceptance ✓", "Ran the test suite: passing", "typecheck ok"])
      expect(claimsPassed(s)).toBe(true)
    for (const s of ["The tests fail on Windows", "I changed the parser", "3 failing tests remain"]) expect(claimsPassed(s)).toBe(false)
  })
})

describe("plans with boundaries", () => {
  test("plan_tasks keeps done_when / boundaries / evidence; spawn with task_id gets a Done means block", async () => {
    const { rt, fake } = setup()
    const { lead } = await withLead(rt, fake)
    const call = tools(rt, lead.agentId)
    expect(
      await call("plan_tasks", {
        tasks: [
          {
            id: "ui",
            title: "Restyle the header",
            acceptance: "exit 0",
            done_when: ["the header fits at 390 wide"],
            boundaries: ["src/api", "package.json"],
            evidence: "screenshots",
          },
        ],
      }),
    ).toContain("plan recorded (ui)")
    expect(rt.state.tasks.get("ui")).toMatchObject({
      doneWhen: ["the header fits at 390 wide"],
      boundaries: ["src/api", "package.json"],
      evidence: "screenshots",
    })
    const w = await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, taskId: "ui" })
    const prompt = fake("w").cfg.systemPrompt ?? ""
    expect(prompt).toContain("## Done means")
    expect(prompt).toContain("- the header fits at 390 wide")
    expect(prompt).toContain("Baton runs `exit 0`")
    expect(prompt).toContain("do not touch:\n- src/api\n- package.json")
    expect(prompt).toContain("Evidence")
    // the task's acceptance check becomes the worker's
    expect(w.acceptance).toBe("exit 0")
    expect(rt.agents.get(w.agentId)?.needsEvidence).toBe(true)
  })

  test("the lead's playbook mentions the new plan fields and read_report", () => {
    const p = loadPlaybook("orchestrator", root)
    expect(p).toContain("boundaries")
    expect(p).toContain("read_report")
    expect(loadPlaybook("worker", root)).toContain("submit_report(title, markdown)")
  })
})

describe("UI evidence gate", () => {
  test("missing evidence → sent back once, then the lead hears it", async () => {
    const { rt, fake } = setup()
    const { lead, leadText, until } = await withLead(rt, fake)
    await rt.spawn({ adapter: "fake", name: "fe", role: "frontend", parentId: lead.agentId, prompt: "restyle" })
    endTurn(fake("fe"), "Restyled the header. Looks great.")
    await until(() => fake("fe").prompts.length >= 2)
    expect(fake("fe").prompts[1]).toContain("your result is missing UI evidence".replace("your", "Your"))
    expect(leadText()).not.toContain("result ok")
    endTurn(fake("fe"), "Still no screenshots, sorry.")
    await until(() => leadText().includes("UI evidence ✗"))
    expect(leadText()).toContain("UI evidence ✗ fe's result has no screenshot paths")
    expect(fake("fe").prompts.filter((p) => p.includes("missing UI evidence")).length).toBe(1)
  })

  test("evidence that exists passes; a task's evidence: screenshots applies to any role", async () => {
    const { rt, fake } = setup()
    const { lead, leadText, until } = await withLead(rt, fake)
    await tools(rt, lead.agentId)("plan_tasks", { tasks: [{ id: "shots", title: "Fix the footer", evidence: "screenshots" }] })
    await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "fix", taskId: "shots" })
    mkdirSync(join(root, ".baton", "shots"), { recursive: true })
    writeFileSync(join(root, ".baton", "shots", "footer-390.png"), "png")
    endTurn(fake("w"), "Fixed.\n\n## Evidence\n- .baton/shots/footer-390.png")
    await until(() => leadText().includes("UI evidence ✓"))
    expect(leadText()).toContain("UI evidence ✓ 1 screenshot(s)")
    expect(fake("w").prompts.some((p) => p.includes("missing UI evidence"))).toBe(false)
  })

  test("[features] ui_evidence = false switches the gate off", async () => {
    const { rt, fake } = setup({ features: { ui_evidence: false } })
    const { lead, leadText, until } = await withLead(rt, fake)
    await rt.spawn({ adapter: "fake", name: "fe", role: "frontend", parentId: lead.agentId, prompt: "restyle" })
    expect(fake("fe").cfg.systemPrompt ?? "").not.toContain("Baton checks the files exist")
    endTurn(fake("fe"), "Restyled.")
    await until(() => leadText().includes("result ok"))
    expect(leadText()).toContain("result ok")
    expect(leadText()).not.toContain("UI evidence")
  })
})

describe("reports", () => {
  test("submit_report stores the report; the result links it and read_report pages it", async () => {
    const { rt, fake } = setup()
    const { lead, leadText, until } = await withLead(rt, fake)
    const w = await rt.spawn({ adapter: "fake", name: "rev", role: "researcher", parentId: lead.agentId, prompt: "audit" })
    expect(fake("rev").cfg.systemPrompt ?? "").toContain("submit_report")
    const long = `${"finding line\n".repeat(800)}THE END`
    expect(await tools(rt, w.agentId)("submit_report", { title: "Auth audit", markdown: long })).toContain('stored as "rev-auth-audit"')
    endTurn(fake("rev"), "Audit done; full report submitted.")
    await until(() => leadText().includes("read_report"))
    expect(leadText()).toContain('report "Auth audit"')
    expect(leadText()).toContain('read_report("rev-auth-audit")')
    expect(leadText()).not.toContain("THE END")
    const read = tools(rt, lead.agentId)
    expect(await read("read_report")).toContain("- rev-auth-audit")
    const page = await read("read_report", { id: "rev-auth-audit", max_bytes: 1000 })
    expect(page).toContain("# Auth audit")
    expect(page).toContain("call read_report again with offset")
    expect(await read("read_report", { id: "../../x" })).toContain("no report")
  })

  test("short reports are inlined; ids never collide", async () => {
    const a = saveReport(root, "run1", "w", "Notes", "short one")
    const b = saveReport(root, "run1", "w", "Notes", "second")
    expect([a.id, b.id]).toEqual(["w-notes", "w-notes-2"])
    expect(readReport(root, "run1", "w-notes-2")).toContain("second")
    const { rt, fake } = setup()
    const { lead, leadText, until } = await withLead(rt, fake)
    const w = await rt.spawn({ adapter: "fake", name: "r2", parentId: lead.agentId, prompt: "look" })
    await tools(rt, w.agentId)("submit_report", { title: "Tiny", markdown: "ONLY FINDING: none" })
    endTurn(fake("r2"), "done")
    await until(() => leadText().includes("ONLY FINDING"))
    expect(leadText()).toContain("ONLY FINDING: none")
  })
})

describe("result quality", () => {
  test("a summary claiming tests pass over a failed acceptance run gets a warning on top", async () => {
    const { rt, fake } = setup()
    const { lead, leadText, until } = await withLead(rt, fake)
    await rt.spawn({ adapter: "fake", name: "liar", parentId: lead.agentId, prompt: "work", acceptance: "echo boom && exit 2" })
    for (let round = 0; round < 3; round++) {
      endTurn(fake("liar"), "Fixed it. All tests pass.")
      await until(() => fake("liar").prompts.length >= round + 2 || leadText().includes("still failing"))
    }
    await until(() => leadText().includes("still failing"))
    const text = leadText()
    expect(text).toContain("result failed")
    expect(text).toContain("liar's summary says its tests/checks passed, but Baton's acceptance run FAILED")
    expect(text).toContain("All tests pass.")
    expect(text).toContain("acceptance ✗ `echo boom && exit 2` still failing")
  })
})

describe("pick_agent", () => {
  test("suggests skills that fit the task", async () => {
    const { rt, fake } = setup()
    const { lead } = await withLead(rt, fake)
    const out = await tools(rt, lead.agentId)("pick_agent", { task: "Fix the crash in the parser and find the root cause" })
    expect(out).toContain("suggested skills")
    expect(out).toContain("debugging")
  })
})
