/**
 * A Node-side client for the Baton daemon's control socket. VS Code runs extensions on Node, not
 * Bun, so this mirrors the parts of @batonsh/sdk the extension needs with node:net / node:child_process
 * only: socket discovery, the JSON-RPC connection, starting a daemon, and a live RunState.
 */
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import net from "node:net"
import { dirname, join, resolve } from "node:path"
import type { BatonEvent, ControlMethod, ControlParams, ControlResult } from "@batonsh/protocol"
import { RunState } from "../../kernel/src/projection.ts"
import { JsonRpcPeer } from "../../protocol/src/util/jsonrpc.ts"

export const PROTOCOL_VERSION = 1

/** Anything that can make control calls (the real client, or a fake in tests). */
export interface Control {
  call<M extends ControlMethod>(method: M, params?: ControlParams<M>, timeoutMs?: number): Promise<ControlResult<M>>
}

const isWin = () => process.platform === "win32"

/** Nearest folder with .baton/config.toml or a git repo, walking up from `start` (falls back to `start`). */
export function findProjectRoot(start: string): string {
  let dir = resolve(start)
  while (true) {
    if (existsSync(join(dir, ".baton", "config.toml")) || existsSync(join(dir, ".git"))) return dir
    const parent = dirname(dir)
    if (parent === dir) return resolve(start)
    dir = parent
  }
}

export function runDir(root: string): string {
  return join(root, ".baton", "run")
}

/** The daemon's default socket for a project: a named pipe on Windows, a socket file elsewhere. */
export function defaultSocket(root: string, platform = process.platform): string {
  if (platform === "win32") return `\\\\.\\pipe\\baton-${createHash("sha1").update(resolve(root).toLowerCase()).digest("hex").slice(0, 12)}`
  return join(root, ".baton", "run", "baton.sock")
}

/** A socket path written to .baton/run/socket-path wins over the default (the daemon may listen elsewhere). */
export function discoverSocket(root: string): string {
  const alt = join(runDir(root), "socket-path")
  if (existsSync(alt)) {
    const p = readFileSync(alt, "utf8").trim()
    if (p) return p
  }
  return defaultSocket(root)
}

/** Where to connect for a socket path: on Windows a non-pipe path maps to a pipe derived from it. */
export function ipcPath(socketPath: string, platform = process.platform): string {
  if (platform !== "win32" || socketPath.startsWith("\\\\.\\pipe\\")) return socketPath
  return `\\\\.\\pipe\\baton-${createHash("sha1").update(socketPath.toLowerCase()).digest("hex").slice(0, 16)}`
}

export class NodeBatonClient implements Control {
  private peer: JsonRpcPeer
  private buf = ""
  private closeHandlers = new Set<(reason: string) => void>()
  private eventHandler?: (e: BatonEvent) => void
  private replayWaiter?: () => void
  closed = false
  projectRoot = ""
  runId = ""
  daemonVersion = ""

  private constructor(private sock: net.Socket) {
    this.peer = new JsonRpcPeer((msg) => {
      if (!sock.destroyed) sock.write(`${JSON.stringify(msg)}\n`)
    })
    // one subscription per connection: every event notification is ours
    this.peer.onNotification("event", (p: { event: BatonEvent }) => this.eventHandler?.(p.event))
    this.peer.onNotification("events.replayed", () => {
      const w = this.replayWaiter
      this.replayWaiter = undefined
      w?.()
    })
    this.peer.onNotification("daemon.closing", (p: { reason: string }) => this.handleClose(p.reason))
    sock.setEncoding("utf8")
    sock.on("data", (chunk: string) => {
      this.buf += chunk
      let nl = this.buf.indexOf("\n")
      while (nl >= 0) {
        const line = this.buf.slice(0, nl)
        this.buf = this.buf.slice(nl + 1)
        if (line.trim())
          try {
            void this.peer.handle(JSON.parse(line))
          } catch {}
        nl = this.buf.indexOf("\n")
      }
    })
    sock.on("close", () => this.handleClose("socket closed"))
    sock.on("error", () => this.handleClose("socket error"))
  }

  static async open(socketPath: string, clientName = "vscode"): Promise<NodeBatonClient> {
    const sock = await new Promise<net.Socket>((res, rej) => {
      const s = net.connect(ipcPath(socketPath))
      s.once("connect", () => res(s))
      s.once("error", rej)
    })
    const c = new NodeBatonClient(sock)
    try {
      const hello = await c.call("hello", { client: clientName, version: PROTOCOL_VERSION }, 10_000)
      c.projectRoot = hello.projectRoot
      c.runId = hello.runId
      c.daemonVersion = hello.daemonVersion
    } catch (e) {
      sock.destroy()
      throw e
    }
    return c
  }

  call<M extends ControlMethod>(method: M, params?: ControlParams<M>, timeoutMs = 0): Promise<ControlResult<M>> {
    if (this.closed) return Promise.reject(new Error("baton: connection closed"))
    return this.peer.request<ControlResult<M>>(method, params ?? {}, timeoutMs)
  }

  /** Follow every event from `fromSeq`; resolves once the backlog has been replayed. */
  async follow(handler: (e: BatonEvent) => void, fromSeq = 0): Promise<void> {
    this.eventHandler = handler
    const replayed = new Promise<void>((r) => {
      this.replayWaiter = r
    })
    const off = this.onClose(() => this.replayWaiter?.())
    const res = await this.call("events.subscribe", { fromSeq })
    if (res.replay) await replayed
    this.replayWaiter = undefined
    off()
  }

  onClose(h: (reason: string) => void): () => void {
    this.closeHandlers.add(h)
    return () => this.closeHandlers.delete(h)
  }

  private handleClose(reason: string) {
    if (this.closed) return
    this.closed = true
    this.peer.close(reason)
    for (const h of this.closeHandlers) h(reason)
  }

  close() {
    this.sock.end()
    this.handleClose("client closed")
  }
}

/** The command that starts a detached daemon for `root` (`baton daemon --root <root>`). */
export function daemonArgv(batonPath: string, root: string): string[] {
  return [batonPath || "baton", "daemon", "--root", root]
}

/** Launch a detached daemon with the `baton` CLI. */
export function launchDaemon(batonPath: string, root: string): void {
  const [cmd, ...args] = daemonArgv(batonPath, root)
  const p = spawn(cmd!, args, {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    // a .cmd shim (npm installs) needs a shell on Windows
    shell: isWin() && /\.(cmd|bat)$/i.test(cmd!),
    env: { ...process.env, BATON_DAEMON: "1" },
  })
  p.on("error", () => {})
  p.unref()
}

export interface ConnectOptions {
  cwd: string
  batonPath: string
  /** Start a daemon if none answers. */
  autostart: boolean
  timeoutMs?: number
  open?: (socketPath: string) => Promise<NodeBatonClient>
  launch?: (batonPath: string, root: string) => void
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Connect to the project's daemon, starting one with the CLI when allowed. */
export async function connectDaemon(o: ConnectOptions): Promise<NodeBatonClient> {
  const root = findProjectRoot(o.cwd)
  const open = o.open ?? ((s: string) => NodeBatonClient.open(s))
  const tryOpen = () => open(discoverSocket(root)).catch(() => undefined)
  const first = await tryOpen()
  if (first) return first
  if (!o.autostart) throw new Error(`no Baton daemon is running for ${root}`)
  ;(o.launch ?? launchDaemon)(o.batonPath, root)
  const deadline = Date.now() + (o.timeoutMs ?? 20_000)
  while (Date.now() < deadline) {
    await sleep(150)
    const c = await tryOpen()
    if (c) return c
  }
  throw new Error(`timed out waiting for the Baton daemon to start (see ${join(runDir(root), "batond.log")})`)
}

/** A RunState kept current from the daemon's event stream, with throttled change notifications. */
export class LiveState {
  state = new RunState()
  private listeners = new Set<() => void>()
  private eventListeners = new Set<(e: BatonEvent) => void>()
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    readonly client: NodeBatonClient,
    private throttleMs = 120,
  ) {}

  async start(): Promise<void> {
    const snap = await this.client.call("state.snapshot", {})
    await this.client.follow((e) => {
      this.state.apply(e)
      for (const l of this.eventListeners) l(e)
      this.schedule()
    }, 0)
    this.state.runId = snap.runId
    this.state.projectRoot = snap.projectRoot
    this.state.projectName = snap.projectName
    this.state.branch = snap.branch
    this.fire()
  }

  private schedule() {
    if (this.timer) return
    this.timer = setTimeout(() => this.fire(), this.throttleMs)
  }

  private fire() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    for (const l of this.listeners) l()
  }

  onChange(l: () => void): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }

  onEvent(l: (e: BatonEvent) => void): () => void {
    this.eventListeners.add(l)
    return () => this.eventListeners.delete(l)
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer)
    this.listeners.clear()
    this.eventListeners.clear()
  }
}
