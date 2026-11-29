import { expect, test } from "bun:test"
import { EventStore, RunState } from "./index.ts"

function setup() {
  const s = new EventStore()
  const run = s.createRun("/tmp")
  const st = new RunState()
  s.subscribe((e) => st.apply(e))
  s.append(run, { type: "agent.spawned", data: { agentId: "a", name: "w", adapter: "mock", cwd: "/tmp" } }, { agentId: "a" })
  const plan = (entries: { content: string; status: "pending" | "in_progress" | "completed" }[]) =>
    s.append(run, { type: "plan.updated", data: { entries } }, { agentId: "a" })
  const note = (text: string) => s.append(run, { type: "log", data: { level: "info", message: text } }, { agentId: "a" })
  return { s, run, st, plan, note }
}

test("plan.updated keeps the entries on the agent and puts a todo item in its feed", () => {
  const { st, plan } = setup()
  plan([
    { content: "Read config", status: "completed" },
    { content: "Fix redirect", status: "in_progress" },
    { content: "Add test", status: "pending" },
  ])
  const a = st.agents.get("a")!
  expect(a.planEntries?.map((e) => e.content)).toEqual(["Read config", "Fix redirect", "Add test"])
  expect(a.progress).toBeCloseTo(1 / 3)
  const todos = st.feed("a").items.filter((i) => i.kind === "todo")
  expect(todos).toHaveLength(1)
  expect(todos[0]).toMatchObject({ kind: "todo", entries: [{ status: "completed" }, { status: "in_progress" }, { status: "pending" }] })
})

test("back-to-back updates edit the latest list; an unchanged list adds nothing; later ones add a new item", () => {
  const { st, plan, s, run } = setup()
  plan([{ content: "one", status: "in_progress" }])
  plan([{ content: "one", status: "completed" }])
  plan([{ content: "one", status: "completed" }])
  expect(st.feed("a").items.filter((i) => i.kind === "todo")).toHaveLength(1)
  s.append(run, { type: "message.completed", data: { messageId: "m1", role: "assistant", text: "done one" } }, { agentId: "a" })
  plan([
    { content: "one", status: "completed" },
    { content: "two", status: "in_progress" },
  ])
  const todos = st.feed("a").items.filter((i) => i.kind === "todo")
  expect(todos).toHaveLength(2)
  expect(st.agents.get("a")?.planEntries).toHaveLength(2)
  // an empty plan clears the list
  plan([])
  expect(st.agents.get("a")?.planEntries).toBeUndefined()
})

test("usage.updated keeps the reported context window and its share", () => {
  const { st, s, run } = setup()
  s.append(
    run,
    { type: "usage.updated", data: { input: 50_000, cachedInput: 0, output: 10, reasoning: 0, contextTokens: 124_000, contextLimit: 200_000 } },
    { agentId: "a" },
  )
  expect(st.agents.get("a")?.usage).toMatchObject({ contextTokens: 124_000, contextLimit: 200_000, contextPct: 62 })
  // a later update without context numbers keeps the last known ones
  s.append(run, { type: "usage.updated", data: { input: 60_000, cachedInput: 0, output: 20, reasoning: 0 } }, { agentId: "a" })
  expect(st.agents.get("a")?.usage.contextPct).toBe(62)
})

test("agent.checkpoint: the latest one on the agent; the agent's own ones in its feed, Baton's automatic ones not", () => {
  const { st, s, run } = setup()
  s.append(run, { type: "agent.checkpoint", data: { note: "(automatic)\n\nTodo: x", auto: true, reason: "interval" } }, { agentId: "a" })
  expect(st.agents.get("a")?.checkpoint).toMatchObject({ auto: true, note: "(automatic)\n\nTodo: x" })
  expect(st.feed("a").items.some((i) => i.kind === "note")).toBe(false)
  s.append(run, { type: "agent.checkpoint", data: { note: "Goal: fix it\nNext: test" } }, { agentId: "a" })
  const cp = st.agents.get("a")?.checkpoint
  expect(cp?.auto).toBeUndefined()
  expect(cp?.note).toContain("Goal: fix it")
  expect(
    st
      .feed("a")
      .items.filter((i) => i.kind === "note")
      .map((i) => (i as { text: string }).text),
  ).toEqual(["checkpoint: Goal: fix it"])
})
