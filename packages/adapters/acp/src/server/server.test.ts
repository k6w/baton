/**
 * `baton acp` end to end: an in-process ACP client (newline-delimited JSON-RPC over a stream pair)
 * drives a Baton daemon whose lead is the mock adapter.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as acp from "@agentclientprotocol/sdk"
import { type Daemon, startDaemon } from "../../../../daemon/src/daemon.ts"
import { BatonClient } from "../../../../sdk/src/client.ts"
import { BatonAcpServer } from "./server.ts"

setDefaultTimeout(30_000)

let daemon: Daemon | undefined
let server: BatonAcpServer | undefined
let conn: acp.ClientConnection | undefined

afterEach(async () => {
  conn?.close()
  await server?.close().catch(() => {})
  for (const p of (await server?.opened()) ?? []) p.client.close()
  await daemon?.stop()
  daemon = server = conn = undefined
})

/** The lead (a delegating mock) splits every prompt across two mock workers that run `worker`'s options. */
async function setup(
  worker: Record<string, unknown>,
  policy = "yolo",
  opt: { lead?: Record<string, unknown>; sub?: string; startTimeoutMs?: number; planApproval?: boolean; permissionDelayMs?: number; hangSubmit?: boolean } = {},
) {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = realpathSync(mkdtempSync(join(tmpdir(), "baton-acp-srv-")))
  // `sub`: the editor's session/new names a subfolder while initialize already opens the root (--root)
  const cwd = opt.sub ? join(root, opt.sub) : root
  if (opt.sub) mkdirSync(cwd, { recursive: true })
  daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "a.sock"),
    overrides: {
      orchestrator: { agent: "lead", ...(opt.planApproval ? { plan_approval: true } : {}) },
      agents: { lead: opt.lead ?? { adapter: "mock", options: { delegate: true, speed: 0 } }, mock: { adapter: "mock", options: { speed: 0, ...worker } } },
      bus: { heartbeat_s: 0 },
      workspace: { isolation: "shared" },
      policy: { preset: policy },
    },
  })
  const socket = daemon.socketPath
  const opens: string[] = []
  server = new BatonAcpServer({
    // the subfolder's opening "started" the daemon: whichever connection survives must remember it
    open: async (dir) => {
      opens.push(dir)
      const client = await BatonClient.open(socket, "acp")
      // a daemon that never answers the prompt (slow, wedged)
      if (opt.hangSubmit) client.submit = () => new Promise(() => {})
      return { client, started: dir !== root }
    },
    ...(opt.sub ? { defaultRoot: root } : {}),
    settleMs: 300,
    permissionDelayMs: opt.permissionDelayMs ?? 20,
    ...(opt.startTimeoutMs ? { startTimeoutMs: opt.startTimeoutMs } : {}),
  })
  // two pipes: editor → agent and agent → editor, newline-delimited JSON on the wire
  const toAgent = new TransformStream<Uint8Array, Uint8Array>()
  const toClient = new TransformStream<Uint8Array, Uint8Array>()
  server.connect(acp.ndJsonStream(toClient.writable, toAgent.readable))
  const updates: acp.SessionUpdate[] = []
  const permissions: acp.RequestPermissionRequest[] = []
  let onPermission: (r: acp.RequestPermissionRequest) => acp.RequestPermissionResponse | Promise<acp.RequestPermissionResponse> = (r) => ({
    outcome: { outcome: "selected", optionId: r.options.find((o) => o.kind === "allow_once")!.optionId },
  })
  conn = acp
    .client({ name: "test-editor" })
    .onNotification("session/update", (c) => {
      updates.push(c.params.update)
    })
    .onRequest("session/request_permission", (c) => {
      permissions.push(c.params)
      return onPermission(c.params)
    })
    .connect(acp.ndJsonStream(toAgent.writable, toClient.readable))
  const agent = conn.agent
  const init = await agent.request("initialize", { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const { sessionId } = await agent.request("session/new", { cwd, mcpServers: [] })
  return {
    root,
    opens,
    init,
    sessionId,
    agent,
    updates,
    permissions,
    setPermission: (f: typeof onPermission) => {
      onPermission = f
    },
    prompt: (text: string) => agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }),
  }
}

const text = (updates: acp.SessionUpdate[], kind: "agent_message_chunk" | "agent_thought_chunk") =>
  updates
    .filter((u) => u.sessionUpdate === kind)
    .map((u) => (u as { content: { type: string; text?: string } }).content.text ?? "")
    .join("")

test("a prompt streams the lead's messages, the workers' tool calls and the task plan, then ends the turn", async () => {
  const t = await setup({ steps: ["read", "exec"], reply: "All done here." })
  expect(t.init.protocolVersion).toBe(acp.PROTOCOL_VERSION)
  expect(t.init.agentCapabilities?.loadSession).toBe(true)
  expect(t.init.authMethods).toEqual([])
  expect(t.sessionId).toBe(daemon!.runtime.runId)

  const res = await t.prompt("fix the login redirect")

  expect(res.stopReason).toBe("end_turn")
  // the lead's own words as message chunks, in order, the closing summary last
  const said = text(t.updates, "agent_message_chunk")
  expect(said).toContain('Plan: two workers on "fix the login redirect"')
  expect(said).toContain("Done — 2 workers reported back")
  // workers' replies as thoughts, under their names
  expect(text(t.updates, "agent_thought_chunk")).toContain("All done here.")
  // every worker tool call, named after its worker, ends completed
  const calls = t.updates.filter((u) => u.sessionUpdate === "tool_call") as (acp.ToolCall & { sessionUpdate: "tool_call" })[]
  const workerCalls = calls.filter((c) => c.kind === "read" || c.kind === "execute")
  expect(workerCalls.length).toBe(4)
  for (const c of workerCalls) expect(c.title).toMatch(/^mock(-2)?: /)
  const done = t.updates.filter((u) => u.sessionUpdate === "tool_call_update" && u.status === "completed").map((u) => (u as acp.ToolCallUpdate).toolCallId)
  for (const c of calls) expect(done).toContain(c.toolCallId)
  expect(new Set(calls.map((c) => c.toolCallId)).size).toBe(calls.length)
  // the lead really got the prompt
  const lead = daemon!.runtime.state.orchestratorId!
  expect(daemon!.runtime.state.feed(lead).items.some((i) => i.kind === "user" && i.text === "fix the login redirect")).toBe(true)
  expect(daemon!.runtime.state.workers().every((w) => w.status !== "busy")).toBe(true)
})

test("an approval goes to the editor as session/request_permission and its answer back to the agent", async () => {
  const t = await setup({ steps: ["edit"] }, "strict")
  const res = await t.prompt("change the button color")

  expect(res.stopReason).toBe("end_turn")
  // one edit per worker, each asked about under the worker's name
  expect(t.permissions.length).toBe(2)
  for (const p of t.permissions) {
    expect(p.sessionId).toBe(t.sessionId)
    expect(p.toolCall.title).toMatch(/^mock(-2)?: /)
    expect(p.options.some((o) => o.kind === "allow_once")).toBe(true)
    // the tool call it was about went ahead: completed, not denied
    const update = t.updates.find((u) => u.sessionUpdate === "tool_call_update" && u.toolCallId === p.toolCall.toolCallId && u.status) as acp.ToolCallUpdate
    expect(update.status).toBe("completed")
  }
  expect(daemon!.runtime.state.approvals.size).toBe(0)
})

// a 1×1 PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

test("an image in a prompt reaches the lead as an attached image; audio gets a short note instead of silence", async () => {
  const t = await setup({ steps: ["read"] })
  expect(t.init.agentCapabilities?.promptCapabilities?.image).toBe(true)
  const res = await t.agent.request("session/prompt", {
    sessionId: t.sessionId,
    prompt: [
      { type: "text", text: "what is in this picture?" },
      { type: "image", data: PNG, mimeType: "image/png" },
      { type: "audio", data: "AAAA", mimeType: "audio/wav" },
    ],
  })
  expect(res.stopReason).toBe("end_turn")
  expect(text(t.updates, "agent_message_chunk")).toContain("audio isn't supported")
  const lead = daemon!.runtime.state.orchestratorId!
  const said = daemon!.runtime.state.feed(lead).items.find((i) => i.kind === "user")
  expect(said?.kind === "user" && said.text).toBe("what is in this picture? [image: image-1.png]")
  const dir = join(t.root, ".baton", "attachments")
  expect(readdirSync(dir).some((d) => d.startsWith("acp-") && existsSync(join(dir, d, "image-1.png")))).toBe(true)
})

test("closing the server drops the permission asks still waiting out their delay", async () => {
  const t = await setup({ steps: ["edit"] }, "strict", { permissionDelayMs: 60_000 })
  void t.prompt("change the button color").catch(() => {})
  const timers = (server as unknown as { permissionTimers: Set<unknown> }).permissionTimers
  for (let i = 0; i < 400 && !timers.size; i++) await Bun.sleep(10)
  expect(timers.size).toBeGreaterThan(0)
  await server!.close()
  expect(timers.size).toBe(0)
})

test("a denied approval fails the tool call", async () => {
  const t = await setup({ steps: ["edit"] }, "strict")
  t.setPermission((r) => ({ outcome: { outcome: "selected", optionId: r.options.find((o) => o.kind === "reject_once")!.optionId } }))
  const res = await t.prompt("change the button color")

  expect(res.stopReason).toBe("end_turn")
  expect(t.permissions.length).toBe(2)
  for (const p of t.permissions) {
    const failed = t.updates.find((u) => u.sessionUpdate === "tool_call_update" && u.toolCallId === p.toolCall.toolCallId && u.status === "failed")
    expect(failed).toBeDefined()
  }
})

test("session/cancel interrupts the team and the prompt ends as cancelled", async () => {
  const t = await setup({ steps: ["edit", "read", "read"] }, "strict")
  // the editor cancels the turn while Baton waits on an approval, and answers the question as cancelled
  let cancelled = false
  t.setPermission(async () => {
    if (!cancelled) await t.agent.notify("session/cancel", { sessionId: t.sessionId })
    cancelled = true
    return { outcome: { outcome: "cancelled" } }
  })
  const res = await t.prompt("change the button color")

  expect(res.stopReason).toBe("cancelled")
  const lead = daemon!.runtime.state.orchestratorId!
  for (let i = 0; i < 100 && daemon!.runtime.state.agents.get(lead)?.status === "busy"; i++) await Bun.sleep(20)
  expect(["ready", "sleeping"]).toContain(daemon!.runtime.state.agents.get(lead)!.status)
  // the next prompt runs normally
  t.setPermission((r) => ({ outcome: { outcome: "selected", optionId: r.options.find((o) => o.kind === "allow_once")!.optionId } }))
  expect((await t.prompt("try again")).stopReason).toBe("end_turn")
})

test("a /command answered by Baton ends the turn with its output", async () => {
  const t = await setup({})
  const res = await t.prompt("/roles")
  expect(res.stopReason).toBe("end_turn")
  expect(text(t.updates, "agent_message_chunk").length).toBeGreaterThan(0)
})

test("session/load replays the current conversation with the lead", async () => {
  const t = await setup({})
  await t.prompt("hello")
  const before = t.updates.length
  await t.agent.request("session/load", { sessionId: t.sessionId, cwd: t.root, mcpServers: [] })
  const replay = t.updates.slice(before)
  expect(replay.some((u) => u.sessionUpdate === "user_message_chunk" && (u.content as { text: string }).text === "hello")).toBe(true)
  expect(text(replay, "agent_message_chunk")).toContain("workers reported back")
  await expect(t.agent.request("session/load", { sessionId: "nope", cwd: t.root, mcpServers: [] })).rejects.toThrow()
})

test("initialize opening the root while session/new names a subfolder: one connection, and it remembers who started the daemon", async () => {
  const t = await setup({ steps: ["read"] }, "yolo", { sub: "src/app" })
  expect(t.opens.sort()).toEqual([t.root, join(t.root, "src/app")].sort())
  const projects = await server!.opened()
  expect(projects.length).toBe(1)
  expect(projects[0]!.root).toBe(t.root)
  expect(projects[0]!.started).toBe(true)
  expect((await t.prompt("go")).stopReason).toBe("end_turn")
})

test("an agent's multiple-choice question goes to the editor and the picked label back to the agent", async () => {
  const t = await setup({ steps: ["ask"] })
  const res = await t.prompt("pick a color")
  expect(res.stopReason).toBe("end_turn")
  expect(t.permissions.length).toBeGreaterThanOrEqual(2) // each worker asks (one editor prompt per question)
  for (const p of t.permissions) {
    expect(p.options.at(-1)!.kind).toBe("reject_once") // "don't answer"
    expect(p.options.length).toBeGreaterThan(1)
  }
  expect(daemon!.runtime.state.questions.size).toBe(0)
})

test("a lead that cannot start fails the prompt with Baton's reason instead of leaving the editor waiting", async () => {
  const t = await setup({}, "yolo", { lead: { adapter: "no-such-adapter" }, startTimeoutMs: 1500 })
  const started = Date.now()
  // Windows: the daemon takes longer than the start timeout to refuse an unknown adapter, so the prompt ends on
  // that timeout (with its warning) instead; either way the editor isn't left waiting
  if (process.platform === "win32") await t.prompt("hello?").catch(() => {})
  else await expect(t.prompt("hello?")).rejects.toThrow()
  expect(Date.now() - started).toBeLessThan(5_000)
})

test("a daemon that never answers the prompt still ends it once nobody started working", async () => {
  const t = await setup({}, "yolo", { startTimeoutMs: 300, hangSubmit: true })
  const started = Date.now()
  expect((await t.prompt("hello?")).stopReason).toBe("end_turn")
  expect(Date.now() - started).toBeLessThan(5_000)
  expect(text(t.updates, "agent_message_chunk")).toContain("did not start working")
})

test("the lead's proposed plan goes to the editor; approving it there approves it in Baton and the tasks become the plan", async () => {
  const t = await setup({}, "yolo", { planApproval: true })
  const r = await daemon!.runtime.collab.plan([{ title: "Fix the redirect" }, { title: "Add a test" }])
  expect(r.approved).toBe(true)
  const ask = t.permissions.find((p) => p.toolCall.title === "Approve the lead's plan")
  expect(ask).toBeDefined()
  expect(JSON.stringify(ask!.toolCall.content)).toContain("Fix the redirect")
  const plans = t.updates.filter((u) => u.sessionUpdate === "plan") as (acp.Plan & { sessionUpdate: "plan" })[]
  expect(plans.at(-1)!.entries.map((e) => e.content)).toEqual(["Fix the redirect", "Add a test"])
})

test("the editor going away ends the open prompt as cancelled and interrupts the work it started", async () => {
  const t = await setup({ steps: ["edit", "read"] }, "strict")
  let asked!: () => void
  const askedP = new Promise<void>((r) => {
    asked = r
  })
  // the editor never answers: it goes away while the workers wait on it
  t.setPermission(() => {
    asked()
    return new Promise<acp.RequestPermissionResponse>(() => {})
  })
  const prompt = t.prompt("change the button color")
  await askedP
  const [p] = await server!.opened()
  expect(p!.prompted).toBe(true)
  expect(p!.started).toBe(false) // the daemon was already running: it stays, only the work stops
  await server!.close()
  expect((await prompt).stopReason).toBe("cancelled")
  const busy = () => [...daemon!.runtime.state.agents.values()].filter((a) => a.status === "busy" || a.status === "awaiting_approval")
  for (let i = 0; i < 100 && busy().length; i++) await Bun.sleep(20)
  expect(busy().map((a) => a.name)).toEqual([])
})
