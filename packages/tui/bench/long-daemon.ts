/** The other end of long.bench.tsx: a real daemon (in-memory log) seeded with a long run, on argv[2]'s root. */
import { join } from "node:path"
import { startDaemon } from "@batonsh/daemon"
import { longRun } from "./long-run.ts"

const root = process.argv[2] as string
const items = Number(process.argv[3])
const daemon = await startDaemon({
  projectRoot: root,
  ephemeral: true,
  socketPath: join(root, "t.sock"),
  overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, daemon: { background: true } } as never,
})
const { store, runId } = daemon.runtime
for (const e of longRun(items, root))
  store.append(runId, { type: e.type, data: e.data } as never, { trusted: true, ...(e.agentId ? { agentId: e.agentId } : {}) })
store.flush()
console.log(JSON.stringify({ ready: true, lastSeq: daemon.runtime.state.lastSeq }))
