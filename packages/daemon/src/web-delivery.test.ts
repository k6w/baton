import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "./daemon.ts"
import { handleInput } from "./input.ts"
import { ensureRemote, type RemoteServer, remotePairing, stopRemote } from "./remote.ts"
import { shareStore } from "./remote-shares.ts"
import { pendingText } from "./web-delivery.ts"

setDefaultTimeout(30_000)

let d: Daemon
let web: RemoteServer
let device: string
let viewer: string
let name: string

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-deliver-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "r.sock"),
    // every turn stops at a question: the agent stays busy until it is answered or interrupted
    overrides: {
      orchestrator: { agent: "mock" },
      agents: { mock: { adapter: "mock", options: { speed: 0, steps: ["ask"] } } },
      bus: { heartbeat_s: 0 },
      workspace: { isolation: "shared" },
    },
  })
  await handleInput(d.runtime, "/spawn mock")
  name = d.runtime.state.agents.get(worker().info.agentId)!.name
  web = ensureRemote(d.runtime, { lan: true })
  // a device that is not on this machine: held to [remote] commands
  const r = await fetch(`http://127.0.0.1:${web.port}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "100.64.0.9" },
    body: JSON.stringify({ code: remotePairing(d.runtime).pairCode }),
  })
  device = ((await r.json()) as { token: string }).token
  viewer = shareStore(root).create({ sharedBy: "me", ttlMs: 600_000, maxViewers: 2 }).token
})

afterAll(async () => {
  stopRemote(d.runtime)
  await d?.stop()
})

const post = (token: string, path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${web.port}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", "x-forwarded-for": "100.64.0.9" },
    body: JSON.stringify(body),
  })
const submit = async (text: string, delivery?: string) => {
  const r = await post(device, "/api/submit", { text: `@${name} ${text}`, delivery })
  expect(r.status).toBe(200)
  return ((await r.json()) as { inputIds: string[] }).inputIds[0] as string
}
const until = async (what: string, ok: () => unknown) => {
  for (let i = 0; i < 200; i++) {
    if (ok()) return
    await Bun.sleep(20)
  }
  throw new Error(`timed out: ${what}`)
}
/** A worker: the simulated lead only plans, so its turns end at once. */
const worker = () => [...d.runtime.agents.values()].find((a) => !a.info.isOrchestrator)!
const events = () => d.runtime.store.query({ runId: d.runtime.runId })
const turns = () => events().filter((e) => e.type === "turn.started").length
const has = (type: string, id: string, via?: string) =>
  events().some((e) => e.type === type && (e.data as any).inputId === id && (!via || (e.data as any).via === via))
/** The agent in the middle of a turn, with nothing waiting. */
const busy = async () => {
  if (!worker().busy) await submit("ask me before you start")
  const last = (type: string) => events().findLast((e) => e.type === type)?.seq ?? 0
  await until("a question", () => worker().busy && last("question.requested") > last("turn.started"))
  await until("an empty queue", () => !worker().inputs.length)
}

test("queue waits for the turn; interrupt stops the turn, then sends", async () => {
  await busy()
  const at = turns()
  const queued = await submit("after this", "queue")
  await Bun.sleep(100)
  expect(has("input.delivered", queued)).toBe(false)
  expect(turns()).toBe(at)
  const now = await submit("drop that, do this", "interrupt")
  await until("both read", () => has("input.delivered", queued) && has("input.delivered", now))
  expect(has("input.delivered", now, "prompt")).toBe(true)
  expect(turns()).toBeGreaterThan(at)
})

test("a waiting message can still go into the turn, or stop it", async () => {
  await busy()
  const a = await submit("look at @a.png too", "queue")
  expect((await post(device, "/api/deliver", { inputId: a, delivery: "steer" })).status).toBe(200)
  // it leaves the queue and the same text goes in as a steer
  expect(has("input.cancelled", a)).toBe(true)
  const again = events().findLast((e) => e.type === "input.pending")?.data as any
  expect(again).toMatchObject({ text: "look at @a.png too", mode: "steer" })
  // it is read at the agent's next step; this one waits at its question, so end the turn
  await post(device, "/api/interrupt", { agentId: worker().info.agentId })
  await until("the steer read", () => !worker().inputs.length)

  await busy()
  const at = turns()
  const b = await submit("this first", "queue")
  expect((await post(device, "/api/deliver", { inputId: b, delivery: "interrupt" })).status).toBe(200)
  await until("read", () => has("input.delivered", b, "prompt"))
  expect(turns()).toBeGreaterThan(at)
})

test("an agent that can't be steered keeps its queue as it is, and the page hears why", async () => {
  await busy()
  const w = worker()
  const steer = w.caps.steer
  const a = await submit("first", "queue")
  const b = await submit("second", "queue")
  w.caps.steer = false
  try {
    const r = await post(device, "/api/deliver", { inputId: a, delivery: "steer" })
    expect(r.ok).toBe(false)
    expect(((await r.json()) as { error: string }).error).toContain("stays queued")
  } finally {
    w.caps.steer = steer
  }
  expect(w.inputs.map((i) => i.inputId)).toEqual([a, b])
  for (const inputId of [a, b]) await post(device, "/api/cancel", { inputId })
})

test("editing a queued message starts from all of it, however long; it stays queued until it is cancelled", async () => {
  await busy()
  const long = `start ${"0123456789 ".repeat(9_000)}end`
  const id = await submit(long, "queue")
  const read = (token: string) =>
    fetch(`http://127.0.0.1:${web.port}/api/pending?id=${id}`, { headers: { Authorization: `Bearer ${token}`, "x-forwarded-for": "100.64.0.9" } })
  expect((await (await read(device)).json()) as unknown).toEqual({ text: long })
  expect((await read(viewer)).status).toBe(403)
  expect(worker().inputs.map((i) => i.inputId)).toEqual([id])
  await post(device, "/api/cancel", { inputId: id })
  expect((await read(device)).ok).toBe(false)
})

test("in streamer mode a message with something masked in it isn't handed back to edit", async () => {
  await busy()
  const plain = await submit("nothing to hide", "queue")
  const secret = await submit("write to jane.doe@example.com", "queue")
  expect(pendingText(d.runtime, plain, true)).toBe("nothing to hide")
  expect(() => pendingText(d.runtime, secret, true)).toThrow("streamer mode")
  expect(pendingText(d.runtime, secret, false)).toContain("jane.doe@example.com")
  for (const inputId of [plain, secret]) await post(device, "/api/cancel", { inputId })
})

test("a message that is already read, or an unknown way, is refused", async () => {
  await busy()
  const at = turns()
  const gone = await post(device, "/api/deliver", { inputId: "in_nope", delivery: "interrupt" })
  expect(gone.ok).toBe(false)
  expect((await post(device, "/api/deliver", { inputId: "in_nope", delivery: "now" })).status).toBe(400)
  expect(turns()).toBe(at)
  expect(worker().busy).toBe(true)
})

test("the same rules as interrupting: a share link can't, and a refused command stops nothing", async () => {
  await busy()
  const at = turns()
  const refused = (await post(viewer, "/api/interrupt", { agentId: worker().info.agentId })).status
  expect(refused).toBe(403)
  expect((await post(viewer, "/api/submit", { text: "stop", delivery: "interrupt" })).status).toBe(refused)
  expect((await post(viewer, "/api/deliver", { inputId: "x", delivery: "interrupt" })).status).toBe(refused)
  expect((await post(device, "/api/submit", { text: "/shutdown", delivery: "interrupt" })).status).toBe(403)
  await Bun.sleep(100)
  expect(turns()).toBe(at)
  expect(worker().busy).toBe(true)
})
