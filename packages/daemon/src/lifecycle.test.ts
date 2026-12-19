/**
 * Agent lifecycle regressions: one agent per name under concurrent spawns and resumes, kill that
 * answers at once even when the adapter's close() hangs, and no live cards for agents of a daemon
 * that died.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { spawn as spawnChild } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig, EventStore } from "@batonsh/kernel"
import type { AdapterContext, AgentAdapter, AgentSession } from "@batonsh/protocol"
import { resumableAgents, resumeRun } from "./history.ts"
import { Runtime } from "./runtime.ts"

interface Opts {
  /** close() never resolves (a CLI that ignores EOF). */
  hangClose?: boolean
  /** close() reports agent.exited itself, like most adapters do. */
  exitOnClose?: boolean
  /** pids() of the session (force-killed when close() hangs). */
  pids?: () => number[]
  /** start() takes this long (ms). */
  startMs?: number
  /** Called when a session's close() is. */
  onClose?: () => void
  /** prompt() throws (the CLI died right after it started). */
  failPrompt?: boolean
}

function adapter(id: string, o: Opts = {}): AgentAdapter {
  return {
    id,
    displayName: id,
    family: "exec",
    binaries: [],
    detect: async () => ({ installed: true, auth: "ok", protocols: ["exec"] }),
    capabilities: () => ({
      steer: false,
      interrupt: true,
      resume: true,
      fork: false,
      diff: false,
      usage: true,
      cost: true,
      permissions: true,
      mcp: false,
      models: [],
    }),
    async start(cfg, ctx: AdapterContext): Promise<AgentSession> {
      if (o.startMs) await Bun.sleep(o.startMs)
      ctx.emit({ type: "agent.session", data: { sessionId: cfg.resumeId ?? `s-${cfg.name}` } })
      return {
        async prompt() {
          if (o.failPrompt) throw new Error("broken pipe")
        },
        async interrupt() {},
        async respondPermission() {},
        async setApproval() {},
        resumeId: () => cfg.resumeId ?? `s-${cfg.name}`,
        ...(o.pids ? { pids: o.pids } : {}),
        async close() {
          o.onClose?.()
          if (o.exitOnClose) ctx.emit({ type: "agent.exited", data: { code: 0, reason: "closed" } })
          if (o.hangClose) await new Promise(() => {})
        },
      }
    },
  }
}

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

function setup(o: Opts = {}, extra: { storePath?: string; continueRunId?: string } = {}) {
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } })
  const rt = new Runtime({ projectRoot: mkdtempSync(join(tmpdir(), "baton-life-")), config, ...extra })
  rt.registry.register(adapter("fake", o))
  runtimes.push(rt)
  return rt
}

const liveNames = (rt: Runtime) =>
  [...rt.agents.values()]
    .filter((a) => !a.closing)
    .map((a) => a.info.name)
    .sort()

describe("no agent twice", () => {
  test("concurrent spawns asking for the same name get different names", async () => {
    const rt = setup({ startMs: 5 })
    const [a, b] = await Promise.all([rt.spawn({ adapter: "fake", name: "w" }), rt.spawn({ adapter: "fake", name: "w" })])
    expect(a.name).not.toBe(b.name)
    expect(liveNames(rt)).toEqual(["w", "w-2"])
  })

  test("a name freed by a failed spawn is usable again", async () => {
    const rt = setup()
    await expect(rt.spawn({ adapter: "fake", name: "r", role: "reviewer", access: "write" })).rejects.toThrow()
    expect((await rt.spawn({ adapter: "fake", name: "r" })).name).toBe("r")
  })

  test("resuming the same run twice at once brings each worker back once", async () => {
    const rt = setup({ startMs: 5 })
    const past = rt.store.createRun(rt.projectRoot)
    const add = (ev: Parameters<EventStore["append"]>[1], agentId?: string) => rt.store.append(past, ev, { agentId })
    for (const [id, name] of [
      ["w1", "alice"],
      ["w2", "bob"],
    ] as const) {
      add({ type: "agent.spawned", data: { agentId: id, name, adapter: "fake", cwd: rt.projectRoot } }, id)
      add({ type: "agent.session", data: { sessionId: `s-${name}` } }, id)
    }
    await Promise.all([resumeRun(rt, past), resumeRun(rt, past), resumeRun(rt, past)])
    expect(liveNames(rt)).toEqual(["alice", "bob"])
    // and once more after the first ones finished: nothing new
    await resumeRun(rt, past)
    expect(liveNames(rt)).toEqual(["alice", "bob"])
  })
})

describe("kill", () => {
  test("killed while starting: the clean-up waits for the late session to be closed, and its processes are tracked", async () => {
    let closed = false
    const rt = setup({ startMs: 80, pids: () => [999_999], onClose: () => (closed = true) })
    const spawning = rt.spawn({ adapter: "fake", name: "slow" }).catch((e) => e as Error)
    await Bun.sleep(10)
    const a = [...rt.agents.values()].find((x) => x.info.name === "slow")
    await rt.kill(a?.info.agentId as string)
    await a?.cleanedUp
    expect(closed).toBe(true)
    expect(String(await spawning)).toContain("stopped while starting")
  })

  test("answers at once even when the adapter's close() hangs, and force-ends its process tree", async () => {
    // a stand-in CLI that ignores SIGTERM, in its own process group like the real adapters start it
    const child = spawnChild("sh", ["-c", "trap '' TERM; sleep 30"], { detached: true, stdio: "ignore" })
    const gone = new Promise<void>((r) => child.once("exit", () => r()))
    const rt = setup({ hangClose: true, pids: () => (child.pid ? [child.pid] : []) })
    rt.killGraceMs = 200
    const w = await rt.spawn({ adapter: "fake", name: "w" })
    const t0 = performance.now()
    await rt.kill(w.agentId)
    const ms = performance.now() - t0
    expect(ms).toBeLessThan(300)
    expect(rt.state.agents.get(w.agentId)?.status).toBe("exited")
    const ended = await Promise.race([gone.then(() => true), Bun.sleep(3000).then(() => false)])
    if (!ended) child.kill("SIGKILL")
    expect(ended).toBe(true)
  })

  test("the reply doesn't wait for the workspace clean-up", async () => {
    const rt = setup()
    const w = await rt.spawn({ adapter: "fake", name: "w" })
    let removed = false
    const orig = rt.collab.remove.bind(rt.collab)
    rt.collab.remove = async (id: string) => {
      await Bun.sleep(1000)
      removed = true
      return orig(id)
    }
    const t0 = performance.now()
    await rt.kill(w.agentId)
    expect(performance.now() - t0).toBeLessThan(300)
    expect(removed).toBe(false)
    await rt.agents.get(w.agentId)?.cleanedUp
    expect(removed).toBe(true)
  })

  test("the adapter's own agent.exited after a kill is not recorded twice", async () => {
    const rt = setup({ exitOnClose: true })
    const w = await rt.spawn({ adapter: "fake", name: "w" })
    await rt.kill(w.agentId)
    await Bun.sleep(20)
    const exits = rt.store.query({ runId: rt.runId, agentId: w.agentId, types: ["agent.exited"] })
    expect(exits.map((e) => (e.data as { reason?: string }).reason)).toEqual(["killed"])
  })

  test("all of a list are killed in parallel", async () => {
    const rt = setup({ hangClose: true })
    rt.killGraceMs = 300
    const ids = await Promise.all(["a", "b", "c"].map(async (name) => (await rt.spawn({ adapter: "fake", name })).agentId))
    const t0 = performance.now()
    await Promise.all(ids.map((id) => rt.kill(id)))
    expect(performance.now() - t0).toBeLessThan(300)
  })
})

describe("stale cards", () => {
  test("a spawn that fails after its session started closes that session (no CLI left running without a card)", async () => {
    let closed = false
    const rt = setup({ failPrompt: true, onClose: () => (closed = true) })
    await expect(rt.spawn({ adapter: "fake", name: "w", prompt: "go" })).rejects.toThrow("broken pipe")
    const [spawned] = rt.store.query({ runId: rt.runId, types: ["agent.spawned"] })
    expect(rt.state.agents.get(spawned?.agentId as string)?.status).toBe("exited")
    await rt.agents.get(spawned?.agentId as string)?.cleanedUp
    expect(closed).toBe(true)
  })

  test("agents of a daemon that died show as exited when the run continues, and still come back on resume", async () => {
    const dir = mkdtempSync(join(tmpdir(), "baton-life-db-"))
    const storePath = join(dir, "state.db")
    const old = new EventStore(storePath)
    const runId = old.createRun(dir)
    old.append(runId, { type: "agent.spawned", data: { agentId: "w1", name: "alice", adapter: "fake", cwd: dir } }, { agentId: "w1" })
    old.append(runId, { type: "agent.session", data: { sessionId: "s-alice" } }, { agentId: "w1" })
    old.append(runId, { type: "agent.spawned", data: { agentId: "w2", name: "bob", adapter: "fake", cwd: dir } }, { agentId: "w2" })
    old.append(runId, { type: "agent.exited", data: { code: 0, reason: "killed" } }, { agentId: "w2" })
    old.close() // the daemon died: no run.ended, alice never exited

    const rt = setup({}, { storePath, continueRunId: runId })
    expect(rt.state.agents.get("w1")?.status).toBe("exited")
    expect(rt.state.agents.get("w2")?.status).toBe("exited")
    const exits = rt.store.query({ runId, agentId: "w1", types: ["agent.exited"] })
    expect((exits[0]?.data as { reason?: string } | undefined)?.reason).toBe("daemon restarted")
    // still what continuing the run brings back
    expect(resumableAgents(rt.store.query({ runId })).map((r) => r.agent.info.name)).toEqual(["alice"])
    await resumeRun(rt, runId)
    expect(liveNames(rt)).toEqual(["alice"])
  })

  test("a spawn that fails after agent.spawned still reports agent.exited", async () => {
    const rt = setup()
    rt.collab.adopt = () => {
      throw new Error("worktree is gone")
    }
    await expect(rt.spawn({ adapter: "fake", name: "w", adoptWorkspace: { path: "/nonexistent" } })).rejects.toThrow("worktree is gone")
    const [spawned] = rt.store.query({ runId: rt.runId, types: ["agent.spawned"] })
    expect(rt.state.agents.get(spawned?.agentId as string)?.status).toBe("exited")
    expect(liveNames(rt)).toEqual([])
  })
})
