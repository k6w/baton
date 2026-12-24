import { expect, test } from "bun:test"
import { RunState } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { completedIn, slimPage } from "./slim-replay.ts"

const fold = (events: readonly BatonEvent[]) => {
  const st = new RunState()
  for (const e of events) st.apply(e)
  return st
}

/** Everything a client's state holds, but the change counters (they count events, for repaints). */
const view = (st: RunState) => {
  const { version: _v, agentVersions: _av, ...rest } = st as unknown as Record<string, unknown>
  return JSON.parse(JSON.stringify(rest, (_k, v) => (v instanceof Map ? [...v.entries()] : v instanceof Set ? [...v] : v)))
}

const slimmed = (events: readonly BatonEvent[], page: number, to = Number.POSITIVE_INFINITY) => {
  const st = fold(events)
  const opts = { to, completed: completedIn(events.filter((e) => e.seq <= to)) }
  const out: BatonEvent[] = []
  for (let i = 0; i < events.length; i += page) out.push(...slimPage(events.slice(i, i + page), st, opts))
  return out
}
const size = (events: readonly BatonEvent[]) => JSON.stringify(events).length

/** A run of agents that write, call tools, message each other, leave and come back, in an order picked by `seed`. */
function randomRun(seed: number, n: number): BatonEvent[] {
  let x = seed * 7919 + 1
  const rnd = (max: number) => {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    return Math.floor((x / 0x7fffffff) * max) % max
  }
  const out: BatonEvent[] = []
  const add = (type: string, data: unknown, agentId?: string) => {
    const seq = out.length + 1
    out.push({ id: `e${seq}`, seq, ts: 1_700_000_000_000 + seq * 3, runId: "r", type, data, ...(agentId ? { agentId } : {}) } as BatonEvent)
  }
  const agents = ["a", "b", "c"]
  const spawn = (id: string) => add("agent.spawned", { agentId: id, name: id, adapter: "mock", cwd: "/", isOrchestrator: id === "a" }, id)
  for (const id of agents) spawn(id)
  const open = new Map(agents.map((id) => [id, { msg: "", text: "", calls: [] as string[] }]))
  for (let i = 0; i < n; i++) {
    const id = agents[rnd(3)] as string
    const s = open.get(id)!
    const k = rnd(100)
    if (k < 45) {
      if (!s.msg) s.msg = `m${i}`
      const text = `${"word ".repeat(1 + rnd(4))}${i} `
      s.text += text
      add("message.delta", { messageId: s.msg, role: rnd(9) ? "assistant" : "thought", text }, id)
    } else if (k < 58 && s.msg) {
      // now and then a message goes on after it was completed, or is never completed
      if (rnd(10)) add("message.completed", { messageId: s.msg, role: "assistant", text: s.text }, id)
      if (rnd(12)) Object.assign(s, { msg: "", text: "" })
    } else if (k < 72) {
      const call = `c${i}`
      s.calls.push(call)
      add("tool.call", { toolCallId: call, kind: "execute", name: "Bash", title: `run ${i}`, status: "in_progress", rawInput: { command: `cmd ${i}` } }, id)
    } else if (k < 90 && s.calls.length) {
      const call = s.calls[rnd(s.calls.length)]
      const lines = Array.from({ length: rnd(30) }, (_, j) => ({ kind: ["add", "del", "context"][rnd(3)], text: `line ${i}.${j}` }))
      const parts = [
        { type: "terminal", output: `out ${i} `.repeat(rnd(200)), ...(rnd(2) ? { exitCode: rnd(3) } : {}) },
        { type: "text", text: `note ${i}\n`.repeat(rnd(9)) },
        { type: "diff", path: `f${rnd(3)}.ts`, lines, ...(rnd(4) ? {} : { added: 7, removed: 2 }) },
      ]
      const content = Array.from({ length: rnd(4) }, () => parts[rnd(3)])
      add(
        "tool.update",
        {
          toolCallId: call,
          ...(rnd(2) ? { status: "completed" } : {}),
          ...(rnd(8) ? {} : { summary: `sum ${i}` }),
          ...(content.length ? { content } : {}),
          rawOutput: "raw",
        },
        id,
      )
    } else if (k < 94) add("bus.message", { messageId: `b${i}`, from: id, to: agents[rnd(3)], body: `hi ${i}`, delivery: "queue" }, id)
    else if (k < 96) add("agent.attention", { reason: "stalled", detail: "quiet" }, id)
    else if (k < 98) add("usage.updated", { input: rnd(99), cachedInput: 0, output: rnd(99), reasoning: 0, costUsd: 0.01 }, id)
    else if (k === 98 && !rnd(4)) {
      add("agent.exited", { code: 0, reason: "closed" }, id)
      spawn(id)
    } else if (k === 99) {
      // a turn ends in the middle of a message: often nothing completes it any more
      add(rnd(2) ? "turn.interrupted" : "turn.completed", { turnId: `t${i}` }, id)
      if (rnd(3)) Object.assign(s, { msg: "", text: "" })
    } else add("log", { level: "info", message: `log ${i}` }, id)
  }
  return out
}

test("the state from the slimmed history is the one from the full history", () => {
  // the short runs keep every item, the long ones push most out of the feeds
  for (const [n, seeds] of [
    [400, 12],
    [6000, 4],
  ] as const)
    for (let seed = 1; seed <= seeds; seed++) {
      const events = randomRun(seed, n)
      const want = view(fold(events))
      for (const page of [events.length, 500, 37]) {
        const out = slimmed(events, page)
        expect(view(fold(out)), `seed ${seed}, ${n} events, pages of ${page}`).toEqual(want)
        expect(size(out)).toBeLessThan(size(events))
      }
    }
})

test("the last pages of a resumed run go out the same way: what the run went on with included", () => {
  const events = randomRun(3, 5000)
  const cut = 3000
  // attached at `cut`: what came after is news, sent as it is
  const out = slimmed(events, 500, cut)
  expect(out.filter((e) => e.seq > cut)).toEqual(events.filter((e) => e.seq > cut))
  expect(view(fold(out))).toEqual(view(fold(events)))
})

test("a huge output or diff goes out as the part the client keeps, with the counts of all of it", () => {
  const ev = (seq: number, type: string, data: unknown) => ({ id: `e${seq}`, seq, ts: seq, runId: "r", agentId: "a", type, data }) as BatonEvent
  const log = Array.from({ length: 9000 }, (_, i) => `row ${i}`).join("\n")
  const lines = Array.from({ length: 5000 }, (_, i) => ({ kind: i % 3 ? "add" : "del", text: `line ${i}` }))
  const call = (seq: number, toolCallId: string) => ev(seq, "tool.call", { toolCallId, kind: "execute", name: "Bash", title: "x", status: "in_progress" })
  const events = [
    ev(1, "agent.spawned", { agentId: "a", name: "a", adapter: "mock", cwd: "/" }),
    call(2, "c1"),
    ev(3, "tool.update", { toolCallId: "c1", content: [{ type: "terminal", output: log, exitCode: 0 }] }),
    call(4, "c2"),
    ev(5, "tool.update", { toolCallId: "c2", content: [{ type: "text", text: "before " }] }),
    ev(6, "tool.update", { toolCallId: "c2", content: [{ type: "text", text: log }] }),
    call(7, "c3"),
    ev(8, "tool.update", { toolCallId: "c3", content: [{ type: "diff", path: "f.ts", lines }] }),
  ]
  const out = slimmed(events, 100)
  expect(view(fold(out))).toEqual(view(fold(events)))
  expect(size(out)).toBeLessThan(size(events) * 0.7)
})

test("a message cut off by the end of its turn keeps all its text", () => {
  for (const end of ["turn.interrupted", "turn.completed"]) {
    const ev = (seq: number, type: string, data: unknown) => ({ id: `e${seq}`, seq, ts: seq, runId: "r", agentId: "a", type, data }) as BatonEvent
    const events = [
      ev(1, "agent.spawned", { agentId: "a", name: "a", adapter: "mock", cwd: "/" }),
      ...["one ", "two ", "three"].map((text, i) => ev(2 + i, "message.delta", { messageId: "m", role: "assistant", text })),
      ev(5, end, { turnId: "t" }),
    ]
    expect(view(fold(slimmed(events, 100)))).toEqual(view(fold(events)))
  }
})

test("a finished message is sent without its tokens, one still being written with all of them", () => {
  const ev = (seq: number, type: string, data: unknown) => ({ id: `e${seq}`, seq, ts: seq, runId: "r", agentId: "a", type, data }) as BatonEvent
  const d = (seq: number, messageId: string, text: string) => ev(seq, "message.delta", { messageId, role: "assistant", text })
  const events = [
    ev(1, "agent.spawned", { agentId: "a", name: "a", adapter: "mock", cwd: "/" }),
    d(2, "m1", "one "),
    d(3, "m1", "two "),
    d(4, "m1", "three"),
    ev(5, "message.completed", { messageId: "m1", role: "assistant", text: "one two three" }),
    d(6, "m2", "still "),
    d(7, "m2", "going "),
    d(8, "m2", "on"),
  ]
  expect(slimmed(events, 100).map((e) => e.seq)).toEqual([1, 2, 5, 6, 7, 8])
})
