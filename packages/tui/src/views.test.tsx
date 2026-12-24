/** Snapshot tests for the team views (timeline, conversations, radar, digest, take-over) on a fixed run. */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { BatonConfig, digest, RunState } from "@batonsh/kernel"
import type { BatonClient } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import type { JSX } from "solid-js"
import { ConversationView } from "./components/Conversation.tsx"
import { DigestCard } from "./components/Digest.tsx"
import { RadarView } from "./components/Radar.tsx"
import { TakeOverView } from "./components/TakeOver.tsx"
import { TimelineView } from "./components/Timeline.tsx"
import { UiContext } from "./context.ts"
import type { DigestJump } from "./digest.ts"
import { createUiState, type UiState } from "./state.ts"
import { T0, teamRun } from "./team-fixture.ts"

// whole-app tests: 5 s is too tight on a busy machine
setDefaultTimeout(30_000)

const events = teamRun()
const disposers: (() => void)[] = []
afterEach(() => {
  for (const d of disposers.splice(0)) d()
})

function runState(untilSec = Number.POSITIVE_INFINITY) {
  const st = new RunState()
  for (const e of events) if (e.ts <= T0 + untilSec * 1000) st.apply(e)
  return st
}

async function mount(view: (ui: UiState) => JSX.Element, opts: { st?: RunState; client?: unknown; width?: number; height?: number } = {}) {
  const config = BatonConfig.parse({ ui: { icons: "ascii" } })
  const ui = createUiState({
    run: opts.st ?? runState(),
    config,
    theme: loadTheme("baton", { appearance: "dark" }),
    persist: false,
    client: opts.client as BatonClient | undefined,
  })
  const t = await testRender(() => <UiContext.Provider value={ui}>{view(ui)}</UiContext.Provider>, { width: opts.width ?? 110, height: opts.height ?? 30 })
  disposers.push(() => {
    ui.dispose()
    t.renderer.destroy()
  })
  const frame = async () => {
    await Bun.sleep(30)
    await t.renderOnce()
    return t.captureCharFrame()
  }
  return { t, ui, frame }
}

test("timeline: lanes, legend, scrub to an approval, enter opens replay at its seq", async () => {
  let opened: number | undefined
  const m = await mount(() => <TimelineView events={events} now={T0 + 60_000} onOpen={(s) => (opened = s)} onClose={() => {}} />)
  let f = await m.frame()
  expect(f).toContain("Timeline")
  expect(f).toContain("lead")
  expect(f).toContain("codex-1")
  expect(f).toContain("claude-2")
  expect(f).toContain("◆")
  expect(f).toContain("⎇")
  expect(f).toMatchSnapshot()
  // to claude-2's lane, then scrub to the start and forward onto the approval at 16s
  m.t.mockInput.pressArrow("down")
  m.t.mockInput.pressArrow("down")
  m.t.mockInput.pressKey("HOME")
  f = await m.frame()
  for (let i = 0; i < 200 && !f.includes("◆ Run rm -rf dist"); i++) {
    m.t.mockInput.pressArrow("right")
    f = await m.frame()
  }
  expect(f).toContain("◆ Run rm -rf dist (waited 30s, ana)")
  m.t.mockInput.pressEnter()
  await m.frame()
  expect(events.find((e) => e.seq === opened)?.type).toBe("permission.requested")
})

test("conversations: pairs, latency, unanswered pinned", async () => {
  const m = await mount(() => <ConversationView onClose={() => {}} now={T0 + 90_000} agent="claude-2" />)
  const f = await m.frame()
  expect(f).toContain("Waiting for an answer (1)")
  expect(f).toContain("may I touch src/api?")
  expect(f).toContain("codex-1 ↔ lead")
  expect(f).toContain("↩ 8s")
  expect(f).toContain("POST /api/login")
  expect(f.replace(/\d\d:\d\d:\d\d/g, "hh:mm:ss")).toMatchSnapshot()
})

test("conversations: r composes and sends to the thread as you", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const client = { call: async (method: string, params: Record<string, unknown>) => void calls.push({ method, params }) }
  const m = await mount(() => <ConversationView onClose={() => {}} now={T0 + 90_000} />, { client })
  await m.frame()
  // first conversation: the one with the open request (codex-1 ↔ lead)
  m.t.mockInput.pressKey("r")
  await m.frame()
  await m.t.mockInput.typeText("go ahead")
  m.t.mockInput.pressEnter()
  await m.frame()
  expect(calls.map((c) => c.params.to).sort()).toEqual(["a1", "lead"])
  expect(calls[0]).toMatchObject({ method: "bus.send", params: { body: "go ahead", kind: "chat" } })
})

test("radar: overlap in red, claims, s syncs everyone on the file", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const client = {
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      return { clean: true, conflicts: [] }
    },
  }
  const m = await mount(() => <RadarView onClose={() => {}} />, { st: runState(49), client })
  const f = await m.frame()
  expect(f).toContain("Conflict radar")
  expect(f).toContain("1 overlapping")
  expect(f).toContain("routes.ts")
  expect(f).toMatchSnapshot()
  // src/ → api/ → login.ts → routes.ts
  for (let i = 0; i < 3; i++) m.t.mockInput.pressArrow("down")
  expect(await m.frame()).toContain("predicted merge conflict: codex-1 × claude-2")
  m.t.mockInput.pressKey("s")
  await m.frame()
  expect(calls.map((c) => [c.method, c.params.agentId])).toEqual([
    ["workspace.sync", "a1"],
    ["workspace.sync", "a2"],
  ])
})

test("digest card: headline and jump keys", async () => {
  const st = runState()
  const d = digest(events, T0 + 35_000, T0 + 35_000 + 18 * 60_000)
  let jumped: DigestJump | undefined
  let closed = false
  const m = await mount(() => <DigestCard digest={d} onJump={(j) => (jumped = j)} onClose={() => (closed = true)} />, { st })
  const f = await m.frame()
  expect(f).toContain("While you were away")
  expect(d.headline).toStartWith("In 18 min: 1 merged · 1 failed")
  expect(f).toContain("In 18 min: 1 merged")
  expect(f).toMatchSnapshot()
  m.t.mockInput.pressKey("2")
  await m.frame()
  expect(closed).toBe(true)
  expect(jumped).toEqual({ kind: "agent", agentId: "a2" })
})

test("take over: parks, runs the CLI in a PTY in the worktree, ctrl+] hands back", async () => {
  const calls: string[] = []
  const client = {
    call: async (method: string) => {
      calls.push(method)
      return method === "agent.takeover"
        ? { agentId: "a2", name: "claude-2", adapter: "claude", sessionId: "sess-claude-2", cwd: "/wt/claude-2" }
        : { ok: true }
    },
  }
  let ran: { argv: string[]; cwd: string } | undefined
  const typed: string[] = []
  let closed = false
  let release: (code: number) => void = () => {}
  const m = await mount(
    () => (
      <TakeOverView
        agentId="a2"
        onClose={() => (closed = true)}
        spawn={(cmd, _size, onData) => {
          ran = cmd
          queueMicrotask(() => onData(new TextEncoder().encode("Claude Code resumed sess-claude-2\r\n> ")))
          return {
            write: (d) => void typed.push(typeof d === "string" ? d : new TextDecoder().decode(d)),
            resize: () => {},
            kill: () => release(0),
            exited: new Promise((r) => (release = r)),
          }
        }}
      />
    ),
    { client },
  )
  let f = await m.frame()
  f = await m.frame()
  expect(calls).toEqual(["agent.takeover"])
  expect(ran).toEqual({ argv: ["claude", "--resume", "sess-claude-2"], cwd: "/wt/claude-2" })
  expect(f).toContain("taking the wheel")
  expect(f).toContain("Claude Code resumed sess-claude-2")
  expect(f).toContain("ctrl+] hand back")
  m.t.mockInput.pressKey("x")
  await m.frame()
  expect(typed.join("")).toContain("x")
  m.t.mockInput.pressKey("]", { ctrl: true })
  await m.frame()
  await Bun.sleep(20)
  expect(calls).toEqual(["agent.takeover", "agent.handback"])
  expect(closed).toBe(true)
})

test("take over: an adapter without a CLI is refused before the worker is parked (its turn isn't interrupted)", async () => {
  const calls: string[] = []
  const client = {
    call: async (method: string) => {
      calls.push(method)
      return method === "agent.takeover" ? { agentId: "x", name: "mocky", adapter: "mock", sessionId: "s", cwd: "/wt" } : { ok: true }
    },
  }
  const st = runState()
  st.apply({
    id: "ex",
    seq: 100_000,
    ts: T0,
    runId: events[0]!.runId,
    agentId: "x",
    type: "agent.spawned",
    data: { agentId: "x", name: "mocky", adapter: "mock", cwd: "/wt" },
  } as never)
  const m = await mount(() => <TakeOverView agentId="x" onClose={() => {}} />, { client, st })
  await m.frame()
  const f = await m.frame()
  expect(f).toContain("Can't take over: mocky runs on mock")
  expect(calls).toEqual([])
  // an agent the TUI doesn't know yet: the daemon's answer decides, and it's handed straight back
  const m2 = await mount(() => <TakeOverView agentId="unknown" onClose={() => {}} />, { client })
  await m2.frame()
  expect(await m2.frame()).toContain("Can't take over: mocky runs on mock")
  expect(calls).toEqual(["agent.takeover", "agent.handback"])
})

test("take over: hand-back waits for the CLI to exit (killing it after a timeout) before Baton resumes", async () => {
  const calls: string[] = []
  const client = {
    call: async (method: string) => {
      calls.push(method)
      return method === "agent.takeover"
        ? { agentId: "a2", name: "claude-2", adapter: "claude", sessionId: "sess-claude-2", cwd: "/wt/claude-2" }
        : { ok: true }
    },
  }
  const signals: string[] = []
  let release: (code: number) => void = () => {}
  let closed = false
  const m = await mount(
    () => (
      <TakeOverView
        agentId="a2"
        exitWaitMs={1500}
        onClose={() => (closed = true)}
        spawn={() => ({
          write: () => {},
          resize: () => {},
          // a CLI that ignores the polite request and only dies when forced
          kill: (force) => {
            signals.push(force ? "kill" : "term")
            if (force) setTimeout(() => release(137), 20)
          },
          exited: new Promise((r) => (release = r)),
        })}
      />
    ),
    { client },
  )
  await m.frame()
  await m.frame()
  m.t.mockInput.pressKey("]", { ctrl: true })
  await m.frame()
  // asked to quit, still running: Baton doesn't resume the session under it
  expect(signals).toEqual(["term"])
  expect(calls).toEqual(["agent.takeover"])
  for (let i = 0; i < 400 && !closed; i++) await Bun.sleep(25)
  expect(signals).toEqual(["term", "kill"])
  expect(calls).toEqual(["agent.takeover", "agent.handback"])
  expect(closed).toBe(true)
})

test("take over: attach mode suspends the screen around the CLI", async () => {
  const calls: string[] = []
  const client = {
    call: async (method: string) => {
      calls.push(method)
      return method === "agent.takeover" ? { agentId: "a1", name: "codex-1", adapter: "codex", sessionId: "sess-codex-1", cwd: "/wt/codex-1" } : { ok: true }
    },
  }
  let ran: string[] | undefined
  let closed = false
  const screen: string[] = []
  const fake = { suspend: () => void screen.push("suspend"), resume: () => void screen.push("resume") }
  const m = await mount(
    () => (
      <TakeOverView
        agentId="a1"
        mode="attach"
        screen={fake}
        attach={async (cmd) => {
          ran = cmd.argv
          return 0
        }}
        onClose={() => (closed = true)}
      />
    ),
    {
      client,
    },
  )
  await m.frame()
  await m.frame()
  expect(screen).toEqual(["suspend", "resume"])
  expect(ran).toEqual(["codex", "resume", "sess-codex-1"])
  expect(calls).toEqual(["agent.takeover", "agent.handback"])
  expect(closed).toBe(true)
})
