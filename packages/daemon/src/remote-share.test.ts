import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { presenceText, stateDir, watchers } from "@batonsh/kernel"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import {
  ensureRemote,
  READ_ONLY_REFUSAL,
  type RemoteServer,
  remoteDevices,
  remotePairing,
  remoteRoutes,
  remoteSecrets,
  remoteShare,
  revokeRemote,
  shareWarnings,
  stopRemote,
} from "./remote.ts"
import { formatSpan, parseDuration, SHARE_MAX_ACTIVE, SHARE_MAX_FAILURES, ShareStore } from "./remote-shares.ts"

let d: Daemon
let web: RemoteServer

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-share-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  web = ensureRemote(d.runtime)
})

afterAll(async () => {
  stopRemote(d.runtime)
  await d?.stop()
})

const base = () => `http://127.0.0.1:${web.port}`
const call = (path: string, tok: string, method = "GET", body?: unknown) =>
  fetch(`${base()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${tok}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const tokenOf = (url: string) => /#v=(.+)$/.exec(url)?.[1] ?? ""
// assembled at runtime so secret scanners don't flag the fixture
const SECRET = ["sk-ant-", "api03-", "Vw1Xy2Za3Bc4De5Fg6Hi7Jk8Lm9No0Pq"].join("")

describe("share tokens", () => {
  test("a share is hashed at rest, expires, and is revocable on its own", () => {
    let now = 1_000_000
    const st = new ShareStore(mkdtempSync(join(tmpdir(), "baton-st-")), () => now)
    const { token, share } = st.create({ name: "Sam", sharedBy: "Ada", ttlMs: 30 * 60_000, maxViewers: 2 })
    expect(token.startsWith("v_")).toBe(true)
    expect(share).toMatchObject({ name: "Sam", sharedBy: "Ada", maxViewers: 2, expiresAt: now + 30 * 60_000 })
    expect("tokenHash" in share).toBe(false)
    const file = readdirSync(join(stateDir(), "remote")).find((f) => f.endsWith(".shares.json"))
    expect(file).toBeDefined()
    expect(readFileSync(join(stateDir(), "remote", file!), "utf8")).not.toContain(token)
    expect(st.check(token)?.id).toBe(share.id)
    // device and legacy tokens are not share tokens
    expect(st.check(`d_${token.slice(2)}`)).toBeUndefined()
    now += 30 * 60_000
    expect(st.check(token)).toBeUndefined()
    expect(st.list()).toEqual([])
    const b = st.create({ name: "Kim" })
    expect(st.revoke(b.share.id)).toBe(true)
    expect(st.check(b.token)).toBeUndefined()
    expect(st.revoke(b.share.id)).toBe(false)
  })

  test("default 2h, clamped to a week; names cleaned; too many active links are refused", () => {
    const now = 5_000
    const st = new ShareStore(mkdtempSync(join(tmpdir(), "baton-st-")), () => now)
    expect(st.create().share).toMatchObject({ name: "Guest", expiresAt: now + 2 * 3_600_000 })
    expect(st.create({ ttlMs: 365 * 86_400_000 }).share.expiresAt).toBe(now + 7 * 86_400_000)
    expect(st.create({ name: "  Sam\u0007\n " }).share.name).toBe("Sam")
    // a bad --max-viewers falls back to the default instead of letting nobody (or everybody) in
    expect(st.create({ maxViewers: Number.NaN }).share.maxViewers).toBe(5)
    expect(st.create({ maxViewers: 500 }).share.maxViewers).toBe(50)
    for (let i = st.list().length; i < SHARE_MAX_ACTIVE; i++) st.create()
    expect(() => st.create()).toThrow(/already active/)
    expect(st.revokeAll()).toBe(SHARE_MAX_ACTIVE)
  })

  test("wrong share tokens are limited per address, like pairing codes", () => {
    const st = new ShareStore(mkdtempSync(join(tmpdir(), "baton-st-")))
    const { token } = st.create()
    for (let i = 0; i < SHARE_MAX_FAILURES; i++) expect(st.check(`v_wrong${i}`, "10.0.0.9")).toBeUndefined()
    expect(st.blocked("10.0.0.9")).toBe(true)
    // even the right token waits out the block from that address; others are unaffected
    expect(st.check(token, "10.0.0.9")).toBeUndefined()
    expect(st.check(token, "10.0.0.10")).toBeDefined()
  })

  test("durations", () => {
    expect(parseDuration("2h")).toBe(7_200_000)
    expect(parseDuration("30m")).toBe(1_800_000)
    expect(parseDuration("1d")).toBe(86_400_000)
    expect(parseDuration("45")).toBe(2_700_000)
    expect(parseDuration("soon")).toBeUndefined()
    expect(parseDuration("0h")).toBeUndefined()
    expect(formatSpan(90 * 60_000)).toBe("1h 30m")
    expect(formatSpan(45 * 60_000)).toBe("45m")
  })
})

describe("read-only links on the server", () => {
  test("the link carries only a share token (no device or legacy token) and uses [remote] share_ttl", async () => {
    d.runtime.config.remote.share_ttl = "45m"
    try {
      const link = remoteShare(d.runtime, { name: "Sam", sharedBy: "Ada" })
      expect(link.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#v=v_[\w-]+$/)
      expect(link.url).not.toContain(remoteSecrets(d.runtime.projectRoot).token)
      expect(link.url).not.toContain("#t=")
      expect(link.share.expiresAt - link.share.createdAt).toBe(45 * 60_000)
      expect(link.qr.length).toBeGreaterThan(10)
      // local only: the warning says the link won't work anywhere else
      expect(link.warnings.join(" ")).toContain("only works on this machine")
    } finally {
      d.runtime.config.remote.share_ttl = "2h"
    }
    expect(() => remoteShare(d.runtime, { expires: "whenever" })).toThrow(/isn't a duration/)
  })

  test("warnings: local only, plain HTTP on the network, and anyone-with-the-link", () => {
    expect(shareWarnings({ lan: false, tls: false })[0]).toContain("only works on this machine")
    const lan = shareWarnings({ lan: true, tls: false }).join("\n")
    expect(lan).toContain("Plain HTTP")
    expect(lan).toContain("Anyone with this link")
    expect(shareWarnings({ lan: true, tls: true }).join("\n")).not.toContain("Plain HTTP")
    expect(shareWarnings({ lan: false, tls: false, publicUrl: "https://box.tail.ts.net" }).join("\n")).toContain("Anyone with this link")
    expect(shareWarnings({ lan: false, tls: false }, "https://tunnel.example").join("\n")).not.toContain("only works on this machine")
  })

  test("every route that isn't marked for viewers refuses a read-only token (403), enumerated from the server", async () => {
    const tok = tokenOf(remoteShare(d.runtime, { name: "Robin" }).url)
    const routes = remoteRoutes()
    // the routes viewers may use are exactly the reading ones; every POST is closed to them
    expect(
      routes
        .filter((r) => r.viewer)
        .map((r) => `${r.method} ${r.path}`)
        .sort(),
    ).toEqual(["GET /api/digest", "GET /api/memory", "GET /api/plan-doc", "GET /api/stream", "GET /api/view"])
    expect(routes.filter((r) => r.method === "POST").length).toBeGreaterThan(10)
    for (const r of routes.filter((x) => !x.viewer)) {
      const res = await call(r.path, tok, r.method, r.method === "POST" ? { agentId: "x", confirm: true, text: "/yolo", mode: "yolo", all: true } : undefined)
      expect({ route: `${r.method} ${r.path}`, status: res.status }).toEqual({ route: `${r.method} ${r.path}`, status: 403 })
      expect(((await res.json()) as { error: string }).error).toBe(READ_ONLY_REFUSAL)
    }
    // unknown paths and other methods too
    for (const [m, p] of [
      ["POST", "/api/view"],
      ["PUT", "/api/submit"],
      ["DELETE", "/api/devices"],
      ["GET", "/api/whatever"],
    ] as const)
      expect((await call(p, tok, m, m === "GET" ? undefined : {})).status).toBe(403)
    // nothing happened: autonomy unchanged, devices still listed for the owner
    expect(d.runtime.state.autonomy).toBe("normal")
    expect(remoteDevices(d.runtime.projectRoot).shares.length).toBeGreaterThan(0)
    // and the viewer can read
    expect((await call("/api/view", tok)).status).toBe(200)
    expect((await call(`/api/digest?since=${Date.now() - 1000}`, tok)).status).toBe(200)
  })

  test("a viewer's view says it's read-only and who shared it, with every secret redacted", async () => {
    const tok = tokenOf(remoteShare(d.runtime, { name: "Sam", sharedBy: "Ada" }).url)
    const w = await d.runtime.spawn({ adapter: "mock", name: "leaky", options: { speed: 0 } })
    d.runtime.emit({ type: "message.completed", data: { messageId: "m-leak", role: "assistant", text: `the key is ANTHROPIC_API_KEY=${SECRET}` } }, w.agentId)
    d.runtime.emit({ type: "error", data: { message: `auth failed for ${SECRET}`, fatal: false } }, w.agentId)
    const r = await call("/api/view", tok)
    const text = await r.text()
    expect(text).not.toContain(SECRET)
    expect(text).toContain("[REDACTED]")
    const v = JSON.parse(text) as { access?: { readOnly: boolean; sharedBy: string; name: string; expiresAt: number }; wrongProject?: unknown }
    expect(v.access).toMatchObject({ readOnly: true, sharedBy: "Ada", name: "Sam" })
    expect(v.wrongProject).toBeUndefined()
    // the stream's views are redacted the same way
    const ac = new AbortController()
    const res = await fetch(`${base()}/api/stream`, { headers: { Authorization: `Bearer ${tok}` }, signal: ac.signal })
    const first = new TextDecoder().decode((await res.body!.getReader().read()).value)
    expect(first).not.toContain(SECRET)
    expect(JSON.parse(first.split("\n")[0]!).access.readOnly).toBe(true)
    ac.abort()
    // a paired device's view has no access block
    const { pairCode } = remotePairing(d.runtime)
    const paired = (await (
      await fetch(`${base()}/api/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pairCode }) })
    ).json()) as { token: string }
    expect(((await (await call("/api/view", paired.token)).json()) as { access?: unknown }).access).toBeUndefined()
  })

  test("presence: viewers show up under the link's name, marked read-only; the cap per link holds", async () => {
    const link = remoteShare(d.runtime, { name: "Sam", maxViewers: 1 })
    const tok = tokenOf(link.url)
    const ac = new AbortController()
    // the name a viewer sends is ignored: they are who the link was made for
    const res = await fetch(`${base()}/api/stream`, { headers: { Authorization: `Bearer ${tok}`, "X-Baton-User": "Admin" }, signal: ac.signal })
    const reader = res.body!.getReader()
    await reader.read()
    expect(d.runtime.state.viewers).toContainEqual({ name: "Sam", via: "share", readOnly: true })
    expect(d.runtime.state.viewers.some((v) => v.name === "Admin")).toBe(false)
    expect(remoteDevices(d.runtime.projectRoot).shares.find((s) => s.id === link.share.id)?.watching).toBe(1)
    // a second browser on a one-viewer link is turned away
    expect((await fetch(`${base()}/api/stream`, { headers: { Authorization: `Bearer ${tok}` } })).status).toBe(429)
    // revoking the link ends the open stream and the next request is refused
    expect(revokeRemote(d.runtime.projectRoot, { shareId: link.share.id }).ok).toBe(true)
    for (;;) if ((await reader.read()).done) break
    expect((await call("/api/view", tok)).status).toBe(401)
    for (let i = 0; i < 50 && d.runtime.state.viewers.some((v) => v.name === "Sam"); i++) await Bun.sleep(10)
    expect(d.runtime.state.viewers.some((v) => v.name === "Sam")).toBe(false)
  })

  test("presence text: names, read-only marking, me left out", () => {
    const vs = [
      { name: "Sam", via: "share", readOnly: true },
      { name: "iPhone", via: "web" },
      { name: "me", via: "tui" },
      { name: "Sam", via: "share", readOnly: true },
    ]
    expect(presenceText(vs, "me")).toBe("2 watching: Sam (read-only), iPhone")
    expect(watchers(vs, "me")).toEqual([
      { name: "Sam", readOnly: true },
      { name: "iPhone", readOnly: false },
    ])
    // one connection with full access under a name makes it not read-only
    expect(watchers([{ name: "Kim", readOnly: true }, { name: "Kim" }])).toEqual([{ name: "Kim", readOnly: false }])
    expect(presenceText([], "me")).toBe("")
    expect(
      presenceText(
        ["a", "b", "c", "d", "e"].map((name) => ({ name })),
        undefined,
        3,
      ),
    ).toBe("5 watching: a, b, c +2")
  })

  test("remote.share over the control socket: made by the caller, listed, revocable", async () => {
    const c = await BatonClient.open(d.socketPath)
    try {
      const r = await c.call("remote.share", { name: "Lee", expires: "1h" })
      expect(r.url).toContain("#v=v_")
      expect(r.expiresIn).toMatch(/^(1h|60m|59m)$/)
      const listed = (await c.call("remote.devices", {})).shares ?? []
      expect(listed.find((s) => s.id === r.share.id)?.name).toBe("Lee")
      expect((await c.call("remote.revoke", { shareId: r.share.id })).ok).toBe(true)
      expect(((await c.call("remote.devices", {})).shares ?? []).some((s) => s.id === r.share.id)).toBe(false)
    } finally {
      c.close()
    }
  })

  test("revoking everything includes share links", async () => {
    const tok = tokenOf(remoteShare(d.runtime, { name: "Pat" }).url)
    expect((await call("/api/view", tok)).status).toBe(200)
    revokeRemote(d.runtime.projectRoot, { all: true })
    expect((await call("/api/view", tok)).status).toBe(401)
    expect(remoteDevices(d.runtime.projectRoot).shares).toEqual([])
  })
})
