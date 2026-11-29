/**
 * Worker checkpoints with the mock adapter: the checkpoint tool, interval / context prompting on
 * an injected clock, automatic checkpoints for agents without the bus, and the brief a worker
 * gets when its session starts fresh instead of resuming.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mockAdapter } from "@batonsh/adapter-mock"
import { BatonConfig } from "@batonsh/kernel"
import type { AgentAdapter, AgentSession } from "@batonsh/protocol"
import { CHECKPOINT_ASK, checkpointDir, readCheckpoints, writeCheckpoint } from "./checkpoints.ts"
import { startDaemon } from "./daemon.ts"
import { Runtime } from "./runtime.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

async function until(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(5)
  }
}

/** The mock adapter, recording prompts and steers; `mcp: false` = no bus; `resumeFails` = every resume starts a new session. */
function recorder(id: string, over: { mcp?: boolean; resumeFails?: boolean } = {}) {
  const prompts: string[] = []
  const steers: string[] = []
  const adapter: AgentAdapter = {
    ...mockAdapter,
    id,
    capabilities: (d) => ({ ...mockAdapter.capabilities(d), ...(over.mcp === false ? { mcp: false } : {}) }),
    async start(cfg, ctx): Promise<AgentSession> {
      const s = await mockAdapter.start(over.resumeFails ? { ...cfg, resumeId: undefined } : cfg, ctx)
      const prompt = s.prompt.bind(s)
      const steer = s.steer?.bind(s)
      s.prompt = async (i) => {
        prompts.push(i.text)
        return prompt(i)
      }
      if (steer)
        s.steer = async (i) => {
          steers.push(i.text)
          return steer(i)
        }
      return s
    },
  }
  return { adapter, prompts, steers }
}

function setup(over: Record<string, unknown> = {}, root = mkdtempSync(join(tmpdir(), "baton-ckpt-"))) {
  const { workspace, ...rest } = over
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, ...rest, workspace: { isolation: "shared", ...(workspace as object) } })
  const rt = new Runtime({ projectRoot: root, config })
  runtimes.push(rt)
  let now = 1_000_000
  rt.checkpoints.now = () => now
  return { rt, root, clock: { set: (t: number) => (now = t), get: () => now } }
}

describe("checkpoint tool", () => {
  test("a worker's checkpoint is stored in the run state dir, shown on its card and feed, and read by the lead", async () => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
    const root = mkdtempSync(join(tmpdir(), "baton-ckpt-mcp-"))
    const d = await startDaemon({
      projectRoot: root,
      ephemeral: true,
      socketPath: join(root, "s.sock"),
      overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
    })
    const rt = d.runtime
    try {
      const lead = await rt.ensureOrchestrator()
      const w = await rt.spawn({ adapter: "mock", name: "w1", options: { speed: 0, steps: ["read"] } })
      const worker = rt.agents.get(w.agentId)!
      const wc = new Client({ name: "w1", version: "1" })
      await wc.connect(new StreamableHTTPClientTransport(new URL(`${rt.mcpBaseUrl}/mcp/${worker.token}`)))
      const note = "Goal: fix login redirect\nDone: traced redirectTo\nFiles: src/auth.ts\nNext: add test\nOpen: none"
      const res = await wc.callTool({ name: "checkpoint", arguments: { note } })
      expect(res.isError).toBeFalsy()
      expect(JSON.stringify(res.content)).toContain("checkpoint saved")
      // stored: latest + history
      const f = readCheckpoints(root, w.agentId)
      expect(f?.latest?.note).toBe(note)
      expect(f?.history).toHaveLength(1)
      expect(existsSync(checkpointDir(root))).toBe(true)
      // shown: the card's view and the feed
      const view = rt.state.agents.get(w.agentId)?.checkpoint
      expect(view?.note).toContain("fix login redirect")
      expect(view?.auto).toBeUndefined()
      expect(rt.state.feed(w.agentId).items.some((it) => it.kind === "note" && it.text.startsWith("checkpoint: Goal: fix login redirect"))).toBe(true)
      // the lead reads it
      const lc = new Client({ name: "lead", version: "1" })
      await lc.connect(new StreamableHTTPClientTransport(new URL(`${rt.mcpBaseUrl}/mcp/${lead.token}`)))
      const read = await lc.callTool({ name: "read_checkpoint", arguments: { agent: "w1" } })
      expect(JSON.stringify(read.content)).toContain("w1's checkpoint")
      expect(JSON.stringify(read.content)).toContain("Next: add test")
      // workers don't get read_checkpoint
      const tools = await wc.listTools()
      expect(tools.tools.some((t) => t.name === "checkpoint")).toBe(true)
      expect(tools.tools.some((t) => t.name === "read_checkpoint")).toBe(false)
      await wc.close()
      await lc.close()
    } finally {
      await d.stop()
    }
  })
})

describe("prompting", () => {
  test("every checkpoint_every_s of busy time (injected clock) a busy worker is steered to checkpoint", async () => {
    const { rt, clock } = setup()
    const rec = recorder("rec")
    rt.registry.register(rec.adapter)
    const w = await rt.spawn({ adapter: "rec", name: "w", label: "fix login", options: { speed: 1000, steps: ["read", "read"] } })
    await rt.promptAgent(w.agentId, "work slowly", { from: "user" })
    await until(() => rt.agents.get(w.agentId)!.busy)
    // not long enough yet
    clock.set(clock.get() + 200_000)
    expect(rt.checkpoints.tick()).toEqual([])
    clock.set(clock.get() + 101_000)
    expect(rt.checkpoints.tick()).toEqual(["w"])
    await until(() => rec.steers.length === 1)
    expect(rec.steers[0]).toBe(CHECKPOINT_ASK)
    // Baton took its own snapshot too
    expect(readCheckpoints(rt.projectRoot, w.agentId)?.auto?.note).toContain("fix login")
    // the counter restarts: the next tick doesn't ask again right away
    expect(rt.checkpoints.tick()).toEqual([])
    clock.set(clock.get() + 301_000)
    expect(rt.checkpoints.tick()).toEqual(["w"])
    // the agent answering resets it
    rt.checkpoints.save(rt.agents.get(w.agentId)!, "where I am")
    clock.set(clock.get() + 100_000)
    expect(rt.checkpoints.tick()).toEqual([])
  })

  test("an idle worker gets the ask as a quiet note with its next message (no turn of its own)", async () => {
    const { rt } = setup()
    const rec = recorder("rec")
    rt.registry.register(rec.adapter)
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0, steps: ["read"] } })
    await until(() => rt.state.agents.get(w.agentId)?.status === "ready")
    const a = rt.agents.get(w.agentId)!
    rt.checkpoints.ask(a, "turn-end")
    rt.checkpoints.ask(a, "turn-end")
    expect(a.inbox.filter((m) => m.body === CHECKPOINT_ASK && m.quiet)).toHaveLength(1)
    await Bun.sleep(20)
    expect(rec.prompts).toHaveLength(0)
    // saving the checkpoint removes the reminder
    rt.checkpoints.save(a, "done X, next Y")
    expect(a.inbox.some((m) => m.body === CHECKPOINT_ASK)).toBe(false)
  })

  test("a nearly full context window asks once (until the next checkpoint)", async () => {
    const { rt } = setup()
    const rec = recorder("rec")
    rt.registry.register(rec.adapter)
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0, steps: ["read"] } })
    await until(() => rt.state.agents.get(w.agentId)?.status === "ready")
    const a = rt.agents.get(w.agentId)!
    const emitUsage = (contextTokens: number) => {
      const e = rt.emit({ type: "usage.updated", data: { input: 1, cachedInput: 0, output: 1, reasoning: 0, contextTokens, contextLimit: 200_000 } }, w.agentId)
      rt.checkpoints.onEvent(a, e)
    }
    emitUsage(100_000)
    expect(a.inbox.some((m) => m.body === CHECKPOINT_ASK)).toBe(false)
    emitUsage(180_000)
    expect(a.inbox.filter((m) => m.body === CHECKPOINT_ASK)).toHaveLength(1)
    a.inbox.length = 0
    emitUsage(190_000)
    expect(a.inbox.some((m) => m.body === CHECKPOINT_ASK)).toBe(false)
  })

  test("checkpoint_every_s = 0 turns it off: no asks, no automatic checkpoints", async () => {
    const { rt, clock } = setup({ workspace: { checkpoint_every_s: 0 } })
    expect(rt.config.workspace.checkpoint_every_s).toBe(0)
    const rec = recorder("rec")
    rt.registry.register(rec.adapter)
    const w = await rt.spawn({ adapter: "rec", name: "w", label: "x", options: { speed: 1000, steps: ["read", "read"] } })
    await rt.promptAgent(w.agentId, "work slowly", { from: "user" })
    await until(() => rt.agents.get(w.agentId)!.busy)
    clock.set(clock.get() + 3_600_000)
    expect(rt.checkpoints.tick()).toEqual([])
    const a = rt.agents.get(w.agentId)!
    const e = rt.emit(
      { type: "usage.updated", data: { input: 1, cachedInput: 0, output: 1, reasoning: 0, contextTokens: 199_000, contextLimit: 200_000 } },
      w.agentId,
    )
    rt.checkpoints.onEvent(a, e)
    await Bun.sleep(20)
    expect(rec.steers).toHaveLength(0)
    expect(a.inbox.some((m) => m.body === CHECKPOINT_ASK)).toBe(false)
    expect(readCheckpoints(rt.projectRoot, w.agentId)).toBeUndefined()
  })
})

describe("agents without the bus", () => {
  test("get an automatic checkpoint from Baton's state (todo, last message, files) and no ask", async () => {
    const { rt, clock } = setup()
    const rec = recorder("plain", { mcp: false })
    rt.registry.register(rec.adapter)
    const w = await rt.spawn({ adapter: "plain", name: "p", options: { speed: 1000, steps: ["read", "read"] } })
    const a = rt.agents.get(w.agentId)!
    await rt.promptAgent(w.agentId, "work slowly", { from: "user" })
    await until(() => a.busy)
    rt.emit(
      {
        type: "plan.updated",
        data: {
          entries: [
            { content: "Read the session middleware", status: "completed" },
            { content: "Keep the return path", status: "in_progress" },
          ],
        },
      },
      w.agentId,
    )
    a.lastAssistantText = "Traced the redirect to src/auth.ts\nnow fixing it"
    clock.set(clock.get() + 301_000)
    expect(rt.checkpoints.tick()).toEqual(["p"])
    const cp = readCheckpoints(rt.projectRoot, w.agentId)?.auto
    expect(cp?.auto).toBe(true)
    expect(cp?.note).toContain("[x] Read the session middleware")
    expect(cp?.note).toContain("[~] Keep the return path")
    expect(cp?.note).toContain("Traced the redirect")
    expect(rt.state.agents.get(w.agentId)?.checkpoint?.auto).toBe(true)
    // nothing to call the tool with: no steer, no note
    await Bun.sleep(20)
    expect(rec.steers).toHaveLength(0)
    expect(a.inbox.some((m) => m.body === CHECKPOINT_ASK)).toBe(false)
  })
})

describe("fresh sessions", () => {
  async function gitRepo(root: string) {
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root, stdout: "ignore", stderr: "ignore" })
    git("init", "-q")
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
    await Bun.write(join(root, "src.ts"), "export const x = 1\n")
  }

  test("a worker whose resume fails gets its checkpoint, worktree state and original task with its first prompt", async () => {
    const root = mkdtempSync(join(tmpdir(), "baton-ckpt-fresh-"))
    await gitRepo(root)
    const { rt } = setup({}, root)
    const rec = recorder("rec", { resumeFails: true })
    rt.registry.register(rec.adapter)
    // the agent it continues: its task, and a checkpoint it saved
    const old = await rt.spawn({ adapter: "rec", name: "old", options: { speed: 0, steps: ["read"] } })
    await rt.promptAgent(old.agentId, "Fix the login redirect in src/auth.ts", { from: "user" })
    await until(() => rt.store.query({ agentId: old.agentId, types: ["turn.completed"] }).length > 0)
    rt.checkpoints.save(rt.agents.get(old.agentId)!, "Goal: login redirect\nNext: write the test")
    await rt.kill(old.agentId)
    rec.prompts.length = 0

    const w = await rt.spawn({
      adapter: "rec",
      name: "w",
      resumeId: "gone-session",
      restore: { runId: rt.runId, agentId: old.agentId },
      options: { speed: 0, steps: ["read"] },
    })
    expect(rt.agents.get(w.agentId)?.restoreBrief).toBeDefined()
    await rt.promptAgent(w.agentId, "status?", { from: "user" })
    const first = rec.prompts[0] ?? ""
    expect(first).toContain("could not be resumed")
    expect(first).toContain("Fix the login redirect in src/auth.ts")
    expect(first).toContain("Next: write the test")
    expect(first).toContain("git status")
    expect(first).toContain("src.ts")
    expect(first.endsWith("status?")).toBe(true)
    // once only
    await until(() => !rt.agents.get(w.agentId)!.busy)
    await rt.promptAgent(w.agentId, "again", { from: "user" })
    expect(rec.prompts[1]).toBe("again")
  })

  test("a worker that resumed its session fine gets no brief", async () => {
    const { rt } = setup()
    const rec = recorder("rec")
    rt.registry.register(rec.adapter)
    writeCheckpoint(rt.projectRoot, { at: 1, runId: rt.runId, agentId: "ag_old", name: "w", note: "somewhere" })
    const w = await rt.spawn({
      adapter: "rec",
      name: "w",
      resumeId: "kept-session",
      restore: { runId: rt.runId, agentId: "ag_old" },
      options: { speed: 0, steps: ["read"] },
    })
    expect(rt.agents.get(w.agentId)?.restoreBrief).toBeUndefined()
    await rt.promptAgent(w.agentId, "carry on", { from: "user" })
    expect(rec.prompts).toEqual(["carry on"])
  })

  test("waking from sleep into a fresh session (resume failed) brings the brief too", async () => {
    const { rt } = setup()
    let fail = false
    const rec = recorder("rec")
    const inner = rec.adapter.start
    rec.adapter.start = (cfg, ctx) => inner(fail ? { ...cfg, resumeId: undefined } : cfg, ctx)
    rt.registry.register(rec.adapter)
    const w = await rt.spawn({ adapter: "rec", name: "w", options: { speed: 0, steps: ["read"] } })
    await until(() => rt.state.agents.get(w.agentId)?.status === "ready")
    rt.checkpoints.save(rt.agents.get(w.agentId)!, "Goal: G\nNext: N")
    expect(await rt.sleepAgent(w.agentId)).toBe(true)
    fail = true
    await rt.promptAgent(w.agentId, "next", { from: "user" })
    expect(rec.prompts[0]).toContain("Next: N")
    expect(rec.prompts[0]?.endsWith("next")).toBe(true)
  })
})
