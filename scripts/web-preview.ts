/**
 * Look at the web view without a daemon:
 *   bun scripts/web-preview.ts --sample [--port 4545]                      a made-up run with every state and worst-case text
 *   bun scripts/web-preview.ts <path/to/state.db> [run-id] [--port 4545]   a real run (the newest by default)
 * Serves the page with that run's state; actions only show what they would have sent. Open
 * http://127.0.0.1:4545/#/lead (or #/inbox, #/agents, #/changes, #/plan, #/history…).
 * --empty is a new chat, --read-only a share link, --agents 12 a team of that many at work. GET /drop?for=<ms> cuts every open stream and refuses new ones for that long;
 * GET /push sends the state again, as a running agent would. Use a copy of the log: opening it can upgrade it.
 */

import { REMOTE_PAGE } from "../packages/daemon/src/remote-page.ts"
import { WEB_MANIFEST } from "../packages/daemon/src/web-assets.ts"
import { buildView } from "../packages/daemon/src/web-view.ts"
import { EventStore, RunState } from "../packages/kernel/src/index.ts"
import { crowd, sampleApi, sampleView } from "./web-sample.ts"

const args = process.argv.slice(2)
const port = args.includes("--port") ? Number(args[args.indexOf("--port") + 1]) : 4545
const sample = args.includes("--sample")

function realRun(): () => unknown {
  const [path, want] = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--port")
  if (!path) throw new Error("usage: bun scripts/web-preview.ts --sample | <state.db> [run-id] [--port 4545]")
  const store = new EventStore(path)
  const runs = store.listRuns(50)
  const run = want ? runs.find((r) => r.runId === want || r.runId.endsWith(want)) : runs.find((r) => r.lastSeq > 0)
  if (!run) throw new Error(`no run ${want ?? ""} in ${path}`)
  const st = new RunState()
  for (const e of store.query({ runId: run.runId })) st.apply(e)
  console.log(`${run.runId}: ${st.agents.size} agents`)
  return () => buildView(st)
}
const flag = (f: string) => sample && args.includes(f)
/** `--empty`: a chat nobody has written in yet. `--read-only`: as somebody with a share link sees it. */
const view = !sample
  ? realRun()
  : () => {
      const v = (flag("--agents") ? crowd(Number(args[args.indexOf("--agents") + 1])) : sampleView()) as Record<string, any>
      if (flag("--empty"))
        Object.assign(v, { agents: [], tasks: [], attention: [], messages: [], feeds: { [v.lead.id]: [] }, title: "", pending: [], viewers: [], watchers: [] })
      if (flag("--empty")) Object.assign(v.lead, { status: "ready", cost: 0, tokens: 0, context: 0, activity: undefined, turnStartedAt: undefined })
      if (flag("--read-only")) v.access = { readOnly: true, name: "Sam", sharedBy: "you", expiresAt: Date.now() + 5_400_000 }
      return v
    }
console.log(`http://127.0.0.1:${port}/#/lead`)

// the preview has no login: a token and a name are set before the page starts
const page = (host: string) =>
  REMOTE_PAGE.replace(
    "<script>(() =>",
    `<script>localStorage.setItem(${JSON.stringify(`baton-token:${host}`)}, "preview"); localStorage.setItem("baton:name", '"you"')</script><script>(() =>`,
  )
let downUntil = 0
const open = new Set<ReadableStreamDefaultController<Uint8Array>>()
const line = (v: unknown) => new TextEncoder().encode(`${JSON.stringify(v)}\n`)

Bun.serve({
  port,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url)
    const path = url.pathname
    if (path === "/") return new Response(page(url.host), { headers: { "content-type": "text/html; charset=utf-8" } })
    if (path === "/manifest.webmanifest") return Response.json(WEB_MANIFEST)
    if (/^\/assets\/[\w./-]+$/.test(path) && !path.includes("..")) return new Response(Bun.file(`docs/assets/${path.slice(8)}`))
    if (path === "/push") {
      for (const c of open) c.enqueue(line(view()))
      return new Response("pushed")
    }
    if (path === "/drop") {
      for (const c of open) c.close()
      open.clear()
      downUntil = Date.now() + Number(url.searchParams.get("for") ?? 0)
      return new Response("dropped")
    }
    if (path === "/api/view") return Response.json(view())
    if (path === "/api/stream" && Date.now() < downUntil) return new Response("down", { status: 503 })
    if (path === "/api/stream") {
      let ctrl: ReadableStreamDefaultController<Uint8Array>
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            ctrl = c
            open.add(c)
            c.enqueue(line(view()))
          },
          cancel() {
            open.delete(ctrl)
          },
        }),
        { headers: { "content-type": "application/x-ndjson" } },
      )
    }
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : undefined
    const known = sampleApi(path, url.searchParams, body)
    if (known !== undefined) return Response.json(known)
    if (body) return Response.json({ ok: true, status: "preview", output: `preview: would send ${path} ${JSON.stringify(body)}` })
    return Response.json({ error: "not found" }, { status: 404 })
  },
})
