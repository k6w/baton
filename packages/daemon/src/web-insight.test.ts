import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventStore, RunState } from "@batonsh/kernel"
import type { AgentEvent, BatonEvent } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { ensureRemote, type RemoteServer, remoteSecrets, stopRemote } from "./remote.ts"
import type { Runtime } from "./runtime.ts"
import { dayOf, SEARCH_CHATS, SEARCH_MATCHES, searchChats, snippet, usageOf, webUsage } from "./web-insight.ts"

const MIN = 60_000
const noon = new Date(2026, 11, 24, 12).getTime()
let seq = 0
const ev = (type: string, ts: number, data: Record<string, unknown> = {}, agentId = "a") =>
  ({ seq: ++seq, id: `e${seq}`, ts, runId: "r", agentId, type, data }) as unknown as BatonEvent
const spawned = (agentId: string, name: string, more: Record<string, unknown> = {}) => ({ agentId, name, adapter: "claude", cwd: ".", ...more })
const used = (input: number, output: number, costUsd: number | undefined, mode = "cumulative") => ({
  ...{ input, output, costUsd, mode, cachedInput: 0, reasoning: 0, source: "reported" },
})

describe("usage", () => {
  test("agents add up to the run's own totals, over a resume, deltas and a side question", () => {
    const events = [
      ev("agent.spawned", noon, spawned("a", "lead", { isOrchestrator: true, model: "opus" })),
      ev("agent.spawned", noon, spawned("b", "codex-1", { adapter: "codex" }), "b"),
      ev("usage.updated", noon + 1, used(100, 10, 0.5)),
      ev("usage.updated", noon + 2, used(200, 20, 0.9)),
      ev("usage.updated", noon + 3, used(10, 1, 0.1, "delta"), "b"),
      ev("usage.updated", noon + 4, used(10, 1, 0.1, "delta"), "b"),
      // resumed: its counters start at zero again, what it used stays
      ev("agent.spawned", noon + 5, spawned("a", "lead", { isOrchestrator: true, model: "opus" })),
      ev("usage.updated", noon + 6, used(50, 5, 0.2)),
      ev("btw.answered", noon + 7, { id: "q", agentId: "b", question: "?", answer: "!", costUsd: 0.05 }, "b"),
    ]
    const u = usageOf(events)
    const st = new RunState()
    for (const e of events) st.apply(e)
    const cost = u.agents.reduce((s, a) => s + a.cost, 0)
    const tokens = u.agents.reduce((s, a) => s + a.tokens, 0)
    expect(cost).toBeCloseTo(st.totals.costUsd, 6)
    expect(tokens).toBe(st.totals.input + st.totals.output)
    expect(u.agents.map((a) => [a.name, a.lead, Number(a.cost.toFixed(2)), a.tokens])).toEqual([
      ["lead", true, 1.1, 275],
      ["codex-1", undefined, 0.25, 22],
    ])
    expect(u.days[dayOf(noon)]?.cost).toBeCloseTo(cost, 6)
  })

  test("what a model cost stays with it when the agent switches", () => {
    const u = usageOf([
      ev("agent.spawned", noon, spawned("a", "claude-1", { model: "opus" })),
      ev("usage.updated", noon, used(100, 0, 1)),
      ev("agent.updated", noon, { model: "sonnet" }),
      ev("usage.updated", noon, used(150, 0, 1.25)),
    ])
    expect(u.models.map((m) => [m.model, m.cost, m.tokens])).toEqual([
      ["opus", 1, 100],
      ["sonnet", 0.25, 50],
    ])
    expect(u.agents[0]?.models).toEqual(["opus", "sonnet"])
  })

  test("time is time in turns; a turn a crash left open ends with the log, one still open runs until now", () => {
    const one = [
      ev("agent.spawned", noon, spawned("a", "claude-1")),
      ev("turn.started", noon, { turnId: "1" }),
      ev("turn.completed", noon + 3 * MIN, { turnId: "1" }),
      ev("turn.started", noon + 10 * MIN, { turnId: "2" }),
      ev("usage.updated", noon + 12 * MIN, used(1, 1, 0)),
    ]
    expect(usageOf(one).agents[0]?.ms).toBe(5 * MIN)
    expect(usageOf(one, noon + 20 * MIN).agents[0]?.ms).toBe(13 * MIN)
    // noted hours later, at the next start
    const late = [...one, ev("agent.exited", noon + 600 * MIN, { reason: "crash" })]
    expect(usageOf(late).agents[0]?.ms).toBe(5 * MIN)
    // it went on calling tools: its own last event says until when, asked for before the one that noted the exit
    const asked: unknown[] = []
    const lastOf = (id: string, seq?: number) => {
      asked.push([id, seq])
      return noon + 30 * MIN
    }
    expect(usageOf(late, undefined, lastOf).agents[0]?.ms).toBe(23 * MIN)
    expect(asked).toEqual([["a", late.at(-1)?.seq]])
  })
})

/** A store with chats in it, and as much of the runtime as reading them takes. */
function project() {
  const store = new EventStore(":memory:")
  const say = (runId: string, e: AgentEvent, agentId = "a") => store.append(runId, e, { agentId, trusted: true })
  const chat = (title: string, texts: string[] = []) => {
    const runId = store.createRun("/p", title)
    say(runId, { type: "agent.spawned", data: spawned("a", "lead", { isOrchestrator: true }) } as AgentEvent)
    say(runId, { type: "turn.started", data: { turnId: "t", prompt: title } } as AgentEvent)
    for (const text of texts) say(runId, { type: "message.completed", data: { messageId: text.slice(0, 9), role: "assistant", text } } as unknown as AgentEvent)
    return runId
  }
  const rt = { store, runId: "", state: new RunState() } as unknown as Runtime
  return { store, say, chat, rt, open: (runId: string) => Object.assign(rt, { runId }) }
}

test("usage per day covers every chat, counts a conversation in parts once, and reads new events after it was kept", async () => {
  const p = project()
  const spend = (runId: string, usd: number) => p.say(runId, { type: "usage.updated", data: used(100, 0, usd) } as AgentEvent)
  const old = p.chat("Old chat")
  spend(old, 2)
  const first = p.chat("Part one")
  spend(first, 1)
  const now = p.chat("Part two")
  spend(now, 0.5)
  p.open(now)
  p.store.resumeLinks = () => [{ runId: now, from: first }] as ReturnType<EventStore["resumeLinks"]>
  const r = await webUsage(p.rt, 7)
  expect(r.days).toHaveLength(7)
  expect(r.days.at(-1)).toMatchObject({ day: dayOf(Date.now()), cost: 3.5, tokens: 300, chats: 2 })
  // this chat: both its parts, not the other one
  expect(r.agents.map((a) => [a.name, a.cost])).toEqual([["lead", 1.5]])
  spend(old, 3)
  expect((await webUsage(p.rt, 7)).days.at(-1)?.cost).toBe(4.5)
  expect((await webUsage(p.rt, 9999)).days).toHaveLength(90)
  expect((await webUsage(p.rt, Number.NaN)).days).toHaveLength(30)
})

test("a turn cut off by a crash counts up to the agent's last tool call, not to the restart that noted it", async () => {
  const p = project()
  try {
    const at = (min: number) => setSystemTime(new Date(noon + min * MIN))
    at(0)
    const run = p.chat("Crashed")
    p.open(run)
    at(20)
    p.say(run, { type: "tool.started", data: { toolCallId: "t", title: "Run", kind: "execute" } } as unknown as AgentEvent)
    at(200)
    p.store.append(run, { type: "run.resumed", data: { cwd: "/p" } } as AgentEvent, { trusted: true })
    p.say(run, { type: "agent.exited", data: { code: null, reason: "daemon restarted" } } as AgentEvent)
    const r = await webUsage(p.rt, 7)
    expect(r.agents.map((a) => a.ms)).toEqual([20 * MIN])
  } finally {
    setSystemTime()
  }
})

// put together at runtime, so scanners don't take the fixture for a real one
const SECRET = ["sk-ant-", "api03-", "Vw1Xy2Za3Bc4De5Fg6Hi7Jk8Lm9No0Pq"].join("")

describe("search", () => {
  test("every word in one message, any case, by whom and to whom; the open chat says so", async () => {
    const p = project()
    const old = p.chat("Why does the billing page flicker", ["The Table redraws on every keystroke.", "Nothing else redraws."])
    p.open(p.chat("Something else"))
    const r = await searchChats(p.rt, "  TABLE keystroke ", false)
    expect(r.results).toHaveLength(1)
    expect(r.results[0]).toMatchObject({ runId: old, matches: [{ agent: "lead", lead: true, text: "The Table redraws on every keystroke." }] })
    expect(r.results[0]?.matches[0]?.to).toBeUndefined()
    // the words are in two different messages
    expect((await searchChats(p.rt, "keystroke nothing", false)).results).toEqual([])
    const mine = (await searchChats(p.rt, "something", false)).results[0]
    expect(mine).toMatchObject({ current: true, matches: [{ to: true, text: "Something else" }] })
    // one letter would match everything; wildcards are only letters
    expect((await searchChats(p.rt, "t", false)).results).toEqual([])
    expect((await searchChats(p.rt, "%%", false)).results).toEqual([])
  })

  test("a queued message is found by its last words, and not at all once it was withdrawn", async () => {
    const p = project()
    const run = p.chat("Queue")
    p.open(run)
    const queue = (inputId: string, text: string) => p.say(run, { type: "input.pending", data: { inputId, text, mode: "queue" } } as AgentEvent)
    queue("i1", "rename the walrus")
    p.say(run, { type: "input.updated", data: { inputId: "i1", text: "rename the otter" } } as AgentEvent)
    // only how it is sent changed: its words are still these
    p.say(run, { type: "input.updated", data: { inputId: "i1", mode: "steer" } } as AgentEvent)
    queue("i2", "delete the badger")
    p.say(run, { type: "input.cancelled", data: { inputId: "i2" } } as AgentEvent)
    queue("i3", "feed the heron")
    const found = async (q: string) => (await searchChats(p.rt, q, false)).results.flatMap((r) => r.matches.map((m) => m.text))
    expect(await found("walrus")).toEqual([])
    expect(await found("otter")).toEqual(["rename the otter"])
    expect(await found("badger")).toEqual([])
    expect(await found("heron")).toEqual(["feed the heron"])
  })

  test("a secret is masked in what it finds, and searching for one doesn't confirm it", async () => {
    const p = project()
    p.open(p.chat("Set up the key", [`The deploy key is ${SECRET} for now.`]))
    const r = await searchChats(p.rt, "deploy key", false)
    expect(r.results).toHaveLength(1)
    expect(JSON.stringify(r)).not.toContain(SECRET.slice(8, 24))
    for (const probe of [SECRET, SECRET.slice(0, 20), SECRET.slice(-8)]) expect((await searchChats(p.rt, probe, false)).results).toEqual([])
  })

  test("streamer mode masks what would show who you are, before it matches", async () => {
    const p = project()
    p.open(p.chat("Mail", ["Write to someone@example.com about the invoice."]))
    expect(JSON.stringify(await searchChats(p.rt, "invoice", false))).toContain("someone@example.com")
    expect(JSON.stringify(await searchChats(p.rt, "invoice", true))).not.toContain("someone@example.com")
    expect((await searchChats(p.rt, "someone@example", true)).results).toEqual([])
  })

  test("it stops at a number of chats and of matches, and says there is more", async () => {
    const p = project()
    for (let i = 0; i < SEARCH_CHATS + 3; i++) p.chat(`Chat ${i}`, ["alpha one", "alpha two", "alpha three", "alpha four"])
    p.open(p.chat("Now"))
    const r = await searchChats(p.rt, "alpha", false)
    expect(r.results).toHaveLength(SEARCH_CHATS)
    expect(r.partial).toBe(true)
    expect(r.results[0]).toMatchObject({ title: `Chat ${SEARCH_CHATS + 2}`, more: true })
    expect(r.results[0]?.matches).toHaveLength(SEARCH_MATCHES)
    expect(r.results[0]?.matches[0]?.text).toBe("alpha four")
  })

  test("a result is a short line around the words", () => {
    const text = `${"before ".repeat(60)}needle${" after".repeat(60)}`
    const s = snippet(text, text.indexOf("needle"))
    expect(s).toMatch(/^…before .*needle after.* after…$/)
    expect(s.length).toBeLessThan(300)
    expect(snippet("needle\n  first", 0)).toBe("needle first")
  })
})

describe("routes", () => {
  let d: Daemon
  let web: RemoteServer
  beforeAll(async () => {
    process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
    process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
    const root = mkdtempSync(join(tmpdir(), "baton-insight-"))
    d = await startDaemon({
      projectRoot: root,
      ephemeral: true,
      socketPath: join(root, "s.sock"),
      overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
    })
    const c = await BatonClient.open(d.socketPath)
    await c.call("agents.detect", {})
    c.close()
    web = ensureRemote(d.runtime)
  }, 60_000)
  afterAll(async () => {
    stopRemote(d.runtime)
    await d?.stop()
  })
  const get = (path: string, key?: string) =>
    fetch(`http://127.0.0.1:${web.port}${path}`, key ? { headers: { Authorization: `Bearer ${key}` } } : {}).then(async (r) => ({
      status: r.status,
      body: (await r.json()) as any,
    }))

  test("usage and search answer with a key only (share links are refused with every other route, remote-share.test.ts)", async () => {
    const key = remoteSecrets(d.runtime.projectRoot).token
    expect((await get("/api/usage")).status).toBe(401)
    expect((await get("/api/search?q=hello")).status).toBe(401)
    const usage = await get("/api/usage?days=7", key)
    expect(usage.status).toBe(200)
    expect(usage.body.days).toHaveLength(7)
    expect((await get("/api/search?q=nobody%20said%20this", key)).body).toEqual({ results: [] })
  })

  test("the manifest needs no key (browsers ask for it without one) and says nothing about the project; its icons are there", async () => {
    const m = await get("/manifest.webmanifest")
    expect(m.status).toBe(200)
    expect(m.body).toMatchObject({ name: "Baton", display: "standalone", background_color: "#000000" })
    expect(JSON.stringify(m.body)).not.toContain("baton-insight-")
    for (const i of m.body.icons as { src: string; type: string }[]) {
      const r = await fetch(`http://127.0.0.1:${web.port}${i.src}`)
      expect([i.src, r.status, r.headers.get("content-type")]).toEqual([i.src, 200, i.type])
    }
  })
})
