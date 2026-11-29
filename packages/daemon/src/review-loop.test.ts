import { afterEach, describe, expect, test } from "bun:test"
import { mockAdapter } from "@batonsh/adapter-mock"
import { historyBlock, verdictInText } from "./review-loop.ts"
import type { Runtime } from "./runtime.ts"
import { endTurn, type Harness, harness, leadSaw } from "./testing.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

function reviewerOf(h: Harness, authorId: string) {
  const id = h.rt.reviewLoops.get(authorId)?.reviewer as string
  const a = h.rt.agents.get(id)
  if (!a) throw new Error("no reviewer yet")
  return a
}

async function start(h: Harness, review?: boolean) {
  runtimes.push(h.rt)
  const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
  const w = await h.rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "build it", ...(review === undefined ? {} : { review }) })
  return { lead, w }
}

const count = (s: string, sub: string) => s.split(sub).length - 1

describe("review loop", () => {
  test("changes requested go back to the author until the reviewer approves; the lead gets one combined result", async () => {
    const h = harness({ workspace: { isolation: "shared", reviewer: "fake2" } })
    const { w } = await start(h, true)
    endTurn(h.fake("w"), "Implemented the parser.")
    await Bun.sleep(40)
    const rev = reviewerOf(h, w.agentId)
    expect(rev.info.adapter).toBe("fake2")
    expect(rev.info.role).toBe("reviewer")
    expect(h.fake(rev.info.name).prompts[0]?.text).toContain("review round 1 of at most 3")
    expect(leadSaw(h.rt, h.sessions)).not.toContain("result ok")

    h.rt.collab.submitReview(rev.info.agentId, "changes_requested", "- handle the empty input case")
    endTurn(h.fake(rev.info.name), "Reviewed.")
    await Bun.sleep(30)
    const authorPrompts = h
      .fake("w")
      .prompts.map((p) => p.text)
      .join("\n")
    expect(authorPrompts).toContain("Review round 1/3")
    expect(authorPrompts).toContain("handle the empty input case")
    expect(leadSaw(h.rt, h.sessions)).not.toContain("result ok")

    endTurn(h.fake("w"), "Handled empty input; tests pass.")
    await Bun.sleep(40)
    // the same reviewer, round 2, told what it asked for last time
    expect(reviewerOf(h, w.agentId).info.agentId).toBe(rev.info.agentId)
    const second = h.fake(rev.info.name).prompts.at(-1)?.text ?? ""
    expect(second).toContain("review round 2 of at most 3")
    expect(second).toContain("handle the empty input case")

    h.rt.collab.submitReview(rev.info.agentId, "approve", "looks right")
    endTurn(h.fake(rev.info.name), "Approved.")
    await Bun.sleep(40)
    const saw = leadSaw(h.rt, h.sessions)
    expect(count(saw, "result ok")).toBe(1)
    expect(saw).toContain("Review loop: APPROVED in round 2/3")
    expect(saw).toContain("round 1 · ")
    expect(saw).toContain("changes requested — - handle the empty input case")
    expect(saw).toContain("Handled empty input; tests pass.")
    expect(saw).not.toContain("Implemented the parser.")
    expect(h.rt.reviewLoops.get(w.agentId)).toBeUndefined()
    // the reviewer the loop started is stopped; no stray "review did not happen"
    await Bun.sleep(30)
    expect(h.rt.agents.get(rev.info.agentId)?.closing).toBe(true)
    expect(saw).not.toContain("did NOT happen")
  })

  test("workspace.review_loop in the config turns it on; max_rounds caps it (NOT APPROVED)", async () => {
    const h = harness({ workspace: { isolation: "shared", reviewer: "fake2" } }, { toml: "[workspace.review_loop]\nmax_rounds = 2\n" })
    const { w } = await start(h)
    for (let round = 1; round <= 2; round++) {
      endTurn(h.fake("w"), `attempt ${round}`)
      await Bun.sleep(40)
      const rev = reviewerOf(h, w.agentId)
      h.rt.collab.submitReview(rev.info.agentId, "changes_requested", `still wrong ${round}`)
      endTurn(h.fake(rev.info.name), "Reviewed.")
      await Bun.sleep(30)
    }
    const saw = leadSaw(h.rt, h.sessions)
    expect(saw).toContain("NOT APPROVED")
    expect(saw).toContain("max 2")
    expect(saw).toContain("still wrong 1")
    expect(saw).toContain("still wrong 2")
    expect(saw).toContain("attempt 2")
    expect(count(saw, "result ok")).toBe(1)
  })

  test("review: false opts a worker out of a configured loop", async () => {
    const h = harness({}, { toml: "[workspace]\nreview_loop = { max_rounds = 3 }\n" })
    await start(h, false)
    endTurn(h.fake("w"), "Done.")
    await Bun.sleep(30)
    expect(leadSaw(h.rt, h.sessions)).toContain("result ok")
  })

  test("a reviewer that ends without a verdict is reminded once; a verdict in its text counts", async () => {
    const h = harness({ workspace: { isolation: "shared", reviewer: "fake2" } })
    const { w } = await start(h, true)
    endTurn(h.fake("w"), "Done.")
    await Bun.sleep(40)
    const rev = reviewerOf(h, w.agentId)
    endTurn(h.fake(rev.info.name), "I looked at it.")
    await Bun.sleep(30)
    expect(h.fake(rev.info.name).prompts.at(-1)?.text).toContain("without a verdict")
    endTurn(h.fake(rev.info.name), "Verdict: APPROVED — clean change.")
    await Bun.sleep(40)
    expect(leadSaw(h.rt, h.sessions)).toContain("Review loop: APPROVED in round 1/3")
  })

  test("a reviewer that exits while idle ends the loop: the lead still gets the author's result", async () => {
    const h = harness({ workspace: { isolation: "shared", reviewer: "fake2" } })
    const { w } = await start(h, true)
    endTurn(h.fake("w"), "Built the thing.")
    await Bun.sleep(40)
    const rev = reviewerOf(h, w.agentId)
    // between turns (no turn of its own to report through), then its process goes away
    rev.busy = false
    h.fake(rev.info.name).emit({ type: "agent.exited", data: { code: 1, reason: "crashed" } })
    await Bun.sleep(40)
    expect(h.rt.reviewLoops.get(w.agentId)).toBeUndefined()
    const saw = leadSaw(h.rt, h.sessions)
    expect(saw).toContain("NO VERDICT")
    expect(saw).toContain("the reviewer exited (crashed)")
    expect(saw).toContain("Built the thing.")
  })

  test("no verdict twice → the lead gets the result marked NO VERDICT", async () => {
    const h = harness({ workspace: { isolation: "shared", reviewer: "fake2" } })
    const { w } = await start(h, true)
    endTurn(h.fake("w"), "Done.")
    await Bun.sleep(40)
    const rev = reviewerOf(h, w.agentId)
    endTurn(h.fake(rev.info.name), "Hmm.")
    await Bun.sleep(30)
    endTurn(h.fake(rev.info.name), "Still thinking.")
    await Bun.sleep(40)
    const saw = leadSaw(h.rt, h.sessions)
    expect(saw).toContain("NO VERDICT")
    expect(saw).toContain("Done.")
  })

  test("no other vendor: the reviewer runs the author's adapter on a different model", async () => {
    const h = harness()
    runtimes.push(h.rt)
    h.rt.registry.register({
      ...(h.rt.registry.get("fake") as NonNullable<ReturnType<typeof h.rt.registry.get>>),
      id: "fakem",
      capabilities: () => ({ ...(h.rt.registry.get("fake") as NonNullable<ReturnType<typeof h.rt.registry.get>>).capabilities(), models: ["small", "big"] }),
    })
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    const w = await h.rt.spawn({ adapter: "fakem", name: "w", model: "small", parentId: lead.agentId, prompt: "x", review: true })
    endTurn(h.fake("w"), "Done.")
    await Bun.sleep(40)
    const rev = reviewerOf(h, w.agentId)
    expect(rev.info.adapter).toBe("fakem")
    expect(rev.info.model).toBe("big")
  })

  test("with the mock adapter as author: its own finished turn starts the loop", async () => {
    const h = harness({ workspace: { isolation: "shared", reviewer: "fake2" } })
    runtimes.push(h.rt)
    h.rt.registry.register(mockAdapter)
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    const w = await h.rt.spawn({
      adapter: "mock",
      name: "m",
      parentId: lead.agentId,
      prompt: "fix the typo",
      review: true,
      options: { speed: 0, steps: ["read", "edit"] },
    })
    let rev: ReturnType<typeof reviewerOf> | undefined
    for (let i = 0; i < 100 && !rev; i++) {
      await Bun.sleep(20)
      rev = h.rt.reviewLoops.get(w.agentId)?.reviewer ? reviewerOf(h, w.agentId) : undefined
    }
    expect(rev?.info.role).toBe("reviewer")
    h.rt.collab.submitReview(rev?.info.agentId as string, "approve", "fine")
    await Bun.sleep(40)
    expect(leadSaw(h.rt, h.sessions)).toContain("Review loop: APPROVED in round 1/3")
  })

  test("a failed author turn ends the loop and passes the failure through", async () => {
    const h = harness({ workspace: { isolation: "shared", reviewer: "fake2" } })
    const { w } = await start(h, true)
    h.fake("w").emit({ type: "agent.exited", data: { code: 1, reason: "crashed" } })
    await Bun.sleep(40)
    expect(leadSaw(h.rt, h.sessions)).toContain("result failed")
    expect(h.rt.reviewLoops.get(w.agentId)).toBeUndefined()
  })
})

describe("review loop helpers", () => {
  test("verdictInText", () => {
    expect(verdictInText("Verdict: approve")).toBe("approve")
    expect(verdictInText("LGTM, ship it")).toBe("approve")
    expect(verdictInText("Verdict: changes requested — fix x")).toBe("changes_requested")
    expect(verdictInText("I looked around.")).toBeUndefined()
    // a negated request is not one
    expect(verdictInText("No changes requested. Verdict: APPROVED")).toBe("approve")
    expect(verdictInText("I'm not requesting changes — APPROVED")).toBe("approve")
    expect(verdictInText("No further changes needed. LGTM")).toBe("approve")
    expect(verdictInText("No changes requested on the parser, but changes requested on the CLI.")).toBe("changes_requested")
  })

  test("historyBlock", () => {
    const b = historyBlock(
      [
        { round: 1, reviewer: "codex-1", verdict: "changes_requested", notes: "fix x" },
        { round: 2, reviewer: "codex-1", verdict: "approve", notes: "" },
      ],
      3,
      "approved",
    )
    expect(b).toContain("APPROVED in round 2/3")
    expect(b).toContain("- round 1 · codex-1: changes requested — fix x")
    expect(b).toContain("- round 2 · codex-1: approved")
  })
})
