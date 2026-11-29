import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connectDaemon, daemonArgv, defaultSocket, discoverSocket, findProjectRoot, ipcPath, LiveState, NodeBatonClient } from "./client.ts"

const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "baton-vsc-"))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe("discovery", () => {
  test("project root is the nearest .baton/config.toml or git repo", () => {
    const root = tmp()
    mkdirSync(join(root, ".baton"), { recursive: true })
    writeFileSync(join(root, ".baton", "config.toml"), "")
    mkdirSync(join(root, "a", "b"), { recursive: true })
    expect(findProjectRoot(join(root, "a", "b"))).toBe(root)
  })

  test("socket: the socket-path file wins, else the default", () => {
    const root = tmp()
    expect(discoverSocket(root)).toBe(defaultSocket(root))
    mkdirSync(join(root, ".baton", "run"), { recursive: true })
    writeFileSync(join(root, ".baton", "run", "socket-path"), "/tmp/elsewhere.sock\n")
    expect(discoverSocket(root)).toBe("/tmp/elsewhere.sock")
  })

  test("windows pipes match the daemon's naming", () => {
    expect(defaultSocket("C:\\Proj", "win32")).toMatch(/^\\\\\.\\pipe\\baton-[0-9a-f]{12}$/)
    expect(defaultSocket("C:\\Proj", "win32")).toBe(defaultSocket("c:\\proj", "win32"))
    expect(defaultSocket("/p", "linux")).toBe(join("/p", ".baton", "run", "baton.sock"))
    expect(ipcPath("\\\\.\\pipe\\x", "win32")).toBe("\\\\.\\pipe\\x")
    expect(ipcPath("/tmp/a.sock", "win32")).toMatch(/^\\\\\.\\pipe\\baton-[0-9a-f]{16}$/)
    expect(ipcPath("/tmp/a.sock", "linux")).toBe("/tmp/a.sock")
  })

  test("daemon command", () => {
    expect(daemonArgv("", "/p")).toEqual(["baton", "daemon", "--root", "/p"])
    expect(daemonArgv("/bin/baton", "/p")).toEqual(["/bin/baton", "daemon", "--root", "/p"])
  })
})

/** A fake daemon: answers hello / state.snapshot, replays two events, then sends one live. */
function fakeDaemon(path: string) {
  const seen: string[] = []
  const server = net.createServer((sock) => {
    let buf = ""
    const send = (m: unknown) => sock.write(`${JSON.stringify(m)}\n`)
    sock.on("data", (d) => {
      buf += d.toString()
      let nl = buf.indexOf("\n")
      while (nl >= 0) {
        const msg = JSON.parse(buf.slice(0, nl))
        buf = buf.slice(nl + 1)
        nl = buf.indexOf("\n")
        seen.push(msg.method)
        const ev = (seq: number, type: string, data: unknown, agentId?: string) => ({ id: `e${seq}`, seq, ts: seq, runId: "r1", agentId, type, data })
        if (msg.method === "hello")
          send({ jsonrpc: "2.0", id: msg.id, result: { daemonVersion: "9.9.9", protocol: 1, runId: "r1", projectRoot: "/p", pid: 1 } })
        else if (msg.method === "state.snapshot")
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              runId: "r1",
              projectRoot: "/p",
              projectName: "demo",
              mode: "orchestrator",
              agents: [],
              tasks: [],
              approvals: [],
              bus: [],
              totals: {},
              lastSeq: 2,
            },
          })
        else if (msg.method === "events.subscribe") {
          send({ jsonrpc: "2.0", id: msg.id, result: { subscriptionId: "s1", lastSeq: 2, replay: true } })
          send({
            jsonrpc: "2.0",
            method: "event",
            params: { subscriptionId: "s1", event: ev(1, "agent.spawned", { agentId: "a1", name: "claude-1", adapter: "claude", cwd: "/p" }, "a1") },
          })
          send({ jsonrpc: "2.0", method: "event", params: { subscriptionId: "s1", event: ev(2, "agent.status", { status: "busy" }, "a1") } })
          send({ jsonrpc: "2.0", method: "events.replayed", params: { subscriptionId: "s1", lastSeq: 2 } })
          setTimeout(
            () => send({ jsonrpc: "2.0", method: "event", params: { subscriptionId: "s1", event: ev(3, "agent.status", { status: "ready" }, "a1") } }),
            20,
          )
        } else send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } })
      }
    })
  })
  return new Promise<{ server: net.Server; seen: string[] }>((r) => server.listen(path, () => r({ server, seen })))
}

const sockPath = (root: string) => (process.platform === "win32" ? `\\\\.\\pipe\\baton-vsc-test-${process.pid}-${Date.now()}` : join(root, "t.sock"))

describe("talking to a daemon", () => {
  test("hello, snapshot, replay, then live events", async () => {
    const root = tmp()
    const path = sockPath(root)
    const { server, seen } = await fakeDaemon(path)
    try {
      const client = await NodeBatonClient.open(path)
      expect(client.daemonVersion).toBe("9.9.9")
      const live = new LiveState(client, 5)
      let changes = 0
      live.onChange(() => changes++)
      await live.start()
      expect(live.state.projectName).toBe("demo")
      expect(live.state.agents.get("a1")?.status).toBe("busy")
      await new Promise((r) => setTimeout(r, 80))
      expect(live.state.agents.get("a1")?.status).toBe("ready")
      expect(changes).toBeGreaterThanOrEqual(2)
      await client.call("agent.interrupt", { agentId: "a1" })
      expect(seen).toEqual(["hello", "state.snapshot", "events.subscribe", "agent.interrupt"])
      let closed = ""
      client.onClose((r) => {
        closed = r
      })
      client.close()
      expect(closed).toBe("client closed")
      await expect(client.call("agent.kill", { agentId: "a1" })).rejects.toThrow(/closed/)
    } finally {
      server.close()
    }
  })

  test("connectDaemon starts a daemon when allowed, and waits for it", async () => {
    const root = tmp()
    mkdirSync(join(root, ".git"))
    const launched: string[][] = []
    let up = false
    const fake = { closed: false } as unknown as NodeBatonClient
    const open = async () => {
      if (!up) throw new Error("ENOENT")
      return fake
    }
    await expect(connectDaemon({ cwd: root, batonPath: "baton", autostart: false, open })).rejects.toThrow(/no Baton daemon/)
    const c = await connectDaemon({
      cwd: root,
      batonPath: "/opt/baton",
      autostart: true,
      open,
      launch: (bin, r) => {
        launched.push([bin, r])
        setTimeout(() => {
          up = true
        }, 200)
      },
    })
    expect(c).toBe(fake)
    expect(launched).toEqual([["/opt/baton", root]])
  })
})
