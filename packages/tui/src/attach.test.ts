/**
 * Attaching to a resumed run with a real daemon: the history comes without what the client drops
 * again, its state is the one the full log adds up to, and scrolling back still reads all of it.
 */
import { afterAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, startDaemon } from "@batonsh/daemon"
import { type FeedItem, RunState } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { createRoot } from "solid-js"
import { LEAD, longRun } from "../bench/long-run.ts"
import { createScrollback } from "./older.ts"
import type { UiState } from "./state.ts"

setDefaultTimeout(60_000)

process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
let daemon: Daemon | undefined
afterAll(async () => {
  await daemon?.stop()
})

const fold = (events: readonly BatonEvent[], whole = false) => {
  const st = new RunState()
  if (whole) {
    st.maxFeed = Number.POSITIVE_INFINITY
    st.trimExited = false
  }
  for (const e of events) st.apply(e)
  return st
}
const view = (st: RunState) => {
  // not from the log: the change counters, and what the snapshot says about the project
  const { version: _v, agentVersions: _av, projectName: _p, projectRoot: _r, branch: _b, viewers: _w, ...rest } = st as unknown as Record<string, unknown>
  return JSON.parse(JSON.stringify(rest, (_k, v) => (v instanceof Map ? [...v.entries()] : v instanceof Set ? [...v] : v)))
}

test("a moved session: scrolling back reaches the items it brought along, which all share one event", async () => {
  const ev = (seq: number, type: string, data: unknown) => ({ id: `e${seq}`, seq, ts: seq, runId: "r", agentId: "a", type, data }) as BatonEvent
  const say = (seq: number) => ev(seq, "message.completed", { messageId: `m${seq}`, role: "assistant", text: `new ${seq}` })
  const brought = Array.from({ length: 300 }, (_, i) => ({ kind: "message", id: `o${i}`, role: "assistant", text: `old ${i}`, done: true, ts: i }))
  for (const news of [250, 700]) {
    const log = [
      ev(1, "agent.spawned", { agentId: "a", name: "a", adapter: "mock", cwd: "/" }),
      // said before the old items came in: shown after them
      say(2),
      ev(3, "agent.history", { fromRun: "r0", items: brought }),
      ...Array.from({ length: news }, (_, i) => say(4 + i)),
    ]
    const run = fold(log)
    const all = fold(log, true).feed("a").items
    expect(run.feed("a").items.length).toBe(400)
    const client = {
      call: async (_m: string, p: { agentId?: string; types?: string[]; fromSeq?: number; toSeq?: number }) => ({
        events: log.filter((e) => e.seq > (p.fromSeq ?? 0) && e.seq <= (p.toSeq ?? 1e9) && (!p.types || p.types.includes(e.type))),
      }),
    }
    const got = await createRoot(async (dispose) => {
      const back = createScrollback({ run, client, toast: (m: string) => expect(m).toBe("") } as unknown as UiState, () => "a")
      back.feed()
      await Promise.resolve()
      await back.toStart()
      const items = back.feed()
      dispose()
      return items
    })
    expect(got.map((it) => it.id)).toEqual(all.map((it) => it.id))
  }
})

test("a resumed run: same state from the slimmed history, scrolling back reaches all of it", async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-attach-"))
  daemon = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "t.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } },
  })
  const rt = daemon.runtime
  // attached before the past run is opened, and after
  const early = await BatonClient.open(daemon.socketPath)
  const before = await early.live()
  const past = rt.store.createRun(root)
  for (const e of longRun(3500, root))
    rt.store.append(past, { type: e.type, data: e.data } as never, { trusted: true, ...(e.agentId ? { agentId: e.agentId } : {}) })
  rt.openRun(past, true)
  const client = await BatonClient.open(daemon.socketPath)
  let bytes = 0
  const subscribe = client.subscribe.bind(client)
  client.subscribe = (h, opts) =>
    subscribe((e) => {
      bytes += JSON.stringify(e).length
      h(e)
    }, opts)
  const after = await client.live()
  // the run goes on: news is sent whole
  const update = { toolCallId: "c4", content: [{ type: "terminal", output: "news of an old call", exitCode: 0 }] }
  rt.store.append(past, { type: "tool.update", data: update } as never, { trusted: true, agentId: "w4" })
  const last = rt.store.lastSeq()
  const end = Date.now() + 30_000
  while ((before.state.lastSeq < last || after.state.lastSeq < last) && Date.now() < end) await Bun.sleep(10)

  const log = rt.store.query({ runId: past })
  const want = view(fold(log))
  expect(view(after.state)).toEqual(want)
  expect(view(before.state)).toEqual(want)
  expect(bytes).toBeLessThan(JSON.stringify(log).length / 3)

  // back to the start: every item as the whole log has it, outputs and diffs included
  const all = fold(log, true).feed(LEAD).items
  expect(all.length).toBeGreaterThan(after.state.feed(LEAD).items.length)
  const got = await createRoot(async (dispose) => {
    const ui = { run: after.state, client, toast: (m: string) => expect(m).toBe("") } as unknown as UiState
    const back = createScrollback(ui, () => LEAD)
    back.feed()
    await Promise.resolve()
    await back.toStart()
    const items: FeedItem[] = back.feed()
    dispose()
    return items
  })
  expect(got.map((it) => it.id)).toEqual(all.map((it) => it.id))
  expect(got).toEqual(all)
  client.close()
  early.close()
})
