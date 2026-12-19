import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RunState } from "@batonsh/kernel"
import { CHECKPOINT_ASK } from "./checkpoints.ts"
import { type Daemon, startDaemon } from "./daemon.ts"
import { DAEMON_COMMANDS, handleInput } from "./input.ts"

setDefaultTimeout(30_000)
let d: Daemon

const QUOTA = {
  vendor: "Codex",
  windows: [{ id: "primary", label: "5 h window", usedPct: 62, windowMins: 300, resetsAt: Date.UTC(2026, 11, 19, 18, 27) }],
}

async function boot() {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-ctx-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "m.sock"),
    overrides: {
      orchestrator: { agent: "lead" },
      defaults: { worker: "w" },
      agents: {
        lead: { adapter: "mock", options: { speed: 0, context: true } },
        w: { adapter: "mock", options: { speed: 0, context: true, quota: QUOTA } },
        plain: { adapter: "mock", options: { speed: 0, contextControl: false } },
      },
      bus: { heartbeat_s: 0 },
      workspace: { isolation: "shared" },
      policy: { preset: "yolo" },
    },
  })
}
afterEach(() => d?.stop())

const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(10)
  }
}
const viewOf = (name: string) => d.runtime.state.agents.get(d.runtime.findAgent(name)!.info.agentId)!
const idle = (name: string) => until(() => !d.runtime.findAgent(name)!.busy && viewOf(name).status === "ready")

describe("/compact and /clear", () => {
  beforeEach(() => boot())

  test("both are listed in the daemon's commands", () => {
    expect(DAEMON_COMMANDS.compact).toContain("/compact")
    expect(DAEMON_COMMANDS.clear).toContain("/clear")
  })

  test("/compact shrinks a worker's context and keeps the agent", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    await handleInput(rt, `@${name} do some work`)
    await until(() => (viewOf(name!).usage.contextTokens ?? 0) > 9_000)
    await idle(name!)
    const before = viewOf(name!).usage.contextTokens!
    const id = rt.findAgent(name!)!.info.agentId
    const r = await handleInput(rt, `/compact ${name} keep the API notes`)
    expect(r.output).toContain("compacting")
    await until(() => viewOf(name!).usage.contextTokens! < before)
    expect(rt.findAgent(name!)!.info.agentId).toBe(id)
    expect(viewOf(name!).usage.contextLimit).toBe(200_000)
  })

  test("/clear drops the context but keeps the same agent, session and worktree", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    await handleInput(rt, `@${name} do some work`)
    await until(() => (viewOf(name!).usage.contextTokens ?? 0) > 9_000)
    await idle(name!)
    const a = rt.findAgent(name!)!
    const session = a.session
    const r = await handleInput(rt, `/clear ${name}`)
    expect(r.output).toContain("context cleared")
    await until(() => viewOf(name!).usage.contextTokens === 0)
    expect(rt.findAgent(name!)).toBe(a)
    expect(a.session).toBe(session)
    expect(viewOf(name!).cwd).toBe(a.info.cwd)
  })

  test("/clear lets the nearly-full-context checkpoint ask fire again for the new conversation", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    await idle(name!)
    const a = rt.findAgent(name!)!
    const asks = () => a.inbox.filter((m) => m.body === CHECKPOINT_ASK).length
    const full = () => {
      const e = rt.emit(
        { type: "usage.updated", data: { input: 1, cachedInput: 0, output: 1, reasoning: 0, contextTokens: 190_000, contextLimit: 200_000 } },
        a.info.agentId,
      )
      rt.checkpoints.onEvent(a, e)
    }
    full()
    expect(asks()).toBe(1)
    a.inbox.length = 0
    full()
    expect(asks()).toBe(0) // asked once per conversation
    await handleInput(rt, `/clear ${name}`)
    full()
    expect(asks()).toBe(1)
  })

  test("the orchestrator can be targeted by role name", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    await idle("orchestrator")
    const r = await handleInput(rt, "/clear orchestrator")
    expect(r.output).toContain("context cleared")
  })

  test("adapters without it answer 'not supported by <agent>'", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn plain")).routedTo
    await idle(name!)
    expect((await handleInput(rt, `/compact ${name}`)).output).toMatch(/not supported by Mock/i)
    expect((await handleInput(rt, `/clear ${name}`)).output).toMatch(/not supported by Mock/i)
  })

  test("a busy agent is refused; an unknown one or a missing name is an error", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    rt.findAgent(name!)!.busy = true
    await expect(handleInput(rt, `/compact ${name}`)).rejects.toThrow(/working/)
    rt.findAgent(name!)!.busy = false
    await expect(handleInput(rt, "/clear nobody")).rejects.toThrow(/no agent/)
    await expect(handleInput(rt, "/compact")).rejects.toThrow(/usage/)
  })

  test("a vendor's quota reported by an agent lands in the run state and its snapshot", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    await handleInput(rt, "/spawn w")
    await until(() => rt.state.quota.has("Codex"))
    const q = rt.state.quota.get("Codex")!
    expect(q.windows[0]).toMatchObject({ id: "primary", usedPct: 62, windowMins: 300 })
    const again = RunState.fromSnapshot(rt.state.snapshot())
    expect(again.quota.get("Codex")?.windows[0]?.usedPct).toBe(62)
  })
})

describe("quota.updated projection", () => {
  test("sparse updates merge windows by id and keep earlier fields", () => {
    const s = new RunState()
    const ev = (data: unknown, seq: number) => ({ type: "quota.updated", data, seq, ts: seq * 1000, runId: "r", v: 1 }) as never
    s.apply(
      ev(
        {
          vendor: "Codex",
          plan: "plus",
          windows: [
            { id: "primary", usedPct: 10, windowMins: 300, resetsAt: 5 },
            { id: "secondary", usedPct: 3 },
          ],
        },
        1,
      ),
    )
    s.apply(ev({ vendor: "Codex", windows: [{ id: "primary", usedPct: 40 }] }, 2))
    const q = s.quota.get("Codex")!
    expect(q.plan).toBe("plus")
    expect(q.windows.find((w) => w.id === "primary")).toMatchObject({ usedPct: 40, windowMins: 300, resetsAt: 5 })
    expect(q.windows.find((w) => w.id === "secondary")?.usedPct).toBe(3)
    expect(q.ts).toBe(2000)
  })
})
