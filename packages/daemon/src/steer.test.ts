/**
 * The user's input to an agent: pending until the agent actually has it (`input.*` events), queued
 * input held by the daemon (cancel / edit), steers delivered at the agent's next step, and blocking
 * waits (wait_for_results / read_inbox) that return as soon as the user writes.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig, type FeedItem } from "@batonsh/kernel"
import type { AdapterContext, AgentAdapter, AgentEvent, AgentSession, BatonEvent, PromptInput } from "@batonsh/protocol"
import { handleInput } from "./input.ts"
import { userLines } from "./mcp.ts"
import { Runtime } from "./runtime.ts"

interface Fake {
  emit: (ev: AgentEvent) => void
  prompts: PromptInput[]
  steers: PromptInput[]
  options?: Record<string, unknown>
}

function fakeAdapter(id: string, steer: boolean, sessions: Map<string, Fake>): AgentAdapter {
  return {
    id,
    displayName: id,
    family: "exec",
    binaries: [],
    detect: async () => ({ installed: true, auth: "ok", protocols: ["exec"] }),
    capabilities: () => ({
      steer,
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
      const f: Fake = { emit: ctx.emit, prompts: [], steers: [], options: cfg.options }
      sessions.set(cfg.name, f)
      return {
        async prompt(input) {
          f.prompts.push(input)
          ctx.emit({ type: "turn.started", data: { turnId: `t${f.prompts.length}`, prompt: input.text } })
        },
        ...(steer
          ? {
              async steer(input: PromptInput) {
                f.steers.push(input)
              },
            }
          : {}),
        async interrupt() {},
        async respondPermission() {},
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

function setup(over: Record<string, unknown> = {}) {
  const sessions = new Map<string, Fake>()
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" }, ...over })
  const rt = new Runtime({ projectRoot: mkdtempSync(join(tmpdir(), "baton-steer-")), config })
  rt.registry.register(fakeAdapter("fake", false, sessions))
  rt.registry.register(fakeAdapter("fakesteer", true, sessions))
  rt.registry.register(fakeAdapter("claude", true, sessions))
  runtimes.push(rt)
  const events: BatonEvent[] = []
  rt.store.subscribe((e) => {
    if (e.type.startsWith("input.")) events.push(e)
  })
  const fake = (name: string) => sessions.get(name) as Fake
  return { rt, fake, events }
}

const users = (rt: Runtime, id: string) => rt.state.feed(id).items.filter((i): i is Extract<FeedItem, { kind: "user" }> => i.kind === "user")
const kinds = (rt: Runtime, id: string) =>
  rt.state.feed(id).items.map((i) => (i.kind === "user" ? `user:${i.text}` : i.kind === "message" ? `msg:${i.text}` : i.kind))
const tick = () => Bun.sleep(5)

describe("the user's input: pending until delivered", () => {
  test("input.submit delivery: queue holds it even when the agent could steer; steer falls back to queue when it can't", async () => {
    const { rt, fake } = setup()
    const s = await rt.spawn({ adapter: "fakesteer", name: "s", prompt: "work" })
    const q = await rt.spawn({ adapter: "fake", name: "q", prompt: "work" })
    await tick()
    await handleInput(rt, "@s wait for it", { delivery: "queue" })
    expect(fake("s").steers).toEqual([])
    expect(rt.state.pending(s.agentId).map((p) => p.mode)).toEqual(["queue"])
    await handleInput(rt, "@s now", { delivery: "steer" })
    expect(fake("s").steers.map((p) => p.text)).toEqual(["now"])
    await handleInput(rt, "@q now", { delivery: "steer" })
    expect(rt.state.pending(q.agentId).map((p) => p.mode)).toEqual(["queue"])
    await handleInput(rt, "@s auto", { delivery: "auto" })
    expect(fake("s").steers.map((p) => p.text)).toEqual(["now", "auto"])
  })

  test("an idle agent gets it at once: pending → delivered(prompt), one plain user line, no echo duplicate", async () => {
    const { rt, fake, events } = setup()
    const a = await rt.spawn({ adapter: "fake", name: "a" })
    const id = await rt.userInput(a.agentId, "hello there", { who: "sam" })
    // delivery follows the pre-turn rewind snapshot (a git call), so wait for it rather than a fixed tick
    for (let i = 0; i < 400 && !events.some((e) => e.type === "input.delivered"); i++) await tick()
    expect(events.map((e) => e.type)).toEqual(["input.pending", "input.delivered"])
    expect((events[1] as BatonEvent<"input.delivered">).data).toEqual({ inputId: id, via: "prompt" })
    expect(fake("a").prompts.map((p) => p.text)).toEqual(["hello there"])
    const u = users(rt, a.agentId)
    expect(u).toHaveLength(1)
    expect(u[0]).toMatchObject({ text: "hello there", inputId: id, from: "sam" })
    expect(rt.state.pending(a.agentId)).toEqual([])
  })

  test("queued (no steering): held in order, cancellable and editable, delivered together when the turn ends", async () => {
    const { rt, fake, events } = setup()
    const a = await rt.spawn({ adapter: "fake", name: "a", prompt: "first task" })
    await tick()
    const one = await rt.userInput(a.agentId, "one")
    const two = await rt.userInput(a.agentId, "two")
    const three = await rt.userInput(a.agentId, "three")
    expect(rt.state.pending(a.agentId).map((p) => [p.text, p.mode])).toEqual([
      ["one", "queue"],
      ["two", "queue"],
      ["three", "queue"],
    ])
    rt.cancelInput(two)
    rt.editInput(three, "three, edited")
    expect(rt.state.pending(a.agentId).map((p) => p.text)).toEqual(["one", "three, edited"])
    expect(() => rt.cancelInput(two)).toThrow(/already delivered/)
    expect(fake("a").prompts).toHaveLength(1) // nothing reached the agent mid-turn
    fake("a").emit({ type: "message.completed", data: { messageId: "m1", role: "assistant", text: "did the first" } })
    fake("a").emit({ type: "turn.completed", data: { turnId: "t1" } })
    await tick()
    expect(fake("a").prompts.map((p) => p.text)).toEqual(["first task", "one\n\nthree, edited"])
    expect(rt.state.pending(a.agentId)).toEqual([])
    // each lands as its own plain user line, after the turn it waited for, and the prompt isn't shown twice
    expect(kinds(rt, a.agentId)).toEqual(["user:first task", "msg:did the first", "user:one", "user:three, edited"])
    expect(events.filter((e) => e.type === "input.delivered").map((e) => (e as BatonEvent<"input.delivered">).data.inputId)).toEqual([one, three])
    expect(events.some((e) => e.type === "input.cancelled" && (e as BatonEvent<"input.cancelled">).data.inputId === two)).toBe(true)
  })

  test("steered: with the agent at once, but pending until its next step after the running tool; can't be cancelled", async () => {
    const { rt, fake } = setup()
    const a = await rt.spawn({ adapter: "fakesteer", name: "s", prompt: "work" })
    await tick()
    const f = fake("s")
    f.emit({ type: "tool.call", data: { toolCallId: "c1", kind: "execute", name: "Bash", title: "bun test", status: "in_progress" } })
    const id = await rt.userInput(a.agentId, "use the other db")
    expect(f.steers.map((p) => p.text)).toEqual(["use the other db"])
    expect(rt.state.pending(a.agentId).map((p) => p.mode)).toEqual(["steer"])
    expect(() => rt.cancelInput(id)).toThrow(/can't be taken back/)
    // output of the running tool: the agent hasn't read it yet
    f.emit({ type: "message.delta", data: { messageId: "x", role: "thought", text: "hmm" } })
    expect(rt.state.pending(a.agentId)).toHaveLength(1)
    f.emit({ type: "tool.update", data: { toolCallId: "c1", status: "completed" } })
    expect(rt.state.pending(a.agentId)).toHaveLength(1)
    // its next step: it has the message, which sits right above that step
    f.emit({ type: "message.delta", data: { messageId: "m2", role: "assistant", text: "Switching to the other db" } })
    expect(rt.state.pending(a.agentId)).toEqual([])
    const k = kinds(rt, a.agentId)
    expect(k.indexOf("user:use the other db")).toBe(k.indexOf("msg:Switching to the other db") - 1)
  })

  test("a steer the turn never got to is delivered when it ends; the next turn running it isn't shown twice", async () => {
    const { rt, fake } = setup()
    const a = await rt.spawn({ adapter: "fakesteer", name: "s", prompt: "work" })
    await tick()
    await rt.userInput(a.agentId, "also do X")
    fake("s").emit({ type: "turn.completed", data: { turnId: "t1" } })
    expect(rt.state.pending(a.agentId)).toEqual([])
    // like Claude Code: the queued message runs as the next turn
    fake("s").emit({ type: "turn.started", data: { turnId: "t2", prompt: "also do X" } })
    expect(users(rt, a.agentId).map((u) => u.text)).toEqual(["work", "also do X"])
  })

  test("a blocked wait_for_results / read_inbox returns at once with the user's message (delivered via wait)", async () => {
    const { rt, events } = setup()
    const lead = await rt.spawn({ adapter: "fakesteer", isOrchestrator: true, prompt: "plan it" })
    await tick()
    const t0 = Date.now()
    const wait = rt.waitInbox(lead.agentId, 10_000, () => false)
    await tick()
    const id = await rt.userInput(lead.agentId, "how is it going?", { who: "sam" })
    const msgs = await wait
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(msgs).toEqual([])
    const u = rt.takeInputsForWait(lead.agentId)
    expect(u).toEqual({ messages: [{ text: "how is it going?", author: "sam" }], following: 0 })
    const d = events.find((e) => e.type === "input.delivered") as BatonEvent<"input.delivered">
    expect(d.data).toEqual({ inputId: id, via: "wait" })
    expect(users(rt, lead.agentId).map((x) => x.text)).toEqual(["plan it", "how is it going?"])
    const text = userLines(u, "wait_for_results")
    expect(text).toContain("The user sent you a message")
    expect(text).toContain("Answer the user now, then call wait_for_results again")
    expect(text).toContain("how is it going?")
  })

  test("a wait starting while a steer is still pending returns right away (the message follows the result)", async () => {
    const { rt } = setup()
    const lead = await rt.spawn({ adapter: "fakesteer", isOrchestrator: true, prompt: "plan it" })
    await tick()
    await rt.userInput(lead.agentId, "stop after this")
    const t0 = Date.now()
    await rt.waitInbox(lead.agentId, 10_000, () => false)
    expect(Date.now() - t0).toBeLessThan(1000)
    const u = rt.takeInputsForWait(lead.agentId)
    expect(u).toEqual({ messages: [], following: 1 })
    expect(userLines(u, "wait_for_results")).toContain("arrives right after this result")
    expect(userLines({ messages: [], following: 0 }, "wait_for_results")).toBe("")
  })

  test("main input: plain text goes to the lead, @name to that agent, each as a pending input with ids", async () => {
    const { rt } = setup()
    const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true, prompt: "go" })
    const w = await rt.spawn({ adapter: "fake", name: "w", prompt: "work" })
    await tick()
    const r1 = await handleInput(rt, "status please")
    expect(r1.routedTo).toEqual(["orchestrator"])
    const r2 = await handleInput(rt, "@w use tabs")
    expect(r2.routedTo).toEqual(["w"])
    expect(rt.state.pending(lead.agentId).map((p) => [p.inputId, p.text])).toEqual([[r1.inputIds?.[0] as string, "status please"]])
    expect(rt.state.pending(w.agentId).map((p) => p.text)).toEqual(["use tabs"])
    expect(rt.state.pending().map((p) => p.text)).toEqual(["status please", "use tabs"])
  })

  test("an agent that exits drops its pending inputs (input.cancelled)", async () => {
    const { rt, fake, events } = setup()
    const a = await rt.spawn({ adapter: "fake", name: "a", prompt: "work" })
    await tick()
    await rt.userInput(a.agentId, "later")
    fake("a").emit({ type: "agent.exited", data: { code: 1, reason: "crash" } })
    await Bun.sleep(20)
    expect(rt.state.pending(a.agentId)).toEqual([])
    expect(events.some((e) => e.type === "input.cancelled")).toBe(true)
  })
})

describe("disallowedTools", () => {
  test("a Claude lead never gets Agent / Task, even when a profile or the spawn sets its own list; workers keep theirs", async () => {
    const { rt, fake } = setup({ agents: { strict: { adapter: "claude", options: { disallowedTools: ["WebFetch", "Task"] } } } })
    await rt.spawn({ adapter: "strict", isOrchestrator: true, options: { disallowedTools: ["Bash(rm:*)"] } })
    expect([...((fake("orchestrator").options?.disallowedTools as string[] | undefined) ?? [])].sort()).toEqual(["Agent", "Bash(rm:*)", "Task", "WebFetch"])
    await rt.spawn({ adapter: "claude", name: "w", options: { disallowedTools: ["WebFetch"] } })
    expect(fake("w").options?.disallowedTools).toEqual(["WebFetch"])
    await rt.spawn({ adapter: "claude", name: "plain" })
    expect(fake("plain").options?.disallowedTools).toBeUndefined()
  })
})
