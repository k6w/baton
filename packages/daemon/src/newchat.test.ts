import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "./daemon.ts"
import { listRunSummaries, resumableAgents } from "./history.ts"
import { handleInput } from "./input.ts"

setDefaultTimeout(30_000)
let d: Daemon

beforeEach(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-new-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "m.sock"),
    overrides: {
      orchestrator: { agent: "lead" },
      agents: { lead: { adapter: "mock", options: { speed: 0 } }, w: { adapter: "mock", options: { speed: 0 } } },
      bus: { heartbeat_s: 0 },
      workspace: { isolation: "shared" },
      policy: { preset: "yolo" },
    },
  })
})
afterEach(() => d?.stop())

const live = () => [...d.runtime.agents.values()].filter((a) => !a.closing)

describe("/new", () => {
  test("ends the chat: no agents left, a new run, the old one stays in history and resumable", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello there")
    await handleInput(rt, "/spawn w")
    const oldRun = rt.runId
    const oldLead = rt.state.orchestratorId
    expect(live().length).toBe(2)

    const r = await handleInput(rt, "/new")

    expect(r.command).toBe("new")
    expect(live().length).toBe(0)
    expect(rt.runId).not.toBe(oldRun)
    expect(rt.state.runId).toBe(rt.runId)
    expect(rt.state.agents.size).toBe(0)
    expect(rt.state.orchestratorId).toBeUndefined()
    const old = listRunSummaries(rt).find((s) => s.runId === oldRun)
    expect(old?.endedAt).toBeDefined()
    expect(resumableAgents(rt.store.query({ runId: oldRun })).map((x) => x.oldId)).toContain(oldLead!)
  })

  test("the next prompt starts a fresh lead that knows nothing of the old chat", async () => {
    const rt = d.runtime
    await handleInput(rt, "first topic")
    const oldLead = rt.state.orchestratorId
    await handleInput(rt, "/new")
    await handleInput(rt, "second topic")
    const lead = rt.state.orchestratorId
    expect(lead).toBeDefined()
    expect(lead).not.toBe(oldLead)
    const texts = rt.state.feed(lead!).items.map((i) => (i.kind === "user" || i.kind === "message" ? i.text : ""))
    expect(texts.join("\n")).toContain("second topic")
    expect(texts.join("\n")).not.toContain("first topic")
  })

  test("a lead model picked after /new applies to the next lead; the old run's title does not carry over", async () => {
    const rt = d.runtime
    await handleInput(rt, "build the thing")
    expect(rt.state.title).not.toBe("")
    await handleInput(rt, "/new")
    expect(rt.state.title).toBe("")
    await handleInput(rt, "/model orchestrator mock-smart")
    expect(rt.state.leadModel).toBe("mock-smart")
    await handleInput(rt, "hello again")
    expect(rt.state.agents.get(rt.state.orchestratorId!)?.model).toBe("mock-smart")
  })

  test("input that arrives while /new is stopping agents is refused, not run in the old chat", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello there")
    const oldRun = rt.runId
    const pending = handleInput(rt, "/new")
    await expect(handleInput(rt, "sneaky prompt")).rejects.toThrow("new chat")
    await pending
    expect(rt.runId).not.toBe(oldRun)
    expect(rt.state.orchestratorId).toBeUndefined()
    await handleInput(rt, "after the switch") // allowed again
    expect(rt.state.orchestratorId).toBeDefined()
  })

  test("on an already-empty chat it does nothing", async () => {
    const run = d.runtime.runId
    const r = await handleInput(d.runtime, "/new")
    expect(d.runtime.runId).toBe(run)
    expect(r.output).toContain("already")
  })

  test("refuses while an agent has unmerged worktree changes, until /new force", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    const worker = rt.findAgent(name!)!
    rt.emit({ type: "workspace.created", data: { path: "/tmp/wt", mode: "worktree", branch: "baton/x/w" } }, worker.info.agentId)
    rt.emit({ type: "workspace.changed", data: { files: [{ path: "a.ts", added: 3, removed: 1 }], added: 3, removed: 1 } }, worker.info.agentId)
    const run = rt.runId

    const r = await handleInput(rt, "/new")
    expect(rt.runId).toBe(run)
    expect(live().length).toBe(2)
    expect(r.output).toContain(name!)
    expect(r.output).toContain("/new force")

    const f = await handleInput(rt, "/new force")
    expect(rt.runId).not.toBe(run)
    expect(live().length).toBe(0)
    expect(f.output).toContain("/resume")
  })

  test("a worker that exited with unmerged work still blocks /new, and the message names its branch", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    const id = rt.findAgent(name!)!.info.agentId
    rt.emit({ type: "workspace.created", data: { path: "/tmp/wt", mode: "worktree", branch: "baton/x/w" } }, id)
    rt.emit({ type: "workspace.changed", data: { files: [{ path: "a.ts", added: 3, removed: 1 }], added: 3, removed: 1 } }, id)
    rt.emit({ type: "agent.exited", data: { code: 0, reason: "done" } }, id)
    const run = rt.runId
    const r = await handleInput(rt, "/new")
    expect(rt.runId).toBe(run)
    expect(r.output).toContain("exited")
    expect(r.output).toContain("baton/x/w")
  })

  test("/new while the first prompt is still starting the lead waits for it, so no lead appears in the new run", async () => {
    const rt = d.runtime
    const first = handleInput(rt, "first prompt")
    for (let i = 0; i < 500 && !(rt as unknown as { leadStarting?: unknown }).leadStarting; i++) await Bun.sleep(1)
    const oldRun = rt.runId
    const r = await handleInput(rt, "/new")
    await first.catch(() => {})
    expect(r.output).toContain("new chat")
    expect(rt.runId).not.toBe(oldRun)
    expect(live().length).toBe(0)
    expect(rt.state.orchestratorId).toBeUndefined()
  })

  test("while /new switches, !interrupt and /kill still go through", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    await handleInput(rt, "/spawn w")
    const pending = handleInput(rt, "/new")
    await expect(handleInput(rt, "another prompt")).rejects.toThrow("new chat")
    await expect(handleInput(rt, "!all")).resolves.toBeDefined()
    await expect(handleInput(rt, "/kill all")).resolves.toBeDefined()
    await pending
  })

  test("during the switch a plain message that looks like a stop, and /kill-foo, are still refused", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const pending = handleInput(rt, "/new")
    await expect(handleInput(rt, "!foo", { plain: true })).rejects.toThrow("new chat")
    await expect(handleInput(rt, "/kill x", { plain: true })).rejects.toThrow("new chat")
    await expect(handleInput(rt, "/kill-foo")).rejects.toThrow("new chat")
    await pending
  })
})
