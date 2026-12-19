import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { moveBundlePath, takeMoveBundle, writeMoveBundle } from "./move.ts"

const base = mkdtempSync(join(tmpdir(), "baton-move-"))
process.env.BATON_CONFIG_DIR = join(base, "cfg")
process.env.BATON_STATE_DIR = join(base, "state")
const overrides = { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, policy: { preset: "strict" }, daemon: { persist: true } }
const daemons: Daemon[] = []
const clients: BatonClient[] = []

afterAll(async () => {
  for (const c of clients) c.close()
  for (const d of daemons) await d.stop().catch(() => {})
  rmSync(base, { recursive: true, force: true })
})

async function until(pred: () => boolean, ms = 8000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(10)
  }
}

function repo(name: string): string {
  const dir = join(base, name)
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}

test("move: workers first, then the lead resumes its session in the new root with the plan and queued messages", async () => {
  const from = join(base, "parent")
  mkdirSync(from, { recursive: true })
  const to = repo("app")
  let movedTo: string | undefined
  const a = await startDaemon({ projectRoot: from, overrides, onMoved: (dir) => (movedTo = dir) })
  daemons.push(a)
  const cli = await BatonClient.open(a.socketPath, "tui")
  clients.push(cli)
  const rt = a.runtime

  // a lead that has talked, a plan, a worker
  await cli.submit("hello lead")
  await until(() => !!rt.orchestrator() && rt.state.feed(rt.orchestrator()!.info.agentId).items.some((i) => i.kind === "user"))
  const lead = rt.orchestrator()!
  await until(() => !!rt.state.agents.get(lead.info.agentId)?.sessionId && !lead.busy)
  const session = rt.state.agents.get(lead.info.agentId)!.sessionId!
  const { taskId } = await cli.call("task.add", { title: "ship the login page", acceptance: "bun test" })
  await cli.spawn({ adapter: "mock", name: "worker-1", options: { speed: 0 }, approval: "auto" })
  // what waits for the lead right when it moves (held: not handed to the session yet)
  lead.inputs.push({ inputId: "in_x", text: "and then the signup page", mode: "queue", handed: false, author: "dana" })
  lead.inbox.push({ messageId: "m1", from: "w", fromName: "worker-0", kind: "result", body: "done with the header", ts: Date.now() })

  // workers running and no choice: nothing moves, they are named
  const ask = await cli.call("project.move", { to })
  expect(ask.ok).toBe(false)
  expect(ask.workers).toEqual(["worker-1"])
  expect(rt.findAgent("worker-1")).toBeDefined()
  // an agent's connection can't move the session
  const mcp = await BatonClient.open(a.socketPath, "mcp")
  clients.push(mcp)
  const refused = await mcp.call("project.move", { to, workers: "stop" }).then(
    () => undefined,
    (e: unknown) => String(e),
  )
  expect(refused).toContain("only the TUI or the CLI")

  const ok = await cli.call("project.move", { to, workers: "stop" })
  expect(ok).toEqual({ ok: true, to })
  await until(() => cli.closed)
  expect(cli.closing).toEqual({ reason: "move", root: to })
  await until(() => movedTo === to)
  expect(existsSync(moveBundlePath(to))).toBe(true)

  // the daemon in the new root takes the bundle
  const b = await startDaemon({ projectRoot: to, overrides })
  daemons.push(b)
  const rt2 = b.runtime
  expect(existsSync(moveBundlePath(to))).toBe(false)
  await until(() => !!rt2.orchestrator())
  const lead2 = rt2.orchestrator()!
  // the same native session, now with the new root as its cwd
  await until(() => rt2.state.agents.get(lead2.info.agentId)?.sessionId === session)
  expect(rt2.state.agents.get(lead2.info.agentId)?.cwd).toBe(to)
  const task = rt2.state.tasks.get(taskId)
  expect(task?.title).toBe("ship the login page")
  expect(task?.acceptance).toBe("bun test")
  // the queued message and the inbox reach the lead; its conversation came along
  await until(() => rt2.state.feed(lead2.info.agentId).items.some((i) => i.kind === "user" && i.text.includes("and then the signup page")))
  const types = rt2.store.query({ runId: rt2.runId, agentId: lead2.info.agentId }).map((e) => e.type)
  expect(types).toContain("agent.history")
  const notes = rt2.store.query({ runId: rt2.runId, types: ["orch.note"] }).map((e) => (e.type === "orch.note" ? e.data.text : ""))
  expect(notes.some((t) => t.includes(`Moved here from ${from}`))).toBe(true)
  // workers stayed behind
  expect(rt2.findAgent("worker-1")).toBeUndefined()
}, 30_000) // two daemons start and stop: seconds on a loaded machine (the default 5 s timed out)

test("move refuses a missing folder or the folder it already runs in", async () => {
  const root = repo("solo")
  const d = await startDaemon({ projectRoot: root, overrides, onMoved: () => {} })
  daemons.push(d)
  const cli = await BatonClient.open(d.socketPath, "cli")
  clients.push(cli)
  expect((await cli.call("project.move", { to: join(base, "nope") })).error).toContain("is not a folder")
  expect((await cli.call("project.move", { to: root })).error).toContain("already runs in")
  expect(cli.closed).toBe(false)
})

test("a stale or broken bundle is ignored; a plain folder gets a .baton/config.toml so it is found as the project", () => {
  const plain = join(base, "plain")
  mkdirSync(plain, { recursive: true })
  writeMoveBundle({ from: base, to: plain, runId: "r1", at: Date.now() - 60 * 60_000, inputs: [], inbox: [], tasks: [], history: [] })
  expect(existsSync(join(plain, ".baton", "config.toml"))).toBe(true)
  expect(takeMoveBundle(plain)).toBeUndefined()
  expect(existsSync(moveBundlePath(plain))).toBe(false)
  writeMoveBundle({ from: base, to: plain, runId: "r2", at: Date.now(), inputs: [], inbox: [], tasks: [], history: [] })
  expect(takeMoveBundle(plain)?.runId).toBe("r2")
})
