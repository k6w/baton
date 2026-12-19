import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import type { AdapterContext, AgentAdapter, AgentSession } from "@batonsh/protocol"
import { CheckQueue, type CheckResult, inconclusive } from "./checks.ts"
import { Runtime } from "./runtime.ts"

const tmp = () => mkdtempSync(join(tmpdir(), "baton-checks-"))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function until(pred: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(20)
  }
}

describe("check queue", () => {
  test("with a limit of 1, two checks never overlap; the second is shown as queued", async () => {
    const dir = tmp()
    const q = new CheckQueue(() => 1)
    const states: string[] = []
    // each check writes its start and end time
    const cmd = (n: number) => `echo start ${n} $(date +%s%N) >> log; sleep 0.3; echo end ${n} $(date +%s%N) >> log`
    const a = q.run({ cmd: cmd(1), cwd: dir, timeoutMs: 10_000, onState: (s) => states.push(`a:${s.state}`) })
    const b = q.run({ cmd: cmd(2), cwd: dir, timeoutMs: 10_000, onState: (s) => states.push(`b:${s.state}${s.state === "queued" ? s.ahead : ""}`) })
    expect(q.size).toEqual({ running: 1, waiting: 1 })
    await Promise.all([a, b])
    const log = readFileSync(join(dir, "log"), "utf8").trim().split("\n")
    expect(log.map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual(["start 1", "end 1", "start 2", "end 2"])
    expect(states).toEqual(["a:running", "b:queued1", "b:running"])
  })

  test("identical waiting requests share one run", async () => {
    const dir = tmp()
    const q = new CheckQueue(() => 1)
    const first = q.run({ cmd: "sleep 0.2", cwd: dir, timeoutMs: 10_000 })
    const x = q.run({ cmd: "echo x >> runs", cwd: dir, timeoutMs: 10_000, key: "k", owner: "w1" })
    const y = q.run({ cmd: "echo x >> runs", cwd: dir, timeoutMs: 10_000, key: "k", owner: "w2" })
    expect(q.size.waiting).toBe(1)
    await Promise.all([first, x, y])
    expect(readFileSync(join(dir, "runs"), "utf8").trim().split("\n")).toEqual(["x"])
  })

  test("a timeout ends the command's whole process tree, also what it started in the background", async () => {
    const dir = tmp()
    const q = new CheckQueue(() => 1)
    // a child that outlives its shell unless the tree goes
    const r = await q.run({ cmd: "sleep 30 & echo $! > child; wait", cwd: dir, timeoutMs: 300 })
    expect(r.timedOut).toBe(true)
    const child = Number(readFileSync(join(dir, "child"), "utf8"))
    await until(() => !alive(child), 3000)
  })

  test("a child left behind by a check that exited is ended too (no orphan test runner)", async () => {
    const dir = tmp()
    const q = new CheckQueue(() => 1)
    // the shell exits at once; its background child would be reparented to init
    const r = await q.run({ cmd: "(sleep 30 & echo $! > child)", cwd: dir, timeoutMs: 10_000 })
    expect(r.code).toBe(0)
    await until(() => existsSync(join(dir, "child")))
    const child = Number(readFileSync(join(dir, "child"), "utf8"))
    await until(() => !alive(child), 3000)
  })

  test("cancelling an owner drops its queued check and ends its running one", async () => {
    const dir = tmp()
    const q = new CheckQueue(() => 1)
    const running = q.run({ cmd: "sleep 30", cwd: dir, timeoutMs: 60_000, owner: "w1" })
    const queued = q.run({ cmd: "echo no > ran", cwd: dir, timeoutMs: 60_000, owner: "w1" })
    q.cancel("w1")
    const [a, b] = await Promise.all([running, queued])
    expect(a.aborted).toBe(true)
    expect(b.aborted).toBe(true)
    expect(existsSync(join(dir, "ran"))).toBe(false)
  })
})

describe("inconclusive: machine overloaded", () => {
  const base: CheckResult = { code: 1, output: "", timedOut: false, maxLoad: 0 }
  const bunTimeouts = "(fail) a [5001ms]\n  ^ this test timed out after 5000ms.\n(fail) b [5003ms]\n  ^ this test timed out after 5000ms.\n"
  test("only timeouts while the load was far above the cores", () => {
    expect(inconclusive({ ...base, output: bunTimeouts, maxLoad: 300 }, 16)).toContain("only failures were timeouts")
  })
  test("the same timeouts on a calm machine count", () => {
    expect(inconclusive({ ...base, output: bunTimeouts, maxLoad: 4 }, 16)).toBeUndefined()
  })
  test("a real assertion failure counts even when overloaded", () => {
    const out = `${bunTimeouts}(fail) c [3ms]\nerror: expect(received).toBe(expected)\n`
    expect(inconclusive({ ...base, output: out, maxLoad: 300 }, 16)).toBeUndefined()
  })
  test("a run killed by a signal Baton didn't send", () => {
    expect(inconclusive({ ...base, code: 137 }, 16)).toContain("killed")
    expect(inconclusive({ ...base, code: 143 }, 16)).toContain("killed")
  })
})

// ── the acceptance path ──

function fakeAdapter(): AgentAdapter {
  return {
    id: "fake",
    displayName: "fake",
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
      mcp: false,
      models: [],
    }),
    async start(_cfg, ctx: AdapterContext): Promise<AgentSession> {
      let n = 0
      return {
        async prompt(input) {
          n++
          ctx.emit({ type: "turn.started", data: { turnId: `t${n}`, prompt: input.text } })
          queueMicrotask(() => {
            ctx.emit({ type: "message.completed", data: { messageId: `m${n}`, role: "assistant", text: "done" } })
            ctx.emit({ type: "turn.completed", data: { turnId: `t${n}`, stopReason: "end_turn" } })
          })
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
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

describe("acceptance check on an overloaded machine", () => {
  test("an inconclusive run costs no try: Baton says so and runs it again once the load drops", async () => {
    const root = tmp()
    const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" }, policy: { preset: "yolo" } })
    const rt = new Runtime({ projectRoot: root, config })
    rt.registry.register(fakeAdapter())
    runtimes.push(rt)
    let load = 500
    rt.checks.load = () => load
    rt.checks.cores = 8
    // first run: only timeouts (under load); the re-run passes
    const cmd = `if [ -f again ]; then exit 0; fi; touch again; printf '(fail) a\\n ^ this test timed out after 5000ms.\\n'; exit 1`
    const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true })
    const w = await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, acceptance: cmd })
    const calm = rt.checks.calm.bind(rt.checks)
    rt.checks.calm = () => calm(5000, 20)
    await rt.promptAgent(w.agentId, "work", { from: lead.agentId })
    const notes = () => rt.store.query({ runId: rt.runId, types: ["orch.note"] }).map((e) => (e.data as { text: string }).text)
    await until(() => notes().some((t) => t.includes("inconclusive")))
    expect(notes().find((t) => t.includes("inconclusive"))).toContain("doesn't count as one of its tries")
    load = 1
    await until(() => rt.store.query({ runId: rt.runId, types: ["acceptance.result"] }).length > 0)
    const results = rt.store.query({ runId: rt.runId, types: ["acceptance.result"] }).map((e) => e.data as { passed: boolean; failures: number })
    expect(results).toEqual([{ passed: true, command: cmd, failures: 0 } as never])
    expect(rt.agents.get(w.agentId)?.acceptanceTries ?? 0).toBe(0)
  })
})

describe("house-rule checks", () => {
  test("an agent killed while its house-rule check runs gets no failure reported for it", async () => {
    const root = tmp()
    const config = BatonConfig.parse({
      bus: { heartbeat_s: 0 },
      workspace: { isolation: "shared" },
      policy: { preset: "yolo" },
      rules: { checks: ["sleep 30"] },
    })
    const rt = new Runtime({ projectRoot: root, config })
    rt.registry.register(fakeAdapter())
    runtimes.push(rt)
    const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true })
    const w = await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId })
    await rt.promptAgent(w.agentId, "work", { from: lead.agentId })
    const ruleCalls = () => rt.store.query({ runId: rt.runId, agentId: w.agentId, types: ["tool.call", "tool.update"] })
    await until(() => ruleCalls().some((e) => e.type === "tool.call" && (e.data as { name?: string }).name === "house-rules"))
    await until(() => rt.checks.size.running === 1)
    await rt.kill(w.agentId)
    await until(() => rt.checks.size.running === 0)
    await Bun.sleep(50)
    const failed = ruleCalls().filter((e) => e.type === "tool.update" && (e.data as { status?: string }).status === "failed")
    expect(failed).toEqual([])
    const told = rt.store.query({ runId: rt.runId, types: ["message.sent"] }).filter((e) => JSON.stringify(e.data).includes("House rules failed"))
    expect(told).toEqual([])
  })
})
