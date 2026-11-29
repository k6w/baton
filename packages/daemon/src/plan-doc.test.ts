/**
 * The team's PLAN with the mock adapter: the lead's plan seeds it, agents read and edit it over the
 * bus with optimistic concurrency (a stale base_version is refused with the current doc, then the
 * retry lands), every edit is attributed, new workers get its summary, the user exports it to
 * PLAN.md, and the web route lets read-only viewers read it but not add to it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findSection } from "@batonsh/kernel"
import { BatonClient } from "@batonsh/sdk"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { type Daemon, startDaemon } from "./daemon.ts"
import { EXPORT_MARK, planDocDir, readPlanFile } from "./plan-doc.ts"
import { ensureRemote, READ_ONLY_REFUSAL, type RemoteServer, remoteSecrets, remoteShare, stopRemote } from "./remote.ts"
import { harness } from "./testing.ts"

let d: Daemon
let c: BatonClient
let web: RemoteServer
let root: string
const clients: Client[] = []

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  root = mkdtempSync(join(tmpdir(), "baton-plandoc-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "p.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  c = await BatonClient.open(d.socketPath, "test")
  web = ensureRemote(d.runtime)
})
afterAll(async () => {
  for (const x of clients) await x.close().catch(() => {})
  stopRemote(d.runtime)
  c.close()
  await d.stop()
})

async function mcp(token: string, name: string) {
  const cl = new Client({ name, version: "1" })
  await cl.connect(new StreamableHTTPClientTransport(new URL(`${d.runtime.mcpBaseUrl}/mcp/${token}`)))
  clients.push(cl)
  return cl
}
const text = (r: unknown) => ((r as { content?: { text: string }[] }).content ?? []).map((x) => x.text).join("\n")
const versionOf = (s: string) => Number(/PLAN v(\d+)/.exec(s)?.[1] ?? -1)

describe("the team's PLAN", () => {
  let lead: Client
  let a: Client
  let b: Client

  test("plan_tasks seeds it from the plan, in the run state dir (not the repo)", async () => {
    const rt = d.runtime
    rt.setTitle("Rate-limit the login", "user")
    const l = await rt.ensureOrchestrator()
    lead = await mcp(l.token, "lead")
    const res = await lead.callTool({
      name: "plan_tasks",
      arguments: {
        tasks: [
          { id: "lim", title: "Add the limiter" },
          { id: "tst", title: "Tests", deps: ["lim"] },
        ],
      },
    })
    expect(res.isError).toBeFalsy()
    const f = readPlanFile(root, rt.runId)
    expect(f?.version).toBe(1)
    expect(f?.edits[0]).toMatchObject({ op: "seed", section: "*", by: l.info.name })
    expect(findSection(f!.text, "Goal")?.body).toBe("Rate-limit the login")
    expect(findSection(f!.text, "Who does what")?.body).toContain("**lim** Add the limiter — unassigned")
    expect(planDocDir(root).startsWith(join(root, ".baton", "run"))).toBe(true)
    expect(existsSync(join(root, "PLAN.md"))).toBe(false)
    // the projection (TUI pane, web view) has it
    expect(rt.state.planDoc?.version).toBe(1)
  })

  test("concurrent edits of one section: the stale one is refused with the current doc, the retry lands; other sections don't conflict", async () => {
    const rt = d.runtime
    const wa = await rt.spawn({ adapter: "mock", name: "wa", options: { speed: 0, steps: [] } })
    const wb = await rt.spawn({ adapter: "mock", name: "wb", options: { speed: 0, steps: [] } })
    a = await mcp(rt.agents.get(wa.agentId)!.token, "wa")
    b = await mcp(rt.agents.get(wb.agentId)!.token, "wb")
    const ra = text(await a.callTool({ name: "plan_read", arguments: {} }))
    const rb = text(await b.callTool({ name: "plan_read", arguments: {} }))
    const v = versionOf(ra)
    expect(v).toBeGreaterThan(0)
    expect(versionOf(rb)).toBe(v)
    expect(ra).toContain("## Decisions")

    const okA = await a.callTool({ name: "plan_edit", arguments: { section: "Decisions", text: "- token bucket, 5/min per IP", base_version: v } })
    expect(okA.isError).toBeFalsy()
    expect(text(okA)).toContain(`v${v + 1}`)

    // b read the same version: its Decisions edit is stale
    const stale = await b.callTool({ name: "plan_edit", arguments: { section: "Decisions", text: "- sliding window", base_version: v, mode: "append" } })
    expect(stale.isError).toBe(true)
    const st = text(stale)
    expect(st).toContain(`stale: "Decisions" was changed by wa in v${v + 1}`)
    expect(st).toContain("token bucket") // the current doc comes back
    expect(findSection(rt.planDoc.read().text, "Decisions")?.body).toBe("- token bucket, 5/min per IP")

    // retry on the new version
    const retry = await b.callTool({
      name: "plan_edit",
      arguments: { section: "Decisions", text: "- sliding window for bursts", base_version: versionOf(st), mode: "append" },
    })
    expect(retry.isError).toBeFalsy()
    expect(findSection(rt.planDoc.read().text, "Decisions")?.body).toBe("- token bucket, 5/min per IP\n- sliding window for bursts")

    // a different section from the old version still lands
    const other = await b.callTool({ name: "plan_edit", arguments: { section: "Open questions", text: "- Redis or memory?", base_version: v } })
    expect(other.isError).toBeFalsy()

    // attribution: who, when, which section, which version
    const edits = rt.planDoc.read().edits
    expect(edits.slice(-3).map((e) => [e.by, e.section, e.op])).toEqual([
      ["wa", "Decisions", "replace"],
      ["wb", "Decisions", "append"],
      ["wb", "Open questions", "replace"],
    ])
    expect(edits.every((e, i) => i === 0 || e.version === edits[i - 1]!.version + 1)).toBe(true)
    expect(edits.every((e) => e.at > 0)).toBe(true)
    expect(rt.state.planDoc?.version).toBe(edits.at(-1)!.version)
  })

  test("plan_note appends an attributed line to the Log; the user's notes say so", async () => {
    const r = await a.callTool({ name: "plan_note", arguments: { text: "limiter lives in src/auth/limit.ts" } })
    expect(r.isError).toBeFalsy()
    await c.call("plandoc.note", { text: "keep the 429 body short" })
    const log = findSection(d.runtime.planDoc.read().text, "Log")?.body ?? ""
    expect(log).toMatch(/^- \d\d:\d\d wa: limiter lives in src\/auth\/limit\.ts$/m)
    expect(log).toMatch(/^- \d\d:\d\d user: keep the 429 body short$/m)
    expect(d.runtime.planDoc.read().edits.at(-1)).toMatchObject({ by: "user", op: "user", section: "Log" })
  })

  test("the user's whole-doc edit ($EDITOR): stale base refused, current base saved as a user edit", async () => {
    const cur = await c.call("plandoc.read", {})
    const stale = await c.call("plandoc.edit", { text: `${cur.text}\nmine`, baseVersion: cur.version - 1 })
    expect(stale.ok).toBe(false)
    expect(stale.error).toContain("stale")
    expect(stale.doc.version).toBe(cur.version)
    const saved = await c.call("plandoc.edit", { text: cur.text.replace("Redis or memory?", "memory (decided)"), baseVersion: cur.version })
    expect(saved.ok).toBe(true)
    expect(saved.doc.version).toBe(cur.version + 1)
    expect(saved.doc.edits.at(-1)).toMatchObject({ section: "*", op: "user", by: "user" })
    expect(saved.doc.text).toContain("memory (decided)")
  })

  test("/plan export writes PLAN.md; a PLAN.md Baton didn't write needs --force", async () => {
    const out = await c.call("input.submit", { text: "/plan export" })
    expect(JSON.stringify(out)).toContain("PLAN.md")
    const file = readFileSync(join(root, "PLAN.md"), "utf8")
    expect(file.startsWith(EXPORT_MARK)).toBe(true)
    expect(file).toContain("## Decisions")
    // ours: exporting again overwrites
    expect((await c.call("plandoc.export", {})).ok).toBe(true)
    // the user's own PLAN.md is kept
    writeFileSync(join(root, "PLAN.md"), "# my own plan\n")
    const refused = await c.call("plandoc.export", {})
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain("--force")
    expect(readFileSync(join(root, "PLAN.md"), "utf8")).toBe("# my own plan\n")
    expect((await c.call("plandoc.export", { force: true })).ok).toBe(true)
    expect(readFileSync(join(root, "PLAN.md"), "utf8")).toContain("## Who does what")
  })

  test("web: GET /api/plan-doc for everyone with access (viewers too); adding a note is refused for viewers", async () => {
    const base = `http://127.0.0.1:${web.port}`
    const call = (path: string, tok: string, body?: unknown) =>
      fetch(`${base}${path}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${tok}`, "content-type": "application/json", "X-Baton-User": "Ada" },
        body: body ? JSON.stringify(body) : undefined,
      })
    const owner = remoteSecrets(d.runtime.projectRoot).token
    const viewer = /#v=(.+)$/.exec(remoteShare(d.runtime, { name: "Sam" }).url)?.[1] ?? ""
    const r = await call("/api/plan-doc", viewer)
    expect(r.status).toBe(200)
    const doc = (await r.json()) as { version: number; text: string }
    expect(doc.text).toContain("## Decisions")
    const before = d.runtime.planDoc.read().version
    const denied = await call("/api/plan-doc/note", viewer, { text: "from a viewer" })
    expect(denied.status).toBe(403)
    expect(((await denied.json()) as { error: string }).error).toBe(READ_ONLY_REFUSAL)
    expect(d.runtime.planDoc.read().version).toBe(before)
    const ok = await call("/api/plan-doc/note", owner, { text: "from the phone" })
    expect(ok.status).toBe(200)
    expect(findSection(d.runtime.planDoc.read().text, "Log")?.body).toContain("Ada (user): from the phone")
    // the view carries the version so the Plan tab knows when to refetch
    const view = (await (await call("/api/view", owner)).json()) as { planDoc?: { version: number } }
    expect(view.planDoc?.version).toBe(d.runtime.planDoc.read().version)
  })
})

test("a new worker starts with the PLAN's summary and the pointer; no PLAN, no block", async () => {
  const h = harness()
  try {
    await h.rt.spawn({ adapter: "fake", name: "w0" })
    expect(h.fake("w0").cfg.systemPrompt ?? "").not.toContain("## The team's PLAN")
    expect(h.fake("w0").cfg.systemPrompt ?? "").toContain("plan_read()")
    h.rt.setTitle("Dark mode", "user")
    const v = h.rt.planDoc.read().version
    h.rt.planDoc.edit({ section: "Decisions", text: "- CSS variables, no theme lib", base: v, by: "lead" })
    await h.rt.spawn({ adapter: "fake", name: "w1" })
    const sp = h.fake("w1").cfg.systemPrompt ?? ""
    expect(sp).toContain("## The team's PLAN (v2)")
    expect(sp).toContain("### Goal\nDark mode")
    expect(sp).toContain("- CSS variables, no theme lib")
    expect(sp).toContain("Read all of it with plan_read")
  } finally {
    await h.rt.close()
  }
})

test("an assignment updates Who does what; a resumed run carries the PLAN over", async () => {
  const h = harness()
  try {
    await h.rt.collab.plan([{ id: "a", title: "Do A" }])
    h.rt.planDoc.syncTasks()
    const w = await h.rt.spawn({ adapter: "fake", name: "w1" })
    h.rt.collab.assignTask("a", w.agentId)
    expect(findSection(h.rt.planDoc.read().text, "Who does what")?.body).toBe("- **a** Do A — w1 (working)")
    const old = h.rt.runId
    // a new run in the same project adopts it
    const h2 = harness()
    try {
      Object.assign(h2.rt, { projectRoot: h.root })
      expect(h2.rt.planDoc.adopt(old)).toBe(true)
      expect(h2.rt.planDoc.read().text).toContain("Do A — w1")
      expect(h2.rt.planDoc.adopt(old)).toBe(false)
    } finally {
      await h2.rt.close()
    }
  } finally {
    await h.rt.close()
  }
})
