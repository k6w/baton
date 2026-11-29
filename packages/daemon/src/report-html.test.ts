import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentEvent, BatonEvent } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { startDaemon } from "./daemon.ts"
import { renderRunReport, reportModel } from "./report-html.ts"

const MIN = 60_000
let seq = 0
function ev(ts: number, e: AgentEvent, agentId?: string): BatonEvent {
  return { id: `e${++seq}`, seq, ts, runId: "r1", ...(agentId ? { agentId } : {}), ...e } as BatonEvent
}
const spawn = (ts: number, id: string, name: string, extra: Record<string, unknown> = {}) =>
  ev(ts, { type: "agent.spawned", data: { agentId: id, name, adapter: "codex", cwd: "/", approval: "auto", ...extra } }, id)

function run(): BatonEvent[] {
  return [
    spawn(0, "L", "orchestrator", { isOrchestrator: true, adapter: "claude" }),
    ev(0, { type: "turn.started", data: { turnId: "a", prompt: "Add a <login> page" } }, "L"),
    spawn(1 * MIN, "W", "codex-1", { parentId: "L", role: "frontend", model: "gpt-5", label: "login page" }),
    ev(1 * MIN, { type: "turn.started", data: { turnId: "b", prompt: "build it" } }, "W"),
    ev(2 * MIN, { type: "tool.call", data: { toolCallId: "t1", kind: "edit", name: "Edit", title: "Edit(src/login.tsx)", status: "in_progress" } }, "W"),
    ev(2 * MIN, { type: "permission.requested", data: { requestId: "p1", title: "Bash(bun install)", options: [] } }, "W"),
    ev(4 * MIN, { type: "permission.resolved", data: { requestId: "p1", optionId: "y", kind: "allow_once", by: "user" } }, "W"),
    ev(5 * MIN, { type: "usage.updated", data: { input: 12_000, output: 3000, costUsd: 0.42 } }, "W"),
    ev(5 * MIN, { type: "usage.updated", data: { input: 8000, output: 1000, costUsd: 0.18 } }, "L"),
    ev(6 * MIN, { type: "workspace.changed", data: { files: [{ path: "src/login.tsx", added: 40, removed: 2 }], added: 40, removed: 2 } }, "W"),
    ev(7 * MIN, { type: "message.completed", data: { messageId: "m1", role: "assistant", text: "Built the **login** page." } }, "W"),
    ev(7 * MIN, { type: "turn.completed", data: { turnId: "b", stopReason: "end_turn" } }, "W"),
    ev(
      7 * MIN,
      { type: "bus.message", data: { messageId: "b1", from: "W", to: "L", kind: "result", body: "result ok (+40 −2)\nBuilt the **login** page." } },
      "L",
    ),
    ev(8 * MIN, { type: "review.verdict", data: { reviewId: "r", author: "W", reviewer: "L", verdict: "approve", notes: "looks right" } }, "W"),
    ev(9 * MIN, { type: "workspace.merge", data: { status: "merged", files: ["src/login.tsx"] } }, "W"),
    ev(10 * MIN, { type: "message.completed", data: { messageId: "m2", role: "assistant", text: "Done: the login page is merged." } }, "L"),
    ev(10 * MIN, { type: "turn.completed", data: { turnId: "a", stopReason: "end_turn" } }, "L"),
  ]
}

test("reportModel: lanes, turns, markers, costs, changes, results", () => {
  const m = reportModel(run())
  expect(m.agents.map((a) => a.name)).toEqual(["orchestrator", "codex-1"])
  const w = m.agents[1]
  expect(w?.turns).toEqual([{ start: 1 * MIN, end: 7 * MIN, outcome: "ok" }])
  expect(w?.markers.map((k) => k.kind)).toEqual(["approval", "result", "review", "merge"])
  expect(w?.markers[0]?.title).toContain("waited 2m")
  expect(w?.costUsd).toBeCloseTo(0.42)
  expect(w?.files).toEqual([{ path: "src/login.tsx", added: 40, removed: 2 }])
  expect(w?.mergedFiles).toEqual(["src/login.tsx"])
  expect(w?.final).toMatchObject({ outcome: "ok", text: "Built the **login** page." })
  expect(m.agents[0]?.final?.text).toBe("Done: the login page is merged.")
  expect(m.totals.costUsd).toBeCloseTo(0.6)
  expect(m.results.length).toBe(1)
  expect(m.headline).toContain("1 merged")
})

test("renderRunReport: a standalone page with every section, escaped, no scripts", () => {
  const html = renderRunReport(run(), { runId: "r1", title: "Add a <login> page", projectName: "shop", redacted: true })
  expect(html).toStartWith("<!doctype html>")
  expect(html).not.toContain("<script")
  expect(html).not.toMatch(/<link|src="http/)
  expect(html).toContain("<h1>Add a &lt;login&gt; page</h1>")
  for (const section of ["Timeline", "Agents", "Costs", "Changes", "Results &amp; reviews", "Full transcript"]) expect(html).toContain(`<h2>${section}</h2>`)
  // a lane per agent, a bar per turn, markers
  expect(html.match(/class="lane"/g)?.length).toBe(2)
  expect(html).toContain('class="bar ok"')
  expect(html).toContain('class="mk merge"')
  expect(html).toContain('class="mk approval"')
  // agent card facts and the result rendered as markdown
  expect(html).toContain("frontend · codex · gpt-5 · “login page”")
  expect(html).toContain("<strong>login</strong>")
  expect(html).toContain("<code>src/login.tsx</code>")
  expect(html).toContain(`<b><span class="add">+40</span> <span class="del">−2</span></b>lines`)
  expect(html).toContain('<span class="pill good">merged</span>')
  expect(html).toContain("secrets redacted")
  expect(renderRunReport(run(), { runId: "r1", title: "x", redacted: false })).toContain("not redacted")
})

test("an empty run still renders", () => {
  const html = renderRunReport([], { runId: "r0", title: "nothing" })
  expect(html).toContain("<h1>nothing</h1>")
  expect(html).not.toContain("<h2>Timeline</h2>")
})

test("baton export --format html: redacted by default through run.export", async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-report-"))
  const d = await startDaemon({ projectRoot: root, socketPath: join(root, "s.sock"), overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } } })
  const c = await BatonClient.open(d.socketPath)
  try {
    const w = await d.runtime.spawn({ adapter: "mock", name: "w", options: { speed: 0 } })
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH"
    d.runtime.emit({ type: "message.completed", data: { messageId: "x", role: "assistant", text: `my key is ${secret}` } }, w.agentId)
    const html = (await c.call("run.export", { runId: d.runtime.runId, format: "html" })).text
    expect(html).toContain("<h2>Timeline</h2>")
    expect(html).not.toContain(secret)
    expect(html).toContain("secrets redacted")
    const raw = (await c.call("run.export", { runId: d.runtime.runId, format: "html", redact: false })).text
    expect(raw).toContain(secret)
    expect(raw).toContain("not redacted")
  } finally {
    c.close()
    await d.stop()
  }
})
