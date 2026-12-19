import { afterEach, describe, expect, test } from "bun:test"
import { mockAdapter } from "@batonsh/adapter-mock"
import type { AgentAdapter, AgentSession, BatonEvent, SideQuestionInput } from "@batonsh/protocol"
import { askBtw, btwLimits, buildDigest, closeBtw, digestConfig, parseBtw } from "./btw.ts"
import { handleInput } from "./input.ts"
import { remoteInputRefusal } from "./remote-allow.ts"
import type { Runtime } from "./runtime.ts"
import { endTurn, type FakeSession, fakeAdapter, harness } from "./testing.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

interface Forks {
  /** Every side question a fork got. */
  asked: SideQuestionInput[]
  /** Forks still open (discarded once their answer is in). */
  open: number
  /** Hold answers until released. */
  gate?: Promise<void>
  fail?: boolean
}

/** The fake adapter, plus a fake fork: answers from what the session was told, never touching it. */
function forkingAdapter(id: string, sessions: Map<string, FakeSession>, forks: Forks): AgentAdapter {
  const base = fakeAdapter(id, sessions)
  return {
    ...base,
    async start(cfg, ctx): Promise<AgentSession> {
      const s = await base.start(cfg, ctx)
      const f = sessions.get(cfg.name)!
      s.sideQuestion = async (q) => {
        forks.asked.push(q)
        forks.open++
        try {
          if (forks.fail) throw new Error("fork refused")
          // the fork sees a copy of the session's history as it stands
          const seen = f.prompts.map((p) => p.text).join(" | ")
          q.onDelta("From my context: ")
          await forks.gate
          q.onDelta(`I was told "${seen}".`)
          return { text: `From my context: I was told "${seen}".`, costUsd: 0.02 }
        } finally {
          forks.open--
        }
      }
      return s
    },
  }
}

function setup(over: Record<string, unknown> = {}) {
  const h = harness(over)
  runtimes.push(h.rt)
  const forks: Forks = { asked: [], open: 0 }
  h.rt.registry.register(forkingAdapter("forky", h.sessions, forks))
  const events: BatonEvent[] = []
  h.rt.store.subscribe((e) => events.push(e))
  return { ...h, forks, events }
}

const btwEvents = (events: BatonEvent[]) => events.filter((e) => e.type.startsWith("btw."))

describe("/btw", () => {
  test("a busy worker keeps its turn: nothing reaches it, the answer streams to the client only", async () => {
    const h = setup()
    const w = await h.rt.spawn({ adapter: "forky", name: "w", prompt: "refactor the parser" })
    const a = h.rt.agents.get(w.agentId)!
    expect(a.busy).toBe(true)
    const seenBefore = h.events.filter((e) => e.agentId === w.agentId).length

    const r = await handleInput(h.rt, "/btw @w which file are you in?")
    expect(r.command).toBe("btw")
    expect(r.routedTo).toEqual([])
    const asked = btwEvents(h.events).find((e) => e.type === "btw.asked")
    expect(asked?.type === "btw.asked" && asked.data.path).toBe("fork")
    await waitFor(() => btwEvents(h.events).some((e) => e.type === "btw.answered"))

    // the target: still in the same turn, no new prompt, nothing in its inbox or pending inputs
    expect(a.busy).toBe(true)
    expect(h.fake("w").prompts.map((p) => p.text)).toEqual(["refactor the parser"])
    expect(a.inbox).toEqual([])
    expect(a.inputs).toEqual([])
    // no event about it carries the agent's envelope (feed, checkpoints, delivery never see it)
    expect(btwEvents(h.events).every((e) => e.agentId === undefined)).toBe(true)
    const agentEvents = h.events.filter((e) => e.agentId === w.agentId).slice(seenBefore)
    expect(JSON.stringify(agentEvents)).not.toContain("which file are you in")
    expect(JSON.stringify(h.rt.state.feed(w.agentId).items)).not.toContain("which file")

    // the fork answered from the agent's own context, read-only, then was discarded
    expect(h.forks.asked[0]?.text).toBe("which file are you in?")
    expect(h.forks.asked[0]?.systemPrompt).toContain("Do not change anything")
    expect(h.forks.open).toBe(0)
    const deltas = btwEvents(h.events).filter((e) => e.type === "btw.delta")
    expect(deltas.length).toBe(2)
    expect(deltas.every((d) => d.live)).toBe(true)
    const answered = btwEvents(h.events).find((e) => e.type === "btw.answered")
    expect(answered?.type === "btw.answered" && answered.data.text).toBe('From my context: I was told "refactor the parser".')

    // the turn finishes normally afterwards, and its history has no trace of the question
    endTurn(h.fake("w"), "parser done")
    await Bun.sleep(5)
    expect(a.busy).toBe(false)
    const stored = h.rt.store.query({ runId: h.rt.runId, agentId: w.agentId })
    expect(JSON.stringify(stored)).not.toContain("which file")
    // the cost counts under the agent as btw (and in the run total), not in its own usage
    expect(h.rt.state.agents.get(w.agentId)?.btwUsd).toBeCloseTo(0.02)
    expect(h.rt.state.totals.costUsd).toBeCloseTo(0.02)
    expect(h.rt.state.agents.get(w.agentId)?.usage.costUsd).toBe(0)
  })

  test("plain /btw asks the lead; follow-ups continue the thread until it is closed", async () => {
    const h = setup({ orchestrator: { agent: "forky" } })
    await h.rt.spawn({ adapter: "forky", isOrchestrator: true, prompt: "plan the release" })
    const first = askBtw(h.rt, { question: "what's step one?" })
    expect(first.agent).toBe("orchestrator")
    await first.done
    const second = askBtw(h.rt, { question: "and after that?" })
    expect(second.threadId).toBe(first.threadId)
    await second.done
    expect(h.forks.asked[1]?.text).toContain("Q1: what's step one?")
    expect(h.forks.asked[1]?.text).toContain("New side question: and after that?")
    expect(closeBtw(h.rt, first.threadId)).toBe(true)
    const third = askBtw(h.rt, { question: "fresh one" })
    expect(third.threadId).not.toBe(first.threadId)
    await third.done
    expect(h.forks.asked[2]?.text).toBe("fresh one")
    expect(btwEvents(h.events).some((e) => e.type === "btw.closed")).toBe(true)
  })

  test("one side question at a time per agent; closing stops a running one", async () => {
    const h = setup()
    let release!: () => void
    h.forks.gate = new Promise<void>((r) => {
      release = r
    })
    await h.rt.spawn({ adapter: "forky", name: "w" })
    const b = askBtw(h.rt, { target: "w", question: "one" })
    expect(() => askBtw(h.rt, { target: "w", question: "two" })).toThrow(/still answering/)
    closeBtw(h.rt, b.threadId)
    release()
    await b.done
    const answered = btwEvents(h.events).find((e) => e.type === "btw.answered")
    expect(answered?.type === "btw.answered" && answered.data.error).toBe("closed")
  })

  test("the run ending (shutdown, /new) stops a running side answer", async () => {
    const h = setup()
    h.forks.gate = new Promise<void>(() => {})
    await h.rt.spawn({ adapter: "forky", name: "w" })
    const b = askBtw(h.rt, { target: "w", question: "slow one" })
    h.rt.emit({ type: "run.ended", data: { reason: "new", agents: [] } })
    expect(await b.done).toEqual({ text: "From my context: ", error: "closed" })
  })

  test("respects the run budget", async () => {
    const h = setup({ budget: { run_usd: 1 } })
    await h.rt.spawn({ adapter: "forky", name: "w" })
    h.rt.state.totals.costUsd = 1.5
    expect(() => askBtw(h.rt, { target: "w", question: "q" })).toThrow(/budget exceeded/)
  })

  test("no fork (or a sleeping agent): a throwaway session answers from Baton's digest and is closed", async () => {
    const h = setup()
    const w = await h.rt.spawn({ adapter: "fake", name: "w", prompt: "fix the login redirect" })
    endTurn(h.fake("w"), "I changed src/auth.ts to keep ?next")
    await Bun.sleep(5)
    const b = askBtw(h.rt, { target: "w", question: "what did you change?" })
    expect(b.path).toBe("digest")
    await waitFor(() => !!h.sessions.get("w-btw"))
    const side = h.fake("w-btw")
    // the throwaway got the digest and the question; it has no bus, and asks before acting
    expect(side.prompts[0]?.text).toContain("Baton's summary")
    expect(side.prompts[0]?.text).toContain("fix the login redirect")
    expect(side.prompts[0]?.text).toContain("I changed src/auth.ts")
    expect(side.prompts[0]?.text).toContain("what did you change?")
    expect(side.cfg.mcpServers).toEqual([])
    expect(side.cfg.approval).toBe("ask")
    side.emit({ type: "message.delta", data: { messageId: "m", role: "assistant", text: "It kept " } })
    side.emit({ type: "message.delta", data: { messageId: "m", role: "assistant", text: "?next." } })
    endTurn(side, "It kept ?next.")
    await b.done
    expect(side.closed).toBe(true)
    const answered = btwEvents(h.events).find((e) => e.type === "btw.answered")
    expect(answered?.type === "btw.answered" && answered.data.text).toBe("It kept ?next.")
    // the target itself got nothing
    expect(h.fake("w").prompts.length).toBe(1)
    expect(h.rt.agents.get(w.agentId)?.inbox).toEqual([])
    // the throwaway is no agent: no card, no events
    expect([...h.rt.agents.values()].map((a) => a.info.name)).toEqual(["w"])
    expect(h.events.some((e) => JSON.stringify(e.data).includes("w-btw") && e.type === "agent.spawned")).toBe(false)
  })

  test("the digest session is built from scratch: the agent's options, args and bus are never forwarded", async () => {
    const h = setup()
    const w = await h.rt.spawn({ adapter: "fake", name: "w", options: { permissionMode: "bypassPermissions" } })
    const a = h.rt.agents.get(w.agentId)!
    a.startCfg = { ...a.startCfg!, args: ["--dangerously-skip-permissions"], env: { TOKEN_HOME: "x" } }
    const cfg = digestConfig(a, "/tmp")
    expect(cfg.options).toEqual({})
    expect(cfg.args).toBeUndefined()
    expect(cfg.mcpServers).toEqual([])
    expect(cfg.resumeId).toBeUndefined()
    expect(cfg.approval).toBe("ask")
    expect(cfg.env).toEqual({ TOKEN_HOME: "x" })
    // Claude and Codex get options that hold them read-only whatever the project's settings allow
    const claude = digestConfig({ ...a, adapter: { ...a.adapter, family: "claude" } }, "/tmp")
    expect(claude.options).toEqual({ tools: [], settingSources: [], strictMcpConfig: true, maxTurns: 1, permissionMode: "default" })
    const codex = digestConfig({ ...a, adapter: { ...a.adapter, family: "codex" } }, "/tmp")
    expect(codex.options).toMatchObject({ sandbox: "read-only" })
    // an adapter that decides permissions itself can't be held read-only: refused
    expect(() => digestConfig({ ...a, caps: { ...a.caps, permissions: false } }, "/tmp")).toThrow(/read-only/)
  })

  test("from the web view: the answer comes back as the command's output; [remote] commands can refuse it", async () => {
    const h = setup()
    await h.rt.spawn({ adapter: "forky", name: "w", prompt: "task" })
    const r = await handleInput(h.rt, "/btw @w where are you?", { origin: "remote" })
    expect(r.output).toBe('w (side answer, only you see it):\nFrom my context: I was told "task".')
    expect(remoteInputRefusal(h.rt, "/btw @w hi")).toBeUndefined()
    h.rt.config.remote.commands = h.rt.config.remote.commands.filter((c) => c !== "btw")
    expect(remoteInputRefusal(h.rt, "/btw @w hi")).toContain("/btw isn't allowed from a phone")
  })

  test("from the web view: an answer slower than the cap is stopped, with a clear message", async () => {
    const h = setup()
    h.forks.gate = new Promise<void>(() => {})
    await h.rt.spawn({ adapter: "forky", name: "w" })
    const was = btwLimits.remoteWaitMs
    btwLimits.remoteWaitMs = 30
    try {
      const r = await handleInput(h.rt, "/btw @w slow?", { origin: "remote" })
      expect(r.output).toContain("took too long — stopped")
      const answered = btwEvents(h.events).find((e) => e.type === "btw.answered")
      expect(answered?.type === "btw.answered" && answered.data.error).toBe("closed")
    } finally {
      btwLimits.remoteWaitMs = was
    }
  })

  test("a tool call in the digest session is refused", async () => {
    const h = setup()
    const answered: (string | null)[] = []
    const base = fakeAdapter("asker", h.sessions)
    h.rt.registry.register({
      ...base,
      async start(cfg, ctx) {
        const s = await base.start(cfg, ctx)
        s.respondPermission = async (_id, optionId) => {
          answered.push(optionId)
        }
        return s
      },
    })
    await h.rt.spawn({ adapter: "asker", name: "w" })
    const b = askBtw(h.rt, { target: "w", question: "fix it?" })
    expect(b.path).toBe("digest")
    await waitFor(() => !!h.sessions.get("w-btw"))
    const side = h.fake("w-btw")
    side.emit({
      type: "permission.requested",
      data: {
        requestId: "p1",
        toolCallId: "c1",
        title: "Edit(src/a.ts)",
        kind: "edit",
        options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }],
      },
    })
    await waitFor(() => answered.length > 0)
    expect(answered).toEqual([null])
    endTurn(side, "I can't change anything here.")
    await b.done
  })

  test("a fork that fails falls back to the digest", async () => {
    const h = setup()
    h.forks.fail = true
    await h.rt.spawn({ adapter: "forky", name: "w" })
    const b = askBtw(h.rt, { target: "w", question: "status?" })
    expect(b.path).toBe("fork")
    await waitFor(() => !!h.sessions.get("w-btw"))
    endTurn(h.fake("w-btw"), "from the summary: idle")
    await b.done
    const answered = btwEvents(h.events).find((e) => e.type === "btw.answered")
    expect(answered?.type === "btw.answered" && answered.data.path).toBe("digest")
    expect(answered?.type === "btw.answered" && answered.data.text).toBe("from the summary: idle")
  })

  test("the mock adapter's fake fork: a mid-turn agent's history is untouched", async () => {
    const h = setup()
    h.rt.registry.register(mockAdapter)
    const w = await h.rt.spawn({ adapter: "mock", name: "m", prompt: "long job", options: { speed: 1, steps: ["read", "exec", "edit"] } })
    await waitFor(() => !!h.rt.agents.get(w.agentId)?.busy)
    const s = h.rt.agents.get(w.agentId)!.session as unknown as { history: string[] }
    const before = [...s.history]
    const b = askBtw(h.rt, { target: "m", question: "what are you on?" })
    expect(b.path).toBe("fork")
    await b.done
    const answered = btwEvents(h.events).find((e) => e.type === "btw.answered")
    expect(answered?.type === "btw.answered" && answered.data.text).toContain('the latest: "long job"')
    expect(h.rt.agents.get(w.agentId)?.busy).toBe(true)
    expect(s.history).toEqual(before)
  })

  test("parses the target", async () => {
    const h = setup()
    await h.rt.spawn({ adapter: "fake", name: "ann" })
    expect(parseBtw(h.rt, "@ann what now?")).toEqual({ target: "ann", question: "what now?" })
    expect(parseBtw(h.rt, "ann what now?")).toEqual({ target: "ann", question: "what now?" })
    expect(parseBtw(h.rt, "why is the sky blue")).toEqual({ question: "why is the sky blue" })
    expect(() => parseBtw(h.rt, "@nobody hi")).toThrow(/no agent/)
    expect(buildDigest(h.rt, h.rt.findAgent("ann")!)).toContain("# ann")
  })
})

async function waitFor(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting")
    await Bun.sleep(2)
  }
}
