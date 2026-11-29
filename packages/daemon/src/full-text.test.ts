import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { clipWithPointer, textPart } from "./full-text.ts"
import { buildMcpServer } from "./mcp.ts"
import { ensureRemote, remoteSecrets, stopRemote } from "./remote.ts"
import type { Runtime } from "./runtime.ts"
import { webItem } from "./web-view.ts"

setDefaultTimeout(30_000)
const daemons: Daemon[] = []
afterAll(() => {
  for (const d of daemons) d.stop()
})

type Tools = Record<string, { handler?: (...a: unknown[]) => unknown; callback?: (...a: unknown[]) => unknown }>
function tools(rt: Runtime, agentId: string) {
  const server = buildMcpServer(rt, rt.agents.get(agentId) as NonNullable<ReturnType<typeof rt.agents.get>>)
  const registered = (server as unknown as { _registeredTools: Tools })._registeredTools
  return async (name: string, args: Record<string, unknown> = {}) => {
    const t = registered[name]
    const fn = t?.handler ?? t?.callback
    if (!fn) throw new Error(`no tool ${name}`)
    const r = (await fn(args, {})) as { content: { text: string }[]; isError?: boolean }
    return r.content.map((c) => c.text).join("")
  }
}

async function daemon(): Promise<Runtime> {
  return (await daemonFull()).runtime
}

async function daemonFull(): Promise<Daemon> {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-full-"))
  const d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "m.sock"),
    overrides: { bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" }, policy: { preset: "yolo" } },
  })
  daemons.push(d)
  return d
}

/** Reassemble every part read_result / read_message hands back (each part: a header line, then its text). */
async function readAll(call: (part: number) => Promise<string>) {
  const first = await call(1)
  const total = Number(/^\[part 1 of (\d+)/.exec(first)?.[1])
  const parts = [first]
  for (let n = 2; n <= total; n++) parts.push(await call(n))
  for (const [i, p] of parts.entries()) expect(p.startsWith(`[part ${i + 1} of ${total}`)).toBe(true)
  return { total, text: parts.map((p) => p.slice(p.indexOf("\n") + 1)).join("") }
}

describe("full results", () => {
  test("a 60k-char result is clipped in wait_for_results with a pointer; read_result returns parts that reassemble exactly", async () => {
    const d = await daemonFull()
    const rt = d.runtime
    const lead = await rt.spawn({ adapter: "mock", name: "lead", isOrchestrator: true, options: { speed: 0, coordinatorOnly: true } })
    // varied text, so a wrong offset can't reassemble by accident
    const long = `BEGIN ${Array.from({ length: 8000 }, (_, i) => `line ${i};`).join("")}`.slice(0, 59_980)
    const result = `${long} VERDICT: ok`
    expect(result.length).toBeGreaterThan(59_000)
    await rt.spawn({ adapter: "mock", name: "w1", parentId: lead.agentId, prompt: "work", options: { speed: 0, steps: [], reply: result } })
    const lt = tools(rt, lead.agentId)
    const got = await lt("wait_for_results", { agents: ["w1"], timeout_s: 20 })
    expect(got).toContain("BEGIN")
    expect(got).toContain("VERDICT: ok")
    expect(got.length).toBeLessThan(20_000)
    const omitted = Number(/… ([\d,]+) chars omitted — read_result\("w1"\)/.exec(got)?.[1]?.replace(/,/g, ""))
    expect(omitted).toBeGreaterThan(40_000)
    expect(got).toContain('result_id "w1-1"')
    expect(got).toContain(`[clipped: ${omitted.toLocaleString("en-US")} chars omitted`)

    const all = await readAll((part) => lt("read_result", { agent: "w1", part }))
    expect(all.total).toBe(4)
    expect(all.text.startsWith("result ok")).toBe(true)
    expect(all.text).toContain(result)
    // by result id too, and from another worker's MCP server
    expect((await readAll((part) => lt("read_result", { agent: "w1-1", part }))).text).toBe(all.text)
    expect(await lt("read_result", { agent: "nobody" })).toContain("no stored result")

    // the control API (TUI / web "open full result") returns the same text
    const msg = rt.state.bus.findLast((m) => m.kind === "result" && m.resultId === "w1-1")
    expect(msg?.omitted).toBe(omitted)
    expect(rt.fullText({ messageId: msg?.messageId })?.text).toBe(all.text)
    const item = rt.state.feed(lead.agentId).items.find((i) => i.kind === "bus" && i.resultId === "w1-1")
    expect(item && item.kind === "bus" ? item.omitted : 0).toBe(omitted)
    const c = await BatonClient.open(d.socketPath)
    try {
      expect((await c.call("bus.full", { messageId: msg?.messageId })).text).toBe(all.text)
      expect((await c.call("bus.full", { resultId: "w1-1" })).resultId).toBe("w1-1")
    } finally {
      c.close()
    }

    // web: the card says it was clipped and the page fetches the whole text from /api/full
    const card = item ? webItem(item, { name: (x) => rt.state.agents.get(x)?.name ?? x })[0] : undefined
    expect(card).toMatchObject({ k: "handoff", full: { msg: msg?.messageId, result: "w1-1", omitted } })
    const web = ensureRemote(rt)
    try {
      const token = remoteSecrets(rt.projectRoot).token
      const r = await fetch(`http://127.0.0.1:${web.port}/api/full?msg=${msg?.messageId}&result=w1-1`, { headers: { Authorization: `Bearer ${token}` } })
      expect(((await r.json()) as { text: string }).text).toBe(all.text)
      const none = await fetch(`http://127.0.0.1:${web.port}/api/full?msg=msg_nope`, { headers: { Authorization: `Bearer ${token}` } })
      expect(none.status).toBe(404)
    } finally {
      stopRemote(rt)
    }
  })

  test("a long plain message is stored too: read_message returns it whole", async () => {
    const rt = await daemon()
    const lead = await rt.spawn({ adapter: "mock", name: "lead", isOrchestrator: true, options: { speed: 0, coordinatorOnly: true } })
    const w = await rt.spawn({ adapter: "mock", name: "w2", parentId: lead.agentId, options: { speed: 0, steps: [] } })
    const body = Array.from({ length: 3000 }, (_, i) => `msg ${i}`).join("\n")
    const id = rt.send({ from: w.agentId, to: lead.agentId, body, kind: "chat" })
    // the idle lead gets it as its next prompt: the body on the bus carries the pointer
    const sent = rt.state.bus.findLast((m) => m.messageId === id)
    expect(sent?.body).toContain(`chars omitted — read_message("${id}")`)
    expect(sent?.body.length).toBeLessThanOrEqual(rt.config.bus.max_body)
    expect(sent?.omitted).toBeGreaterThan(0)
    const all = await readAll((part) => tools(rt, lead.agentId)("read_message", { id, part }))
    expect(all.text).toBe(body)
    expect(await tools(rt, lead.agentId)("read_message", { id: "msg_nope" })).toContain("no message")
  })

  test("a short result isn't clipped and gets no pointer", async () => {
    const rt = await daemon()
    const lead = await rt.spawn({ adapter: "mock", name: "lead", isOrchestrator: true, options: { speed: 0, coordinatorOnly: true } })
    await rt.spawn({ adapter: "mock", name: "w3", parentId: lead.agentId, prompt: "work", options: { speed: 0, steps: [], reply: "All good." } })
    const got = await tools(rt, lead.agentId)("wait_for_results", { agents: ["w3"], timeout_s: 20 })
    expect(got).toContain("All good.")
    expect(got).not.toContain("chars omitted")
    // still stored: the full final message is always readable
    expect(await tools(rt, lead.agentId)("read_result", { agent: "w3" })).toContain("All good.")
  })
})

describe("helpers", () => {
  test("clipWithPointer keeps head and tail, counts what it cut and says how to read it", () => {
    expect(clipWithPointer("short", 100)).toEqual({ text: "short", omitted: 0 })
    const t = `${"a".repeat(5000)}${"b".repeat(5000)}`
    const c = clipWithPointer(t, 1000, 'read_result("x")')
    expect(c.text.length).toBeLessThanOrEqual(1000)
    expect(c.text.startsWith("aaa") && c.text.endsWith("bbb")).toBe(true)
    expect(c.text).toContain(`${c.omitted.toLocaleString("en-US")} chars omitted — read_result("x")`)
    expect(c.text.length - c.text.split("\n")[1]!.length - 2 + c.omitted).toBe(t.length)
  })

  test("textPart: one part for short text, the last part says it's the end", () => {
    expect(textPart("hi", 1, () => "")).toBe("[part 1 of 1 · chars 0–2 of 2 — that's the end]\nhi")
    expect(textPart("abcdef", 9, (n) => `next(${n})`, 4)).toContain("part 2 of 2")
    expect(textPart("abcdef", 1, (n) => `next(${n})`, 4)).toContain("next: next(2)")
  })
})
