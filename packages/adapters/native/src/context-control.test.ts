import "./testing/env.ts"
import { afterAll, describe, expect, test } from "bun:test"
import type { AgentEvent, SessionConfig } from "@batonsh/protocol"
import { tempWorkspace } from "../../testkit/src/index.ts"
import { nativeAdapter } from "./index.ts"
import { contentText, type FakeLLM, type FakeRequest, type FakeScript, fakeLLM } from "./testing/fake-llm.ts"

const servers: { stop(): void }[] = []
afterAll(() => {
  for (const s of servers) s.stop()
})
function llm(script: FakeScript): FakeLLM {
  const s = fakeLLM(script)
  servers.push(s)
  return s
}
const texts = (req: FakeRequest | undefined) => (req?.body.messages ?? []).map((m) => contentText(m.content))
const isCompaction = (r: FakeRequest) => contentText(r.body.messages[0]?.content).includes("You are compacting the conversation history")

async function start(fake: FakeLLM) {
  const events: AgentEvent[] = []
  const cfg: SessionConfig = {
    agentId: "a",
    name: "w",
    mcpServers: [],
    approval: "yolo",
    model: "m",
    cwd: tempWorkspace({ "a.txt": "A\n" }),
    provider: { id: "fake", kind: "openai-compatible", baseUrl: fake.baseUrl },
    options: { contextTokens: 100_000 },
  }
  const session = await nativeAdapter.start(cfg, { emit: (e) => events.push(e), log: () => {}, signal: new AbortController().signal })
  const turns = async (n: number) => {
    const end = Date.now() + 10_000
    while (Date.now() < end && events.filter((e) => e.type === "turn.completed").length < n) await Bun.sleep(20)
    expect(events.filter((e) => e.type === "turn.completed").length).toBeGreaterThanOrEqual(n)
  }
  return { session, events, turns }
}

describe("native /compact and /clear", () => {
  test("compact summarises on request, with the user's focus, and the next turn sees the summary", async () => {
    const fake = llm((r) =>
      isCompaction(r) ? { text: "SUMMARY-OF-WORK", usage: { prompt: 50, completion: 5 } } : { text: "ok", usage: { prompt: 500, completion: 5 } },
    )
    const s = await start(fake)
    try {
      for (const p of ["FIRST TASK", "second", "third"]) {
        await s.session.prompt({ text: p })
        await s.turns(["FIRST TASK", "second", "third"].indexOf(p) + 1)
      }
      await s.session.compact!("the API notes")
      const c = fake.requests.filter(isCompaction)
      expect(c).toHaveLength(1)
      expect(contentText(c[0]?.body.messages[0]?.content)).toContain("focus on: the API notes")
      await s.session.prompt({ text: "after" })
      await s.turns(4)
      const t = texts(fake.requests.at(-1))
      expect(t[1]).toBe("FIRST TASK")
      expect(t.join("\n")).toContain("SUMMARY-OF-WORK")
      expect(t.join("\n")).not.toContain("second")
    } finally {
      await s.session.close()
    }
  })

  test("compact on a short conversation says there is nothing to compact", async () => {
    const s = await start(llm(() => ({ text: "ok" })))
    try {
      await expect(s.session.compact!()).rejects.toThrow(/nothing to compact/)
    } finally {
      await s.session.close()
    }
  })

  test("clear starts an empty conversation under a new session id and reports an empty context", async () => {
    const fake = llm(() => ({ text: "ok", usage: { prompt: 700, completion: 5 } }))
    const s = await start(fake)
    try {
      await s.session.prompt({ text: "OLD TASK" })
      await s.turns(1)
      const before = s.session.resumeId()
      await s.session.clear!()
      expect(s.session.resumeId()).not.toBe(before)
      expect(s.events.some((e) => e.type === "agent.session" && e.data.sessionId === s.session.resumeId())).toBe(true)
      const u = s.events.filter((e) => e.type === "usage.updated").at(-1)
      expect(u?.type === "usage.updated" && u.data.contextTokens).toBe(0)
      await s.session.prompt({ text: "NEW TASK" })
      await s.turns(2)
      const t = texts(fake.requests.at(-1))
      expect(t.join("\n")).toContain("NEW TASK")
      expect(t.join("\n")).not.toContain("OLD TASK")
    } finally {
      await s.session.close()
    }
  })
})
