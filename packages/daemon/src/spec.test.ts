import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { attentionItems, specGoal } from "@batonsh/kernel"
import { BatonClient } from "@batonsh/sdk"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { type Daemon, startDaemon } from "./daemon.ts"
import { git } from "./git.ts"
import { REMOTE_PAGE } from "./remote-page.ts"
import { houseRulesBlock, staticViolations, withProtected } from "./rules.ts"
import { checkTestPaths, classifyRed, SPEC_FILE, specFirstTask, specWorkerBlock } from "./spec.ts"
import { buildView } from "./web-view.ts"

// real git work and a real red run: slower than the 5 s default
setDefaultTimeout(60_000)

let d: Daemon
let client: BatonClient
let root: string

async function until(pred: () => boolean, ms = 20_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(15)
  }
}

async function mcpFor(name: string): Promise<Client> {
  const a = d.runtime.findAgent(name)!
  const c = new Client({ name, version: "1" })
  await c.connect(new StreamableHTTPClientTransport(new URL(`${d.runtime.mcpBaseUrl}/mcp/${a.token}`)))
  return c
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content ?? []).map((c) => c.text).join("\n")

/** The acceptance "test": passes only once the feature (feature.txt) exists. */
const CHECK = `const fs = require("node:fs")
if (!fs.existsSync("feature.txt")) { console.error("expected feature.txt: the feature is missing"); process.exit(1) }
console.log("feature present")
`
const SPEC = `# Greeting file

## Goal
A feature.txt file exists.

## Acceptance criteria
- \`bun spec/check.js\` exits 0.
`

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  root = mkdtempSync(join(tmpdir(), "baton-spec-"))
  await git(root, ["init", "-q", "-b", "main"])
  writeFileSync(join(root, "a.ts"), "export const a = 1\n")
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: {
      orchestrator: { agent: "mock", spec_first: true },
      bus: { heartbeat_s: 0 },
      // the red run and acceptance checks run without asking
      policy: { preset: "yolo" },
    },
  })
  client = await BatonClient.open(d.socketPath)
  await d.runtime.ensureOrchestrator()
})

afterAll(async () => {
  client?.close()
  await d?.stop()
})

describe("spec-first", () => {
  test("red run classification, path checks, goal, protected rules", () => {
    expect(classifyRed(1, "expected feature.txt: the feature is missing").status).toBe("red")
    expect(classifyRed(0, "1 pass").status).toBe("passed")
    expect(classifyRed(127, "bash: bunn: command not found").status).toBe("suspicious")
    expect(classifyRed(1, "error: 0 tests found\nNo tests found").status).toBe("suspicious")
    expect(classifyRed(1, "SyntaxError: Export named 'greet' not found in module 'src/greet.ts'").status).toBe("red")
    expect(classifyRed(null, "").status).toBe("suspicious")
    expect(checkTestPaths([{ path: "./test\\a.test.ts", content: "" }])[0]?.path).toBe("test/a.test.ts")
    expect(() => checkTestPaths([{ path: "../x.ts", content: "" }])).toThrow("inside the project")
    expect(() => checkTestPaths([{ path: "/etc/x", content: "" }])).toThrow("relative")
    expect(() => checkTestPaths([{ path: ".git/hooks/pre-commit", content: "" }])).toThrow(".git")
    expect(() => checkTestPaths([{ path: "SPEC.md", content: "" }])).toThrow("spec_markdown")
    expect(() =>
      checkTestPaths([
        { path: "a.ts", content: "" },
        { path: "./a.ts", content: "" },
      ]),
    ).toThrow("twice")
    expect(specGoal("# SPEC\n\n## Goal\nAdd a greeting\n")).toBe("Add a greeting")
    expect(specGoal("# Spec: rate limiter\n")).toBe("rate limiter")
    const r = withProtected(undefined, ["SPEC.md", "spec/check.js"])
    expect(r?.forbid_paths).toEqual(["SPEC.md", "spec/check.js"])
    expect(houseRulesBlock(r)).toContain("`spec/check.js`")
    expect(specFirstTask("add login")).toContain("propose_spec")
  })

  test("workers are told about the approved spec", () => {
    expect(specWorkerBlock(undefined)).toBeUndefined()
    const b = specWorkerBlock({ paths: [SPEC_FILE, "test/spec.test.ts"], command: "bun test test/spec" })!
    expect(b).toContain("`test/spec.test.ts`")
    expect(b).toContain("`bun test test/spec`")
    expect(b).toContain("Don't edit them")
  })

  test("tests that already pass are flagged on the card; request changes goes back to the lead", async () => {
    const lead = await mcpFor("orchestrator")
    const pending = lead.callTool({
      name: "propose_spec",
      arguments: {
        spec_markdown: SPEC,
        tests: [{ path: "spec/pass.js", content: "console.log('ok')\n" }],
        acceptance_command: "bun spec/pass.js",
      },
    })
    await until(() => d.runtime.state.spec?.status === "proposed")
    const sp = d.runtime.state.spec!
    expect(sp.red?.status).toBe("passed")
    expect(sp.tests.map((t) => t.path)).toEqual(["spec/pass.js"])
    const item = attentionItems(d.runtime.state).find((i) => i.kind === "spec")!
    expect(item.title).toContain("Greeting file")
    expect(item.detail).toContain("already PASS")
    // the red run never touched the user's tree
    expect(existsSync(join(root, "spec"))).toBe(false)
    expect(existsSync(join(root, SPEC_FILE))).toBe(false)
    const r = await client.submit("/spec changes the test must fail until feature.txt exists")
    expect(r.output).toContain("changes requested")
    const res = await pending
    expect(res.isError).toBe(true)
    expect(text(res)).toContain("the test must fail until feature.txt exists")
    expect(text(res)).toContain("propose_spec again")
    expect(d.runtime.state.spec?.status).toBe("changes_requested")
    expect(attentionItems(d.runtime.state).some((i) => i.kind === "spec")).toBe(false)
    expect(existsSync(join(root, "spec"))).toBe(false)
    await lead.close()
  })

  test("propose → red → card → approve: committed, workers' acceptance set, spec files protected, green after the work", async () => {
    const lead = await mcpFor("orchestrator")
    const pending = lead.callTool({
      name: "propose_spec",
      arguments: { spec_markdown: SPEC, tests: [{ path: "spec/check.js", content: CHECK }], acceptance_command: "bun spec/check.js" },
    })
    await until(() => d.runtime.state.spec?.status === "proposed")
    const sp = d.runtime.state.spec!
    expect(sp.red?.status).toBe("red")
    expect(sp.red?.output).toContain("the feature is missing")
    expect(sp.command).toBe("bun spec/check.js")
    // the web inbox gets the whole card: spec, tests, red run
    const v = buildView(d.runtime.state)
    expect(v.spec?.status).toBe("proposed")
    expect(v.spec && "tests" in v.spec ? v.spec.tests?.[0]?.content : "").toBe(CHECK)
    expect(v.attention.some((a) => a.kind === "spec")).toBe(true)
    expect(REMOTE_PAGE).toContain("/api/spec")
    // edit SPEC.md in the card, then approve: one decision for spec + tests
    expect((await client.call("spec.edit", { markdown: `${SPEC}\n- edited by the user\n` })).ok).toBe(true)
    expect(d.runtime.state.spec?.markdown).toContain("edited by the user")
    expect((await client.call("spec.decide", { approved: true, notes: "looks right" })).ok).toBe(true)
    const res = await pending
    expect(res.isError).toBeFalsy()
    expect(text(res)).toContain("spec approved")
    expect(text(res)).toContain("Committed as")
    expect(d.runtime.state.spec?.status).toBe("approved")
    expect(d.runtime.state.spec?.protected).toEqual([SPEC_FILE, "spec/check.js"])
    // landed in the project and committed (only those files)
    expect(readFileSync(join(root, "spec/check.js"), "utf8")).toBe(CHECK)
    expect(readFileSync(join(root, SPEC_FILE), "utf8")).toContain("edited by the user")
    const log = await git(root, ["log", "-1", "--format=%s", "--name-only"])
    expect(log.stdout).toContain("baton: spec — Greeting file")
    expect(log.stdout).toContain("spec/check.js")
    expect(log.stdout).not.toContain("a.ts")

    // a worker gets the approved command as its acceptance and the spec files as forbidden paths
    const w = await client.spawn({ adapter: "mock", name: "sw1", options: { speed: 0 } })
    const info = d.runtime.state.agents.get(w.agentId)!
    expect(info.acceptance).toBe("bun spec/check.js")
    expect(d.runtime.houseRules()?.forbid_paths).toEqual([SPEC_FILE, "spec/check.js"])
    // the tests are in its worktree (part of its base), so they are not "its change"
    const ws = d.runtime.state.workspaces.get(w.agentId)!
    expect(readFileSync(join(ws.path, "spec/check.js"), "utf8")).toBe(CHECK)
    // weakening the test is refused at merge
    writeFileSync(join(ws.path, "spec/check.js"), "process.exit(0)\n")
    writeFileSync(join(ws.path, "feature.txt"), "hi\n")
    const fresh = (await d.runtime.collab.refresh(w.agentId))!
    const bad = await staticViolations(d.runtime.houseRules()!, fresh)
    expect(bad.join("\n")).toContain("spec/check.js")
    // (the lead merging: refused outright; a merge the user starts would ask in the inbox)
    const leadId = d.runtime.orchestrator()!.info.agentId
    const m = await d.runtime.collab.merge(w.agentId, leadId)
    expect(m.status).toBe("failed")
    expect(m.detail).toContain("forbidden path")
    expect(readFileSync(join(root, "spec/check.js"), "utf8")).toBe(CHECK)
    // put the test back: the honest change merges
    writeFileSync(join(ws.path, "spec/check.js"), CHECK)
    await d.runtime.collab.refresh(w.agentId)
    const m2 = await d.runtime.collab.merge(w.agentId, leadId)
    expect(m2.detail ?? "").toBe("")
    expect(m2.status).toBe("merged")
    expect(existsSync(join(root, "feature.txt"))).toBe(true)

    // green: the lead checks the spec in the project
    const g = await lead.callTool({ name: "check_spec", arguments: {} })
    expect(text(g)).toContain("spec green")
    expect(d.runtime.state.spec?.status).toBe("green")
    await lead.close()
  })

  test("/spec <task> sends the lead the spec-first brief", async () => {
    const r = await client.submit("/spec add a greeting")
    expect(r.routedTo).toEqual(["orchestrator"])
    expect(r.output).toContain("spec-first")
  })
})
