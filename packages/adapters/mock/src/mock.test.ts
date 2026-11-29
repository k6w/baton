import { expect, test } from "bun:test"
import type { AgentEvent, SessionConfig } from "@batonsh/protocol"
import { mockAdapter } from "./index.ts"

const cfg = { agentId: "a", name: "w", cwd: "/tmp", mcpServers: [], approval: "yolo", options: { steps: ["read", "exec", "edit"] } } as unknown as SessionConfig

test("close stops the running turn: no events after agent.exited, exited exactly once", async () => {
  const events: AgentEvent[] = []
  const ac = new AbortController()
  const s = await mockAdapter.start(cfg, { emit: (e: AgentEvent) => events.push(e), log: () => {}, signal: ac.signal } as never)
  await s.prompt({ text: "do it" })
  await s.prompt({ text: "queued" })
  await Bun.sleep(100)
  await s.close()
  ac.abort()
  await s.close()
  await expect(s.prompt({ text: "again" })).rejects.toThrow()
  const atClose = events.length
  await Bun.sleep(1500)
  expect(events.length).toBe(atClose)
  expect(events.at(-1)?.type).toBe("agent.exited")
  expect(events.at(-2)?.type).toBe("turn.interrupted")
  expect(events.filter((e) => e.type === "agent.exited")).toHaveLength(1)
  expect(events.filter((e) => e.type === "turn.started")).toHaveLength(1)
})

test("showcase: named todos, a context reading and a code block in the closing reply", async () => {
  const events: AgentEvent[] = []
  const done = Promise.withResolvers<void>()
  const showcase = { ...cfg, options: { steps: ["read", "edit", "exec"], speed: 0, showcase: true } } as unknown as SessionConfig
  const s = await mockAdapter.start(showcase, {
    emit: (e: AgentEvent) => {
      events.push(e)
      if (e.type === "turn.completed") done.resolve()
    },
    log: () => {},
    signal: new AbortController().signal,
  } as never)
  await s.prompt({ text: "fix the login redirect" })
  await done.promise
  const plans = events.flatMap((e) => (e.type === "plan.updated" ? [e.data.entries.map((x) => x.content)] : []))
  expect(plans[0]).toHaveLength(3)
  expect(plans[0]?.some((c) => /^step \d/.test(c))).toBe(false)
  const usage = events.findLast((e) => e.type === "usage.updated")
  expect(usage?.type === "usage.updated" && usage.data.contextLimit).toBe(200_000)
  const last = events.findLast((e) => e.type === "message.completed")
  expect(last?.type === "message.completed" && last.data.text).toContain("```")
  await s.close()
})

test("without showcase the todo list keeps its plain step names", async () => {
  const events: AgentEvent[] = []
  const done = Promise.withResolvers<void>()
  const plain = { ...cfg, options: { steps: ["read"], speed: 0 } } as unknown as SessionConfig
  const s = await mockAdapter.start(plain, {
    emit: (e: AgentEvent) => {
      events.push(e)
      if (e.type === "turn.completed") done.resolve()
    },
    log: () => {},
    signal: new AbortController().signal,
  } as never)
  await s.prompt({ text: "go" })
  await done.promise
  const plan = events.find((e) => e.type === "plan.updated")
  expect(plan?.type === "plan.updated" && plan.data.entries[0]?.content).toBe("step 1")
  expect(events.some((e) => e.type === "usage.updated" && e.data.contextLimit !== undefined)).toBe(false)
  await s.close()
})

test("interrupt ends a slow turn right away, not when its pending delay runs out", async () => {
  const events: AgentEvent[] = []
  const slow = { ...cfg, options: { steps: ["read", "exec", "edit"], speed: 500 } } as unknown as SessionConfig
  const s = await mockAdapter.start(slow, { emit: (e: AgentEvent) => events.push(e), log: () => {}, signal: new AbortController().signal } as never)
  await s.prompt({ text: "do it" })
  await Bun.sleep(50)
  const t0 = Date.now()
  await s.interrupt()
  while (!events.some((e) => e.type === "turn.interrupted") && Date.now() - t0 < 2000) await Bun.sleep(10)
  expect(events.some((e) => e.type === "turn.interrupted")).toBe(true)
  expect(Date.now() - t0).toBeLessThan(2000)
  // the abort doesn't leak into the next turn: it starts and runs at the normal pace
  await s.prompt({ text: "again" })
  await Bun.sleep(100)
  expect(events.filter((e) => e.type === "turn.started")).toHaveLength(2)
  expect(events.filter((e) => e.type === "turn.interrupted")).toHaveLength(1)
  await s.close()
})
