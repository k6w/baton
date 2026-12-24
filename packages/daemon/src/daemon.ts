/**
 * batond — the per-project daemon. Owns the runtime, the MCP server and the control
 * socket. Clients (TUI, CLI, SDK) come and go; agents keep running.
 */
import { createHash } from "node:crypto"
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  type BatonConfig,
  checkForUpdate,
  EventStore,
  ensureBatonGitignore,
  loadConfig,
  projectPaths,
  type TrustEntry,
  touchRecentProject,
  updateCommand,
} from "@batonsh/kernel"
import { BATON_VERSION, ipcPath, killTreeBelow } from "@batonsh/protocol"
import { ensureA2A, stopA2A } from "./a2a-server.ts"
import { type ControlServer, startControlServer } from "./control.ts"
import { attachDemoDirector } from "./demo.ts"
import { stopDictation } from "./dictation/service.ts"
import { attachSweeper } from "./gc.ts"
import { earlierSession, resumableAgents, resumeRun } from "./history.ts"
import { startScheduler } from "./input.ts"
import { type McpHttpServer, startMcpServer } from "./mcp.ts"
import { resumeMoved, setMoveHandler, takeMoveBundle } from "./move.ts"
import { loadPlugins } from "./plugins.ts"
import { type ProjectOpener, setProjectOpener } from "./projects.ts"
import { defaultDetectCache } from "./registry.ts"
import { startRemoteOnBoot, stopRemote } from "./remote.ts"
import { attachRemoteNotify } from "./remote-notify.ts"
import { Runtime } from "./runtime.ts"
import { stopScheduler } from "./schedule.ts"
import { armHardStop, heldReasons } from "./stop-guard.ts"
import { TelemetryExporter } from "./telemetry.ts"
import { drainAgents, registerDaemon, takeResumeMarker, unregisterDaemon, writeResumeMarker } from "./update-restart.ts"
import { setShutdownHandler } from "./web-commands.ts"
import { goingOn, watchPages } from "./web-session.ts"

/** How long after startup the worktree sweep runs (agents first). */
const GC_DELAY_MS = 20_000

/** The latest run that had agents, if its lead was still up when it ended (older ones wait in the history). */
export function findUnfinishedRun(storePath: string): string | undefined {
  if (!existsSync(storePath)) return undefined
  const store = new EventStore(storePath)
  try {
    const runs = store.listRuns(10)
    for (const r of runs) {
      const events = store.query({ runId: r.runId, types: ["agent.spawned", "agent.updated", "agent.session", "agent.exited", "run.ended"] })
      if (!events.some((e) => e.type === "agent.spawned")) continue // opened and closed again
      const lead = resumableAgents(events).find((a) => a.agent.info.isOrchestrator)
      return lead && (lead.agent.session ?? earlierSession(store, r.runId)) ? r.runId : undefined
    }
    return undefined
  } finally {
    store.close()
  }
}

export interface DaemonOptions {
  projectRoot: string
  /** Config overrides (CLI flags). */
  overrides?: Record<string, unknown>
  /** Use an in-memory store (tests). */
  ephemeral?: boolean
  /** Demo mode: mock orchestrator + director. */
  demo?: boolean | { workers?: number; speed?: number; showcase?: boolean }
  /** Explicit socket path (tests). */
  socketPath?: string
  /** Exit the process when the daemon stops (standalone daemon). */
  exitOnStop?: boolean
  /**
   * The session moved to `to` (project.move): called once this daemon has stopped and let go of its
   * lock, to start the daemon there (the standalone daemon spawns one; clients also start it on connect).
   */
  onMoved?: (to: string) => void
  /**
   * Started for a person's session (the TUI, `baton web`): once the last such client is gone for
   * `sessionGraceMs` without having detached (`/detach`, `daemon.background`), the daemon stops
   * itself and its agents. Closing a window or killing the TUI must not leave a team working
   * unseen. Headless daemons (`baton daemon`, `baton run`) are not session-bound.
   */
  sessionBound?: boolean
  /** Opens another project for the web view (starts its daemon). */
  openProject?: ProjectOpener
  /** Grace before a lost session stops the daemon (default 3 s: a restarting client reconnects first). */
  sessionGraceMs?: number
  /** A stop that has not finished by then is forced: descendants are killed, the process exits (default 30 s). */
  hardStopMs?: number
}

export interface Daemon {
  runtime: Runtime
  socketPath: string
  mcp: McpHttpServer
  control: ControlServer
  /**
   * `closing`: what clients are told (an update restart tells them the new version, a move the new root).
   * `keepWeb`: nobody asked for Baton to stop (the system did), so the next daemon turns the web view back on.
   */
  stop(closing?: { reason: string; version?: string; root?: string }, opts?: { keepWeb?: boolean }): Promise<void>
}

/** Unix socket paths are limited to ~104 bytes on macOS; fall back to tmp for deep projects. */
export function socketPathFor(projectRoot: string): string {
  const p = projectPaths(projectRoot).socket
  if (process.platform === "win32" || Buffer.byteLength(p) < 100) return p
  const h = createHash("sha1").update(projectRoot).digest("hex").slice(0, 12)
  return join(tmpdir(), `baton-${h}.sock`)
}

/** Is something answering on this socket? (a live daemon — never steal its socket) */
async function socketAlive(path: string): Promise<boolean> {
  // on Windows the daemon listens on a named pipe (which existsSync can see), not a socket file
  const target = ipcPath(path)
  if (!existsSync(target)) return false
  try {
    const s = await Promise.race([
      Bun.connect({ unix: target, socket: { data() {}, error() {} } }),
      Bun.sleep(1000).then(() => {
        throw new Error("timeout")
      }),
    ])
    s.end()
    return true
  } catch {
    return false
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * One daemon per project: an O_EXCL lock file (pid inside) guards startup, and a live socket
 * is never unlinked. A lock left by a dead process is taken over.
 */
async function acquireLock(lockPath: string, socketPath: string): Promise<() => void> {
  const token = `${process.pid}:${Math.random().toString(36).slice(2)}`
  let held = false
  for (let attempt = 0; attempt < 2 && !held; attempt++) {
    try {
      const fd = openSync(lockPath, "wx")
      writeFileSync(fd, token)
      closeSync(fd)
      held = true
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
      const owner = Number(readFileSync(lockPath, "utf8").split(":")[0])
      // a daemon that is shutting down (socket already closed) gets a few seconds to finish
      for (let i = 0; i < 50 && owner && pidAlive(owner) && !(await socketAlive(socketPath)); i++) await Bun.sleep(100)
      if (owner && pidAlive(owner)) throw new Error(`a baton daemon is already running for this project (pid ${owner})`)
      rmSync(lockPath, { force: true })
    }
  }
  if (!held) throw new Error(`could not take the daemon lock ${lockPath}`)
  if (await socketAlive(socketPath)) {
    rmSync(lockPath, { force: true })
    throw new Error(`a baton daemon is already listening on ${socketPath}`)
  }
  return () => {
    try {
      if (readFileSync(lockPath, "utf8").trim() === token) unlinkSync(lockPath)
    } catch {}
  }
}

export async function startDaemon(opts: DaemonOptions): Promise<Daemon> {
  const paths = projectPaths(opts.projectRoot)
  const socketPath = opts.socketPath ?? socketPathFor(opts.projectRoot)
  if (!opts.ephemeral) mkdirSync(paths.run, { recursive: true })
  const releaseLock = opts.ephemeral ? () => {} : await acquireLock(join(paths.run, "daemon.lock"), socketPath)
  const loaded = loadConfig({ projectRoot: opts.projectRoot, overrides: opts.overrides })
  const adjust = (c: BatonConfig): BatonConfig => (opts.demo ? demoConfig(c) : c)
  const config: BatonConfig = adjust(loaded.config)
  function demoConfig(config: BatonConfig): BatonConfig {
    return {
      ...config,
      orchestrator: { ...config.orchestrator, enabled: true, agent: "mock", mode: "orchestrator" },
      bus: { ...config.bus, heartbeat_s: Math.min(config.bus.heartbeat_s || 4, 4) },
      // simulated agents don't edit files: skip worktrees in demo mode
      workspace: { ...config.workspace, isolation: "shared" },
    }
  }
  const storePath = opts.ephemeral ? ":memory:" : paths.state
  const continueRunId = opts.ephemeral ? undefined : findUnfinishedRun(storePath)
  const runtime = new Runtime({
    projectRoot: opts.projectRoot,
    config,
    storePath,
    continueRunId,
    configLoad: { projectRoot: opts.projectRoot, overrides: opts.overrides },
    // agent detection survives daemon restarts (keyed by each CLI binary)
    ...(opts.ephemeral ? {} : { detectCachePath: defaultDetectCache() }),
  })
  for (const err of loaded.errors) runtime.emit({ type: "log", data: { level: "warn", message: err } })
  await runtime.init()
  // when continuing a run, restart the agents that were running
  if (continueRunId) {
    void resumeRun(runtime, continueRunId, { auto: true }).catch((e) =>
      runtime.emit({ type: "log", data: { level: "warn", message: `continue run: ${e instanceof Error ? e.message : e}` } }),
    )
  }
  // shown in the orchestrator feed (not just the log) so the user knows why a setting has no effect
  function warnUntrusted(list: TrustEntry[]) {
    if (!list.length) return
    const what = list.map((e) => e.path).join(", ")
    runtime.emit({
      type: "orch.note",
      data: {
        level: "warn",
        text: `${list.length} project setting${list.length === 1 ? "" : "s"} held back until you trust this repository (${what}) — run \`baton trust\` to review and allow`,
      },
    })
  }
  warnUntrusted(loaded.untrusted)
  // projects set up by an older Baton: pasted images (.baton/attachments) stay out of git
  if (!opts.ephemeral) ensureBatonGitignore(opts.projectRoot)
  // scheduled / chained commands (persisted in the state store) run from here on
  startScheduler(runtime)
  await loadPlugins(runtime, loaded.layers, loaded.untrusted)
  attachRemoteNotify(runtime)
  // a newer Baton? asked once a day, after startup has settled (agents are detected first)
  if (!opts.ephemeral) {
    // said once per version: a daemon that stays up for days checks every day
    let told = ""
    const check = () =>
      void checkForUpdate().then((v) => {
        if (!v || v === told || stopping) return
        told = v
        runtime.emit({
          type: "orch.note",
          data: { level: "info", text: `Baton ${v} is available (this is ${BATON_VERSION}) — update with \`${updateCommand()}\`` },
        })
      })
    const first = setTimeout(check, UPDATE_CHECK_DELAY_MS)
    const daily = setInterval(check, 24 * 60 * 60 * 1000)
    first.unref?.()
    daily.unref?.()
  }
  // disk hygiene (gc.ts): worktrees, branches, artifacts, old history — after startup settles, then periodically
  const sweeper = opts.ephemeral ? undefined : attachSweeper(runtime, opts.projectRoot, { delayMs: GC_DELAY_MS })
  // Claude sessions' private MCP files (they hold tokens) left behind by a daemon that died
  if (!opts.ephemeral) {
    const t = setTimeout(() => void import("@batonsh/adapter-claude").then((m) => m.sweepStaleMcpDirs()).catch(() => {}), GC_DELAY_MS)
    t.unref?.()
  }
  const telemetry = config.telemetry.otlp_endpoint ? new TelemetryExporter(runtime, config.telemetry.otlp_endpoint) : undefined

  const mcp = startMcpServer(runtime, config.daemon.mcp_port)
  runtime.mcpBaseUrl = mcp.url

  let stopping = false
  let detached = false
  const hardStopMs = opts.hardStopMs ?? 30_000
  const daemon: Daemon = {
    runtime,
    socketPath,
    mcp,
    control: undefined as unknown as ControlServer,
    async stop(closing, how) {
      if (stopping) return
      stopping = true
      // a stop that hangs (an agent that won't die, a stuck sweep) must not leave the team running;
      // time spent saving work (holdStop) doesn't count. Only a standalone daemon process: an
      // embedded one shares its process with the host.
      const cancelHard = opts.exitOnStop
        ? armHardStop({
            ms: hardStopMs,
            held: () => heldReasons(runtime).length > 0,
            onFire: () => {
              const pending = [...runtime.agents.values()].map((a) => a.info.name)
              const line = `stop did not finish in ${Math.round(hardStopMs / 1000)}s: killing what is left (agents not yet closed: ${pending.join(", ") || "none"})`
              try {
                appendFileSync(paths.log, `${new Date().toISOString()} ${line}\n`)
              } catch {}
              try {
                runtime.emit({ type: "log", data: { level: "error", message: line } })
              } catch {}
              void killTreeBelow(process.pid).finally(() => process.exit(1))
            },
          })
        : () => {}
      if (sessionTimer) clearTimeout(sessionTimer)
      if (idleTimer) clearTimeout(idleTimer)
      stopWaiting()
      stopDemo?.()
      // an update or a shutdown of the machine: the next daemon brings the web view back. An ephemeral
      // daemon (the demo) leaves what the project's own daemon saved alone.
      stopRemote(runtime, { keep: closing?.reason === "update" || !!how?.keepWeb || !!opts.ephemeral })
      stopA2A(runtime)
      stopDictation(runtime)
      stopScheduler(runtime)
      daemon.control.stop(closing)
      await sweeper?.halt()
      await runtime.close()
      await sweeper?.retire()
      await telemetry?.stop()
      mcp.stop()
      if (!opts.ephemeral) {
        unregisterDaemon(opts.projectRoot)
        try {
          if (existsSync(paths.pidFile) && readFileSync(paths.pidFile, "utf8").trim() === String(process.pid)) unlinkSync(paths.pidFile)
        } catch {}
      }
      releaseLock()
      cancelHard()
      if (closing?.reason === "move" && closing.root) {
        try {
          opts.onMoved?.(closing.root)
        } catch {}
      }
      if (opts.exitOnStop) process.exit(0)
    },
  }
  // daemon.persist = false: stop once the last client has been gone for a grace period
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let sessionTimer: ReturnType<typeof setTimeout> | undefined
  let everInteractive = false
  /** Control connections, and how many of those are a person's session. */
  let clients = { n: 0, interactive: 0 }
  /** Since when nobody holds the session (a web session: and nothing is going on). */
  let aloneSince = 0
  const pages = watchPages(runtime, () => sessionChanged())
  const sessionBound = () => !!opts.sessionBound && !detached && !runtime.config.daemon.background
  /** Someone came or went (a client, or a page of a web session): arm or disarm the stops. */
  function sessionChanged() {
    if (stopping) return
    if (idleTimer) clearTimeout(idleTimer)
    if (sessionTimer) clearTimeout(sessionTimer)
    idleTimer = sessionTimer = undefined
    // a person's session came back or started: it owns the team again
    const held = clients.interactive + pages.open() > 0
    if (held) everInteractive = true
    if (pages.graceMs() !== undefined) return held ? stopWaiting() : waitForWork()
    if (clients.n === 0 && !runtime.config.daemon.persist && !opts.ephemeral) idleTimer = setTimeout(() => void daemon.stop(), 5000)
    if (held) {
      aloneSince = 0
      return
    }
    // the last one is gone and never said goodbye (window closed, TUI killed or crashed): stop
    // everything after a short grace. A clean exit has either stopped the daemon already or detached.
    if (everInteractive && sessionBound()) {
      aloneSince ||= Date.now()
      sessionTimer = setTimeout(
        () => {
          sessionTimer = undefined
          if (sessionBound()) endSession()
        },
        Math.max(0, aloneSince + (opts.sessionGraceMs ?? 3000) - Date.now()),
      )
      sessionTimer.unref?.()
    }
  }
  function endSession() {
    if (stopping) return
    runtime.emit({ type: "log", data: { level: "info", message: "the session ended without a goodbye: stopping the team" } })
    void daemon.stop()
  }
  // a web session whose last page is gone (or never came): the grace only runs while nothing is going on
  let waiting: ReturnType<typeof setInterval> | undefined
  function stopWaiting() {
    if (waiting) clearInterval(waiting)
    waiting = undefined
    aloneSince = 0
  }
  function waitForWork() {
    if (waiting) return
    const tick = () => {
      if (stopping) return stopWaiting()
      const ends = sessionBound() || (clients.n === 0 && !runtime.config.daemon.persist && !opts.ephemeral)
      if (!ends || goingOn(runtime)) {
        aloneSince = 0
        return
      }
      aloneSince ||= Date.now()
      if (Date.now() - aloneSince < (opts.sessionGraceMs ?? pages.graceMs() ?? 0)) return
      stopWaiting()
      endSession()
    }
    waiting = setInterval(tick, Math.min(1000, (opts.sessionGraceMs ?? 3000) / 3))
    waiting.unref?.()
  }
  daemon.control = startControlServer(runtime, socketPath, {
    onShutdown: (update) => {
      if (!update) return void daemon.stop()
      // a new Baton takes over: busy agents finish their turn (or are interrupted), the next daemon resumes this run
      void (async () => {
        await drainAgents(runtime, update).catch(() => [])
        if (!opts.ephemeral) writeResumeMarker(opts.projectRoot, { runId: runtime.runId, version: update.version })
        await daemon.stop({ reason: "update", version: update.version })
      })()
    },
    reloadConfig: () => {
      const fresh = loadConfig({ projectRoot: opts.projectRoot, overrides: opts.overrides })
      for (const err of fresh.errors) runtime.emit({ type: "log", data: { level: "warn", message: err } })
      // a half-typed config file must not reset everything to defaults: keep the running config
      if (fresh.failed.length) return { errors: [...fresh.errors, "config not reloaded — fix the file above (the previous settings stay active)"] }
      runtime.applyConfig(adjust(fresh.config))
      warnUntrusted(fresh.untrusted)
      return { errors: fresh.errors }
    },
    onClientsChanged: (n, interactive) => {
      clients = { n, interactive }
      sessionChanged()
    },
    onDetach: () => {
      detached = true
      if (sessionTimer) clearTimeout(sessionTimer)
      sessionTimer = undefined
    },
  })
  if (!opts.ephemeral) {
    writeFileSync(paths.pidFile, String(process.pid))
    if (socketPath !== paths.socket) writeFileSync(join(paths.run, "socket-path"), socketPath)
    registerDaemon({ root: opts.projectRoot, pid: process.pid, version: BATON_VERSION, startedAt: Date.now() })
    if (!opts.demo) touchRecentProject(opts.projectRoot)
  }

  const stopDemo = opts.demo ? attachDemoDirector(runtime, typeof opts.demo === "object" ? opts.demo : {}) : undefined

  if (config.a2a.autostart && !opts.ephemeral) {
    try {
      ensureA2A(runtime)
    } catch (e) {
      runtime.emit({ type: "log", data: { level: "warn", message: `A2A endpoint: ${e instanceof Error ? e.message : e}` } })
    }
  }
  if (opts.openProject) setProjectOpener(runtime, opts.openProject)
  setShutdownHandler(runtime, () => void daemon.stop())
  // restarted by `baton update`: the run that was stopped comes back below
  const marker = opts.ephemeral ? undefined : takeResumeMarker(opts.projectRoot)
  if (!opts.ephemeral) {
    try {
      // a web view the last daemon was cut off with (paired devices reconnect by themselves), or autostart
      startRemoteOnBoot(runtime, { updated: !!marker })
    } catch (e) {
      runtime.emit({ type: "log", data: { level: "warn", message: `web view: ${e instanceof Error ? e.message : e}` } })
    }
  }

  // restarted by `baton update`: bring the run that was stopped back (agents, sessions, worktrees)
  if (marker) {
    void resumeRun(runtime, marker.runId, { auto: true })
      .then((agents) =>
        runtime.emit({
          type: "orch.note",
          data: {
            level: "info",
            text: `Baton updated to ${BATON_VERSION}${agents.length ? ` — resumed ${agents.join(", ")}` : ""}`,
          },
        }),
      )
      .catch((e) => runtime.emit({ type: "log", data: { level: "warn", message: `resume after update: ${e instanceof Error ? e.message : e}` } }))
  }
  // project.move / `/move`: once the bundle is written, stop and let the next daemon (in `to`) take over
  if (!opts.ephemeral) setMoveHandler(runtime, (to) => void daemon.stop({ reason: "move", root: to }))
  // moved here from another folder (baton move): the lead, its queued messages and the plan come along
  const moved = opts.ephemeral ? undefined : takeMoveBundle(opts.projectRoot)
  if (moved)
    void resumeMoved(runtime, moved).catch((e) =>
      runtime.emit({ type: "log", data: { level: "warn", message: `resume after move: ${e instanceof Error ? e.message : e}` } }),
    )

  // autostart configured agents
  for (const [name, a] of Object.entries(config.agents)) {
    for (let i = 0; i < a.autostart; i++) {
      runtime
        .spawn({ adapter: name, label: a.label })
        .catch((e) => runtime.emit({ type: "log", data: { level: "error", message: `autostart ${name}: ${e.message}` } }))
    }
  }
  return daemon
}

/** Entry for `baton daemon` (detached background process). */
export async function runDaemonProcess(projectRoot: string, opts: Omit<DaemonOptions, "projectRoot" | "exitOnStop"> = {}): Promise<void> {
  const d = await startDaemon({ ...opts, projectRoot, exitOnStop: true })
  const stop = () => void d.stop()
  // ctrl+c is someone stopping Baton; SIGTERM / SIGHUP are what a reboot or logout sends
  const cutOff = () => void d.stop(undefined, { keepWeb: true })
  process.on("SIGINT", stop)
  process.on("SIGTERM", cutOff)
  process.on("SIGHUP", cutOff)
}

/** How long after starting the daemon looks for a newer Baton. */
const UPDATE_CHECK_DELAY_MS = 30_000
