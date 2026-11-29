import { describe, expect, test } from "bun:test"
import { BatonConfig, EventStore, noticeFor, RunState, shouldNotify, WorkerNotifier } from "./index.ts"

describe("notifications", () => {
  test("approvals, lead completion only when everyone is idle, fatal errors, merges", () => {
    const s = new EventStore()
    const run = s.createRun("/p")
    const st = new RunState()
    s.subscribe((e) => st.apply(e))
    s.append(run, { type: "agent.spawned", data: { agentId: "L", name: "orchestrator", adapter: "claude", cwd: "/p", isOrchestrator: true } }, { agentId: "L" })
    s.append(run, { type: "agent.spawned", data: { agentId: "W", name: "codex-1", adapter: "codex", cwd: "/p" } }, { agentId: "W" })
    const perm = s.append(run, { type: "permission.requested", data: { requestId: "r", title: "Bash(rm -rf x)", options: [] } }, { agentId: "W" })
    expect(noticeFor(perm, st)).toMatchObject({ kind: "approval", body: "codex-1: Bash(rm -rf x)" })
    s.append(run, { type: "agent.status", data: { status: "busy" } }, { agentId: "W" })
    const done1 = s.append(run, { type: "turn.completed", data: { turnId: "t" } }, { agentId: "L" })
    expect(noticeFor(done1, st)).toBeUndefined() // a worker is still busy
    s.append(run, { type: "agent.status", data: { status: "ready" } }, { agentId: "W" })
    const done2 = s.append(run, { type: "turn.completed", data: { turnId: "t2" } }, { agentId: "L" })
    expect(noticeFor(done2, st)?.kind).toBe("done")
    const err = s.append(run, { type: "error", data: { message: "boom", fatal: true } }, { agentId: "W" })
    expect(noticeFor(err, st)?.kind).toBe("error")
    expect(noticeFor(s.append(run, { type: "error", data: { message: "meh" } }, { agentId: "W" }), st)).toBeUndefined()
  })

  test("settings decide desktop / bell / focus", () => {
    const cfg = BatonConfig.parse({}).notify
    const n = { kind: "approval" as const, title: "t", body: "b" }
    expect(shouldNotify(n, cfg, false)).toEqual({ desktop: true, bell: false, sound: false })
    expect(shouldNotify(n, cfg, true)).toEqual({ desktop: false, bell: false, sound: false })
    expect(shouldNotify(n, { ...cfg, when_focused: true, bell: true }, true)).toEqual({ desktop: true, bell: true, sound: false })
    expect(shouldNotify({ ...n, kind: "merge" }, cfg, false)).toEqual({ desktop: false, bell: false, sound: false })
    // sounds play even while focused on Baton; focus mode lets only approvals and errors through
    expect(shouldNotify(n, { ...cfg, sound: "system" }, true).sound).toBe(true)
    expect(shouldNotify({ ...n, kind: "done" }, cfg, false, true)).toEqual({ desktop: false, bell: false, sound: false })
    expect(shouldNotify({ ...n, kind: "approval" }, cfg, false, true).desktop).toBe(true)
  })

  test("per-worker notices: baseline first, one per change, mode switch", () => {
    const s = new EventStore()
    const run = s.createRun("/p")
    const st = new RunState()
    const wn = new WorkerNotifier("needs-you")
    const fired: (string | undefined)[] = []
    s.subscribe((e) => {
      st.apply(e)
      const n = wn.observe(e, st)
      if (n) fired.push(n.title)
    })
    const ev = (type: string, data: unknown, agentId: string) => s.append(run, { type, data } as never, { agentId })
    ev("agent.spawned", { agentId: "L", name: "orchestrator", adapter: "claude", cwd: "/p", isOrchestrator: true }, "L")
    ev("agent.spawned", { agentId: "W", name: "codex-1", adapter: "codex", cwd: "/p" }, "W")
    ev("agent.status", { status: "busy" }, "W")
    const perm = ev("permission.requested", { requestId: "r1", title: "Bash(rm x)", options: [] }, "W")
    ev("agent.status", { status: "awaiting_approval" }, "W") // same state: no second notice
    expect(fired).toEqual(["Baton — codex-1 needs approval"])
    expect(wn.covers(perm, st)).toBe(true) // noticeFor's own approval notice is skipped
    ev("permission.resolved", { requestId: "r1", optionId: "allow", kind: "allow_once", by: "user" }, "W")
    ev("agent.status", { status: "busy" }, "W")
    ev("question.requested", { requestId: "q1", questions: [{ question: "Which db?", header: "DB", options: [{ label: "pg" }, { label: "sqlite" }] }] }, "W")
    expect(fired.at(-1)).toBe("Baton — codex-1 asked a question")
    ev("question.answered", { requestId: "q1", answers: { "Which db?": "pg" }, by: "user" }, "W")
    ev("agent.status", { status: "ready" }, "W")
    // finished is only announced in needs-you-or-finished
    expect(fired.length).toBe(2)
    wn.mode = "needs-you-or-finished"
    ev("agent.status", { status: "busy" }, "W")
    ev("agent.status", { status: "ready" }, "W")
    ev("usage.updated", { input: 1, output: 1 }, "W") // still finished: nothing new
    expect(fired.at(-1)).toBe("Baton — codex-1 finished its task")
    expect(fired.length).toBe(3)
    // the lead never gets per-worker notices
    ev("agent.status", { status: "busy" }, "L")
    ev("question.requested", { requestId: "q2", questions: [{ question: "Go?", header: "Go", options: [{ label: "y" }, { label: "n" }] }] }, "L")
    expect(fired.length).toBe(3)
    wn.mode = "off"
    ev("agent.status", { status: "busy" }, "W")
    ev("permission.requested", { requestId: "r2", title: "Edit", options: [] }, "W")
    expect(fired.length).toBe(3)
  })

  test("a worker already waiting when the TUI attaches is its baseline (no notice)", () => {
    const s = new EventStore()
    const run = s.createRun("/p")
    const st = new RunState()
    s.subscribe((e) => st.apply(e))
    s.append(run, { type: "agent.spawned", data: { agentId: "W", name: "w", adapter: "codex", cwd: "/p" } }, { agentId: "W" })
    const e = s.append(run, { type: "permission.requested", data: { requestId: "r", title: "x", options: [] } }, { agentId: "W" })
    const wn = new WorkerNotifier("needs-you")
    expect(wn.observe(e, st)).toBeUndefined()
    const again = s.append(run, { type: "agent.status", data: { status: "awaiting_approval" } }, { agentId: "W" })
    expect(wn.observe(again, st)).toBeUndefined()
  })
})
