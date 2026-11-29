/**
 * Run titles: from the first task, refined by the lead (set_title), named by the user, carried
 * over by a resume, and shown in the history list, exports and the web view.
 */
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import { startDaemon } from "./daemon.ts"
import { exportRun, listRunSummaries, resumeRun, setRunMeta } from "./history.ts"
import { Runtime } from "./runtime.ts"
import { buildView } from "./web-view.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

function open(store: string, root: string) {
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, orchestrator: { agent: "mock" }, workspace: { isolation: "shared" } })
  const rt = new Runtime({ projectRoot: root, config, storePath: store })
  runtimes.push(rt)
  return rt
}

function tmp() {
  const root = mkdtempSync(join(tmpdir(), "baton-title-"))
  return { root, store: join(root, "state.db") }
}

test("the first task names the run; later input doesn't; the lead refines it; a user's name wins", async () => {
  const { root, store } = tmp()
  const rt = open(store, root)
  const lead = await rt.ensureOrchestrator()
  await rt.userInput(lead.info.agentId, "@lead fix the login redirect loop. It started after the OAuth change.")
  expect(rt.state.title).toBe("fix the login redirect loop")
  expect(rt.state.titleBy).toBe("auto")
  await rt.userInput(lead.info.agentId, "also check the tests")
  expect(rt.state.title).toBe("fix the login redirect loop")
  // the lead, once it understands the task
  expect(rt.setTitle("Login redirect loop after OAuth", "lead")).toBe("Login redirect loop after OAuth")
  expect(listRunSummaries(rt).find((r) => r.current)?.title).toBe("Login redirect loop after OAuth")
  // the user's rename is the live title too, and the lead can't override it
  setRunMeta(rt, rt.runId, { name: "OAuth bug" })
  expect(rt.state.title).toBe("OAuth bug")
  expect(rt.setTitle("Something else", "lead")).toBe("OAuth bug")
  // clearing the name goes back to the task's title
  setRunMeta(rt, rt.runId, { name: "" })
  expect(rt.state.title).toBe("fix the login redirect loop")
  // the web view's header and page title read it from the view
  expect(buildView(rt.state).title).toBe("fix the login redirect loop")
})

test("a resumed run carries its title over (a typed 'continue' is no title); exports use the title", async () => {
  const { root, store } = tmp()
  let rt = open(store, root)
  const lead = await rt.ensureOrchestrator()
  await rt.userInput(lead.info.agentId, "Build the billing page with Stripe checkout")
  const first = rt.runId
  await rt.close()
  runtimes.splice(0)
  rt = open(store, root)
  await resumeRun(rt, first)
  expect(rt.state.title).toBe("Build the billing page with Stripe checkout")
  expect(rt.state.titleBy).toBe("resume")
  await rt.userInput(rt.orchestrator()!.info.agentId, "continue")
  expect(rt.state.title).toBe("Build the billing page with Stripe checkout")
  const runs = listRunSummaries(rt)
  expect(runs.find((r) => r.runId === first)?.title).toBe("Build the billing page with Stripe checkout")
  expect(runs.find((r) => r.current)?.title).toBe("Build the billing page with Stripe checkout")
  expect(exportRun(rt, first, "md")).toStartWith("# Build the billing page with Stripe checkout\n")
  setRunMeta(rt, first, { name: "Billing" })
  expect(exportRun(rt, first, "md")).toStartWith("# Billing\n")
  expect(exportRun(rt, first, "html")).toContain("<h1>Billing</h1>")
})

test("set_title is a lead tool", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
  const root = mkdtempSync(join(tmpdir(), "baton-title-mcp-"))
  const d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  const rt = d.runtime
  try {
    const lead = await rt.ensureOrchestrator()
    const w = await rt.spawn({ adapter: "mock", name: "w1", options: { speed: 0 } })
    const lc = new Client({ name: "lead", version: "1" })
    await lc.connect(new StreamableHTTPClientTransport(new URL(`${rt.mcpBaseUrl}/mcp/${lead.token}`)))
    const res = await lc.callTool({ name: "set_title", arguments: { text: "  Checkout\nflow  " } })
    expect(res.isError).toBeFalsy()
    expect(rt.state.title).toBe("Checkout flow")
    expect(rt.state.titleBy).toBe("lead")
    const wc = new Client({ name: "w1", version: "1" })
    await wc.connect(new StreamableHTTPClientTransport(new URL(`${rt.mcpBaseUrl}/mcp/${rt.agents.get(w.agentId)!.token}`)))
    expect((await wc.listTools()).tools.some((t) => t.name === "set_title")).toBe(false)
    await lc.close()
    await wc.close()
  } finally {
    await d.stop()
  }
})
