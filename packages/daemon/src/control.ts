/**
 * Control server: newline-delimited JSON-RPC over a Unix domain socket. Every client (TUI,
 * CLI, SDK) speaks this; there are no private back doors.
 */

import { existsSync, unlinkSync } from "node:fs"
import net from "node:net"
import { digest, digestText, redactSecrets } from "@batonsh/kernel"
import {
  BATON_VERSION,
  type BatonEvent,
  CONTROL_PROTOCOL_VERSION,
  ControlErrorCode,
  type ControlErrorKind,
  type ControlMethod,
  type ControlParams,
  type ControlResult,
  classifyError,
  ipcPath,
  JsonRpcError,
  JsonRpcPeer,
  killProcessTree,
  matchesType,
  newId,
  REQUIRED_PARAMS,
} from "@batonsh/protocol"
import { ensureA2A, stopA2A } from "./a2a-server.ts"
import { askBtw, closeBtw } from "./btw.ts"
import { dictationOf } from "./dictation/service.ts"
import { coalesceDeltas, eventLine } from "./event-batch.ts"
import { forkAgent, reviveAgent } from "./fork-cmd.ts"
import { exportRun, listRunSummaries, resumeRun, setRunMeta } from "./history.ts"
import { handleInput } from "./input.ts"
import { ignoreProjectWarning, moveSession, projectWarning } from "./move.ts"
import { formatPoll, pollTeam } from "./poll.ts"
import { agentPreview, autonomyPreview, forkPreview, mergePreview } from "./preview.ts"
import { listProcesses } from "./processes.ts"
import { listRecipes } from "./recipes.ts"
import { ensureRemote, qrLines, remoteDevices, remotePairing, remoteShare, renameDevice, revokeRemote, stopRemote } from "./remote.ts"
import { sleepNow } from "./resources.ts"
import type { Runtime } from "./runtime.ts"
import { getScorecards, pickForTask } from "./scores.ts"
import { completedIn, slimPage } from "./slim-replay.ts"
import { detachHolds, forkRun, handBack, takeOver } from "./takeover.ts"

export const DAEMON_VERSION = BATON_VERSION

/** What a connection needs from its socket: Bun's Socket, or a node:net wrapper on Windows. */
export interface ConnSocket {
  /** Bytes accepted (fewer than given = wait for drain / retry). */
  write(b: Uint8Array): number
  end(): void
  /** Bytes the socket itself still holds (node:net queues writes rather than refusing them). */
  queued?(): number
}

interface Sub {
  types?: string[]
  agentId?: string
  /** Being (re)played from the store: live events wait for the replay to reach them. */
  replaying: boolean
  /** Last seq queued for this subscription. */
  cursor: number
  /** It follows the whole run (a client's RunState): a resumed run is sent to it from its first event. */
  whole?: boolean
  /** History (up to `to`) goes out without what the client's RunState drops (slim-replay.ts); `completed`: its finished messages, read with the first page. */
  slim?: { to: number; completed?: Map<string, number> }
}

/** What a queued message is, so a client that falls behind can have its events dropped and replayed. */
type Meta = { sub: string; seq: number; live: boolean } | undefined

interface Conn {
  peer: JsonRpcPeer
  buf: string
  decoder: TextDecoder
  subs: Map<string, Sub>
  unsubscribe: () => void
  pending: Uint8Array[]
  /** Parallel to `pending`. */
  meta: Meta[]
  /** Timer for the next replay page. */
  pump?: ReturnType<typeof setTimeout>
  /** Bytes waiting in `pending`. */
  pendingBytes: number
  socket: ConnSocket
  /** Retry timer for a short write (see flush). */
  retry?: ReturnType<typeof setTimeout>
  /** Live events for this client's subscriptions, sent together each EVENT_TICK_MS (see sendOutbox). */
  outbox: { sub: string; event: BatonEvent }[]
  tick?: ReturnType<typeof setTimeout>
  closed?: boolean
  id: string
  /** From hello: who is behind this connection. */
  user?: string
  client?: string
}

/** Per-client buffering limits (overridable for tests). */
export interface ControlLimits {
  maxPendingBytes?: number
  replayLowBytes?: number
  replayPage?: number
  /** Windows: bytes node:net may hold before writes wait for drain. */
  socketHighBytes?: number
  /** How long live events wait to be sent together (ms). */
  eventTickMs?: number
  /** Tests: wrap each connection's socket (e.g. to simulate a client that reads slowly). */
  wrapSocket?: (s: ConnSocket) => ConnSocket
}

export interface ControlServer {
  path: string
  /** Tell clients why (`daemon.closing`), then stop listening. */
  stop(closing?: { reason: string; version?: string; root?: string }): void
  clients(): number
}

/** Clients (by their `hello` name) whose `!!` runs a shell: the TUI and the CLI, nothing else. */
const SHELL_CLIENTS = new Set(["tui", "cli"])

/**
 * Clients (by their `hello` name) that are a person's open session: the terminal UI, and the
 * process behind `baton web`, an editor through `baton acp`. A daemon started for a session stops when the last one is gone.
 */
export const INTERACTIVE_CLIENTS = new Set(["tui", "web-host", "acp"])

type Handler<M extends ControlMethod> = (params: ControlParams<M>, conn: Conn) => Promise<ControlResult<M>> | ControlResult<M>

export function startControlServer(
  rt: Runtime,
  socketPath: string,
  hooks: {
    /** `update`: shutting down for a new Baton (see update-restart.ts). */
    onShutdown: (update?: { version: string; drainMs?: number; interrupt?: boolean }) => void
    /** `interactive`: how many of those are a person's session (the TUI, `baton web`). */
    onClientsChanged?: (n: number, interactive: number) => void
    /** `daemon.detach`: the user wants the team to keep working after they leave. */
    onDetach?: () => void
    reloadConfig?: () => { errors: string[] }
  },
  limits: ControlLimits = {},
): ControlServer {
  // a stale socket file (POSIX); Windows named pipes vanish with their server
  if (process.platform !== "win32" && existsSync(socketPath)) unlinkSync(socketPath)
  const conns = new Set<Conn>()
  const interactiveCount = () => {
    let n = 0
    for (const c of conns) if (INTERACTIVE_CLIENTS.has(c.client ?? "")) n++
    return n
  }

  const helloResult = () => ({
    daemonVersion: DAEMON_VERSION,
    protocol: CONTROL_PROTOCOL_VERSION,
    runId: rt.runId,
    projectRoot: rt.projectRoot,
    pid: process.pid,
  })
  const handlers: { [M in ControlMethod]: Handler<M> } = {
    hello: (p, conn) => {
      conn.user = p.user?.trim() || undefined
      conn.client = p.client
      // who this is decides whether it counts as a person's session
      if (INTERACTIVE_CLIENTS.has(p.client)) hooks.onClientsChanged?.(conns.size, interactiveCount())
      // humans (tui, web, cli) are viewers; agents' and scripts' connections aren't shown
      if (conn.user && p.client !== "mcp") rt.joinViewer(conn.id, conn.user, p.client)
      return helloResult()
    },
    "state.snapshot": () => rt.state.snapshot(),
    "events.subscribe": (p, conn) => {
      const subscriptionId = newId("sub")
      const replay = p.fromSeq !== undefined
      conn.subs.set(subscriptionId, {
        types: p.types,
        agentId: p.agentId,
        replaying: replay,
        cursor: p.fromSeq ?? rt.state.lastSeq,
        ...(p.fromSeq === 0 && !p.types && !p.agentId ? { whole: true, ...(p.slim ? { slim: { to: rt.state.lastSeq } } : {}) } : {}),
      })
      // the backlog follows the response in paced pages (live events wait until it catches up),
      // so the client never misses events between snapshot and subscribe
      if (replay) schedulePump(conn, 0)
      return { subscriptionId, lastSeq: rt.state.lastSeq, ...(replay ? { replay: true } : {}) }
    },
    "events.unsubscribe": (p, conn) => {
      conn.subs.delete(p.subscriptionId)
      return { ok: true }
    },
    "events.query": (p) => ({ events: rt.store.query({ ...p, runId: p.runId ?? rt.runId }) }),
    // only Baton's own terminal clients get a shell this way: agents over MCP, SDK scripts and clients
    // that never said hello go through approvals like everyone else
    "input.submit": (p, conn) => handleInput(rt, p.text, { who: conn.user, shell: SHELL_CLIENTS.has(conn.client ?? ""), delivery: p.delivery, plain: p.plain }),
    "input.cancel": (p) => {
      rt.cancelInput(p.inputId)
      return { ok: true }
    },
    "input.edit": (p) => {
      rt.editInput(p.inputId, p.text)
      return { ok: true }
    },
    "agent.spawn": (p) => rt.spawn(p),
    "agent.prompt": async (p) => {
      await rt.promptAgent(p.agentId, p.text, { from: p.from ?? "user", delivery: p.delivery })
      return { ok: true }
    },
    "agent.interrupt": async (p) => {
      if (!rt.agents.has(p.agentId)) throw new Error(`no agent ${p.agentId}`)
      await rt.interrupt(p.agentId)
      return { ok: true }
    },
    "agent.kill": async (p) => {
      if (!rt.agents.has(p.agentId)) throw new Error(`no agent ${p.agentId}`)
      await rt.kill(p.agentId)
      return { ok: true }
    },
    "agent.sleep": (p) => sleepNow(rt, p.agentId),
    "agent.fork": async (p) => {
      const f = await forkAgent(rt, { source: p.source, task: p.task, name: p.name })
      return { agentId: f.info.agentId, name: f.info.name, from: f.from, mode: "native" as const }
    },
    "agent.revive": async (p) => {
      const r = await reviveAgent(rt, p.agent)
      return { agentId: r.info.agentId, name: r.info.name, state: r.state }
    },
    "processes.list": (p) => listProcesses(rt, p ?? {}),
    "btw.ask": (p, conn) => {
      const { done: _done, ...r } = askBtw(rt, { question: p.question, target: p.target, threadId: p.threadId, ...(conn.user ? { who: conn.user } : {}) })
      return r
    },
    "btw.close": (p) => ({ ok: closeBtw(rt, p.threadId) }),
    "dictation.status": () => dictationOf(rt).status(),
    "dictation.setup": (p) => dictationOf(rt).setup(p),
    "dictation.seen": () => {
      dictationOf(rt).seen()
      return { ok: true }
    },
    "dictation.cancel": () => ({ ok: dictationOf(rt).cancelSetup() }),
    "dictation.remove": () => dictationOf(rt).remove(),
    "dictation.warm": () => {
      dictationOf(rt).warm()
      return { ok: true }
    },
    "dictation.transcribe": async (p) => ({ text: await dictationOf(rt).transcribe(Buffer.from(String(p.wav), "base64")) }),
    "dictation.live": (p) =>
      dictationOf(rt).live({
        id: String(p.id),
        at: Number(p.at),
        pcm: Buffer.from(String(p.pcm ?? ""), "base64"),
        done: p.done === true,
        cancel: p.cancel === true,
      }),
    "process.kill": async (p) => {
      if (!rt.agents.has(p.agentId)) throw new Error(`no agent ${p.agentId}`)
      const pid = Number(p.pid)
      if (!(pid > 0)) throw new Error("pid must be a positive number")
      const { name } = await rt.resources.helper(p.agentId, pid)
      await killProcessTree(pid, "SIGTERM")
      rt.emit(
        { type: "log", data: { level: "info", message: `ended ${name} (pid ${pid}) in ${rt.agents.get(p.agentId)?.info.name}'s process tree` } },
        p.agentId,
      )
      return { ok: true, name }
    },
    "resources.snapshot": (p) => rt.resources.snapshot(!!p?.watch),
    "leftovers.resolve": (p) =>
      rt.leftovers.resolve(
        String(p.batchId),
        (p.end ?? []).map(Number).filter((n) => n > 0),
        (p.remember ?? []).map(String),
      ),
    "leftovers.end": async (p) => {
      const pid = Number(p.pid)
      if (!(pid > 0)) throw new Error("pid must be a positive number")
      return rt.leftovers.endKept(pid)
    },
    "agent.rename": (p) => {
      rt.rename(p.agentId, p.name, p.label)
      return { ok: true }
    },
    "agent.takeover": (p, conn) => takeOver(rt, p.agentId, { by: conn.user, conn: conn.id }),
    "agent.handback": (p) => handBack(rt, p.agentId),
    "agents.detect": async (p) => ({ adapters: await rt.registry.detectAll(p?.refresh) }),
    "agents.models": async (p) => {
      const id = rt.config.agents[p.adapter]?.adapter ?? p.adapter
      const r = await rt.registry.modelInfo(id)
      const efforts = rt.registry.get(id)?.capabilities().efforts
      return { models: r.models, ...(r.details.length ? { details: r.details } : {}), ...(efforts?.length ? { efforts } : {}) }
    },
    "bus.full": (p) => {
      const r = rt.fullText(p)
      if (!r) throw new Error(`no stored text for ${p.resultId ?? p.messageId ?? "that message"}`)
      return r
    },
    "bus.send": (p) => ({ messageId: rt.send({ from: p.from ?? "user", to: p.to, body: p.body, kind: p.kind, delivery: p.delivery }) }),
    "permission.respond": async (p, conn) => {
      await rt.resolvePermission(p.agentId, p.requestId, p.optionId, "user", conn.user, typeof p.reason === "string" ? p.reason : undefined)
      return { ok: true }
    },
    "question.answer": async (p, conn) => {
      await rt.answerQuestion(p.agentId, p.requestId, p.answers ?? null, conn.user)
      return { ok: true }
    },
    "run.mode": (p) => {
      rt.setMode(p.mode)
      return { ok: true }
    },
    "run.autonomy": (p) => rt.setAutonomy(p.mode),
    "run.budget": (p, conn) => rt.setRunBudget(Number(p.usd), conn.user ?? "user"),
    "config.get": () => ({ config: rt.config }),
    "remote.start": (p) => {
      const s = ensureRemote(rt, p ?? {})
      // every call shows a fresh one-time pairing code: that is what the QR code carries
      const pair = remotePairing(rt, { launcher: p?.launcher })
      return {
        url: s.url,
        openUrl: s.openUrl,
        lanUrls: s.lanUrls,
        lan: s.lan,
        qr: qrLines(pair.pairUrl),
        ...pair,
        tls: s.tls,
        fingerprint: s.fingerprint,
        publicUrl: s.publicUrl,
      }
    },
    "scorecards.get": () => ({ rows: getScorecards(rt) }),
    "a2a.start": (p) => {
      const s = ensureA2A(rt, p ?? {})
      return { url: s.url, port: s.port, token: s.token }
    },
    "a2a.stop": () => {
      stopA2A(rt)
      return { ok: true }
    },
    "agents.pick": (p) => pickForTask(rt, p.task, p.candidates),
    "remote.stop": () => {
      stopRemote(rt)
      return { ok: true }
    },
    "remote.devices": () => remoteDevices(rt.projectRoot),
    // a read-only link: made by whoever asks (their name is shown to the viewers)
    "remote.share": (p, conn) => remoteShare(rt, { ...(p ?? {}), sharedBy: p?.sharedBy ?? conn.user }),
    "remote.revoke": (p) => revokeRemote(rt.projectRoot, p ?? {}),
    "remote.rename": (p) => renameDevice(rt.projectRoot, p.deviceId, p.name),
    "config.reload": () => hooks.reloadConfig?.() ?? { errors: ["reload not supported"] },
    "workspace.merge": async (p) => {
      const r = await rt.collab.merge(p.agentId)
      return { status: r.status, files: (r.conflicts ?? r.files.map((f) => f.path)) as string[], detail: r.detail }
    },
    "workspace.sync": (p) => rt.collab.sync(p.agentId),
    "workspace.diff": async (p) => ({ patch: await rt.collab.diff(p.agentId, p.paths ?? []) }),
    "preview.merge": (p) => mergePreview(rt, p.agentId),
    "preview.fork": (p) => forkPreview(rt, p),
    "preview.autonomy": (p) => autonomyPreview(rt, p.mode),
    "preview.agent": (p) => agentPreview(rt, p.agentId),
    "workspace.revertHunk": (p) => rt.collab.revertHunk(p.agentId, p.file, p.hunkIndex, p.expect),
    "review.request": async (p) => ({ reviewer: (await rt.collab.requestReview(p.agentId, { reviewer: p.reviewer })).reviewer }),
    "run.digest": (p) => {
      const g = digest(rt.store.query({ runId: p.runId ?? rt.runId }), p.since, Date.now())
      return { digest: g, text: digestText(g) }
    },
    "team.poll": async (p, conn) => {
      const r = await pollTeam(rt, { ...p, from: conn.user ?? "the user" })
      return { ...r, text: formatPoll(r) }
    },
    "plan.decide": (p) => ({ ok: rt.collab.decidePlan(p.approved, p.notes) }),
    "spec.decide": (p) => ({ ok: rt.spec.decide(p.approved, p.notes) }),
    "spec.edit": (p) => ({ ok: rt.spec.edit(p.markdown) }),
    "task.edit": (p) => {
      if (!rt.state.tasks.has(p.taskId)) throw new Error(`no task ${p.taskId}`)
      const { taskId, title, description, acceptance, deps, agent } = p
      if (title || description || acceptance !== undefined || deps || agent !== undefined)
        rt.emit({ type: "task.updated", data: { taskId, title, description, acceptance, deps, agent } })
      if (p.move) {
        // swap places with the neighbour, renumbering the whole plan so orders stay dense
        const list = rt.state.orderedTasks()
        const i = list.findIndex((t) => t.taskId === taskId)
        const j = p.move === "up" ? i - 1 : i + 1
        if (i >= 0 && j >= 0 && j < list.length) {
          ;[list[i], list[j]] = [list[j]!, list[i]!]
          list.forEach((t, k) => {
            if (t.order !== k) rt.emit({ type: "task.updated", data: { taskId: t.taskId, order: k } })
          })
        }
      }
      if (p.cancel) rt.emit({ type: "task.state", data: { taskId, state: "canceled", note: "removed by the user" } })
      return { ok: true }
    },
    "task.add": (p) => {
      let n = rt.state.tasks.size + 1
      while (rt.state.tasks.has(`t${n}`)) n++
      const taskId = `t${n}`
      rt.emit({ type: "task.created", data: { taskId, title: p.title, description: p.description, deps: p.deps ?? [], acceptance: p.acceptance } })
      if (p.agent) rt.emit({ type: "task.updated", data: { taskId, agent: p.agent } })
      return { taskId }
    },
    "runs.list": (p) => ({ runs: listRunSummaries(rt, p?.limit ?? 30) }),
    "run.meta": (p) => setRunMeta(rt, p.runId, { name: p.name, pinned: p.pinned }),
    // exports get shared: secrets agents saw or printed are redacted unless asked not to
    "run.export": (p) => {
      const text = exportRun(rt, p.runId, p.format, { redacted: p.redact !== false })
      return { text: p.redact === false ? text : redactSecrets(text).text }
    },
    "run.resume": async (p, conn) => {
      const agents = await resumeRun(rt, p.runId)
      // "resumed" is only said once the client has the conversation (a big one takes a few pages)
      for (const end = Date.now() + 30_000; !conn.closed && Date.now() < end && [...conn.subs.values()].some((s) => s.whole && s.replaying); )
        await Bun.sleep(5)
      return { agents }
    },
    "run.fork": (p) => forkRun(rt, p),
    "workspaces.inUse": () => rt.collab.workspaces.inUse(),
    "storage.clean": async (p) => (await import("./gc.ts")).cleanNow(rt, { dryRun: !!p?.dryRun }),
    "recipes.list": () => ({
      recipes: listRecipes(rt.projectRoot).map(({ template, ...r }) => ({
        ...r,
        steps: template
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => /^\d+\./.test(l)),
      })),
    }),
    "daemon.shutdown": (p) => {
      const update = p?.update && typeof p.update.version === "string" ? p.update : undefined
      const busy = [...rt.agents.values()].filter((a) => a.busy && !a.closing).map((a) => a.info.name)
      setTimeout(() => hooks.onShutdown(update), 10)
      return update ? { ok: true, runId: rt.runId, busy } : { ok: true }
    },
    "daemon.detach": () => {
      hooks.onDetach?.()
      return { ok: true as const }
    },
    "learn.apply": (p) => ({
      ok: true as const,
      ...rt.learning.apply(p.offerId, {
        ...(p.target === "note" || p.target === "skill" || p.target === "rule" ? { target: p.target } : {}),
        ...(typeof p.text === "string" ? { text: p.text } : {}),
        ...(typeof p.skill === "string" && p.skill ? { skill: p.skill } : {}),
      }),
    }),
    "learn.dismiss": (p) => {
      rt.learning.dismiss(p.offerId)
      return { ok: true }
    },
    "learn.list": () => rt.learning.list(),
    "plandoc.read": () => rt.planDoc.read(),
    "plandoc.edit": (p, conn) => {
      const by = conn.user ? `${conn.user} (user)` : "user"
      const base = typeof p.baseVersion === "number" ? p.baseVersion : undefined
      if (typeof p.section === "string" && p.section.trim())
        return rt.planDoc.edit({ section: p.section, text: String(p.text ?? ""), mode: p.mode === "append" ? "append" : "replace", base, by, user: true })
      return rt.planDoc.replaceAll(String(p.text ?? ""), by, base)
    },
    "plandoc.note": (p, conn) => ({ ok: true as const, doc: rt.planDoc.note(String(p.text), conn.user ? `${conn.user} (user)` : "user", true) }),
    "plandoc.export": (p) => rt.planDoc.export(!!p?.force),
    "learn.undo": (p) => ({ ok: true as const, learned: rt.learning.undo(p.id) }),
    "project.check": (p) => {
      const warning = projectWarning(rt, typeof p?.cwd === "string" && p.cwd ? p.cwd : undefined)
      return warning ? { warning } : {}
    },
    "project.ignore": () => {
      ignoreProjectWarning(rt)
      return { ok: true }
    },
    "project.move": async (p, conn) => {
      // moving the session is the user's call (the TUI or the CLI), never an agent's
      if (!SHELL_CLIENTS.has(conn.client ?? ""))
        throw new JsonRpcError(ControlErrorCode.Unavailable, "only the TUI or the CLI can move the session", { kind: "Unavailable" })
      return moveSession(rt, { to: p.to, ...(p.workers === "merge" || p.workers === "stop" ? { workers: p.workers } : {}) })
    },
  }

  const encoder = new TextEncoder()
  /** Behind by more than this: the client's queued events are dropped and replayed from the store. */
  const MAX_PENDING_BYTES = limits.maxPendingBytes ?? 32 * 1024 * 1024
  /** Replay pages are queued only while the client is behind by less than this. */
  const REPLAY_LOW_BYTES = limits.replayLowBytes ?? 2 * 1024 * 1024
  const REPLAY_PAGE = limits.replayPage ?? 500
  /** Behind by this much: live output is skipped for the client. */
  const LAGGING_BYTES = 1024 * 1024
  const backlog = (conn: Conn) => conn.pendingBytes + (conn.socket.queued?.() ?? 0)
  const EVENT_TICK_MS = limits.eventTickMs ?? 16
  const TRACE = process.env.BATON_TRACE_IPC === "1"
  // socket.write returns *bytes* written; keep the queue as bytes so partial writes of
  // multi-byte UTF-8 never corrupt the stream.
  // A short write waits for `drain`, and a timer retries too: Windows named pipes don't always
  // report drain, and a stalled queue would freeze the client.
  /** At most this much is copied into one combined write (a stalled client's queue isn't copied again on every retry). */
  const COMBINE_BYTES = 256 * 1024
  // Queued messages go out combined (one syscall per ~256 KB, not one per message).
  const flush = (conn: Conn) => {
    while (conn.pending.length) {
      let n = 1
      let size = (conn.pending[0] as Uint8Array).byteLength
      while (n < conn.pending.length && size + (conn.pending[n] as Uint8Array).byteLength <= COMBINE_BYTES) size += (conn.pending[n++] as Uint8Array).byteLength
      let out = conn.pending[0] as Uint8Array
      if (n > 1) {
        out = new Uint8Array(size)
        let at = 0
        for (let i = 0; i < n; i++) {
          out.set(conn.pending[i] as Uint8Array, at)
          at += (conn.pending[i] as Uint8Array).byteLength
        }
      }
      let written = Math.max(0, Math.min(conn.socket.write(out), out.byteLength))
      conn.pendingBytes -= written
      const whole = written === out.byteLength
      // drop the messages written whole; a partly written one stays first, cut to what's left
      while (conn.pending.length && written > 0 && written >= (conn.pending[0] as Uint8Array).byteLength) {
        written -= (conn.pending.shift() as Uint8Array).byteLength
        conn.meta.shift()
      }
      if (whole) continue
      if (written > 0) conn.pending[0] = (conn.pending[0] as Uint8Array).subarray(written)
      if (!conn.retry)
        conn.retry = setTimeout(() => {
          conn.retry = undefined
          if (!conn.closed) flush(conn)
        }, 10)
      return
    }
  }

  /**
   * Queue one message's bytes. A client that fell behind gets its events again later, paced,
   * instead of everything piling up here. False: the client stopped reading and was dropped.
   */
  const enqueue = (conn: Conn, bytes: Uint8Array, meta: Meta): boolean => {
    conn.pending.push(bytes)
    conn.meta.push(meta)
    conn.pendingBytes += bytes.byteLength
    if (backlog(conn) > MAX_PENDING_BYTES) {
      resync(conn)
      // still too much (responses alone): a client that stopped reading is dropped (it reconnects)
      if (backlog(conn) > MAX_PENDING_BYTES) {
        conn.pending = []
        conn.meta = []
        conn.pendingBytes = 0
        conn.outbox = []
        conn.socket.end()
        return false
      }
    }
    return true
  }

  /**
   * Queue the live events gathered since the last tick: token deltas merged, each event's JSON
   * made once for all clients. Runs before any other message is queued, so order is kept.
   */
  const sendOutbox = (conn: Conn) => {
    if (conn.tick) {
      clearTimeout(conn.tick)
      conn.tick = undefined
    }
    if (!conn.outbox.length) return
    const items = conn.outbox
    conn.outbox = []
    for (const o of coalesceDeltas(items)) {
      // unsubscribed, or fell behind meanwhile: the replay reaches this event in the store
      if (conn.subs.get(o.sub)?.replaying !== false) continue
      const line = eventLine(o.sub, o.event)
      if (TRACE) console.error(`[ipc ${Date.now() % 100000}] -> ${line.slice(0, 160)}`)
      if (!enqueue(conn, encoder.encode(line), { sub: o.sub, seq: o.firstSeq, live: !!o.event.live })) return
    }
  }

  const schedulePump = (conn: Conn, ms: number) => {
    if (!conn.pump && !conn.closed) conn.pump = setTimeout(() => pump(conn), ms)
  }

  /** Queue the next replay pages while the client keeps up; come back later when it doesn't. */
  const pump = (conn: Conn) => {
    conn.pump = undefined
    if (conn.closed) return
    // a few pages per tick, so a fast client's replay doesn't hold up everyone else either
    let budget = 4
    for (const [subscriptionId, sub] of conn.subs) {
      while (sub.replaying && budget-- > 0 && backlog(conn) < REPLAY_LOW_BYTES && conn.subs.get(subscriptionId) === sub) {
        const page = rt.store.query({ runId: rt.runId, fromSeq: sub.cursor, types: sub.types, agentId: sub.agentId, limit: REPLAY_PAGE })
        let reset = false
        let events = page
        if (sub.slim && rt.state.runId === rt.runId) {
          const { to } = sub.slim
          sub.slim.completed ??= completedIn(rt.store.query({ runId: rt.runId, types: ["message.completed"], toSeq: to }))
          events = slimPage(page, rt.state, { to, completed: sub.slim.completed })
        }
        for (const e of events) {
          sub.cursor = e.seq
          conn.peer.notify("event", { subscriptionId, event: e })
          if (sub.cursor !== e.seq || conn.closed) {
            reset = true // the client fell behind mid-page: its events were dropped, the cursor moved back
            break
          }
        }
        if (conn.closed) return
        if (!reset && page.length < REPLAY_PAGE) {
          // caught up, synchronously with the query: nothing stored in between was missed
          sub.replaying = false
          if (sub.slim) sub.slim.completed = undefined
          conn.peer.notify("events.replayed", { subscriptionId, lastSeq: sub.cursor })
        }
      }
    }
    if ([...conn.subs.values()].some((s) => s.replaying)) schedulePump(conn, budget > 0 ? 10 : 0)
  }

  /**
   * The client is too far behind: drop its queued events (never a partly written message, never a
   * response) and replay each affected subscription from its first dropped event. Live-only output
   * is just dropped (the next chunk supersedes it).
   */
  const resync = (conn: Conn) => {
    const from = new Map<string, number>()
    const pending: Uint8Array[] = []
    const meta: Meta[] = []
    let bytes = 0
    conn.pending.forEach((chunk, i) => {
      const m = conn.meta[i]
      if (i > 0 && m && conn.subs.has(m.sub)) {
        if (!m.live && !from.has(m.sub)) from.set(m.sub, m.seq)
        return
      }
      pending.push(chunk)
      meta.push(m)
      bytes += chunk.byteLength
    })
    conn.pending = pending
    conn.meta = meta
    conn.pendingBytes = bytes
    for (const [id, seq] of from) {
      const sub = conn.subs.get(id) as Sub
      sub.cursor = Math.min(sub.replaying ? sub.cursor : Number.POSITIVE_INFINITY, seq - 1)
      sub.replaying = true
    }
    if (from.size) schedulePump(conn, 10)
  }

  // the connection handlers, shared by both transports below
  const onOpen = (raw: ConnSocket): Conn => {
    const socket = limits.wrapSocket ? limits.wrapSocket(raw) : raw
    const conn: Conn = {
      id: newId("conn"),
      buf: "",
      decoder: new TextDecoder(),
      subs: new Map(),
      pending: [],
      meta: [],
      pendingBytes: 0,
      outbox: [],
      socket,
      unsubscribe: () => {},
      peer: new JsonRpcPeer((msg) => {
        if (TRACE && !(msg as { method?: string }).method?.startsWith("event"))
          console.error(`[ipc ${Date.now() % 100000}] -> ${JSON.stringify(msg).slice(0, 160)}`)
        if (conn.closed) return
        // live events gathered so far go first: a response never overtakes an event before it
        sendOutbox(conn)
        if (conn.closed) return
        const bytes = encoder.encode(`${JSON.stringify(msg)}\n`)
        const n = msg as { method?: string; params?: { subscriptionId: string; event: { seq: number; live?: boolean } } }
        const meta = n.method === "event" && n.params ? { sub: n.params.subscriptionId, seq: n.params.event.seq, live: !!n.params.event.live } : undefined
        if (enqueue(conn, bytes, meta)) flush(conn)
      }),
    }
    for (const [method, h] of Object.entries(handlers)) {
      conn.peer.onRequest(method, async (params) => {
        const fail = (kind: ControlErrorKind, message: string): never => {
          throw new JsonRpcError(ControlErrorCode[kind], message, { kind })
        }
        // validate before the handler sees anything
        const p = (params ?? {}) as Record<string, unknown>
        if (typeof p !== "object" || Array.isArray(p)) fail("InvalidParams", `${method}: params must be an object`)
        const missing = (REQUIRED_PARAMS[method] ?? []).filter((k) => p[k] === undefined || p[k] === null || p[k] === "")
        if (missing.length) fail("InvalidParams", `${method}: missing ${missing.join(", ")}`)
        if (method === "hello" && typeof p.version === "number" && p.version > CONTROL_PROTOCOL_VERSION)
          fail(
            "VersionMismatch",
            `this client speaks protocol ${p.version}, the daemon ${CONTROL_PROTOCOL_VERSION} — restart the daemon (baton stop) to upgrade it`,
          )
        try {
          return await (h as Handler<ControlMethod>)(params as never, conn)
        } catch (e) {
          if (e instanceof JsonRpcError) throw e
          const message = e instanceof Error ? e.message : String(e)
          const kind = classifyError(message)
          throw new JsonRpcError(ControlErrorCode[kind], message, { kind })
        }
      })
    }
    let run = rt.runId
    conn.unsubscribe = rt.store.subscribe((event) => {
      if (event.runId !== run) {
        run = event.runId
        // a past run goes on (a new one starts with run.started): its log is older than what the
        // client has, so it is replayed from the start and takes the place of the run on screen
        if (event.type !== "run.started") {
          sendOutbox(conn)
          for (const s of conn.subs.values()) if (s.whole) Object.assign(s, { cursor: 0, replaying: true, ...(s.slim ? { slim: { to: event.seq } } : {}) })
          schedulePump(conn, 0)
        }
      }
      // live output is superseded by the next chunk: a client that's behind doesn't need it
      if (event.live && backlog(conn) > LAGGING_BYTES) return
      for (const [subscriptionId, f] of conn.subs) {
        // being replayed: the replay reaches this event in the store (live output is superseded anyway)
        if (f.replaying) continue
        if (f.agentId && event.agentId !== f.agentId) continue
        if (!matchesType(event.type, f.types)) continue
        // sent with the rest of this tick's events (one write; token deltas merged)
        conn.outbox.push({ sub: subscriptionId, event })
        if (!conn.tick)
          conn.tick = setTimeout(() => {
            conn.tick = undefined
            if (conn.closed) return
            sendOutbox(conn)
            flush(conn)
          }, EVENT_TICK_MS)
      }
    })
    conns.add(conn)
    hooks.onClientsChanged?.(conns.size, interactiveCount())
    return conn
  }
  const onData = (conn: Conn, chunk: Uint8Array) => {
    conn.buf += conn.decoder.decode(chunk, { stream: true })
    let nl = conn.buf.indexOf("\n")
    while (nl >= 0) {
      const line = conn.buf.slice(0, nl)
      conn.buf = conn.buf.slice(nl + 1)
      if (line.trim()) {
        if (TRACE) console.error(`[ipc ${Date.now() % 100000}] <- ${line.slice(0, 160)}`)
        try {
          void conn.peer.handle(JSON.parse(line))
        } catch {}
      }
      nl = conn.buf.indexOf("\n")
    }
  }
  const onClose = (conn: Conn) => {
    if (conn.closed) return
    conn.closed = true
    if (conn.retry) clearTimeout(conn.retry)
    if (conn.pump) clearTimeout(conn.pump)
    if (conn.tick) clearTimeout(conn.tick)
    conn.outbox = []
    conn.unsubscribe()
    conn.peer.close()
    conns.delete(conn)
    detachHolds(rt, conn.id)
    rt.leaveViewer(conn.id)
    hooks.onClientsChanged?.(conns.size, interactiveCount())
  }

  let stopListener: () => void
  if (process.platform === "win32") {
    // Windows: node:net on a named pipe. It queues writes itself (Bun's sockets stall on busy pipes).
    const server = net.createServer((s) => {
      // node:net accepts every write; hold back past a high-water mark so the queue stays ours
      // (where events can be dropped and replayed) instead of piling up inside the socket
      const high = limits.socketHighBytes ?? 1024 * 1024
      const conn = onOpen({
        write: (b) => {
          if (s.writableLength >= high) return 0
          s.write(b)
          return b.byteLength
        },
        end: () => s.end(),
        queued: () => s.writableLength,
      })
      s.on("drain", () => flush(conn))
      s.on("data", (b: Buffer) => onData(conn, b))
      s.on("close", () => onClose(conn))
      s.on("error", () => onClose(conn))
    })
    server.listen(ipcPath(socketPath))
    stopListener = () => {
      server.close()
      for (const c of conns) c.socket.end()
    }
  } else {
    const listener = Bun.listen<Conn>({
      unix: socketPath,
      socket: {
        open(socket) {
          socket.data = onOpen(socket)
        },
        data(socket, chunk) {
          onData(socket.data, chunk)
        },
        drain(socket) {
          flush(socket.data)
        },
        close(socket) {
          if (socket.data) onClose(socket.data)
        },
        error(socket) {
          socket.data?.unsubscribe()
        },
      },
    })
    stopListener = () => listener.stop(true)
  }

  return {
    path: socketPath,
    clients: () => conns.size,
    stop(closing = { reason: "shutdown" }) {
      for (const c of conns) c.peer.notify("daemon.closing", closing)
      stopListener()
      if (process.platform !== "win32" && existsSync(socketPath)) unlinkSync(socketPath)
    },
  }
}
