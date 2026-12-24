import { describe, expect, test } from "bun:test"
import * as act from "./actions.ts"
import { fakeControl, fakeUi, fixtureRun } from "./fixture.ts"
import { type InboxEntry, inboxEntries } from "./model.ts"

const entry = <T extends InboxEntry["type"]>(type: T) => inboxEntries(fixtureRun()).find((e) => e.type === type) as Extract<InboxEntry, { type: T }>

describe("approvals", () => {
  test("the dialog shows the full command and cwd; the picked option is sent", async () => {
    const ctl = fakeControl()
    const { ui, shown } = fakeUi({ choose: ["Allow once"] })
    expect(await act.reviewApproval(ctl, ui, entry("approval"))).toBe("yes")
    expect(shown[0]?.text).toContain("rm -rf build && bun run build --minify --target=node --outdir dist")
    expect(shown[0]?.text).toContain("/p/.baton/worktrees/claude-1")
    expect(shown[0]?.buttons).toEqual(["Allow once", "Always allow", "Reject"])
    expect(ctl.calls).toEqual([{ method: "permission.respond", params: { agentId: "w1", requestId: "p1", optionId: "yes" } }])
  })

  test("dismissing the dialog sends nothing (never auto-approves)", async () => {
    const ctl = fakeControl()
    expect(await act.reviewApproval(ctl, fakeUi({ choose: [undefined] }).ui, entry("approval"))).toBeUndefined()
    expect(ctl.calls).toEqual([])
  })

  test("deny uses the agent's reject option", async () => {
    const ctl = fakeControl()
    await act.denyApproval(ctl, entry("approval"))
    expect(ctl.calls[0]).toEqual({ method: "permission.respond", params: { agentId: "w1", requestId: "p1", optionId: "no" } })
  })
})

describe("questions", () => {
  test("single and multi pick, with free text, become one answer call", async () => {
    const ctl = fakeControl()
    const { ui, shown } = fakeUi({ pick: ["SQLite"], pickMany: [["Cache", "\u0000other"]], input: ["Logs"] })
    const answers = await act.answerQuestion(ctl, ui, entry("question"))
    expect(answers).toEqual({ "Which database?": "SQLite", "Which extras?": "Cache, Logs" })
    expect(shown[0]?.items?.map((i) => i.label)).toEqual(["Postgres", "SQLite", "Other…"])
    expect(shown[0]?.text).toBe("lead asks (1/2): Which database?")
    expect(ctl.calls).toEqual([{ method: "question.answer", params: { agentId: "lead", requestId: "q1", answers } }])
  })

  test("cancelling any question sends nothing", async () => {
    const ctl = fakeControl()
    expect(await act.answerQuestion(ctl, fakeUi({ pick: ["SQLite"], pickMany: [undefined as never] }).ui, entry("question"))).toBeUndefined()
    expect(ctl.calls).toEqual([])
  })

  test("decline answers null", async () => {
    const ctl = fakeControl()
    await act.declineQuestion(ctl, entry("question"))
    expect(ctl.calls[0]?.params).toEqual({ agentId: "lead", requestId: "q1", answers: null })
  })
})

describe("plan and merge", () => {
  test("approve the plan", async () => {
    const ctl = fakeControl()
    const { ui, shown } = fakeUi({ choose: ["Approve"] })
    expect(await act.reviewPlan(ctl, ui, entry("plan"))).toBe(true)
    expect(shown[0]?.text).toContain("1. Fix the parser (claude-1)")
    expect(ctl.calls).toEqual([{ method: "plan.decide", params: { approved: true } }])
  })

  test("reject with notes", async () => {
    const ctl = fakeControl()
    expect(await act.reviewPlan(ctl, fakeUi({ choose: ["Reject…"], input: [" smaller steps "] }).ui, entry("plan"))).toBe(false)
    expect(ctl.calls).toEqual([{ method: "plan.decide", params: { approved: false, notes: "smaller steps" } }])
  })

  test("merge finished work after confirming", async () => {
    const ctl = fakeControl({ "workspace.merge": { status: "merged", files: ["src/a.ts", "README.md"] } })
    const { ui, shown } = fakeUi({ choose: ["Merge"] })
    await act.openEntry(ctl, ui, entry("ready"))
    expect(ctl.calls).toEqual([{ method: "workspace.merge", params: { agentId: "w2" } }])
    expect(shown.at(-1)).toEqual({ kind: "info", text: "Merged codex-1: 2 files" })
  })

  test("a failed merge is reported", async () => {
    const ctl = fakeControl({ "workspace.merge": { status: "conflict", files: [], detail: "src/a.ts" } })
    const { ui, shown } = fakeUi({ choose: ["Merge"] })
    expect(await act.mergeWork(ctl, ui, "w2", "codex-1", 2)).toBe(false)
    expect(shown.at(-1)).toEqual({ kind: "error", text: "Merge of codex-1 conflict: src/a.ts" })
  })
})

describe("commands", () => {
  test("send task to lead submits the text", async () => {
    const ctl = fakeControl()
    expect(await act.sendToLead(ctl, fakeUi({ input: ["  add a login page "] }).ui)).toBe(true)
    expect(ctl.calls).toEqual([{ method: "input.submit", params: { text: "add a login page" } }])
    expect(await act.sendToLead(ctl, fakeUi({ input: [""] }).ui)).toBe(false)
  })

  test("message agent picks a live agent and prompts it", async () => {
    const ctl = fakeControl()
    const { ui, shown } = fakeUi({ pick: ["w2"], input: ["rebase please"] })
    await act.messageAgent(ctl, ui, fixtureRun())
    expect(shown[0]?.items?.map((i) => i.label)).toEqual(["lead", "claude-1", "codex-1"])
    expect(ctl.calls).toEqual([{ method: "agent.prompt", params: { agentId: "w2", text: "rebase please" } }])
  })

  test("interrupt offers busy agents; stop confirms first", async () => {
    const ctl = fakeControl()
    const { ui, shown } = fakeUi({ pick: ["w1"] })
    await act.interruptAgent(ctl, ui, fixtureRun())
    expect(shown[0]?.items?.map((i) => i.value)).toEqual(["lead", "w1"])
    expect(ctl.calls).toEqual([{ method: "agent.interrupt", params: { agentId: "w1" } }])
    const ctl2 = fakeControl()
    expect(await act.stopAgent(ctl2, fakeUi({ choose: [undefined] }).ui, fixtureRun(), "w1")).toBe(false)
    expect(await act.stopAgent(ctl2, fakeUi({ choose: ["Stop"] }).ui, fixtureRun(), "w1")).toBe(true)
    expect(ctl2.calls).toEqual([{ method: "agent.kill", params: { agentId: "w1" } }])
  })

  test("switching to yolo needs a confirmation", async () => {
    const ctl = fakeControl({ "run.autonomy": { mode: "yolo", live: [], pending: [] } })
    expect(await act.switchAutonomy(ctl, fakeUi({ pick: ["yolo"], choose: [undefined] }).ui, fixtureRun())).toBeUndefined()
    expect(ctl.calls).toEqual([])
    expect(await act.switchAutonomy(ctl, fakeUi({ pick: ["yolo"], choose: ["Switch to yolo"] }).ui, fixtureRun())).toBe("yolo")
    expect(ctl.calls).toEqual([{ method: "run.autonomy", params: { mode: "yolo" } }])
  })

  test("open web view opens the link from remote.start", async () => {
    const ctl = fakeControl({ "remote.start": { url: "http://127.0.0.1:7777", openUrl: "http://127.0.0.1:7777/#t=abc" } })
    const { ui, opened } = fakeUi()
    await act.openWebView(ctl, ui)
    expect(opened).toEqual(["http://127.0.0.1:7777/#t=abc"])
  })

  test("open web view prefers this machine's pairing link: that browser gets full control", async () => {
    const ctl = fakeControl({
      "remote.start": { url: "http://10.0.0.2:7777", openUrl: "http://10.0.0.2:7777/#t=abc", localPairUrl: "http://127.0.0.1:7777/#p=ABCD-EFGH" },
    })
    const { ui, opened } = fakeUi()
    await act.openWebView(ctl, ui)
    expect(opened).toEqual(["http://127.0.0.1:7777/#p=ABCD-EFGH"])
  })

  test("take over parks the agent, opens its CLI on the session, hands back on exit", async () => {
    const ctl = fakeControl({ "agent.takeover": { agentId: "w2", name: "codex-1", adapter: "codex", sessionId: "s-9", cwd: "/p/wt" } })
    const { ui, terminals } = fakeUi()
    expect(await act.takeOver(ctl, ui, fixtureRun(), "w2")).toBe(true)
    expect(terminals[0]).toMatchObject({ name: "Baton: codex-1", argv: ["codex", "resume", "s-9"], cwd: "/p/wt" })
    expect(ctl.calls.map((c) => c.method)).toEqual(["agent.takeover"])
    terminals[0]!.onExit()
    expect(ctl.calls.at(-1)).toEqual({ method: "agent.handback", params: { agentId: "w2" } })
  })

  test("take over of an adapter without a CLI hands back at once", async () => {
    const ctl = fakeControl({ "agent.takeover": { agentId: "w2", name: "x", adapter: "a2a", sessionId: "s", cwd: "/p" } })
    const { ui, shown, terminals } = fakeUi()
    expect(await act.takeOver(ctl, ui, fixtureRun(), "w2")).toBe(false)
    expect(terminals).toEqual([])
    expect(ctl.calls.map((c) => c.method)).toEqual(["agent.takeover", "agent.handback"])
    expect(shown.at(-1)?.kind).toBe("error")
  })
})

describe("notifications", () => {
  test("levels and de-duplication", () => {
    const entries = inboxEntries(fixtureRun())
    expect(act.toNotify(entries, "off", new Set())).toEqual([])
    const seen = new Set<string>()
    expect(act.toNotify(entries, "questions", seen).map((e) => e.type)).toEqual(["question", "approval"])
    expect(act.toNotify(entries, "questions", seen)).toEqual([])
    expect(act.toNotify(entries, "all", seen).map((e) => e.type)).toEqual(["plan"])
  })
})
