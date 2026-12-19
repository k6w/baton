/**
 * Per-agent plan mode: read-only until the user approves the agent's plan, then its normal mode.
 * Native (Claude-family: the adapter's own plan mode, ExitPlanMode = the approval request) and
 * policy-enforced (everyone else that surfaces permission requests), plus refusals and /plan syntax.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { baseOptions, ruleFromSuggestions } from "@batonsh/adapter-claude"
import type { AgentAdapter, AgentSession, ApprovalMode, BatonEvent, PermissionOption } from "@batonsh/protocol"
import { resumeRun } from "./history.ts"
import { handleInput } from "./input.ts"
import { PLAN_OPTIONS, PLAN_PREAMBLE, planDelivery, planSupport } from "./planmode.ts"
import { PolicyEngine, readOnlyCommand } from "./policy.ts"
import type { Runtime } from "./runtime.ts"
import { endTurn, type FakeSession, fakeAdapter, harness } from "./testing.ts"

const runtimes: Runtime[] = []
beforeEach(() => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
})
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

const tick = () => new Promise((r) => setTimeout(r, 0))
async function waitFor(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 5))
  }
}

interface Spy {
  answers: { requestId: string; optionId: string | null }[]
  approvals: ApprovalMode[]
  planCalls: boolean[]
}

/** The fake adapter with a recording session (answers, approval switches, native plan mode). */
function spyAdapter(
  id: string,
  sessions: Map<string, FakeSession>,
  spy: Spy,
  opts: { family?: string; native?: boolean; permissions?: boolean; setApproval?: boolean } = {},
): AgentAdapter {
  const base = fakeAdapter(id, sessions)
  return {
    ...base,
    family: opts.family ?? "exec",
    capabilities: () => ({ ...base.capabilities(), permissions: opts.permissions ?? true }),
    async start(cfg, ctx): Promise<AgentSession> {
      const s = await base.start(cfg, ctx)
      s.respondPermission = async (requestId, optionId) => {
        spy.answers.push({ requestId, optionId })
      }
      if (opts.setApproval === false) delete s.setApproval
      else
        s.setApproval = async (m) => {
          spy.approvals.push(m)
        }
      if (opts.native)
        s.setPlanMode = async (on) => {
          spy.planCalls.push(on)
        }
      return s
    },
  }
}

function setup(over: Record<string, unknown> = {}) {
  const h = harness({ defaults: { approval: "auto-edit", worker: "fake" }, ...over })
  runtimes.push(h.rt)
  const spy: Spy = { answers: [], approvals: [], planCalls: [] }
  h.rt.registry.register(spyAdapter("pol", h.sessions, spy))
  h.rt.registry.register(spyAdapter("nat", h.sessions, spy, { family: "claude", native: true }))
  h.rt.registry.register(spyAdapter("blind", h.sessions, spy, { permissions: false }))
  h.rt.registry.register(spyAdapter("stuck", h.sessions, spy, { setApproval: false }))
  const events: BatonEvent[] = []
  h.rt.store.subscribe((e) => events.push(e))
  return { ...h, spy, events }
}

const ask = (f: FakeSession, requestId: string, title: string, kind: string, extra: Record<string, unknown> = {}, options?: PermissionOption[]) =>
  f.emit({
    type: "permission.requested",
    data: {
      requestId,
      title,
      kind: kind as never,
      options: options ?? [
        { optionId: "allow_once", name: "Allow", kind: "allow_once" },
        { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
        { optionId: "reject_once", name: "Deny", kind: "reject_once" },
      ],
      ...extra,
    },
  })

describe("policy in plan mode", () => {
  test("denies edits and changing commands, lets looking commands through, always asks to leave it (even in yolo)", () => {
    const p = new PolicyEngine("yolo", [])
    p.setPlanMode("a", true)
    const r = (title: string, kind: string) => p.decide({ agentId: "a", agentName: "a", adapter: "x", title, kind: kind as never })
    expect(r("Edit(src/a.ts)", "edit")).toBe("deny")
    expect(r("Delete(src/a.ts)", "delete")).toBe("deny")
    expect(r("Bash(rm -rf build)", "execute")).toBe("deny")
    expect(r("Bash(git status)", "execute")).toBe("allow")
    expect(r("Bash(git log | head -5)", "execute")).toBe("allow")
    expect(r("Bash(echo hi > file)", "execute")).toBe("deny")
    expect(r("ExitPlanMode", "switch_mode")).toBe("ask")
    expect(r("Read(src/a.ts)", "read")).toBe("allow")
    // Baton's tools that start, merge or ship work wait for the plan too; talking doesn't
    expect(r("mcp__baton__spawn_agent", "other")).toBe("deny")
    expect(r("baton - merge (MCP)", "other")).toBe("deny")
    expect(r("mcp__baton__kill_agent", "other")).toBe("deny")
    expect(r("mcp__baton__interrupt_agent", "other")).toBe("deny")
    expect(r("mcp__baton__plan_edit", "other")).toBe("deny")
    expect(r("mcp__baton__send_message", "other")).toBe("allow")
    expect(r("mcp__baton__list_agents", "other")).toBe("allow")
    expect(r("mcp__baton__plan_read", "other")).toBe("allow")
    expect(p.decide({ agentId: "b", agentName: "b", adapter: "x", title: "Edit(x)", kind: "edit" })).toBe("allow")
    p.setPlanMode("a", false)
    expect(r("Edit(src/a.ts)", "edit")).toBe("allow")
  })

  // commands that change something (or could hide something): never "looking" in plan mode
  const MUST_DENY = [
    "env touch /tmp/x",
    "sort -o a.txt b.txt",
    "uniq a.txt b.txt",
    "git remote add x url",
    "git remote remove origin",
    "git branch -D main",
    "git branch newb",
    "git diff --output=f",
    "git log --output f",
    "git grep -O vim x",
    "git diff --ext-diff",
    "date -s 2020",
    "rg --pre sh x",
    "ag --pager 'sh -c x' foo",
    "rg --hostname-bin=x foo",
    "rg -n plan src",
    "git log --pager=x",
    "git log --paginate",
    "git -c core.pager=x log",
    "git -C /other status",
    "git diff --exec-path=x",
    "find . -name x",
    "tree",
    "rg --pre=sh x",
    "tree -o out.txt",
    "find . -fprint out",
    "find . -exec rm {} ;",
    "fd -x rm",
    "less file",
    "git config user.name x",
    "go env -w GOFLAGS=x",
    "cargo metadata",
    "ls \\; rm x",
    "echo hi > f",
    "cat a | tee b",
    "cat x | sh",
    "cat x | bash -c y",
    "ls | xargs rm",
    "xargs rm < list",
    "git stash",
    "git stash pop",
    "find . -delete",
    "find . -name x -exec rm {} +",
    "git config --global user.name x",
    "ls & rm x",
    "Bash(ls (+1 line))",
    "Bash(ls …(+300 chars))",
    // flags that run a program or write a file: only allowlisted flags pass
    "ag --pager 'sh -c x' foo",
    "rg --hostname-bin=x foo",
    "git log --pager=x",
    "git log '--pager=x'",
    "git show --output=f HEAD",
    "git diff --ext-diff",
    "git log --textconv -p",
    "git -c core.pager=x log",
    "git -C /tmp log",
    "git --exec-path=x log",
    "git grep -O vim foo",
    "git grep --open-files-in-pager=vim foo",
    "grep --pre=x foo",
    "ls --hostname-bin=x",
    "cat --pager x",
    "git fetch --upload-pack=x",
    "sort -o out in",
  ]
  test.each(MUST_DENY)("not a looking command: %s", (cmd) => {
    expect(readOnlyCommand(cmd)).toBe(false)
  })
  const MAY_PASS = [
    "ls -la",
    "git status",
    "git diff HEAD~1 -- src",
    "git log --oneline -5",
    "git branch -a",
    "git remote -v",
    "git config --get user.name",
    "grep -rn plan src",
    "npm ls",
    "cat a | head -5",
    "git log --format='%h %s' -n5 --no-ext-diff",
    "git grep -n 'foo bar' -- src",
    "cut -d, -f2 a.csv",
    "grep -- --pager README.md",
  ]
  test.each(MAY_PASS)("a looking command: %s", (cmd) => {
    expect(readOnlyCommand(cmd)).toBe(true)
  })

  test("read-only commands: no chaining, substitution, cut-off or multi-line commands", () => {
    expect(readOnlyCommand("ls -la src")).toBe(true)
    expect(readOnlyCommand("Bash(grep -rn plan packages)")).toBe(true)
    expect(readOnlyCommand("git diff HEAD~1")).toBe(true)
    expect(readOnlyCommand("git push")).toBe(false)
    expect(readOnlyCommand("ls && rm -rf /")).toBe(false)
    expect(readOnlyCommand("cat $(touch x)")).toBe(false)
    expect(readOnlyCommand("find . -delete")).toBe(false)
    expect(readOnlyCommand("Bash(ls (+2 lines))")).toBe(false)
    expect(readOnlyCommand("npm install")).toBe(false)
  })
})

describe("which adapters can plan", () => {
  test("Claude-family is native, anything that surfaces permissions is policy-held, the rest is refused", () => {
    expect(planSupport({ family: "claude" }, { permissions: true })).toBe("native")
    expect(planSupport({ family: "codex" }, { permissions: true })).toBe("policy")
    expect(planSupport({ family: "pty" }, { permissions: false })).toBeUndefined()
  })

  test("Claude starts in its own permissionMode plan; otherwise its approval mode", () => {
    const cfg = { agentId: "a", name: "a", cwd: "/tmp", mcpServers: [], approval: "auto-edit" as const }
    expect(baseOptions({ ...cfg, plan: true }, "/bin/claude").permissionMode).toBe("plan")
    expect(baseOptions(cfg, "/bin/claude").permissionMode).toBe("acceptEdits")
  })
})

describe("policy-enforced plan mode", () => {
  test("/spawn --plan: PLAN on the agent, runs at ask, edits denied, its turn's answer becomes the plan; approve → normal mode and it starts", async () => {
    const h = setup()
    const r = await handleInput(h.rt, "/spawn pol --plan")
    expect(r.output).toContain("in plan mode")
    const name = r.routedTo[0]!
    const a = h.rt.findAgent(name)!
    const id = a.info.agentId
    expect(h.rt.state.agents.get(id)?.mode).toBe("plan")
    expect(h.rt.state.agents.get(id)?.approval).toBe("ask")

    // its prompts carry the plan-mode instructions
    await h.rt.promptAgent(id, "add dark mode", { from: "user" })
    const f = h.fake(name)
    expect(f.prompts[0]?.text.startsWith(PLAN_PREAMBLE)).toBe(true)

    // an edit is denied by the policy, a looking command isn't
    ask(f, "p1", "Edit(src/theme.ts)", "edit")
    ask(f, "p2", "Bash(git status)", "execute")
    await waitFor(() => h.spy.answers.length === 1)
    expect(h.spy.answers[0]).toEqual({ requestId: "p1", optionId: "reject_once" })
    // a looking command isn't denied: the normal rules decide (balanced asks for commands)
    expect(h.rt.state.approvals.has("p2")).toBe(true)
    await h.rt.resolvePermission(id, "p2", "allow_once")
    expect(h.spy.answers[1]).toEqual({ requestId: "p2", optionId: "allow_once" })

    // the turn ends with the plan: it waits in the inbox with Approve / Ask for changes
    endTurn(f, "1. add tokens\n2. switch theme")
    await waitFor(() => [...h.rt.state.approvals.values()].some((p) => p.plan))
    const plan = [...h.rt.state.approvals.values()].find((p) => p.plan)!
    expect(plan.detail).toContain("add tokens")
    expect(plan.options.map((o) => o.name)).toEqual(PLAN_OPTIONS.map((o) => o.name))

    const out = await handleInput(h.rt, `/plan ${name} approve`)
    expect(out.output).toContain("approved")
    await waitFor(() => h.rt.state.agents.get(id)?.mode === "normal")
    expect(h.rt.policy.inPlanMode(id)).toBe(false)
    expect(h.spy.approvals.at(-1)).toBe("auto-edit")
    expect(h.rt.state.agents.get(id)?.approval).toBe("auto-edit")
    await waitFor(() => f.prompts.some((p) => p.text.includes("approved your plan")))
    // the plan request went away without reaching the adapter
    expect(h.rt.state.approvals.has(plan.requestId)).toBe(false)
    expect(h.spy.answers.some((x) => x.requestId === plan.requestId)).toBe(false)
  })

  test("the worker's result reaches whoever gave it the work marked as a plan, not finished work; it can't steer others", async () => {
    const h = setup()
    const lead = await h.rt.spawn({ adapter: "fake", name: "lead" })
    const w = await h.rt.spawn({ adapter: "pol", name: "w", mode: "plan", parentId: lead.agentId })
    await h.rt.promptAgent(w.agentId, "add dark mode", { from: lead.agentId })
    endTurn(h.fake("w"), "my plan")
    await waitFor(() => [...h.rt.state.approvals.values()].some((p) => p.plan))
    const result = () => h.events.find((e) => e.type === "bus.message" && (e.data as { kind: string }).kind === "result")?.data as { body: string } | undefined
    await waitFor(() => !!result())
    expect(result()?.body).toContain("PLAN PROPOSED, awaiting the user's approval")
    expect(result()?.body).toContain("my plan")
    // steering or interrupting another agent waits for the plan; a queued message doesn't
    expect(() => planDelivery(h.rt, w.agentId, "steer")).toThrow("plan mode")
    expect(() => planDelivery(h.rt, w.agentId, "interrupt")).toThrow("plan mode")
    expect(planDelivery(h.rt, w.agentId, "queue")).toBe("queue")
    expect(planDelivery(h.rt, lead.agentId, "steer")).toBe("steer")
  })

  test("ask for changes: the notes go to the agent, it stays in plan mode", async () => {
    const h = setup()
    const info = await h.rt.spawn({ adapter: "pol", name: "w", mode: "plan" })
    await h.rt.promptAgent(info.agentId, "task", { from: "user" })
    endTurn(h.fake("w"), "my plan")
    await waitFor(() => [...h.rt.state.approvals.values()].some((p) => p.plan))
    await expect(handleInput(h.rt, "/plan w changes")).rejects.toThrow("changes <what to change>")
    await handleInput(h.rt, "/plan w changes also cover the settings page")
    await waitFor(() => h.fake("w").prompts.some((p) => p.text.includes("also cover the settings page")))
    expect(h.rt.policy.inPlanMode(info.agentId)).toBe(true)
    expect(h.rt.state.agents.get(info.agentId)?.mode).toBe("plan")
    // later prompts get the short reminder, not the whole preamble again
    expect(h.fake("w").prompts.at(-1)?.text).toContain("Still in plan mode")
  })

  test("the inbox's deny with a reason (r) is 'ask for changes'", async () => {
    const h = setup()
    const info = await h.rt.spawn({ adapter: "pol", name: "w", mode: "plan" })
    await h.rt.promptAgent(info.agentId, "task", { from: "user" })
    endTurn(h.fake("w"), "my plan")
    await waitFor(() => [...h.rt.state.approvals.values()].some((p) => p.plan))
    const p = [...h.rt.state.approvals.values()].find((x) => x.plan)!
    await h.rt.resolvePermission(info.agentId, p.requestId, "reject_once", "user", "dana", "smaller steps please")
    await waitFor(() => h.fake("w").prompts.some((x) => x.text.includes("smaller steps please")))
    const resolved = h.events.find((e) => e.type === "permission.resolved" && (e.data as { requestId: string }).requestId === p.requestId)
    expect((resolved?.data as { reason?: string } | undefined)?.reason).toBe("smaller steps please")
  })

  test("/plan <agent> on|off mid-session; a newer turn replaces the waiting plan", async () => {
    const h = setup()
    const info = await h.rt.spawn({ adapter: "pol", name: "w" })
    expect(h.rt.state.agents.get(info.agentId)?.approval).toBe("auto-edit")
    const on = await handleInput(h.rt, "/plan w on")
    expect(on.output).toContain("plan mode")
    expect(h.spy.approvals.at(-1)).toBe("ask")
    expect(h.rt.state.agents.get(info.agentId)?.mode).toBe("plan")
    expect((await handleInput(h.rt, "/plan w")).output).toContain("plan mode (policy)")

    await h.rt.promptAgent(info.agentId, "a", { from: "user" })
    endTurn(h.fake("w"), "plan A")
    await waitFor(() => [...h.rt.state.approvals.values()].some((p) => p.plan))
    await h.rt.promptAgent(info.agentId, "b", { from: "user" })
    await tick()
    expect([...h.rt.state.approvals.values()].some((p) => p.plan)).toBe(false)

    const off = await handleInput(h.rt, "/plan w off")
    expect(off.output).toContain("left plan mode")
    expect(h.spy.approvals.at(-1)).toBe("auto-edit")
    expect(h.rt.state.agents.get(info.agentId)?.mode).toBe("normal")
    expect((await handleInput(h.rt, "/plan w off")).output).toContain("wasn't in plan mode")
  })

  test("autonomy changes keep a planning agent at ask; defaults.mode = plan starts workers planning", async () => {
    const h = setup({ defaults: { approval: "auto-edit", worker: "pol", mode: "plan" } })
    const info = await h.rt.spawn({ adapter: "" })
    expect(h.rt.state.agents.get(info.agentId)?.mode).toBe("plan")
    await h.rt.setAutonomy("yolo")
    expect(h.rt.state.agents.get(info.agentId)?.approval).toBe("ask")
    // asked for explicitly: normal wins over the default
    const free = await h.rt.spawn({ adapter: "pol", mode: "normal" })
    expect(h.rt.state.agents.get(free.agentId)?.mode).toBeUndefined()
  })
})

describe("native plan mode (Claude-family)", () => {
  test("starts with SessionConfig.plan; its ExitPlanMode request always asks; approving it ends plan mode on Baton's side", async () => {
    const h = setup({ policy: { preset: "yolo" } })
    const info = await h.rt.spawn({ adapter: "nat", name: "c", mode: "plan" })
    const f = h.fake("c")
    expect(f.cfg.plan).toBe(true)
    // native: the adapter enforces it, the session keeps its approval mode
    expect(h.rt.state.agents.get(info.agentId)?.approval).toBe("auto-edit")
    await h.rt.promptAgent(info.agentId, "task", { from: "user" })
    expect(f.prompts[0]?.text).toBe("task")

    ask(f, "x1", "ExitPlanMode", "switch_mode", { plan: true, detail: "1. do it" }, PLAN_OPTIONS)
    await tick()
    await tick()
    const p = h.rt.state.approvals.get("x1")
    expect(p?.plan).toBe(true)
    expect(p?.detail).toBe("1. do it")
    await handleInput(h.rt, "/plan c approve")
    expect(h.spy.answers.at(-1)).toEqual({ requestId: "x1", optionId: "allow_once" })
    await waitFor(() => h.rt.state.agents.get(info.agentId)?.mode === "normal")
    expect(h.rt.policy.inPlanMode(info.agentId)).toBe(false)
    // the adapter switched itself back: Baton doesn't call setPlanMode(false) on top
    expect(h.spy.planCalls).toEqual([])
  })

  test("policy.timeout_s denies a waiting request, never a plan: the plan stays in the inbox", async () => {
    const h = setup({ policy: { preset: "balanced", timeout_s: 1 } })
    const info = await h.rt.spawn({ adapter: "nat", name: "c", mode: "plan" })
    const f = h.fake("c")
    ask(f, "x1", "ExitPlanMode", "switch_mode", { plan: true, detail: "1. do it" }, PLAN_OPTIONS)
    ask(f, "x2", "Bash(curl example.com)", "fetch")
    await waitFor(() => h.rt.state.approvals.has("x1") && h.rt.state.approvals.has("x2"))
    await waitFor(() => !h.rt.state.approvals.has("x2"), 4000)
    await Bun.sleep(200)
    expect(h.rt.state.approvals.has("x1")).toBe(true)
    expect(h.spy.answers.some((a) => a.requestId === "x1")).toBe(false)
    expect(h.rt.state.agents.get(info.agentId)?.mode).toBe("plan")
  })

  test("if the session can't leave its own plan mode, Baton keeps holding it there and says why", async () => {
    const h = setup()
    const info = await h.rt.spawn({ adapter: "nat", name: "c", mode: "plan" })
    h.rt.agents.get(info.agentId)!.session!.setPlanMode = async () => {
      throw new Error("cli gone")
    }
    await expect(handleInput(h.rt, "/plan c off")).rejects.toThrow("cli gone")
    expect(h.rt.policy.inPlanMode(info.agentId)).toBe(true)
    expect(h.rt.state.agents.get(info.agentId)?.mode).toBe("plan")
  })

  test("/plan on|off uses the session's own plan mode", async () => {
    const h = setup()
    const info = await h.rt.spawn({ adapter: "nat", name: "c" })
    await handleInput(h.rt, "/plan c on")
    expect(h.spy.planCalls).toEqual([true])
    expect(h.rt.state.agents.get(info.agentId)?.approval).toBe("auto-edit")
    await handleInput(h.rt, "/plan c off")
    expect(h.spy.planCalls).toEqual([true, false])
  })
})

describe("refusals and syntax", () => {
  test("defaults.mode = plan on an adapter that can't plan: the worker starts normally (asked for explicitly: refused)", async () => {
    const h = setup({ defaults: { approval: "auto-edit", worker: "blind", mode: "plan" } })
    const info = await h.rt.spawn({ adapter: "" })
    expect(h.rt.state.agents.get(info.agentId)?.mode).toBeUndefined()
    expect(h.events.some((e) => e.type === "log" && String((e.data as { message: string }).message).includes('defaults.mode = "plan"'))).toBe(true)
    await expect(h.rt.spawn({ adapter: "blind", mode: "plan" })).rejects.toThrow("plan mode not supported")
    // said once, not on every spawn
    await h.rt.spawn({ adapter: "" })
    expect(h.events.filter((e) => e.type === "log" && String((e.data as { message: string }).message).includes('defaults.mode = "plan"'))).toHaveLength(1)
  })

  test("resuming a run brings a planning agent back in plan mode", async () => {
    const h = setup()
    const past = h.rt.store.createRun(h.rt.projectRoot)
    h.rt.store.append(
      past,
      { type: "agent.spawned", data: { agentId: "w1", name: "alice", adapter: "pol", cwd: h.rt.projectRoot, mode: "plan" } },
      { agentId: "w1" },
    )
    h.rt.store.append(past, { type: "agent.session", data: { sessionId: "s-alice" } }, { agentId: "w1" })
    await resumeRun(h.rt, past)
    const a = h.rt.findAgent("alice")!
    expect(h.rt.policy.inPlanMode(a.info.agentId)).toBe(true)
    expect(h.rt.state.agents.get(a.info.agentId)?.mode).toBe("plan")
  })

  test("a resumed planning agent goes back to the approval it had before plan mode once its plan is approved", async () => {
    const h = setup()
    // first run: a worker at auto-edit put in plan mode (its approval reads "ask" meanwhile)
    const first = await h.rt.spawn({ adapter: "pol", name: "alice", mode: "plan" })
    const saved = h.rt.state.agents.get(first.agentId)!
    expect(saved.approval).toBe("ask")
    expect(saved.planApproval).toBe("auto-edit")
    const past = h.rt.store.createRun(h.rt.projectRoot)
    h.rt.store.append(past, { type: "agent.spawned", data: { ...saved, agentId: "w1", name: "bob" } }, { agentId: "w1" })
    h.rt.store.append(past, { type: "agent.session", data: { sessionId: "s-bob" } }, { agentId: "w1" })
    await resumeRun(h.rt, past)
    const b = h.rt.findAgent("bob")!
    expect(h.rt.state.agents.get(b.info.agentId)?.approval).toBe("ask")
    await h.rt.promptAgent(b.info.agentId, "go", { from: "user" })
    endTurn(h.fake("bob"), "plan")
    await waitFor(() => [...h.rt.state.approvals.values()].some((p) => p.plan && p.agentId === b.info.agentId))
    await handleInput(h.rt, "/plan bob approve")
    await waitFor(() => h.rt.state.agents.get(b.info.agentId)?.approval === "auto-edit")
  })

  test("an adapter that can't be held read-only is refused, at spawn and live", async () => {
    const h = setup()
    await expect(h.rt.spawn({ adapter: "blind", mode: "plan" })).rejects.toThrow("plan mode not supported by blind")
    await h.rt.spawn({ adapter: "blind", name: "b" })
    await expect(handleInput(h.rt, "/plan b on")).rejects.toThrow("plan mode not supported by b")
    // can't switch its approval live and isn't at ask: refused too
    await h.rt.spawn({ adapter: "stuck", name: "s" })
    await expect(handleInput(h.rt, "/plan s on")).rejects.toThrow("plan mode not supported by s")
  })

  test("the orchestrator's /plan approve|reject|show|note|export keep working", async () => {
    const h = setup()
    expect((await handleInput(h.rt, "/plan approve")).output).toBe("no plan is waiting for approval")
    expect((await handleInput(h.rt, "/plan show")).command).toBe("plan")
    expect((await handleInput(h.rt, "/plan note remember the cache")).output).toContain("logged in the PLAN")
    await expect(handleInput(h.rt, "/plan nobody on")).rejects.toThrow('no agent "nobody"')
    await expect(handleInput(h.rt, "/plan")).rejects.toThrow("/plan approve|reject")
  })

  test("Claude's shell suggestions become narrow rules (no chaining past the prefix)", () => {
    const r = ruleFromSuggestions([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test:*" }], behavior: "allow", destination: "session" }])
    expect(r?.kinds).toEqual(["execute"])
    const re = new RegExp(r!.match, "i")
    expect(re.test("Bash(npm test)")).toBe(true)
    expect(re.test("Bash(npm test src/a.test.ts)")).toBe(true)
    expect(re.test("Bash(npm test && rm -rf /)")).toBe(false)
    expect(re.test("Bash(npm testify)")).toBe(false)
    // a title whose tail Baton cut never matches: the hidden part could be anything
    expect(re.test("Bash(npm test (+1 line))")).toBe(false)
    expect(re.test("Bash(npm test src/a.test.ts…(+300 chars))")).toBe(false)
    const exact = new RegExp(
      ruleFromSuggestions([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test" }], behavior: "allow", destination: "session" }])!.match,
      "i",
    )
    expect(exact.test("Bash(npm test)")).toBe(true)
    expect(exact.test("Bash(npm test (+1 line))")).toBe(false)
    expect(ruleFromSuggestions([{ type: "addRules", rules: [{ toolName: "Read" }], behavior: "allow", destination: "session" }])).toBeUndefined()
  })
})
