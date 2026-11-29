import { afterEach, describe, expect, test } from "bun:test"
import { BackgroundJobs, looksPending, NUDGE, pendingWork } from "./background.ts"
import type { Runtime } from "./runtime.ts"
import { endTurn, harness, leadSaw } from "./testing.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

describe("looksPending", () => {
  test("spots a summary that is still waiting", () => {
    expect(looksPending("I started the suite. Waiting for the test run to finish.")).toBe(true)
    expect(looksPending("The build is still running in the background; I'll report once it finishes.")).toBe(true)
    expect(looksPending("Kicked off bun test in the background.")).toBe(true)
    expect(looksPending("I will report back when the CI checks complete.")).toBe(true)
    expect(looksPending("Tests are currently running.")).toBe(true)
  })

  test("leaves finished summaries alone", () => {
    expect(looksPending("Done. All 42 tests pass and tsc is clean.")).toBe(false)
    expect(looksPending("Fixed the typo in README.md.")).toBe(false)
    expect(looksPending("The server is running fine now after the fix.")).toBe(false)
    expect(looksPending("")).toBe(false)
  })

  test("only the end of a long summary counts", () => {
    expect(looksPending(`Waiting for the tests to finish… ${"x ".repeat(600)} Final: everything passes.`)).toBe(false)
  })
})

describe("BackgroundJobs", () => {
  test("a run_in_background call is open until its output shows an exit", () => {
    const j = new BackgroundJobs()
    j.call({ toolCallId: "c1", name: "Bash", rawInput: { command: "bun test", run_in_background: true } })
    j.update({ toolCallId: "c1", status: "completed", output: "Command running in background with ID: b42" })
    expect(j.size).toBe(1)
    // reading output while it runs keeps it open
    j.call({ toolCallId: "c2", name: "BashOutput", rawInput: { bash_id: "b42" } })
    j.update({ toolCallId: "c2", status: "completed", output: "<status>running</status>" })
    expect(j.size).toBe(1)
    j.call({ toolCallId: "c3", name: "BashOutput", rawInput: { bash_id: "b42" } })
    j.update({ toolCallId: "c3", status: "completed", output: "status: completed\nexit_code: 0" })
    expect(j.size).toBe(0)
  })

  test("a kill ends the job; a failed start never opens one", () => {
    const j = new BackgroundJobs()
    j.call({ toolCallId: "c1", name: "Bash", rawInput: { run_in_background: true } })
    j.update({ toolCallId: "c1", status: "completed", output: "background with ID: s1" })
    j.call({ toolCallId: "k", name: "KillShell", rawInput: { shell_id: "s1" } })
    j.update({ toolCallId: "k", status: "completed", output: "ok" })
    expect(j.size).toBe(0)
    j.call({ toolCallId: "c2", name: "Bash", rawInput: { run_in_background: true } })
    j.update({ toolCallId: "c2", status: "failed", output: "permission denied" })
    expect(j.size).toBe(0)
  })

  test("a count the adapter reports wins", () => {
    const j = new BackgroundJobs()
    j.reported = 2
    expect(j.size).toBe(2)
  })

  test("pendingWork: an open job plus a waity summary is pending; an open job with a final summary is not", () => {
    expect(pendingWork("Started the e2e run, it's still going.", 1).pending).toBe(true)
    expect(pendingWork("", 1).pending).toBe(true)
    expect(pendingWork("Done: dev server up, screenshots taken, all checks pass.", 1).pending).toBe(false)
    expect(pendingWork("Done.", 0).pending).toBe(false)
  })
})

describe("runtime: background-job awareness", () => {
  test("a worker that ends 'waiting for the tests' is nudged once, and its next real result goes to the lead", async () => {
    const h = harness()
    runtimes.push(h.rt)
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "work" })
    endTurn(h.fake("w"), "Ran bun test in the background. Waiting for the test run to finish.")
    await Bun.sleep(30)
    expect(leadSaw(h.rt, h.sessions)).not.toContain("result ok")
    expect(
      h
        .fake("w")
        .prompts.map((p) => p.text)
        .join("\n"),
    ).toContain(NUDGE)
    endTurn(h.fake("w"), "All 12 tests pass.")
    await Bun.sleep(30)
    const saw = leadSaw(h.rt, h.sessions)
    expect(saw).toContain("result ok")
    expect(saw).toContain("All 12 tests pass.")
    expect(saw).not.toContain("PROVISIONAL")
  })

  test("still waiting after the nudge → the result goes out marked provisional", async () => {
    const h = harness()
    runtimes.push(h.rt)
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "work" })
    endTurn(h.fake("w"), "Waiting for the build to finish.")
    await Bun.sleep(20)
    endTurn(h.fake("w"), "The build is still running.")
    await Bun.sleep(30)
    const saw = leadSaw(h.rt, h.sessions)
    expect(saw).toContain("result ok")
    expect(saw).toContain("PROVISIONAL")
    expect(h.rt.store.query({ runId: h.rt.runId }).some((e) => e.type === "orch.note" && /provisional/.test(e.data.text))).toBe(true)
    // only one nudge
    expect(h.fake("w").prompts.filter((p) => p.text.includes(NUDGE)).length).toBe(1)
  })

  test("an adapter-reported running background task holds the result even with a terse summary", async () => {
    const h = harness()
    runtimes.push(h.rt)
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "work" })
    endTurn(h.fake("w"), "", { background: 1 })
    await Bun.sleep(30)
    expect(leadSaw(h.rt, h.sessions)).not.toContain("result")
    expect(h.fake("w").prompts.at(-1)?.text).toContain(NUDGE)
  })

  test("workspace.background_nudge = false turns it off", async () => {
    const h = harness({}, { toml: "[workspace]\nbackground_nudge = false\n" })
    runtimes.push(h.rt)
    const lead = await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "work" })
    endTurn(h.fake("w"), "Waiting for the test run to finish.")
    await Bun.sleep(30)
    expect(leadSaw(h.rt, h.sessions)).toContain("result ok")
  })
})
