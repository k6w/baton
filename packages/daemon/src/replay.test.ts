import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CONTROL_PROTOCOL_VERSION, ipcPath } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { type ControlServer, startControlServer } from "./control.ts"
import { type Daemon, startDaemon } from "./daemon.ts"

setDefaultTimeout(60_000)

let daemon: Daemon
let server: ControlServer
const root = mkdtempSync(join(tmpdir(), "baton-replay-"))
const sock = join(root, "slow.sock")
const PAD = "x".repeat(1000)
const gate = { paused: false }

const emitLogs = (n: number, tag: string) => {
  for (let i = 0; i < n; i++) daemon.runtime.emit({ type: "log", data: { level: "info", message: `${tag} ${i} ${PAD}` } })
}

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "t.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } },
  })
  // tiny limits so a few thousand small events overflow them
  server = startControlServer(
    daemon.runtime,
    sock,
    { onShutdown: () => {} },
    {
      maxPendingBytes: 64 * 1024,
      replayLowBytes: 16 * 1024,
      replayPage: 25,
      socketHighBytes: 8 * 1024,
      // a client that stops reading: the socket takes nothing while `gate.paused`
      wrapSocket: (s) => ({ ...s, write: (b) => (gate.paused ? 0 : s.write(b)), end: () => s.end(), queued: () => s.queued?.() ?? 0 }),
    },
  )
})

afterAll(async () => {
  server?.stop()
  await daemon?.stop()
})

/** A raw client that reads only when told to. */
function slowClient() {
  const s = net.connect(ipcPath(sock))
  let buf = ""
  const msgs: { id?: number; method?: string; params?: any; result?: any }[] = []
  let closed = false
  s.on("data", (b: Buffer) => {
    buf += b.toString("utf8")
    let nl = buf.indexOf("\n")
    while (nl >= 0) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (line.trim()) msgs.push(JSON.parse(line))
      nl = buf.indexOf("\n")
    }
  })
  s.on("close", () => {
    closed = true
  })
  s.on("error", () => {})
  let id = 0
  const send = (method: string, params: unknown) => s.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`)
  return { s, msgs, send, closed: () => closed }
}

async function until(pred: () => boolean, ms = 30_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(10)
  }
}

describe("paced replay", () => {
  test("a slow client gets the whole run, in order, without being disconnected", async () => {
    emitLogs(1500, "old") // ~1.5 MB backlog, far over the 64 KiB cap
    const c = slowClient()
    await new Promise<void>((r) => c.s.once("connect", () => r()))
    c.send("hello", { client: "test", version: CONTROL_PROTOCOL_VERSION })
    await until(() => c.msgs.some((m) => m.id === 1))
    c.send("events.subscribe", { fromSeq: 0, types: ["log"] })
    await until(() => c.msgs.some((m) => m.id === 2))
    expect(c.msgs.find((m) => m.id === 2)?.result.replay).toBe(true)
    // stop reading for a while, and let more events (live) pile up meanwhile
    gate.paused = true
    emitLogs(1500, "new")
    await Bun.sleep(400)
    // then read at a trickle
    for (let i = 0; i < 20 && !c.closed(); i++) {
      gate.paused = false
      await Bun.sleep(5)
      gate.paused = true
      await Bun.sleep(20)
    }
    gate.paused = false
    const want = daemon.runtime.store.query({ runId: daemon.runtime.runId, types: ["log"] }).map((e) => e.seq)
    const got = () => c.msgs.filter((m) => m.method === "event").map((m) => m.params.event.seq as number)
    await until(() => got().length >= want.length || c.closed())
    expect(c.closed()).toBe(false)
    expect(got()).toEqual(want)
    await until(() => c.msgs.some((m) => m.method === "events.replayed"))
    // and it is live afterwards
    emitLogs(3, "live")
    await until(() => got().length === want.length + 3)
    c.s.end()
  })

  test("a live subscriber that stops reading is resynced from the store, not disconnected", async () => {
    const c = slowClient()
    await new Promise<void>((r) => c.s.once("connect", () => r()))
    c.send("hello", { client: "test", version: CONTROL_PROTOCOL_VERSION })
    c.send("events.subscribe", { types: ["log"] })
    await until(() => c.msgs.some((m) => m.id === 2))
    const from = c.msgs.find((m) => m.id === 2)?.result.lastSeq as number
    gate.paused = true
    emitLogs(2000, "burst") // ~2 MB of live events against a 64 KiB cap
    await Bun.sleep(300)
    gate.paused = false
    const want = daemon.runtime.store.query({ runId: daemon.runtime.runId, fromSeq: from, types: ["log"] }).map((e) => e.seq)
    const got = () => c.msgs.filter((m) => m.method === "event").map((m) => m.params.event.seq as number)
    await until(() => got().length >= want.length || c.closed())
    expect(c.closed()).toBe(false)
    expect(got()).toEqual(want)
    // the dropped events came back through a replay
    expect(c.msgs.some((m) => m.method === "events.replayed")).toBe(true)
    c.s.end()
  })

  test("BatonClient.live() resolves only once the paced replay is complete", async () => {
    const client = await BatonClient.open(sock, "test")
    const run = await client.live()
    const logs = daemon.runtime.store.query({ runId: daemon.runtime.runId }).at(-1)?.seq ?? 0
    expect(run.state.lastSeq).toBeGreaterThanOrEqual(logs)
    await run.stop()
    client.close()
  })
})
