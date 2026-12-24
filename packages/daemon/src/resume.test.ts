import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventStore, projectPaths, type RunState } from "@batonsh/kernel"
import type { AgentEvent } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { exportRun, listRunSummaries, resumableAgents, resumeRun } from "./history.ts"
import { handleInput } from "./input.ts"
import { budgetStatus } from "./routing.ts"
import { resumeFromWeb } from "./web-api.ts"
import { runWebCommand, type WebDeps } from "./web-commands.ts"

/** A run's lifecycle events, with timestamps we choose. */
function run(build: (add: (ev: AgentEvent, agentId?: string, ts?: number) => void) => void) {
  const s = new EventStore()
  const id = s.createRun("/tmp")
  const out: ReturnType<EventStore["append"]>[] = []
  build((ev, agentId, ts) => {
    const e = s.append(id, ev, { agentId })
    out.push(ts === undefined ? e : { ...e, ts })
  })
  return out
}
const spawn = (agentId: string, name: string, extra: Record<string, unknown> = {}): AgentEvent => ({
  type: "agent.spawned",
  data: { agentId, name, adapter: "claude", cwd: "/tmp", ...extra },
})
const exited = (reason: string): AgentEvent => ({ type: "agent.exited", data: { code: 0, reason } })
const names = (events: ReturnType<typeof run>) => resumableAgents(events).map((r) => r.agent.info.name)

describe("resume brings back what was running", () => {
  test("agents killed before the run ended stay gone; run.ended lists the rest", () => {
    const events = run((add) => {
      add(spawn("o", "orchestrator", { isOrchestrator: true }), "o")
      add(spawn("a", "claude-1"), "a")
      add(spawn("b", "claude-2"), "b")
      add(spawn("c", "codex-1"), "c")
      add(exited("killed"), "b")
      add(exited("closed"), "a")
      add(exited("closed"), "c")
      add(exited("closed"), "o")
      add({ type: "run.ended", data: { reason: "shutdown", agents: ["o", "a", "c"] } })
    })
    expect(names(events)).toEqual(["orchestrator", "claude-1", "codex-1"])
  })

  test("older runs (no list in run.ended): exits just before the end were the shutdown", () => {
    const events = run((add) => {
      add(spawn("a", "claude-1"), "a", 0)
      add(spawn("b", "claude-2"), "b", 0)
      add(exited("killed"), "b", 60_000)
      add(exited("closed"), "a", 299_000)
      add({ type: "run.ended", data: { reason: "shutdown" } }, undefined, 300_000)
    })
    expect(names(events)).toEqual(["claude-1"])
  })

  test("a daemon that died (no run.ended): agents that hadn't exited", () => {
    const events = run((add) => {
      add(spawn("a", "claude-1"), "a")
      add(spawn("b", "claude-2"), "b")
      add(exited("killed"), "b")
    })
    expect(names(events)).toEqual(["claude-1"])
  })

  test("an agent spawned again under the same name comes back once, as its latest self, with renames and sessions", () => {
    const events = run((add) => {
      add(spawn("a1", "claude-1", { model: "sonnet" }), "a1")
      add(spawn("a2", "claude-1", { model: "opus" }), "a2")
      add({ type: "agent.session", data: { sessionId: "s-2" } }, "a2")
      add(spawn("b", "claude-2"), "b")
      add({ type: "agent.updated", data: { name: "reviewer", label: "review it" } }, "b")
    })
    const r = resumableAgents(events)
    expect(r.map((x) => [x.oldId, x.agent.info.name, x.agent.info.model ?? "", x.agent.session ?? ""])).toEqual([
      ["a2", "claude-1", "opus", "s-2"],
      ["b", "reviewer", "", ""],
    ])
    expect(r[1]!.agent.info.label).toBe("review it")
  })

  test("a removed worktree isn't adopted again", () => {
    const events = run((add) => {
      add(spawn("a", "claude-1"), "a")
      add({ type: "workspace.created", data: { path: "/tmp/wt", mode: "worktree", branch: "baton/x" } }, "a")
      add({ type: "workspace.removed", data: { kept: false } }, "a")
    })
    expect(resumableAgents(events)[0]!.agent.workspace).toBeUndefined()
  })
})

// ───────────── the same run goes on (daemon, client, history) ─────────────

setDefaultTimeout(60_000)
const daemons: Daemon[] = []
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.stop()
})

async function until(cond: () => boolean, what = "condition", ms = 25_000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await Bun.sleep(5)
  }
}

function project(o: { git?: boolean } = {}) {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-same-run-"))
  if (o.git)
    for (const args of [
      ["init", "-q"],
      ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"],
    ])
      Bun.spawnSync(["git", ...args], { cwd: root, windowsHide: true })
  const open = async () => {
    const d = await startDaemon({
      projectRoot: root,
      socketPath: join(root, "s.sock"),
      overrides: {
        orchestrator: { agent: "lead" },
        agents: { lead: { adapter: "mock", options: { speed: 0, steps: ["read"] } }, w: { adapter: "mock", options: { speed: 0, steps: ["read"] } } },
        bus: { heartbeat_s: 0 },
        workspace: { isolation: o.git ? "worktree" : "shared" },
        policy: { preset: "yolo" },
      },
    })
    daemons.push(d)
    return d
  }
  const stop = async (d: Daemon) => {
    daemons.splice(daemons.indexOf(d), 1)
    await d.stop()
  }
  return { root, open, stop }
}

const idle = (d: Daemon) => until(() => [...d.runtime.agents.values()].every((a) => a.closing || (!a.busy && !!a.session)), "agents idle")
/** Say something to the lead and wait for its answer. */
async function say(d: Daemon, text: string) {
  const before = d.runtime.store.query({ types: ["turn.completed"] }).length
  await handleInput(d.runtime, text)
  await until(() => d.runtime.store.query({ types: ["turn.completed"] }).length > before, `an answer to "${text}"`)
  await idle(d)
}
const texts = (st: RunState, id = st.orchestratorId) => (id ? st.feed(id).items : []).flatMap((it) => (it.kind === "user" ? [it.text] : []))
const liveNames = (st: RunState) =>
  [...st.agents.values()]
    .filter((a) => a.status !== "exited")
    .map((a) => a.name)
    .sort()

describe("resuming continues the same run", () => {
  test("from the history list: the screen shows its conversation and agents, a prompt continues it, history has one entry on top", async () => {
    const p = project()
    const d = await p.open()
    const rt = d.runtime
    await say(d, "build the login page")
    await handleInput(rt, "/spawn w")
    await idle(d)
    const first = rt.runId
    const lead = rt.state.orchestratorId
    const session = rt.orchestrator()?.session?.resumeId()
    const worker = [...rt.state.agents.values()].find((a) => !a.isOrchestrator)!.name
    await handleInput(rt, "/new")
    await say(d, "something else")
    const second = rt.runId

    const c = await BatonClient.open(d.socketPath)
    const live = await c.live()
    const heard: string[] = []
    live.onEvent((e) => heard.push(e.type === "turn.started" ? (e.data.prompt ?? "") : ""))
    expect(texts(live.state)).toEqual(["something else"])
    const r = await c.call("run.resume", { runId: first })
    // on screen by the time it says so
    expect(live.state.runId).toBe(first)
    expect(rt.runId).toBe(first)
    expect(r.agents.sort()).toEqual(["orchestrator", worker].sort())
    expect(texts(live.state)).toEqual(["build the login page"])
    expect(liveNames(live.state)).toEqual(["orchestrator", worker].sort())
    // the web view is drawn from the daemon's own state
    expect(texts(rt.state)).toEqual(["build the login page"])
    // old events are not news (no toasts for them)
    expect(heard).not.toContain("build the login page")
    expect(rt.state.orchestratorId).toBe(lead)
    expect(rt.orchestrator()?.session?.resumeId()).toBe(session)

    // resumed again: still there, nothing doubled
    expect((await c.call("run.resume", { runId: first })).agents).toEqual([])
    expect(texts(live.state)).toEqual(["build the login page"])
    expect(liveNames(live.state).length).toBe(2)

    await say(d, "now the logout button")
    await until(() => texts(live.state).length === 2, "the prompt on the client")
    expect(texts(live.state)).toEqual(["build the login page", "now the logout button"])
    const { runs } = await c.call("runs.list", {})
    expect(runs.map((x) => x.runId)).toEqual([first, second])
    expect(runs[0]).toMatchObject({ current: true, title: "build the login page", agents: 2 })
    expect(runs[0]!.lastActiveAt).toBeGreaterThanOrEqual(runs[1]!.lastActiveAt)

    // and back to the other one: its own conversation, and nothing of this one
    await c.call("run.resume", { runId: second })
    expect(texts(live.state)).toEqual(["something else"])
    await c.call("run.resume", { runId: first })
    expect(texts(live.state)).toEqual(["build the login page", "now the logout button"])
    c.close()
  })

  test("after a full daemon restart, twice: one entry, one lead with its session, the whole conversation", async () => {
    const p = project()
    let d = await p.open()
    await say(d, "first message")
    const run = d.runtime.runId
    const session = d.runtime.orchestrator()?.session?.resumeId()
    for (const next of ["second message", "third message"]) {
      await p.stop(d)
      d = await p.open()
      await resumeRun(d.runtime, run)
      expect(d.runtime.runId).toBe(run)
      expect(d.runtime.orchestrator()?.session?.resumeId()).toBe(session)
      await say(d, next)
    }
    expect(texts(d.runtime.state)).toEqual(["first message", "second message", "third message"])
    expect(listRunSummaries(d.runtime).map((r) => [r.runId, r.agents])).toEqual([[run, 1]])
  })

  test("a run ended by a finished lead: resuming it brings that lead back, a prompt doesn't start another one", async () => {
    const p = project()
    let d = await p.open()
    await say(d, "the number is 7")
    const run = d.runtime.runId
    const session = d.runtime.orchestrator()?.session?.resumeId()
    await d.runtime.kill(d.runtime.orchestrator()!.info.agentId)
    await p.stop(d)
    d = await p.open()
    expect(d.runtime.runId).not.toBe(run) // not continued by itself
    await resumeRun(d.runtime, run)
    await say(d, "which number?")
    expect(d.runtime.runId).toBe(run)
    expect(d.runtime.orchestrator()?.session?.resumeId()).toBe(session)
    expect(texts(d.runtime.state)).toEqual(["the number is 7", "which number?"])
  })

  test("a worker killed after the run was resumed stays gone: resumed again, and after the daemon died", async () => {
    const p = project()
    let d = await p.open()
    await say(d, "hello")
    const run = d.runtime.runId
    await d.runtime.spawn({ adapter: "w", name: "kept" })
    await p.stop(d)
    d = await p.open()
    await resumeRun(d.runtime, run)
    await d.runtime.spawn({ adapter: "w", name: "fresh" })
    for (const name of ["fresh", "kept"]) await d.runtime.kill(d.runtime.findAgent(name)!.info.agentId)
    expect(await resumeRun(d.runtime, run)).toEqual([])
    expect(liveNames(d.runtime.state)).toEqual(["orchestrator"])
    // what a daemon that dies now leaves behind (no run.ended after the kills)
    expect(resumableAgents(d.runtime.store.query({ runId: run })).map((r) => r.agent.info.name)).toEqual(["orchestrator"])
  })

  test("the run budget starts over when the user resumes a run, not when Baton continues it by itself", async () => {
    const p = project()
    let d = await p.open()
    await say(d, "hello")
    const run = d.runtime.runId
    d.runtime.emit({ type: "usage.updated", data: { input: 0, cachedInput: 0, output: 0, reasoning: 0, costUsd: 5 } }, d.runtime.state.orchestratorId)
    const reopen = async () => {
      await p.stop(d)
      d = await p.open()
      await resumeRun(d.runtime, run) // shares the daemon's own continue
      expect(d.runtime.runId).toBe(run)
    }
    const stops = () => d.runtime.store.query({ runId: run, types: ["budget.exceeded"] }).flatMap((e) => (e.type === "budget.exceeded" ? [e.data] : []))
    // restarted: the $5 still count, so a $4 budget stops it
    await reopen()
    expect(d.runtime.state.budgetSpentUsd).toBeGreaterThanOrEqual(5)
    d.runtime.config.budget.run_usd = 4
    await handleInput(d.runtime, "go on")
    await until(() => stops().length === 1, "the budget stop")
    await until(() => !d.runtime.orchestrator()?.busy, "the stopped turn")
    // the user leaves it and picks it again: counted from here, the total stays the whole run's
    await handleInput(d.runtime, "/new")
    await resumeRun(d.runtime, run)
    expect(d.runtime.state.budgetSpentUsd).toBe(0)
    await say(d, "and on")
    expect(stops().length).toBe(1)
    expect(d.runtime.state.totals.costUsd).toBeGreaterThanOrEqual(5)
    expect(budgetStatus(d.runtime)).not.toContain("$0.00 left")
    const web = await runWebCommand(d.runtime, "/budget", { full: true, deps: {} as WebDeps })
    expect(web.output).toContain("left of $4.00")
    expect(web.output).not.toContain("$0.00 left")
    // restarted again: what was spent since the user resumed it still counts, no more and no less
    const spent = d.runtime.state.budgetSpentUsd
    expect(spent).toBeGreaterThan(0)
    await reopen()
    expect(d.runtime.state.budgetSpentUsd).toBeCloseTo(spent)
  })

  test("a prompt typed while a run is being resumed goes to its lead", async () => {
    const p = project()
    const d = await p.open()
    await say(d, "alpha")
    const first = d.runtime.runId
    await handleInput(d.runtime, "/new")
    await say(d, "beta")
    const resuming = resumeRun(d.runtime, first)
    await say(d, "gamma")
    await resuming
    expect(d.runtime.runId).toBe(first)
    expect(texts(d.runtime.state)).toEqual(["alpha", "gamma"])
  })

  test("a team at work is not stopped by resuming another run: it says so", async () => {
    const p = project()
    const d = await p.open()
    await say(d, "alpha")
    const first = d.runtime.runId
    await handleInput(d.runtime, "/new")
    await say(d, "beta")
    const second = d.runtime.runId
    d.runtime.orchestrator()!.busy = true
    await expect(resumeRun(d.runtime, first)).rejects.toThrow(/orchestrator is still working/)
    expect(d.runtime.runId).toBe(second)
    d.runtime.orchestrator()!.busy = false
  })

  test("the web page asks before it stops a team at work, and its 'resume anyway' goes through", async () => {
    const p = project()
    const d = await p.open()
    await say(d, "alpha")
    const first = d.runtime.runId
    await handleInput(d.runtime, "/new")
    await say(d, "beta")
    const second = d.runtime.runId
    const lead = d.runtime.orchestrator()!.info.agentId
    d.runtime.orchestrator()!.busy = true
    expect(await resumeFromWeb(d.runtime, first, false)).toMatchObject({ ok: false, needsForce: true })
    expect(d.runtime.runId).toBe(second)
    expect(await resumeFromWeb(d.runtime, first, true)).toEqual({ ok: true, agents: ["orchestrator"] })
    expect(d.runtime.runId).toBe(first)
    expect(texts(d.runtime.state)).toEqual(["alpha"])
    // the one that was stopped is in the history, with its lead to come back to
    expect(resumableAgents(d.runtime.store.query({ runId: second })).map((r) => r.oldId)).toEqual([lead])
  })

  test("a worker comes back in its own worktree, on its branch, with its unmerged work", async () => {
    const p = project({ git: true })
    let d = await p.open()
    await say(d, "alpha")
    const run = d.runtime.runId
    const w = await d.runtime.spawn({ adapter: "w", name: "bob" })
    writeFileSync(join(w.cwd, "draft.txt"), "unfinished")
    const branch = d.runtime.state.workspaces.get(w.agentId)?.branch
    await p.stop(d)
    d = await p.open()
    await resumeRun(d.runtime, run)
    const back = d.runtime.findAgent("bob")!
    expect(back.info.agentId).toBe(w.agentId)
    expect(back.info.cwd).toBe(w.cwd)
    expect(d.runtime.state.workspaces.get(back.info.agentId)?.branch).toBe(branch)
    expect(readFileSync(join(w.cwd, "draft.txt"), "utf8")).toBe("unfinished")
  })
})

describe("runs duplicated by older versions", () => {
  /** What an older Baton left: run B "resumed" A as a new run with new agent ids and A's feed copied in. */
  function duplicated(root: string) {
    const store = new EventStore(projectPaths(root).state)
    const lead = (id: string): AgentEvent => ({
      type: "agent.spawned",
      data: { agentId: id, name: "orchestrator", adapter: "lead", cwd: root, isOrchestrator: true },
    })
    const run = () => {
      const id = store.createRun(root)
      const add = (ev: AgentEvent, agentId?: string) => store.append(id, ev, { agentId })
      add({ type: "run.started", data: { cwd: root, mode: "orchestrator" } })
      return { id, add }
    }
    const a = run()
    a.add(lead("a1"), "a1")
    a.add({ type: "agent.session", data: { sessionId: "native-1" } }, "a1")
    a.add({ type: "turn.started", data: { turnId: "t1", prompt: "build the shop" } }, "a1")
    a.add({ type: "run.ended", data: { reason: "shutdown", agents: ["a1"] } })
    const other = run()
    other.add(lead("o1"), "o1")
    other.add({ type: "turn.started", data: { turnId: "t2", prompt: "unrelated" } }, "o1")
    other.add({ type: "run.ended", data: { reason: "shutdown", agents: ["o1"] } })
    const b = run()
    b.add({ type: "run.title", data: { title: "build the shop", by: "resume" } })
    b.add(lead("b1"), "b1")
    b.add({ type: "agent.history", data: { fromRun: a.id, items: [{ kind: "user", id: "u1", text: "build the shop", ts: 1 }] } }, "b1")
    b.add({ type: "run.ended", data: { reason: "shutdown", agents: ["b1"] } })
    store.close()
    return { a: a.id, b: b.id, other: other.id }
  }

  /** Run B with a conversation of its own that also took over an agent of A (`lead`: A's lead, while B's was busy). */
  function borrowed(root: string, lead: boolean) {
    const store = new EventStore(projectPaths(root).state)
    const run = (id: string, prompt: string) => {
      const runId = store.createRun(root)
      const add = (ev: AgentEvent, agentId?: string) => store.append(runId, ev, { agentId })
      add({ type: "run.started", data: { cwd: root, mode: "orchestrator" } })
      add({ type: "agent.spawned", data: { agentId: id, name: "orchestrator", adapter: "lead", cwd: root, isOrchestrator: true } }, id)
      add({ type: "agent.session", data: { sessionId: `native-${id}` } }, id)
      add({ type: "turn.started", data: { turnId: id, prompt } }, id)
      return { runId, add }
    }
    const a = run("a1", "conversation A")
    a.add({ type: "agent.exited", data: { code: 0, reason: "killed" } }, "a1")
    a.add({ type: "run.ended", data: { reason: "shutdown", agents: [] } })
    const b = run("b1", "conversation B")
    if (!lead) b.add({ type: "agent.spawned", data: { agentId: "b2", name: "bob", adapter: "w", cwd: root } }, "b2")
    b.add({ type: "agent.history", data: { fromRun: a.runId, items: [{ kind: "user", id: "u1", text: "x", ts: 1 }] } }, lead ? "b1" : "b2")
    b.add({ type: "agent.exited", data: { code: 0, reason: "killed" } }, "b1")
    b.add({ type: "run.ended", data: { reason: "shutdown", agents: [] } })
    store.close()
    return { a: a.runId, b: b.runId }
  }

  for (const [what, lead] of [
    ["only a worker was taken over", false],
    ["the lead was busy and kept its own conversation", true],
  ] as const)
    test(`${what}: two conversations stay two entries, each with its own lead session`, async () => {
      const p = project()
      const ids = borrowed(p.root, lead)
      const d = await p.open()
      expect(
        listRunSummaries(d.runtime)
          .filter((r) => r.agents > 0)
          .map((r) => r.runId),
      ).toEqual([ids.b, ids.a])
      await resumeRun(d.runtime, ids.a)
      expect(d.runtime.runId).toBe(ids.a)
      expect(d.runtime.orchestrator()?.session?.resumeId()).toBe("native-a1")
    })

  test("fold into one entry; resuming either one continues the latest, with the native session its first run recorded", async () => {
    const p = project()
    const ids = duplicated(p.root)
    const d = await p.open()
    const shown = listRunSummaries(d.runtime).filter((r) => r.agents > 0)
    expect(shown.map((r) => r.runId)).toEqual([ids.b, ids.other])
    expect(shown[0]).toMatchObject({ title: "build the shop", earlier: [ids.a] })
    // the daemon went on with it by itself (its lead was up), and the list agrees
    expect(d.runtime.runId).toBe(ids.b)
    await resumeRun(d.runtime, ids.a)
    expect(d.runtime.runId).toBe(ids.b)
    // that lead never got a message, so its own run holds no session id: the run it continued does
    expect(d.runtime.orchestrator()?.session?.resumeId()).toBe("native-1")
    expect(texts(d.runtime.state)).toEqual(["build the shop"])
    // nothing was deleted, and an export of the entry has all of it
    expect(d.runtime.store.query({ runId: ids.a }).length).toBeGreaterThan(3)
    expect(exportRun(d.runtime, ids.b, "md").match(/> build the shop/g)?.length).toBe(1)
  })
})
