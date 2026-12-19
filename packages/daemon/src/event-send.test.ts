/**
 * The live event path to clients: one socket write per tick (not per event), token deltas merged
 * into a few notifications that rebuild the same text, nothing reordered around responses.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { type ControlServer, startControlServer } from "./control.ts"
import { Runtime } from "./runtime.ts"

const dir = mkdtempSync(join(tmpdir(), "baton-send-"))
let rt: Runtime
let server: ControlServer
let writes = 0
let bytes = 0

beforeAll(() => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  rt = new Runtime({ projectRoot: dir, config: BatonConfig.parse({ bus: { heartbeat_s: 0 } }), storePath: join(dir, "state.db") })
  server = startControlServer(
    rt,
    join(dir, "s.sock"),
    { onShutdown: () => {} },
    {
      // the tick never fires here: queued events go out when a request is answered (deterministic)
      eventTickMs: 3_600_000,
      wrapSocket: (s) => ({
        ...s,
        write: (b) => {
          writes++
          bytes += b.byteLength
          return s.write(b)
        },
        end: () => s.end(),
        queued: () => s.queued?.() ?? 0,
      }),
    },
  )
})

afterAll(async () => {
  server?.stop()
  await rt?.close()
})

test("a burst of tokens reaches every client as a few writes, with the same text, in order", async () => {
  const clients = await Promise.all([0, 1].map(() => BatonClient.open(join(dir, "s.sock"), "test")))
  const seen: BatonEvent[][] = [[], []]
  const done = clients.map(
    (c, i) =>
      new Promise<void>((res) => {
        void c.subscribe((e) => {
          seen[i]!.push(e)
          if (e.type === "log" && (e.data as { message: string }).message === "end") res()
        })
      }),
  )
  await Bun.sleep(50)
  writes = 0
  bytes = 0
  const words = Array.from({ length: 500 }, (_, i) => `w${i} `)
  for (const w of words) rt.emit({ type: "message.delta", data: { messageId: "m", role: "assistant", text: w } }, "a")
  rt.emit({ type: "log", data: { level: "info", message: "end" } })
  // queued, not written one by one
  expect(writes).toBe(0)
  // a request's response takes everything queued before it along
  await Promise.all(clients.map((c) => c.call("events.query", { limit: 1 })))
  await Promise.all(done)
  for (const s of seen) {
    const deltas = s.filter((e) => e.type === "message.delta") as BatonEvent<"message.delta">[]
    expect(deltas.map((e) => e.data.text).join("")).toBe(words.join(""))
    expect(deltas.length).toBeLessThanOrEqual(2)
    // seqs only go up; the last delta carries the last token's seq
    const seqs = s.map((e) => e.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
  }
  // what went out: 2 merged deltas + the log + a small response per client, not 501 notifications
  // (each delta alone is ~200 bytes: 501 of them would be ~100 KB per client)
  expect(bytes).toBeLessThan(2 * 10_000)
  for (const c of clients) c.close()
})

test("an event emitted before a response reaches the client before that response", async () => {
  const c = await BatonClient.open(join(dir, "s.sock"), "test")
  const order: string[] = []
  await c.subscribe((e) => {
    if (e.type === "log") order.push(`event:${(e.data as { message: string }).message}`)
  })
  rt.emit({ type: "log", data: { level: "info", message: "before" } })
  await c.call("events.query", { limit: 1 })
  order.push("response")
  expect(order).toEqual(["event:before", "response"])
  c.close()
})

test("a client that stops reading isn't sent its whole backlog as one copy on every retry", async () => {
  const gate = { paused: false }
  let biggest = 0
  const sock = join(dir, "slow.sock")
  const slow = startControlServer(
    rt,
    sock,
    { onShutdown: () => {} },
    {
      wrapSocket: (s) => ({
        ...s,
        write: (b) => {
          if (!gate.paused) return s.write(b)
          biggest = Math.max(biggest, b.byteLength)
          return 0
        },
        end: () => s.end(),
        queued: () => s.queued?.() ?? 0,
      }),
    },
  )
  const c = await BatonClient.open(sock, "test")
  await c.subscribe(() => {})
  await Bun.sleep(50)
  gate.paused = true
  const pad = "x".repeat(1000)
  for (let i = 0; i < 4000; i++) rt.emit({ type: "log", data: { level: "info", message: `${i} ${pad}` } })
  // a few retries of the stalled queue (~4 MB)
  await Bun.sleep(100)
  expect(biggest).toBeGreaterThan(0)
  expect(biggest).toBeLessThanOrEqual(256 * 1024)
  gate.paused = false
  c.close()
  slow.stop()
})
