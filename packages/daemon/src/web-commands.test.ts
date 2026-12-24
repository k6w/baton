import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BUILTIN_COMMAND_NAMES, loadConfig } from "@batonsh/kernel"
import { type Daemon, startDaemon } from "./daemon.ts"
import { DAEMON_COMMANDS } from "./input.ts"
import { ensureRemote, lanAddresses, type RemoteServer, remotePairing, remoteRoutes, remoteSecrets, stopRemote } from "./remote.ts"
import { shareStore } from "./remote-shares.ts"
import { COMMAND_ALIASES, commandCatalog } from "./web-commands.ts"

// spawning agents and listing processes can take a while on a busy machine
setDefaultTimeout(30_000)

let d: Daemon
let web: RemoteServer
/** A browser on this machine; a device that came through a proxy; a read-only viewer. */
let owner: string
let far: string
let viewer: string

beforeAll(async () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-webcmd-"))
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "r.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  })
  web = ensureRemote(d.runtime, { lan: true })
  owner = await pair()
  far = await pair({ "x-forwarded-for": "100.64.0.9" })
  viewer = shareStore(root).create({ sharedBy: "me", ttlMs: 600_000, maxViewers: 2 }).token
})

afterAll(async () => {
  stopRemote(d.runtime)
  await d?.stop()
})

const base = (host = "127.0.0.1") => `http://${host}:${web.port}`
async function pair(headers: Record<string, string> = {}) {
  const r = await fetch(`${base()}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ code: remotePairing(d.runtime).pairCode }),
  })
  return ((await r.json()) as { token: string }).token
}
const call = (token: string, path: string, body?: unknown, o: { host?: string; headers?: Record<string, string> } = {}) =>
  fetch(`${base(o.host)}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", ...o.headers },
    body: body ? JSON.stringify(body) : undefined,
  })
// the tests read whatever the API answers
const read = async (r: Promise<Response>): Promise<any> => (await r).json()
const command = (token: string, text: string) => call(token, "/api/command", { text })
const full = async (token: string, o = {}) => (await read(call(token, "/api/commands", undefined, o))).full as boolean

describe("catalog", () => {
  test("every built-in command is listed (or is another spelling of one)", () => {
    const listed = new Set(commandCatalog(d.runtime, true).map((c) => c.name))
    const missing = [...BUILTIN_COMMAND_NAMES, ...Object.keys(DAEMON_COMMANDS)].filter((n) => !listed.has(COMMAND_ALIASES[n] ?? n))
    expect(missing).toEqual([])
  })

  test("what isn't allowed says why", async () => {
    const mine = (await read(call(owner, "/api/commands"))).commands as { name: string; allowed: boolean; why?: string }[]
    const theirs = (await read(call(far, "/api/commands"))).commands as typeof mine
    const of = (list: typeof mine, n: string) => list.find((c) => c.name === n)!
    expect(of(mine, "yolo").allowed).toBe(true)
    expect(of(mine, "theme")).toMatchObject({ allowed: false, why: expect.any(String) })
    expect(of(theirs, "yolo")).toMatchObject({ allowed: false, why: expect.stringContaining("yolo") })
    expect(of(theirs, "share").allowed).toBe(false)
    expect(of(theirs, "merge").allowed).toBe(true)
  })
})

describe("who has full control", () => {
  test("a browser paired on this machine does; a proxied device, the shared link and a viewer don't", async () => {
    expect(await full(owner)).toBe(true)
    expect(await full(far)).toBe(false)
    expect(await full(remoteSecrets(d.runtime.projectRoot).token)).toBe(false)
    // the same key through a proxy, or under another host name, is not this machine's browser
    expect(await full(owner, { headers: { "x-forwarded-for": "100.64.0.9" } })).toBe(false)
  })

  test.skipIf(!lanAddresses()[0])("nothing that comes over the network does, whatever its headers say", async () => {
    const host = lanAddresses()[0]!
    expect(await full(owner, { host })).toBe(false)
    expect(await full(owner, { host, headers: { host: `127.0.0.1:${web.port}` } })).toBe(false)
    const lan = await read(
      fetch(`${base(host)}/api/pair`, {
        method: "POST",
        headers: { host: `localhost:${web.port}` },
        body: JSON.stringify({ code: remotePairing(d.runtime).pairCode }),
      }),
    )
    expect(lan.device.local).toBeUndefined()
    expect(await full(lan.token)).toBe(false)
    expect((await call(owner, "/api/command", { text: "/yolo" }, { host })).status).toBe(403)
  })

  test("[remote] full_control: none takes it from everyone, all gives it to every paired device", async () => {
    const remote = d.runtime.config.remote
    try {
      remote.full_control = "none"
      expect(await full(owner)).toBe(false)
      remote.full_control = "all"
      expect(await full(far)).toBe(true)
      expect((await call(viewer, "/api/commands")).status).toBe(403)
    } finally {
      remote.full_control = "local"
    }
  })

  test("another device is held to [remote] commands on every new route", async () => {
    for (const text of ["/yolo", "/autonomy auto", "/spawn mock", "/history", "/costs", "/share", "/shutdown", "/new"]) {
      const r = await command(far, text)
      expect([text, r.status]).toEqual([text, 403])
    }
    for (const [path, body] of [
      ["/api/spawn", { adapter: "mock" }],
      ["/api/runs/resume", { runId: d.runtime.runId }],
      ["/api/runs/new", { force: true }],
      ["/api/runs/rename", { runId: d.runtime.runId, name: "x" }],
      ["/api/runs/pin", { runId: d.runtime.runId, pinned: true }],
    ] as const)
      expect([path, (await call(far, path, body)).status]).toEqual([path, 403])
    expect((await call(far, "/api/autonomy", { mode: "auto" })).status).toBe(403)
    expect((await command(far, "/roles")).status).toBe(200)
  })

  test("a share viewer gets none of the new routes", async () => {
    const added = remoteRoutes().filter((r) => /\/api\/(commands?|catalog|spawn|runs)/.test(r.path))
    expect(added.length).toBe(9)
    for (const r of added) expect([r.path, (await call(viewer, r.path, r.method === "POST" ? { text: "/costs" } : undefined)).status]).toEqual([r.path, 403])
  })

  test("shell commands stay in the terminal", async () => {
    for (const text of ["$ echo hi", "!!echo hi"]) {
      expect((await read(command(owner, text))).ok).toBe(false)
      expect((await call(owner, "/api/submit", { text })).status).toBe(400)
    }
    expect((await command(owner, "/schedule in 1m $ echo hi")).status).toBe(200)
  })
})

describe("running commands", () => {
  test("the terminal's panels answer with what they'd show", async () => {
    for (const name of [
      "help",
      "history",
      "resume",
      "costs",
      "budget",
      "scores",
      "away",
      "result",
      "talk",
      "radar",
      "todos",
      "mem",
      "planmd",
      "recipes",
      "web",
    ]) {
      const r = await read(command(owner, `/${name}`))
      expect([name, r.ok, r.error]).toEqual([name, true, undefined])
      expect(r.output.length).toBeGreaterThan(0)
    }
    expect((await read(command(owner, "/streamer on"))).output).toBe("streamer mode on")
    expect((await read(command(owner, "/streamer off"))).output).toBe("streamer mode off")
    expect((await read(command(owner, "/theme dark"))).error).toContain("terminal")
    expect((await read(command(owner, "/nope"))).error).toContain("unknown command")
    expect((await read(call(owner, "/api/submit", { text: "/costs" }))).output).toContain("Total")
  })

  test("yolo and auto work for the owner", async () => {
    expect((await read(command(owner, "/yolo"))).output).toContain("autonomy: yolo")
    expect((await read(call(owner, "/api/autonomy", { mode: "auto" }))).mode).toBe("auto")
    await command(owner, "/autonomy normal")
  })

  test("spawning from the dialog", async () => {
    const r = await read(call(owner, "/api/spawn", { adapter: "mock", count: 2, label: "hunt" }))
    expect(r).toMatchObject({ ok: true, agents: [{ name: expect.any(String) }, { name: expect.any(String) }] })
    expect((await call(owner, "/api/spawn", { adapter: "nope" })).status).toBe(400)
    await command(owner, "/kill all")
  })

  test("the catalog lists adapters and roles", async () => {
    const r = await read(call(owner, "/api/catalog"))
    const claude = r.adapters.find((a: { id: string }) => a.id === "claude")
    expect(claude).toMatchObject({ logo: "claude-color", installed: expect.any(Boolean), models: expect.any(Array) })
    expect(r.roles[0]).toMatchObject({ id: expect.any(String), name: expect.any(String), description: expect.any(String) })
  }, 60_000)

  test("runs: list, search, rename, pin, new", async () => {
    const runId = d.runtime.runId
    await call(owner, "/api/submit", { text: "tidy the docs" })
    expect((await read(call(owner, "/api/runs/rename", { runId, name: "Docs day" }))).ok).toBe(true)
    expect((await read(call(owner, "/api/runs/pin", { runId, pinned: true }))).ok).toBe(true)
    const found = (await read(call(owner, "/api/runs?q=docs%20day"))).runs
    expect(found).toMatchObject([{ runId, name: "Docs day", current: true, pinned: true }])
    expect((await read(call(owner, "/api/runs?q=zzz"))).runs).toEqual([])
    expect((await read(call(owner, "/api/runs/new", { force: true }))).ok).toBe(true)
    expect(d.runtime.runId).not.toBe(runId)
  })
})

test("a repository can't hand out full control without being trusted", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-untrusted-"))
  mkdirSync(join(root, ".baton"))
  writeFileSync(join(root, ".baton", "config.toml"), '[remote]\nfull_control = "all"\n')
  const loaded = loadConfig({ projectRoot: root })
  expect(loaded.config.remote.full_control).toBe("local")
  expect(loaded.untrusted.map((e) => e.path)).toContain("remote.full_control")
})

test("behind a public_url nobody counts as local, not even this machine's browser", async () => {
  const remote = d.runtime.config.remote
  remote.public_url = "https://baton.example.com"
  try {
    expect(await full(owner)).toBe(false)
    const pairing = remotePairing(d.runtime)
    expect(pairing.localPairUrl).toBe(pairing.pairUrl)
    expect((await read(call(await pair(), "/api/commands"))).full).toBe(false)
  } finally {
    remote.public_url = undefined
  }
})

test("a spawn that stops part-way says which agents already started", async () => {
  const budget = d.runtime.config.budget
  const max = budget.max_agents
  const live = [...d.runtime.agents.values()].filter((a) => !a.closing).length
  budget.max_agents = live + 1
  try {
    const r = await read(call(owner, "/api/spawn", { adapter: "mock", count: 3 }))
    expect(r.ok).toBe(false)
    expect(r.agents).toHaveLength(1)
    expect(r.error).toContain(`started ${r.agents[0].name}, then: agent limit reached`)
  } finally {
    budget.max_agents = max
    await command(owner, "/kill all")
  }
})

test("streamer mode masks a panel command typed in the message box too", async () => {
  await command(owner, "/plan note mail bob@corp-mail.io")
  expect((await read(call(owner, "/api/submit", { text: "/planmd" }))).output).toContain("bob@corp-mail.io")
  await command(owner, "/streamer on")
  try {
    const masked = (await read(call(owner, "/api/submit", { text: "/planmd" }))).output
    expect(masked).toContain("mail")
    expect(masked).not.toContain("bob@corp-mail.io")
  } finally {
    await command(owner, "/streamer off")
  }
})

describe("assets", () => {
  test("logos and fonts need no token and are cached", async () => {
    for (const path of ["/assets/agents/claude-color.svg", "/assets/agents/openai.svg", "/assets/fonts/plex-sans.woff2"]) {
      const r = await fetch(`${base()}${path}`)
      expect([path, r.status]).toEqual([path, 200])
      expect(r.headers.get("cache-control")).toContain("max-age")
      expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(100)
    }
  })

  test("only the listed names", async () => {
    for (const path of ["/assets/nope.svg", "/assets/backdrop.jpg", "/assets/agents/..%2F..%2Flogo.svg", "/assets/%2e%2e/%2e%2e/package.json"])
      expect((await fetch(`${base()}${path}`)).status).toBe(404)
  })
})
