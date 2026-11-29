import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig, type ScoreRow } from "@batonsh/kernel"
import type { AdapterContext, AgentAdapter, AgentEvent, AgentSession, SessionConfig } from "@batonsh/protocol"
import { buildMcpServer } from "./mcp.ts"
import { routingSettings } from "./routing.ts"
import { Runtime } from "./runtime.ts"
import { primeScorecards } from "./scores.ts"

interface Fake {
  cfg: SessionConfig
  emit: (e: AgentEvent) => void
  prompts: string[]
}

/** A scriptable adapter: turns end when the test says so. */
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

const TIERS = { fake: { small: "fake-mini", medium: "fake-mid", large: "fake-max" } }

function row(model: string, kind: ScoreRow["kind"], good: number, bad: number, costUsd: number): ScoreRow {
  return {
    key: `fake · ${model}`,
    adapter: "fake",
    model,
    kind,
    agents: good + bad,
    merged: good,
    mergeFailed: bad,
    approved: 0,
    changesRequested: 0,
    failedTurns: 0,
    interrupted: 0,
    acceptanceFailed: 0,
    costUsd,
    score: (good + 1) / (good + bad + 2),
  }
}

const runtimes: Runtime[] = []
let root = ""
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "baton-route-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
})
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

function setup(over: Record<string, unknown> = {}, toml = "") {
  if (toml) {
    mkdirSync(join(root, ".baton"), { recursive: true })
    writeFileSync(join(root, ".baton", "config.toml"), toml)
  }
  const sessions = new Map<string, Fake>()
  const config = BatonConfig.parse({
    bus: { heartbeat_s: 0 },
    workspace: { isolation: "shared" },
    policy: { preset: "yolo" },
    budget: { soft_max_agents: 0 },
    routing: TIERS,
    ...over,
  })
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
    return { text: r.content.map((c) => c.text).join(""), isError: !!r.isError }
  }
}

async function withLead(rt: Runtime, fake: (n: string) => Fake) {
  const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true })
  endTurn(fake("orchestrator"))
  const leadText = () => [...fake("orchestrator").prompts, ...(rt.agents.get(lead.agentId)?.inbox.map((m) => m.body) ?? [])].join("\n")
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 200 && !cond(); i++) await Bun.sleep(20)
  }
  return { lead, leadText, until, call: tools(rt, lead.agentId) }
}

const spawnedName = (text: string) => /spawned: ([\w-]+)/.exec(text)?.[1] ?? ""
const modelOf = (rt: Runtime, name: string) => rt.findAgent(name)?.info.model

describe("automatic routing", () => {
  test("no model / tier → the cheapest model meeting the bar, explained in the response", async () => {
    const { rt, fake } = setup()
    const { call } = await withLead(rt, fake)
    primeScorecards(rt, [row("fake-max", "bugfix", 10, 0, 9), row("fake-mid", "bugfix", 12, 1, 13 * 0.08), row("fake-mini", "bugfix", 2, 3, 0.05)])
    const r = await call("spawn_agent", { adapter: "fake", task: "fix the crash in the parser" })
    expect(r.isError).toBe(false)
    expect(r.text).toContain("routing: routed to fake-mid (medium tier): 12/13 similar bugfix tasks passed, ~$0.08 each")
    expect(r.text).toContain("budget: $0.00 spent · no run budget")
    const name = spawnedName(r.text)
    expect(modelOf(rt, name)).toBe("fake-mid")
    const ev = rt.store.query({ types: ["routing.decision"] })
    expect(ev[0]?.data).toMatchObject({ basis: "track-record", adapter: "fake", model: "fake-mid", tier: "medium", kind: "bugfix" })
  })

  test("explicit model or tier always wins", async () => {
    const { rt, fake } = setup()
    const { call } = await withLead(rt, fake)
    primeScorecards(rt, [row("fake-mid", "bugfix", 12, 1, 1)])
    const byTier = await call("spawn_agent", { adapter: "fake", task: "fix the crash", tier: "large" })
    expect(byTier.text).not.toContain("routing:")
    expect(modelOf(rt, spawnedName(byTier.text))).toBe("fake-max")
    const byModel = await call("spawn_agent", { adapter: "fake", task: "fix the crash", model: "fake-mini" })
    expect(byModel.text).not.toContain("routing:")
    expect(modelOf(rt, spawnedName(byModel.text))).toBe("fake-mini")
    expect(rt.store.query({ types: ["routing.decision"] }).length).toBe(0)
  })

  test("insufficient data → [routing] default_tier; settings come from the [routing] table", async () => {
    const { rt, fake } = setup({}, '[routing]\nmin_success = 0.9\nmin_samples = 5\ndefault_tier = "small"\nauto_escalate = true\n')
    expect(routingSettings(rt)).toMatchObject({ enabled: true, minSuccess: 0.9, minSamples: 5, defaultTier: "small", autoEscalate: true })
    // the per-adapter tables survive the scalar keys next to them
    expect(rt.config.routing.fake?.medium).toBe("fake-mid")
    const { call } = await withLead(rt, fake)
    // 4 outcomes < min_samples 5
    primeScorecards(rt, [row("fake-mid", "docs", 4, 0, 0.4)])
    const r = await call("spawn_agent", { adapter: "fake", task: "update the README docs" })
    expect(r.text).toContain("routing: no docs track record clears the bar yet (≥5 outcomes at ≥90% success) — default tier (small)")
    expect(modelOf(rt, spawnedName(r.text))).toBe("fake-mini")
  })
})

describe("run budget", () => {
  test("a worker projected over the remaining budget needs the user to raise it", async () => {
    const { rt, fake } = setup({ budget: { soft_max_agents: 0, run_usd: 0.6 } })
    const { lead, call, until } = await withLead(rt, fake)
    primeScorecards(rt, [row("fake-mid", "bugfix", 10, 0, 5)])
    // one worker (~$0.50) fits
    const one = await call("spawn_agent", { adapter: "fake", task: "fix the crash" })
    expect(one.isError).toBe(false)
    expect(one.text).toContain("budget: $0.00 spent · $0.60 left of $0.60")
    // two more (~$1.00) don't: the user is asked to raise it by $1
    const declined = call("spawn_agent", { adapter: "fake", task: "fix the crash", count: 2, reason: "two independent bugs" })
    await until(() => rt.state.approvals.size > 0)
    const ask = [...rt.state.approvals.values()][0]
    expect(ask?.title).toBe("raise the run budget by $1 (to $1.6) to start 2 × fake (fake-mid)?")
    await rt.resolvePermission(lead.agentId, ask?.requestId as string, "no")
    const no = await declined
    expect(no.isError).toBe(true)
    expect(no.text).toContain(
      "budget: not started — 2 × fake (fake-mid) usually costs ~$0.50 per bugfix task here, so it needs ~$1.00; only $0.60 of the $0.60 run budget is left",
    )
    expect(no.text).toContain("/budget <usd>")
    // approved → raised for this run, and the workers start
    const approved = call("spawn_agent", { adapter: "fake", task: "fix the crash", count: 2, reason: "two independent bugs" })
    await until(() => rt.state.approvals.size > 0)
    const ask2 = [...rt.state.approvals.values()][0]
    await rt.resolvePermission(lead.agentId, ask2?.requestId as string, "yes")
    const yes = await approved
    expect(yes.isError).toBe(false)
    expect(rt.config.budget.run_usd).toBe(1.6)
    expect(rt.state.budgetUsd).toBe(1.6)
    expect(yes.text).toContain("left of $1.60")
    expect(rt.store.query({ types: ["budget.set"] })[0]?.data).toMatchObject({ runUsd: 1.6, previousUsd: 0.6 })
  })

  test("/budget (run.budget) sets it for this run and survives a config reload; plan_tasks shows it", async () => {
    const { rt, fake } = setup({ budget: { soft_max_agents: 0, run_usd: 2 } })
    const { call } = await withLead(rt, fake)
    expect(rt.setRunBudget(25)).toEqual({ runUsd: 25, spentUsd: 0 })
    rt.applyConfig(BatonConfig.parse({ bus: { heartbeat_s: 0 }, budget: { run_usd: 2 }, routing: TIERS }))
    expect(rt.config.budget.run_usd).toBe(25)
    expect(() => rt.setRunBudget(-1)).toThrow("positive")
    const plan = await call("plan_tasks", { tasks: [{ id: "a", title: "fix the parser" }] })
    expect(plan.text).toContain("budget: $0.00 spent · $25 left of $25 · forecast")
  })
})

describe("escalation", () => {
  async function failTwice(toml: string) {
    const { rt, fake } = setup({}, toml)
    const env = await withLead(rt, fake)
    primeScorecards(rt, [row("fake-mini", "bugfix", 9, 0, 0.9)])
    const r = await env.call("spawn_agent", { adapter: "fake", task: "fix the crash", acceptance: "exit 3" })
    expect(r.text).toContain("routed to fake-mini (small tier)")
    const name = spawnedName(r.text)
    for (let round = 0; round < 2; round++) {
      await env.until(() => (fake(name)?.prompts.length ?? 0) >= round + 1)
      endTurn(fake(name), "done")
      await env.until(() => rt.store.query({ types: ["acceptance.result"] }).length >= round + 1)
    }
    await env.until(() => rt.store.query({ types: ["routing.escalated"] }).length > 0)
    return { rt, fake, name, ...env }
  }

  test("two acceptance failures → a retry on the next tier is suggested to the lead", async () => {
    const { rt, leadText, until } = await failTwice("")
    expect(rt.store.query({ types: ["routing.escalated"] })[0]?.data).toMatchObject({ fromTier: "small", toTier: "medium", auto: false })
    await until(() => leadText().includes("one tier up"))
    expect(leadText()).toContain('retry the same task one tier up: spawn_agent(tier: "medium", …)')
    // the failures are recorded for the scorecards
    expect(rt.store.query({ types: ["acceptance.result"] }).map((e) => (e.data as { failures: number }).failures)).toEqual([1, 2])
  })

  test("auto_escalate: the retry starts on the next tier and the lead hears why", async () => {
    const { rt, name, leadText, until } = await failTwice("[routing]\nauto_escalate = true\n")
    const esc = rt.store.query({ types: ["routing.escalated"] })[0]?.data as { auto: boolean; retryAgentId: string }
    expect(esc.auto).toBe(true)
    const retry = rt.agents.get(esc.retryAgentId)
    expect(retry?.info.model).toBe("fake-mid")
    expect(retry?.info.acceptance).toBe("exit 3")
    expect(retry?.routed?.tier).toBe("medium")
    await until(() => leadText().includes("Baton escalated"))
    expect(leadText()).toContain(`failed twice on the small tier — Baton escalated: ${retry?.info.name} retries the task on the medium tier`)
    expect(leadText()).toContain(`${name}`)
    const decisions = rt.store.query({ types: ["routing.decision"] }).map((e) => e.data as { tier?: string; why: string })
    expect(decisions.at(-1)).toMatchObject({ tier: "medium" })
    expect(decisions.at(-1)?.why).toContain("escalated from small")
  })
})
