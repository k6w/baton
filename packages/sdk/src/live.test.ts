import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ipcPath } from "@batonsh/protocol"
import { connect } from "./client.ts"

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f()
})

const event = (seq: number, text: string) => ({
  seq,
  ts: seq,
  runId: "r1",
  agentId: "a",
  type: "message.completed",
  data: { text, messageId: `m${seq}`, role: "assistant" },
})

/** A daemon that answers the attach and sends the replay only when told to. */
async function slowDaemon() {
  const root = mkdtempSync(join(tmpdir(), "baton-live-"))
  const socketPath = join(root, "t.sock")
  let out: net.Socket | undefined
  const unsubscribed: string[] = []
  const subscribed = Promise.withResolvers<void>()
  const raw = (s: string) => out?.write(s)
  const send = (m: unknown) => raw(`${JSON.stringify({ jsonrpc: "2.0", ...(m as object) })}\n`)
  const answers: Record<string, unknown> = {
    hello: { projectRoot: root, runId: "r1", pid: 1, daemonVersion: "0" },
    "state.snapshot": { runId: "r1", projectRoot: root, projectName: "p", lastSeq: 2, agents: [] },
    "events.subscribe": { subscriptionId: "s1", replay: true },
    "events.unsubscribe": {},
  }
  const server = net.createServer((s) => {
    out = s
    let buf = ""
    s.on("error", () => {})
    s.on("data", (d) => {
      buf += d
      const lines = buf.split("\n")
      buf = lines.pop() ?? ""
      for (const l of lines.filter(Boolean)) {
        const m = JSON.parse(l)
        if (m.method === "events.unsubscribe") unsubscribed.push(m.params.subscriptionId)
        if (m.id !== undefined) send({ id: m.id, result: answers[m.method] })
        if (m.method === "events.subscribe") subscribed.resolve()
      }
    })
  })
  await new Promise<void>((r) => server.listen(ipcPath(socketPath), r))
  const client = await connect({ cwd: root, socketPath, autostart: false })
  cleanup.push(() => {
    client.close()
    server.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    client,
    raw,
    subscribed: subscribed.promise,
    unsubscribed,
    event: (e: unknown) => send({ method: "event", params: { subscriptionId: "s1", event: e } }),
    replayed: () => send({ method: "events.replayed", params: { subscriptionId: "s1" } }),
  }
}

describe("live({ wait: false })", () => {
  test("returns before the replay is in, then catches up", async () => {
    const d = await slowDaemon()
    const live = await d.client.live({ wait: false })
    expect(live.caughtUp).toBe(false)
    // the snapshot was at 2: what is stored after that is news, even while the past still comes in
    expect([1, 2, 3].map((n) => live.isPast(event(n, "") as never))).toEqual([true, true, false])
    expect(live.replayTo).toBe(2)
    expect(live.state.projectName).toBe("p")
    const seen: number[] = []
    live.onEvent((e) => seen.push(e.seq))
    d.event(event(1, "one"))
    d.event(event(2, "two"))
    d.replayed()
    await live.ready
    expect(live.caughtUp).toBe(true)
    expect(seen).toEqual([1, 2])
    expect(live.state.lastSeq).toBe(2)
  })

  test("an event that arrives in many pieces, between others, is read whole", async () => {
    const d = await slowDaemon()
    const live = await d.client.live({ wait: false })
    const texts: string[] = []
    live.onEvent((e) => texts.push((e.data as { text: string }).text))
    await d.subscribed // a reply must not land inside the line
    const big = "grün ".repeat(60_000)
    const line = `${JSON.stringify({ jsonrpc: "2.0", method: "event", params: { subscriptionId: "s1", event: event(2, big) } })}\n`
    d.event(event(1, "one"))
    for (let i = 0; i < line.length; i += 50_000) {
      d.raw(line.slice(i, i + 50_000))
      await Bun.sleep(2)
    }
    d.replayed()
    await live.ready
    expect(texts.map((t) => t.length)).toEqual([3, big.length])
    expect(texts[1] === big).toBe(true)
  })

  test("a resumed run is replayed into the state, not to the listeners; what comes after it is news", async () => {
    const d = await slowDaemon()
    const live = await d.client.live({ wait: false })
    const seen: number[] = []
    live.onEvent((e) => seen.push(e.seq))
    for (const n of [1, 2]) d.event(event(n, `now ${n}`))
    d.replayed()
    await live.ready
    // news moves the line up: 3 is not reported again either
    d.event(event(3, "now 3"))
    // an older run takes over: its log from the first event, then a new one
    for (const n of [1, 2, 3]) d.event({ ...event(n, `past ${n}`), runId: "r0" })
    d.event({ ...event(4, "after"), runId: "r0" })
    const end = Date.now() + 4000
    while (!seen.includes(4) && Date.now() < end) await Bun.sleep(5)
    expect(seen).toEqual([1, 2, 3, 4])
    expect(live.state.runId).toBe("r0")
    expect(live.state.lastSeq).toBe(4)
    expect(live.state.feed("a").items.map((i) => (i.kind === "message" ? i.text : ""))).toEqual(["past 1", "past 2", "past 3", "after"])
  })

  test("stopping during the replay doesn't wait for it, and ends the subscription after", async () => {
    const d = await slowDaemon()
    const live = await d.client.live({ wait: false })
    await live.stop()
    expect(d.unsubscribed).toEqual([])
    d.replayed()
    await live.ready
    expect(d.unsubscribed).toEqual(["s1"])
  })
})
