import { describe, expect, test } from "bun:test"
import { fixtureRun } from "./fixture.ts"
import { agentNodes, approvalChoices, approvalText, attentionCount, changeNodes, inboxEntries, inboxNodes, questionAnswer, statusText } from "./model.ts"

describe("inbox", () => {
  test("orders questions, approvals, plan, then finished work", () => {
    const types = inboxEntries(fixtureRun()).map((e) => e.type)
    expect(types).toEqual(["question", "approval", "plan", "ready"])
  })

  test("an approval row carries the full command and cwd, never cut", () => {
    const run = fixtureRun()
    const node = inboxNodes(run).find((n) => n.contextValue === "baton.approval")!
    const full = "rm -rf build && bun run build --minify --target=node --outdir dist"
    expect(node.children?.[0]?.label).toBe(full)
    expect(node.children?.[1]?.label).toBe("/p/.baton/worktrees/claude-1")
    expect(node.tooltip).toContain(full)
    expect(node.tooltip).toContain("Working directory: /p/.baton/worktrees/claude-1")
    expect(node.ref).toEqual({ entryId: "p1", agentId: "w1" })
  })

  test("approval text falls back to the title when there is no command", () => {
    const a = { ...fixtureRun().approvals.get("p1")!, command: undefined, cwd: undefined }
    const t = approvalText("claude-1", a)
    expect(t).toContain("Command:\nBash: rm -rf build")
    expect(t).not.toContain("Working directory")
  })

  test("approval choices keep the agent's options; a deny is added when there is none", () => {
    const a = fixtureRun().approvals.get("p1")!
    expect(approvalChoices(a).map((c) => [c.label, c.optionId, c.allow])).toEqual([
      ["Allow once", "yes", true],
      ["Always allow", "always", true],
      ["Reject", "no", false],
    ])
    const onlyAllow = { ...a, options: [a.options[0]!] }
    expect(approvalChoices(onlyAllow).at(-1)).toEqual({ label: "Deny", optionId: null, allow: false })
  })

  test("question rows list each question with its options", () => {
    const node = inboxNodes(fixtureRun()).find((n) => n.contextValue === "baton.question")!
    expect(node.children?.map((c) => c.label)).toEqual(["Which database?", "Which extras?"])
    expect(node.children?.[0]?.tooltip).toBe("• Postgres — server\n• SQLite — file")
  })

  test("plan and ready rows", () => {
    const nodes = inboxNodes(fixtureRun())
    expect(nodes.find((n) => n.contextValue === "baton.plan")?.children?.[0]).toMatchObject({ label: "Fix the parser", description: "claude-1" })
    const ready = nodes.find((n) => n.contextValue === "baton.ready")!
    expect(ready).toMatchObject({ description: "2 files", ref: { agentId: "w2" } })
  })

  test("attention count leaves finished work out", () => {
    expect(attentionCount(fixtureRun())).toBe(3)
  })

  test("questionAnswer joins picks in option order, then free text", () => {
    const q = { options: [{ label: "A" }, { label: "B" }, { label: "C" }] }
    expect(questionAnswer(q, ["C", "A"], " mine ")).toBe("A, C, mine")
    expect(questionAnswer(q, [], "")).toBe("")
  })
})

describe("agents tree", () => {
  test("lead first, exited last, with status, label, progress, cost and context", () => {
    const nodes = agentNodes(fixtureRun())
    expect(nodes.map((n) => n.label)).toEqual(["lead (lead)", "claude-1", "codex-1", "old"])
    expect(nodes[1]?.description).toBe("awaiting_approval · fix tests · 50% · $1.25 · ctx 42%")
    expect(nodes[0]?.contextValue).toBe("baton.agent.lead")
    expect(nodes[3]?.contextValue).toBe("baton.agent.exited")
    expect(nodes[1]?.command).toEqual(["baton.openTranscript", "w1"])
  })

  test("a todo list becomes children", () => {
    const w1 = agentNodes(fixtureRun())[1]!
    expect(w1.collapsible).toBe(true)
    expect(w1.children?.map((c) => [c.label, c.icon])).toEqual([
      ["read code", "pass"],
      ["write fix", "arrow-circle-right"],
      ["run tests", "circle-outline"],
    ])
  })

  test("an agent asking a question shows as question", () => {
    expect(agentNodes(fixtureRun())[0]?.description?.startsWith("question")).toBe(true)
  })
})

describe("changes tree", () => {
  test("one node per worktree with changes, files open a diff", () => {
    const [ws] = changeNodes(fixtureRun())
    expect(ws).toMatchObject({ label: "codex-1", description: "2 files +3 −1", contextValue: "baton.workspace", ref: { agentId: "w2" } })
    expect(ws?.children?.[0]).toMatchObject({ label: "src/a.ts", command: ["baton.openDiff", "w2", "src/a.ts"], ref: { agentId: "w2", file: "src/a.ts" } })
  })

  test("shared workspaces and empty ones are left out; merge state is noted", () => {
    const run = fixtureRun()
    run.workspaces.set("w1", { mode: "shared", path: "/p", files: [{ path: "x", added: 1, removed: 0 }], added: 1, removed: 0, conflicts: [], leases: [] })
    run.workspaces.get("w2")!.merge = { status: "conflict", ts: 1 }
    const nodes = changeNodes(run)
    expect(nodes).toHaveLength(1)
    expect(nodes[0]?.description).toEndWith("· conflict")
  })
})

describe("status bar", () => {
  test("lead status, attention count and run cost", () => {
    expect(statusText(fixtureRun(), true).text).toBe("$(sync~spin) Baton question $(bell-dot) 3 $1.75")
  })
  test("detached", () => {
    expect(statusText(undefined, false).text).toBe("$(circle-slash) Baton")
  })
})
