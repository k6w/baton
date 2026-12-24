import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { matchGlob } from "./collab.ts"
import { type Daemon, startDaemon } from "./daemon.ts"
import { git } from "./git.ts"
import { heldReasons } from "./stop-guard.ts"
import { takeOver } from "./takeover.ts"

// real git work: slow machines / busy CI need more than the 5s default
setDefaultTimeout(30_000)

let d: Daemon
let client: BatonClient
let root: string

/**
 * The error a daemon call fails with. Not `expect(promise).rejects`: Bun waits on that promise
 * without serving the named pipe the reply comes back on (Windows), so it can hang until the timeout.
 */
const failure = (p: Promise<unknown>) =>
  p.then(
    () => new Error("expected the call to fail"),
    (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
  )

async function until(pred: () => boolean, ms = 8000) {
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

const text = (r: unknown) => JSON.stringify((r as { content: unknown }).content)

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  root = mkdtempSync(join(tmpdir(), "baton-collab-"))
  await git(root, ["init", "-q", "-b", "main"])
  writeFileSync(join(root, "a.ts"), "export const a = 1\n")
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock", plan_approval: true }, bus: { heartbeat_s: 0 }, workspace: { review: "required" } },
  })
  client = await BatonClient.open(d.socketPath)
  await d.runtime.ensureOrchestrator()
})

afterAll(async () => {
  client?.close()
  await d?.stop()
})

describe("collaboration", () => {
  test("workers get worktrees; the orchestrator works in the project", async () => {
    const w = await client.spawn({ adapter: "mock", name: "w1", options: { speed: 0 } })
    const ws = d.runtime.state.workspaces.get(w.agentId)!
    expect(ws.mode).toBe("worktree")
    expect(ws.path).not.toBe(root)
    expect(d.runtime.state.agents.get(w.agentId)!.cwd).toBe(ws.path)
    const lead = d.runtime.orchestrator()!
    expect(d.runtime.state.workspaces.get(lead.info.agentId)!.mode).toBe("shared")
  })

  test("leases: exclusive claims block others and are visible in state", async () => {
    await client.spawn({ adapter: "mock", name: "w2", options: { speed: 0 } })
    const m1 = await mcpFor("w1")
    const m2 = await mcpFor("w2")
    expect(text(await m1.callTool({ name: "claim_files", arguments: { paths: ["src/auth/**"] } }))).toContain("claimed")
    const denied = await m2.callTool({ name: "claim_files", arguments: { paths: ["src/auth/login.ts"] } })
    expect(denied.isError).toBe(true)
    expect(text(denied)).toContain("w1")
    expect(d.runtime.state.workspaces.get(d.runtime.findAgent("w1")!.info.agentId)!.leases.length).toBe(1)
    await m1.callTool({ name: "release_files", arguments: {} })
    expect(text(await m2.callTool({ name: "claim_files", arguments: { paths: ["src/auth/login.ts"] } }))).toContain("claimed")
    await m1.close()
    await m2.close()
    expect(matchGlob("src/auth/**", "src/auth/x/y.ts")).toBe(true)
    expect(matchGlob("README.md", "README.md")).toBe(true)
    expect(matchGlob("src", "src/a.ts")).toBe(true)
  })

  // a dozen git-heavy steps: ~30s on a busy machine, past this file's default
  test("changes are tracked, conflicts predicted, review gate enforced, merge lands the work", async () => {
    const w1 = d.runtime.findAgent("w1")!
    const w2 = d.runtime.findAgent("w2")!
    const p1 = d.runtime.state.workspaces.get(w1.info.agentId)!.path
    const p2 = d.runtime.state.workspaces.get(w2.info.agentId)!.path
    writeFileSync(join(p1, "a.ts"), "export const a = 'w1'\n")
    writeFileSync(join(p2, "a.ts"), "export const a = 'w2'\n")
    await d.runtime.collab.refresh(w1.info.agentId)
    await d.runtime.collab.refresh(w2.info.agentId)
    await until(() => (d.runtime.state.workspaces.get(w2.info.agentId)?.conflicts.length ?? 0) > 0)
    expect(d.runtime.state.workspaces.get(w1.info.agentId)!.files.map((f) => f.path)).toEqual(["a.ts"])
    // the lead is told about the conflict
    await until(() => d.runtime.state.bus.some((m) => m.from === "baton" && m.body.includes("Conflict ahead")))

    const lead = await mcpFor("orchestrator")
    const diff = text(await lead.callTool({ name: "get_diff", arguments: { agent: "w1" } }))
    expect(diff).toContain("w1")
    // review required: merge refuses first
    const refused = await lead.callTool({ name: "merge", arguments: { agent: "w1" } })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain("review")
    // reviewer (explicitly the mock adapter here) approves via submit_review
    expect(text(await lead.callTool({ name: "request_review", arguments: { agent: "w1", reviewer: "mock" } }))).toContain("reviewing w1")
    const reviewer = [...d.runtime.agents.values()].find((a) => a.info.label === "review w1")!
    expect(d.runtime.state.agents.get(reviewer.info.agentId)!.cwd).toBe(p1) // reviews the author's worktree in place
    const rm = await mcpFor(reviewer.info.name)
    await rm.callTool({ name: "submit_review", arguments: { verdict: "approve", notes: "LGTM" } })
    await rm.close()
    await until(() => d.runtime.state.workspaces.get(w1.info.agentId)?.review?.status === "approve")
    // an edit after the approval (same +/- counts) invalidates it
    writeFileSync(join(p1, "a.ts"), "export const a = 'w9'\n")
    const stale = await lead.callTool({ name: "merge", arguments: { agent: "w1" } })
    expect(text(stale)).toContain("review")
    writeFileSync(join(p1, "a.ts"), "export const a = 'w1'\n")
    const merged = await lead.callTool({ name: "merge", arguments: { agent: "w1" } })
    expect(text(merged)).toContain("merged w1")
    expect(readFileSync(join(root, "a.ts"), "utf8")).toBe("export const a = 'w1'\n")
    // w2 now conflicts for real; sync puts markers in its worktree
    const syncRes = text(await lead.callTool({ name: "sync", arguments: { agent: "w2" } }))
    expect(syncRes).toContain("conflicts in a.ts")
    expect(readFileSync(join(p2, "a.ts"), "utf8")).toContain("<<<<<<<")
    // a reviewer that stops without a verdict reviewed nothing: the lead is told, merge refuses
    writeFileSync(join(p2, "a.ts"), "export const a = 'w2 resolved'\n")
    await d.runtime.collab.refresh(w2.info.agentId)
    await lead.callTool({ name: "request_review", arguments: { agent: "w2", reviewer: "mock" } })
    const r2 = [...d.runtime.agents.values()].find((a) => a.info.label === "review w2")!
    await d.runtime.kill(r2.info.agentId)
    await until(() => d.runtime.state.bus.some((m) => m.body.includes("did NOT happen")))
    const unreviewed = await lead.callTool({ name: "merge", arguments: { agent: "w2" } })
    expect(unreviewed.isError).toBe(true)
    expect(text(unreviewed)).toContain("without reviewing")
    await lead.close()
  }, 120_000)

  test("plans wait for the user's approval and track task progress", async () => {
    const lead = await mcpFor("orchestrator")
    const pending = lead.callTool({
      name: "plan_tasks",
      arguments: {
        tasks: [
          { id: "fix", title: "Fix the bug" },
          { id: "test", title: "Add a test", deps: ["fix"] },
        ],
      },
    })
    await until(() => d.runtime.state.plan?.status === "proposed")
    expect(d.runtime.state.tasks.get("test")?.deps).toEqual(["fix"])
    const r = await client.submit("/plan approve go ahead")
    expect(r.output).toBe("plan approved")
    expect(text(await pending)).toContain("go ahead")
    await lead.callTool({ name: "spawn_agent", arguments: { adapter: "mock", task: "pong", task_id: "fix", isolation: "shared" } })
    await until(() => d.runtime.state.tasks.get("fix")?.state === "completed")
    await lead.close()
  })

  test("a taken-over worker can't be merged until it's handed back (/handback)", async () => {
    const w = await client.spawn({ adapter: "mock", name: "held1", options: { speed: 0 } })
    await until(() => d.runtime.state.agents.get(w.agentId)?.status === "ready")
    const p = d.runtime.state.workspaces.get(w.agentId)!.path
    writeFileSync(join(p, "held.ts"), "export const h = 1\n")
    await d.runtime.collab.refresh(w.agentId)
    await takeOver(d.runtime, w.agentId, { by: "ana" })
    const r = await d.runtime.collab.merge(w.agentId)
    expect(r.status).toBe("failed")
    expect(r.detail).toContain("taken over by ana")
    expect(existsSync(join(root, "held.ts"))).toBe(false)
    const back = await client.submit("/handback held1")
    expect(back.output).toBe("handed back: held1")
    expect(d.runtime.agents.get(w.agentId)?.held).toBeUndefined()
    // now only the usual gates apply (review required here)
    expect((await d.runtime.collab.merge(w.agentId)).detail).toContain("review")
    expect((await failure(client.submit("/handback held1"))).message).toContain("isn't taken over")
    await client.kill(w.agentId)
  })

  test("rejecting a hunk announces the worktree's new stats (workspace.changed)", async () => {
    // the file is in the project before the worker starts, so its worktree base has it
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`)
    writeFileSync(join(root, "long.txt"), `${lines.join("\n")}\n`)
    await git(root, ["add", "long.txt"])
    await git(root, ["commit", "-q", "-m", "base for the revert test"])
    const w = await client.spawn({ adapter: "mock", name: "reverter", options: { speed: 0 } })
    const p = d.runtime.state.workspaces.get(w.agentId)!.path
    // two separate edits far apart → two hunks
    lines[2] = "changed early"
    lines[27] = "changed late"
    writeFileSync(join(p, "long.txt"), `${lines.join("\n")}\n`)
    await d.runtime.collab.refresh(w.agentId)
    const total = () => d.runtime.state.workspaces.get(w.agentId)?.files.find((f) => f.path === "long.txt")
    const before = total()
    expect(before?.added).toBeGreaterThanOrEqual(2)
    const seq = d.runtime.store.query({ runId: d.runtime.runId, types: ["workspace.changed"] }).length
    await d.runtime.collab.revertHunk(w.agentId, "long.txt", 0)
    const changed = d.runtime.store.query({ runId: d.runtime.runId, types: ["workspace.changed"] })
    expect(changed.length).toBeGreaterThan(seq) // was: none, so cards kept the old stats
    expect(total()?.added).toBe((before?.added ?? 0) - 1)
    await client.kill(w.agentId)
  })

  test("killing an agent removes its worktree folder; unmerged work is saved on its branch first", async () => {
    const w3 = await client.spawn({ adapter: "mock", name: "w3", options: { speed: 0 } })
    const ws3 = d.runtime.state.workspaces.get(w3.agentId)!
    await client.kill(w3.agentId)
    // the reply doesn't wait for git: the worktree goes right after
    await d.runtime.agents.get(w3.agentId)?.cleanedUp
    expect(existsSync(ws3.path)).toBe(false)
    expect((await git(root, ["branch", "--list", ws3.branch!])).stdout.trim()).toBe("") // nothing of its own: branch gone too
    const w2 = d.runtime.findAgent("w2")!
    const ws2 = d.runtime.state.workspaces.get(w2.info.agentId)!
    await client.kill(w2.info.agentId)
    await w2.cleanedUp
    // unmerged (conflicted) work is never thrown away: it is on the branch, the folder is gone
    expect(existsSync(ws2.path)).toBe(false)
    expect((await git(root, ["log", "-1", "--format=%s", ws2.branch!])).stdout.trim()).toBe("baton wip: w2")
  })
})

describe("shutdown saves", () => {
  test("saving an agent's work when it goes holds the daemon's hard stop", async () => {
    const w = await client.spawn({ adapter: "mock", name: "w5", options: { speed: 0 } })
    const ws = d.runtime.collab.workspaces
    const orig = ws.remove.bind(ws)
    let held: string[] = []
    ws.remove = async (id: string) => {
      held = heldReasons(d.runtime)
      return orig(id)
    }
    try {
      await client.kill(w.agentId)
      await d.runtime.agents.get(w.agentId)?.cleanedUp
    } finally {
      ws.remove = orig
    }
    expect(held).toContain("saving w5's work")
    expect(heldReasons(d.runtime)).toEqual([])
  })
})

describe("storage.clean (/clean)", () => {
  test("reports what Baton keeps on disk and what would go; a dry run removes nothing", async () => {
    const wsBefore = [...d.runtime.state.workspaces.values()].map((w) => w.path).filter((p) => existsSync(p))
    const r = await client.call("storage.clean", { dryRun: true })
    expect(r.summary).toMatch(/Baton uses \d/)
    expect(Array.isArray(r.lines)).toBe(true)
    // live agents' worktrees are never touched
    for (const p of wsBefore) expect(existsSync(p)).toBe(true)
    const real = await client.call("storage.clean", {})
    expect(real.summary).toMatch(/Baton uses \d/)
    for (const p of wsBefore) expect(existsSync(p)).toBe(true)
  })
})

describe("recipes", () => {
  test("builtin + project recipes, /recipe sends the rendered workflow to the lead", async () => {
    const { mkdirSync } = await import("node:fs")
    mkdirSync(join(root, ".baton", "recipes"), { recursive: true })
    writeFileSync(join(root, ".baton", "recipes", "ship.md"), "---\nname: ship\ndescription: our release flow\n---\nRun the release checklist for {task}.")
    const list = await client.call("recipes.list", {})
    expect(list.recipes.map((r) => r.name)).toEqual(expect.arrayContaining(["best-of-3", "plan-execute", "ship"]))
    const r = await client.submit("/recipe ship v2.3")
    expect(r.output).toContain("started")
    const lead = d.runtime.orchestrator()!
    await until(() => d.runtime.state.feed(lead.info.agentId).items.some((i) => i.kind === "user" && i.text.includes("Run the release checklist for v2.3")))
    expect((await failure(client.submit("/recipe best-of-3"))).message).toMatch(/usage/)
  })
})

describe("scope drift", () => {
  test("editing outside the task's files flags the agent and tells the lead", async () => {
    d.runtime.emit({ type: "task.created", data: { taskId: "ui", title: "Fix the button", deps: [], files: ["src/ui/**"] } })
    const w = await client.spawn({ adapter: "mock", name: "drifter", options: { speed: 0 }, taskId: "ui" })
    const p = d.runtime.state.workspaces.get(w.agentId)!.path
    const { mkdirSync } = await import("node:fs")
    mkdirSync(join(p, "src", "ui"), { recursive: true })
    writeFileSync(join(p, "src", "ui", "button.ts"), "export {}\n")
    await d.runtime.collab.refresh(w.agentId)
    expect(d.runtime.state.agents.get(w.agentId)?.attention).toBeUndefined()
    writeFileSync(join(p, "package.json"), "{}\n")
    await d.runtime.collab.refresh(w.agentId)
    expect(d.runtime.state.agents.get(w.agentId)?.attention?.reason).toBe("scope")
    expect(d.runtime.state.bus.some((m) => m.body.includes("outside its task scope"))).toBe(true)
  })

  test("the warning names only the unexpected files, not the whole claimed list", async () => {
    const globs = ["src/a/**", "src/b/**", "src/c/**", "src/d/**", "src/e/**"]
    d.runtime.emit({ type: "task.created", data: { taskId: "many", title: "Wide task", deps: [], files: globs } })
    const w = await client.spawn({ adapter: "mock", name: "wide", options: { speed: 0 }, taskId: "many" })
    const p = d.runtime.state.workspaces.get(w.agentId)!.path
    writeFileSync(join(p, "stray.txt"), "x\n")
    await d.runtime.collab.refresh(w.agentId)
    const msg = d.runtime.state.bus.findLast((m) => m.body.includes("wide changed files outside"))!
    expect(msg.body).toContain("stray.txt")
    expect(msg.body).toContain("its 5 claimed paths")
    expect(msg.body).not.toContain("src/c/**")
    expect(d.runtime.state.agents.get(w.agentId)?.attention?.detail).not.toContain("src/c/**")
  })
})
