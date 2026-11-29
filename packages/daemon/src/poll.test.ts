import { afterEach, describe, expect, test } from "bun:test"
import { handleInput, parseAskAll } from "./input.ts"
import { formatPoll, pollTeam, startPoll } from "./poll.ts"
import type { Runtime } from "./runtime.ts"
import { endTurn, type FakeSession, harness } from "./testing.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

/** Each fake answers every poll prompt with "<name> says: …" right away. */
const answering = (input: { text: string }, s: FakeSession) => {
  if (input.text.includes("[poll from")) endTurn(s, `${s.cfg.name} says: use option ${s.cfg.name.length % 2 ? "A" : "B"}`)
}

describe("poll the team", () => {
  test("asks every live worker (not the lead) and returns their answers side by side", async () => {
    const h = harness({}, { onPrompt: answering })
    runtimes.push(h.rt)
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", name: "ann" })
    await h.rt.spawn({ adapter: "fake2", name: "bo", model: "big" })
    const r = await pollTeam(h.rt, { question: "zod or valibot?", from: lead.agentId, timeoutMs: 5000 })
    expect(r.answers.map((a) => a.agent)).toEqual(["ann", "bo"])
    expect(r.answers.every((a) => a.status === "answered")).toBe(true)
    expect(r.answers[0]?.text).toContain("ann says")
    const text = formatPoll(r)
    expect(text).toContain("## Poll: zod or valibot?")
    expect(text).toContain("| ann (fake) | ann says: use option A |")
    expect(text).toContain("### bo (fake2 · big)")
    // the prompt says it's read-only, and who asks
    expect(h.fake("ann").prompts[0]?.text).toContain("[poll from orchestrator] zod or valibot?")
    expect(h.fake("ann").prompts[0]?.text).toContain("read-only")
  })

  test("a busy worker answers after its current turn; its access is read-only only while answering", async () => {
    const h = harness()
    runtimes.push(h.rt)
    const w = await h.rt.spawn({ adapter: "fake", name: "w", prompt: "long task" })
    const poll = await startPoll(h.rt, { question: "ship it?", timeoutMs: 5000 })
    await Bun.sleep(10)
    // the current turn's text is not the answer
    endTurn(h.fake("w"), "finished the long task")
    await Bun.sleep(10)
    expect(h.fake("w").prompts.at(-1)?.text).toContain("ship it?")
    const decide = h.rt.policy.decide({ agentId: w.agentId, agentName: "w", adapter: "fake", title: "Edit(a.ts)", kind: "edit" })
    expect(decide).toBe("deny")
    endTurn(h.fake("w"), "yes, ship it")
    const r = await poll.done
    expect(r.answers[0]?.text).toBe("yes, ship it")
    expect(h.rt.policy.decide({ agentId: w.agentId, agentName: "w", adapter: "fake", title: "Edit(a.ts)", kind: "edit" })).not.toBe("deny")
  })

  test("fresh agents: started read-only for the poll, stopped afterwards", async () => {
    const h = harness({ defaults: { worker: "fake" } }, { onPrompt: answering })
    runtimes.push(h.rt)
    const r = await pollTeam(h.rt, { question: "root cause?", fresh: 2, adapters: ["fake", "fake2"], timeoutMs: 5000 })
    expect(r.answers.length).toBe(2)
    expect(r.answers.map((a) => a.adapter)).toEqual(["fake", "fake2"])
    await Bun.sleep(20)
    for (const a of h.rt.agents.values()) {
      expect(a.info.access).toBe("read-only")
      expect(a.closing).toBe(true)
    }
  })

  test("a spawn that fails partway: the fresh agents already started are stopped", async () => {
    const h = harness({ defaults: { worker: "fake" } }, { onPrompt: answering })
    runtimes.push(h.rt)
    const err = await startPoll(h.rt, { question: "root cause?", fresh: 3, adapters: ["fake", "fake2", "no-such-adapter"], timeoutMs: 5000 }).then(
      () => undefined,
      (e: Error) => e,
    )
    expect(err).toBeInstanceOf(Error)
    await Bun.sleep(20)
    const started = [...h.rt.agents.values()]
    expect(started.length).toBe(2)
    for (const a of started) expect(a.closing).toBe(true)
  })

  test("an agent that never answers is reported as no_answer at the timeout", async () => {
    const h = harness()
    runtimes.push(h.rt)
    await h.rt.spawn({ adapter: "fake", name: "quiet" })
    const r = await pollTeam(h.rt, { question: "hello?", timeoutMs: 60 })
    expect(r.answers[0]?.status).toBe("no_answer")
    expect(formatPoll(r)).toContain("(no answer")
  })

  test("/ask-all returns at once and posts the answers as a note when they are in", async () => {
    const h = harness({}, { onPrompt: answering })
    runtimes.push(h.rt)
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", name: "ann" })
    const res = await handleInput(h.rt, "/ask-all which db?")
    expect(res.command).toBe("ask-all")
    expect(res.routedTo).toEqual(["ann"])
    expect(res.output).toContain("asking ann")
    await Bun.sleep(40)
    const note = h.rt.store
      .query({ runId: h.rt.runId, types: ["orch.note"] })
      .find((e) => e.type === "orch.note" && e.data.text.startsWith("## Poll: which db?"))
    expect(note?.agentId).toBe(lead.agentId)
  })

  test("parseAskAll", () => {
    expect(parseAskAll("--fresh 2 --adapters claude,codex is it safe?".split(" "))).toEqual({
      question: "is it safe?",
      fresh: 2,
      adapters: ["claude", "codex"],
    })
    expect(parseAskAll("--agents @a,b why".split(" "))).toEqual({ question: "why", agents: ["a", "b"] })
  })
})
