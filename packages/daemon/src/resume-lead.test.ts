/**
 * Resuming a past run brings back the lead's own conversation (its native session), not just
 * the transcript on screen: also when a lead is already up (a second resume, or one you typed
 * to first), and with a clear note plus a brief of the conversation when the session is gone.
 */
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mockAdapter } from "@batonsh/adapter-mock"
import { BatonConfig } from "@batonsh/kernel"
import type { AgentAdapter, AgentEvent, AgentSession } from "@batonsh/protocol"
import { findUnfinishedRun } from "./daemon.ts"
import { listRunSummaries, resumeRun } from "./history.ts"
import { startNewChat } from "./newchat.ts"
import { Runtime } from "./runtime.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

async function until(cond: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(5)
  }
}

/** The mock adapter under its own id, recording prompts; `resumeFails`: every resume starts a new session; `quiet`: no agent.session before the first prompt (as Claude Code does). */
function recorder(over: { resumeFails?: boolean; quiet?: boolean; startFails?: () => boolean } = {}) {
  const prompts: string[] = []
  const adapter: AgentAdapter = {
    ...mockAdapter,
    id: "rec",
    async start(cfg, ctx): Promise<AgentSession> {
      if (over.startFails?.()) throw new Error("not logged in")
      if (over.quiet && cfg.resumeId) {
        const { emit } = ctx
        ctx = { ...ctx, emit: (e) => (e.type === "agent.session" ? undefined : emit(e)) }
      }
      const c = { ...cfg, options: { speed: 0, steps: ["read"] } }
      const s = await mockAdapter.start(over.resumeFails ? { ...c, resumeId: undefined } : c, ctx)
      const prompt = s.prompt.bind(s)
      s.prompt = async (i) => {
        prompts.push(i.text)
        return prompt(i)
      }
      return s
    },
  }
  return { adapter, prompts }
}

function open(store: string, root: string, rec = recorder()) {
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, orchestrator: { agent: "rec" }, workspace: { isolation: "shared" } })
  const rt = new Runtime({ projectRoot: root, config, storePath: store })
  rt.registry.register(rec.adapter)
  runtimes.push(rt)
  return { rt, rec }
}

/** A run whose lead talked about `topic`; returns its id and the lead's session. */
async function pastRun(store: string, root: string, topic: string) {
  const { rt } = open(store, root)
  const lead = await rt.ensureOrchestrator()
  await rt.promptAgent(lead.info.agentId, `Build the ${topic} page. Then stop.`, { from: "user" })
  await until(() => rt.store.query({ agentId: lead.info.agentId, types: ["turn.completed"] }).length > 0)
  const session = lead.session?.resumeId()
  const runId = rt.runId
  await rt.close()
  runtimes.splice(runtimes.indexOf(rt), 1)
  return { runId, session: session! }
}

function tmp() {
  const root = mkdtempSync(join(tmpdir(), "baton-resume-lead-"))
  return { root, store: join(root, "state.db") }
}

test("resume: the lead comes back with its own session", async () => {
  const { root, store } = tmp()
  const a = await pastRun(store, root, "login")
  const { rt } = open(store, root)
  await resumeRun(rt, a.runId)
  expect(rt.orchestrator()?.session?.resumeId()).toBe(a.session)
})

test("resume: a second resume switches the (untouched) lead to that run's conversation instead of only showing it", async () => {
  const { root, store } = tmp()
  const a = await pastRun(store, root, "login")
  const b = await pastRun(store, root, "billing")
  expect(a.session).not.toBe(b.session)
  const { rt } = open(store, root)
  await resumeRun(rt, a.runId)
  expect(rt.orchestrator()?.session?.resumeId()).toBe(a.session)
  // the user picks another run from the history list
  await resumeRun(rt, b.runId)
  const lead = rt.orchestrator()!
  expect(lead.session?.resumeId()).toBe(b.session)
  // its card shows that run's conversation
  expect(rt.state.feed(lead.info.agentId).items.some((it) => it.kind === "user" && it.text.includes("billing"))).toBe(true)
})

test("resume: a lead you already talked to (idle) makes way for the resumed conversation, and says so", async () => {
  const { root, store } = tmp()
  const a = await pastRun(store, root, "login")
  const { rt } = open(store, root)
  // typed before resuming: a fresh lead answered
  const fresh = await rt.ensureOrchestrator()
  await rt.promptAgent(fresh.info.agentId, "continue", { from: "user" })
  await until(() => rt.store.query({ agentId: fresh.info.agentId, types: ["turn.completed"] }).length > 0)
  await resumeRun(rt, a.runId)
  const lead = rt.orchestrator()!
  expect(lead.info.agentId).not.toBe(fresh.info.agentId)
  expect(lead.session?.resumeId()).toBe(a.session)
  const notes = rt.store.query({ agentId: lead.info.agentId, types: ["orch.note"] })
  expect(notes.some((e) => e.type === "orch.note" && /conversation/.test(e.data.text))).toBe(true)
})

test("resume: a lead whose session can't be resumed says so on its pane and gets a brief of the conversation", async () => {
  const { root, store } = tmp()
  const a = await pastRun(store, root, "login")
  const failing = recorder({ resumeFails: true })
  const { rt } = open(store, root, failing)
  await resumeRun(rt, a.runId)
  const lead = rt.orchestrator()!
  expect(lead.session?.resumeId()).not.toBe(a.session)
  const notes = rt.store.query({ agentId: lead.info.agentId, types: ["orch.note"] })
  const note = notes.find((e) => e.type === "orch.note" && /could not be resumed/.test(e.data.text))
  expect(note?.type === "orch.note" && note.data.level).toBe("warn")
  await rt.promptAgent(lead.info.agentId, "continue", { from: "user" })
  const first = failing.prompts[0] ?? ""
  expect(first).toContain("could not be resumed")
  expect(first).toContain("Build the login page")
  expect(first.endsWith("continue")).toBe(true)
})

test("history: a run whose lead was still up when it ended is unfinished (plain `baton` continues it)", async () => {
  const { root, store } = tmp()
  const a = await pastRun(store, root, "login")
  const { rt } = open(store, root)
  const runs = listRunSummaries(rt)
  expect(runs.find((r) => r.runId === a.runId)?.unfinished).toBe(true)
  expect(runs.find((r) => r.runId === rt.runId)?.unfinished).toBeFalsy()
})

test("resume: a lead that comes back and is never prompted keeps its session for the next resume", async () => {
  const { root, store } = tmp()
  const a = await pastRun(store, root, "login")
  for (let i = 0; i < 2; i++) {
    const { rt } = open(store, root, recorder({ quiet: true }))
    await resumeRun(rt, a.runId)
    expect(rt.runId).toBe(a.runId)
    expect(rt.orchestrator()?.session?.resumeId()).toBe(a.session)
    await rt.close()
    runtimes.splice(runtimes.indexOf(rt), 1)
  }
})

test("resume: the lead can't start (logged out): it is said, the conversation shows, and the next prompt tries the same session again", async () => {
  const { root, store } = tmp()
  const a = await pastRun(store, root, "login")
  let down = true
  const { rt } = open(store, root, recorder({ startFails: () => down }))
  await expect(resumeRun(rt, a.runId)).rejects.toThrow("not logged in")
  expect(rt.runId).toBe(a.runId)
  expect(rt.state.feed(rt.state.orchestratorId!).items.some((it) => it.kind === "user" && it.text.includes("login"))).toBe(true)
  // still logged out, however often: the conversation is not given up for that
  for (let i = 0; i < 3; i++) await expect(rt.ensureOrchestrator()).rejects.toThrow("not logged in")
  down = false
  expect((await rt.ensureOrchestrator()).session?.resumeId()).toBe(a.session)
})

for (const [how, signedOut] of [
  ["while starting", false],
  ["before it starts (signed out)", true],
] as const)
  test(`resume: a lead that failed ${how} was not stopped: the run is continued next time, after a clean end and after a crash`, async () => {
    const { root, store } = tmp()
    const a = await pastRun(store, root, "login")
    const failing = () => {
      const rec = recorder({ startFails: () => !signedOut })
      if (signedOut) rec.adapter.detect = async () => ({ installed: true, version: "1", auth: "missing", protocols: ["in-process"] })
      return open(store, root, rec).rt
    }
    const rt = failing()
    await expect(resumeRun(rt, a.runId)).rejects.toThrow()
    await expect(rt.ensureOrchestrator()).rejects.toThrow()
    // the daemon dies here: what is in the log so far
    expect(findUnfinishedRun(store)).toBe(a.runId)
    await rt.close()
    runtimes.splice(runtimes.indexOf(rt), 1)
    expect(findUnfinishedRun(store)).toBe(a.runId)
    // left for another chat and still down: the same
    const again = failing()
    await expect(resumeRun(again, a.runId)).rejects.toThrow()
    await startNewChat(again, true)
    expect(listRunSummaries(again).find((r) => r.runId === a.runId)?.unfinished).toBe(true)
  })

test("history: a split run whose lead never got a message is unfinished too (its session is in the run it carried on)", async () => {
  const { root, store } = tmp()
  const a = await pastRun(store, root, "login")
  const { rt } = open(store, root)
  const b = rt.store.createRun(root)
  const add = (ev: AgentEvent, agentId?: string) => rt.store.append(b, ev, { agentId })
  add({ type: "agent.spawned", data: { agentId: "b1", name: "orchestrator", adapter: "rec", cwd: root, isOrchestrator: true } }, "b1")
  add({ type: "agent.history", data: { fromRun: a.runId, items: [] } }, "b1")
  add({ type: "run.ended", data: { reason: "shutdown", agents: ["b1"] } })
  expect(listRunSummaries(rt).find((r) => r.runId === b)?.unfinished).toBe(true)
})
