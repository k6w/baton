import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import type { AgentAdapter, AgentSession } from "@batonsh/protocol"
import { forkAgent, forkPrompt, parseFork, reviveAgent } from "./fork-cmd.ts"
import { handleInput } from "./input.ts"
import { Runtime } from "./runtime.ts"
import { endTurn, type FakeSession, fakeAdapter, harness } from "./testing.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

/** The fake adapter, but able to fork and resume: each session has a resume id and a fork point. */
function forkable(id: string, sessions: Map<string, FakeSession>, o: { fork?: boolean } = {}): AgentAdapter {
  const base = fakeAdapter(id, sessions)
  return {
    ...base,
    capabilities: (d) => ({ ...base.capabilities(d), fork: o.fork !== false, resume: true }),
    async start(cfg, ctx): Promise<AgentSession> {
      const s = await base.start(cfg, ctx)
      const sid = cfg.resumeId && cfg.options?.forkSession !== true ? cfg.resumeId : `sess-${cfg.name}-${sessions.size}`
      ctx.emit({ type: "agent.session", data: { sessionId: sid } })
      s.resumeId = () => sid
      s.forkSpec = () => ({ resumeId: sid, options: { forkSession: true, resumeSessionAt: "uuid-safe" } })
      return s
    },
  }
}

function setup(over: Record<string, unknown> = {}, o: { fork?: boolean } = {}) {
  const h = harness(over)
  runtimes.push(h.rt)
  h.rt.registry.register(forkable("forky", h.sessions, o))
  return h
}

describe("/fork", () => {
  test("parses the agent and the optional task", () => {
    expect(parseFork("@w fix the tests")).toEqual({ source: "w", task: "fix the tests" })
    expect(parseFork("w")).toEqual({ source: "w" })
    expect(() => parseFork("")).toThrow("usage")
  })

  test("a new agent resumes the source's session as a fork, with the task as its first prompt; the source is untouched", async () => {
    const h = setup()
    const src = await h.rt.spawn({ adapter: "forky", name: "w", prompt: "refactor the parser" })
    const f0 = h.fake("w")
    const before = f0.prompts.length
    const f = await forkAgent(h.rt, { source: "w", task: "try a different approach" })
    expect(f.info.name).toBe("w-fork")
    expect(f.info.label).toBe("fork of w")
    expect(f.info.agentId).not.toBe(src.agentId)
    const cfg = h.fake("w-fork").cfg
    expect(cfg.resumeId).toBe("sess-w-1")
    expect(cfg.options).toMatchObject({ forkSession: true, resumeSessionAt: "uuid-safe" })
    expect(h.fake("w-fork").prompts[0]?.text).toBe(forkPrompt("w", "try a different approach"))
    // the source got nothing and is still the same session
    expect(f0.prompts.length).toBe(before)
    expect(f0.closed).toBe(false)
    expect(h.rt.agents.get(src.agentId)?.closing).toBe(false)
    // a later wake of the fork resumes its own session, not a fork of the source again
    expect(h.rt.agents.get(f.info.agentId)?.startCfg?.options?.forkSession).toBeUndefined()
  })

  test("no task: the fork starts idle (no prompt)", async () => {
    const h = setup()
    await h.rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    await forkAgent(h.rt, { source: "w", name: "alt" })
    expect(h.fake("alt").prompts).toHaveLength(0)
  })

  test("an adapter that can't fork says so by name; nothing is started", async () => {
    const h = setup({}, { fork: false })
    await h.rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    await expect(forkAgent(h.rt, { source: "w", task: "x" })).rejects.toThrow("fork not supported by w")
    expect(h.rt.findAgent("w-fork")).toBeUndefined()
  })

  test("the lead, unknown agents and an exited agent are refused with a reason", async () => {
    const h = setup()
    await h.rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    await h.rt.spawnLead({ adapter: "fake" })
    await expect(forkAgent(h.rt, { source: "orchestrator" })).rejects.toThrow("lead can't be forked")
    await expect(forkAgent(h.rt, { source: "nobody" })).rejects.toThrow('no agent "nobody"')
    await h.rt.kill(h.rt.findAgent("w")!.info.agentId)
    await expect(forkAgent(h.rt, { source: "w" })).rejects.toThrow("/revive w")
  })

  test("without a fork spec, the adapter's resume id is forked with the family's option", async () => {
    const h = setup()
    h.rt.registry.register({
      ...forkable("plain", h.sessions),
      async start(cfg, ctx) {
        const s = await forkable("plain", h.sessions).start(cfg, ctx)
        s.forkSpec = undefined
        return s
      },
    })
    await h.rt.spawn({ adapter: "plain", name: "p", prompt: "go" })
    await forkAgent(h.rt, { source: "p" })
    expect(h.fake("p-fork").cfg.options).toMatchObject({ fork: true })
    expect(h.fake("p-fork").cfg.resumeId).toMatch(/^sess-p-/)
  })

  test("the fork's worktree starts from the source's current files, uncommitted work included", async () => {
    const h = setup({ workspace: { isolation: "worktree" } })
    const sh = (cmd: string[], cwd: string) => Bun.spawnSync(cmd, { cwd, stdout: "ignore", stderr: "pipe" })
    sh(["git", "init", "-q", "-b", "main"], h.root)
    sh(["git", "config", "user.email", "t@t"], h.root)
    sh(["git", "config", "user.name", "t"], h.root)
    writeFileSync(join(h.root, "a.txt"), "one\n")
    sh(["git", "add", "."], h.root)
    sh(["git", "commit", "-qm", "init"], h.root)
    const src = await h.rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    expect(src.cwd).not.toBe(h.root)
    writeFileSync(join(src.cwd, "a.txt"), "one\nedited by w\n")
    writeFileSync(join(src.cwd, "new.txt"), "brand new\n")
    const f = await forkAgent(h.rt, { source: "w" })
    expect(f.info.cwd).not.toBe(src.cwd)
    expect(readFileSync(join(f.info.cwd, "a.txt"), "utf8")).toBe("one\nedited by w\n")
    expect(readFileSync(join(f.info.cwd, "new.txt"), "utf8")).toBe("brand new\n")
    // separate folders and branches: editing the fork doesn't touch the source
    writeFileSync(join(f.info.cwd, "a.txt"), "fork only\n")
    expect(readFileSync(join(src.cwd, "a.txt"), "utf8")).toBe("one\nedited by w\n")
    const ws = h.rt.collab.workspaces.byAgent
    expect(ws.get(f.info.agentId)?.branch).not.toBe(ws.get(src.agentId)?.branch)
    // its own changes are measured against the project, like the source's
    expect(ws.get(f.info.agentId)?.base).toBe(ws.get(src.agentId)?.base)
  })
})

describe("/revive", () => {
  test("an exited worker comes back with its session", async () => {
    const h = setup()
    const a = await h.rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    endTurn(h.fake("w"))
    await h.rt.kill(a.agentId)
    expect(h.rt.findAgent("w")).toBeUndefined()
    const r = await reviveAgent(h.rt, "w")
    expect(r.state).toBe("revived")
    expect(r.info.name).toBe("w")
    expect(r.info.agentId).toBe(a.agentId) // the same agent: its feed and checkpoints go on
    expect(h.fake("w").cfg.resumeId).toBe("sess-w-1")
    expect(h.rt.findAgent("w")?.info.agentId).toBe(r.info.agentId)
  })

  test("a worktree saved to its branch and removed is checked out again", async () => {
    const h = setup({ workspace: { isolation: "worktree" } })
    const sh = (cmd: string[], cwd: string) => Bun.spawnSync(cmd, { cwd, stdout: "ignore", stderr: "pipe" })
    sh(["git", "init", "-q", "-b", "main"], h.root)
    sh(["git", "config", "user.email", "t@t"], h.root)
    sh(["git", "config", "user.name", "t"], h.root)
    writeFileSync(join(h.root, "a.txt"), "one\n")
    sh(["git", "add", "."], h.root)
    sh(["git", "commit", "-qm", "init"], h.root)
    const a = await h.rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    writeFileSync(join(a.cwd, "work.txt"), "unmerged work\n")
    await h.rt.kill(a.agentId)
    const rt = h.rt.agents.get(a.agentId)
    await rt?.cleanedUp
    expect(existsSync(a.cwd)).toBe(false)
    const r = await reviveAgent(h.rt, "w")
    expect(existsSync(r.info.cwd)).toBe(true)
    expect(readFileSync(join(r.info.cwd, "work.txt"), "utf8")).toBe("unmerged work\n")
  })

  test("running, unknown and lead agents are refused with a reason", async () => {
    const h = setup()
    await h.rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    await expect(reviveAgent(h.rt, "w")).rejects.toThrow("already running")
    await expect(reviveAgent(h.rt, "ghost")).rejects.toThrow('no worker "ghost"')
    await expect(reviveAgent(h.rt, "")).rejects.toThrow("usage")
  })
})

describe("sleeping agents", () => {
  const sleepW = async (h: ReturnType<typeof setup>) => {
    const a = await h.rt.spawn({ adapter: "forky", name: "w" })
    for (let i = 0; i < 50 && h.rt.state.agents.get(a.agentId)?.status !== "ready"; i++) await Bun.sleep(10)
    expect(await h.rt.sleepAgent(a.agentId)).toBe(true)
    expect(h.rt.agents.get(a.agentId)?.sleeping).toBeDefined()
    return a
  }

  test("a sleeping source is forked from its saved session; it stays asleep", async () => {
    const h = setup()
    const a = await sleepW(h)
    const saved = h.rt.agents.get(a.agentId)!.sleeping!.resumeId
    const f = await forkAgent(h.rt, { source: "w", task: "branch" })
    expect(f.at).toBe("its saved session")
    expect(h.fake("w-fork").cfg.resumeId).toBe(saved)
    expect(h.fake("w-fork").cfg.options).toMatchObject({ fork: true })
    expect(h.rt.agents.get(a.agentId)?.sleeping).toBeDefined()
  })

  test("/revive wakes a sleeping agent with its own session", async () => {
    const h = setup()
    const a = await sleepW(h)
    const saved = h.rt.agents.get(a.agentId)!.sleeping!.resumeId
    const r = await reviveAgent(h.rt, "w")
    expect(r.state).toBe("woke")
    expect(r.info.agentId).toBe(a.agentId)
    expect(h.rt.agents.get(a.agentId)?.sleeping).toBeUndefined()
    expect(h.fake("w").cfg.resumeId).toBe(saved)
  })
})

describe("monorepo", () => {
  test("a fork seeds from a source whose project is a subdirectory of its repo", async () => {
    const top = mkdtempSync(join(tmpdir(), "baton-mono-"))
    const root = join(top, "pkg")
    mkdirSync(root)
    const sh = (cmd: string[], cwd: string) => Bun.spawnSync(cmd, { cwd, stdout: "ignore", stderr: "pipe" })
    sh(["git", "init", "-q", "-b", "main"], top)
    sh(["git", "config", "user.email", "t@t"], top)
    sh(["git", "config", "user.name", "t"], top)
    writeFileSync(join(root, "a.txt"), "one\n")
    writeFileSync(join(top, "top.txt"), "top\n")
    sh(["git", "add", "."], top)
    sh(["git", "commit", "-qm", "init"], top)
    const sessions = new Map<string, FakeSession>()
    const rt = new Runtime({ projectRoot: root, config: BatonConfig.parse({ bus: { heartbeat_s: 0 }, workspace: { isolation: "worktree" } }) })
    runtimes.push(rt)
    rt.registry.register(forkable("forky", sessions))
    const src = await rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    expect(src.cwd.endsWith("pkg")).toBe(true)
    writeFileSync(join(src.cwd, "a.txt"), "one\nedited\n")
    writeFileSync(join(src.cwd, "new.txt"), "fresh\n")
    const f = await forkAgent(rt, { source: "w" })
    expect(f.info.cwd.endsWith("pkg")).toBe(true)
    expect(f.info.cwd).not.toBe(src.cwd)
    expect(readFileSync(join(f.info.cwd, "a.txt"), "utf8")).toBe("one\nedited\n")
    expect(readFileSync(join(f.info.cwd, "new.txt"), "utf8")).toBe("fresh\n")
    expect(existsSync(join(f.info.cwd, "..", "top.txt"))).toBe(true)
  })
})

describe("typed commands", () => {
  test("/fork and /revive run from the input line", async () => {
    const h = setup()
    await h.rt.spawnLead({ adapter: "fake" })
    const a = await h.rt.spawn({ adapter: "forky", name: "w", prompt: "go" })
    const r = await handleInput(h.rt, "/fork w check the edge cases")
    expect(r.command).toBe("fork")
    expect(r.output).toContain("w-fork forked from w")
    expect(h.fake("w-fork").prompts[0]?.text).toContain("check the edge cases")
    await h.rt.kill(a.agentId)
    const v = await handleInput(h.rt, "/revive w")
    expect(v.command).toBe("revive")
    expect(h.rt.findAgent("w")).toBeDefined()
    await expect(handleInput(h.rt, "/fork")).rejects.toThrow("usage: /fork")
  })
})
