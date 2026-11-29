/**
 * Re-rooting a running session (`baton move <dir>`, `/move <dir>`): a session started in the wrong
 * folder (the home folder, a folder of several repos) can't give workers worktrees. Moving it:
 *
 *   1. workers are merged or stopped first (the caller asks the user which; nothing moves until then)
 *   2. the lead is interrupted if busy, then what can be carried is written to
 *      `<to>/.baton/run/moved-in.json`: the lead (adapter, model, native session), its queued
 *      messages and inbox, the plan and the lead's recent conversation as the screen showed it
 *   3. this daemon stops (clients get `daemon.closing` { reason: "move", root }) and a daemon is
 *      started in the new root, which takes the bundle: the lead resumes its session there (the
 *      Claude adapter carries the transcript into the new cwd's project folder), the plan comes
 *      back and the queued messages are delivered
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { ensureBatonGitignore, type FeedItem, ignoreWrongProject, projectPaths, wrongProjectText, wrongProjectWarning } from "@batonsh/kernel"
import type { BusKind, ControlResult, TaskView, WrongProjectView } from "@batonsh/protocol"
import { slimItem } from "./history.ts"
import type { Runtime } from "./runtime.ts"

/** A bundle older than this is from a move whose new daemon never started: ignored. */
const BUNDLE_MAX_AGE_MS = 30 * 60 * 1000
/** How much of the lead's conversation comes along. */
const HISTORY_ITEMS = 150
/** How long a busy lead gets to stop after the interrupt. */
const LEAD_STOP_MS = 10_000

export interface MoveBundle {
  from: string
  to: string
  runId: string
  at: number
  lead?: { adapter: string; model?: string; label?: string; session?: string }
  /** The user's messages the lead had not received yet. */
  inputs: { text: string; author?: string }[]
  /** Messages waiting in the lead's inbox. */
  inbox: { from: string; kind: BusKind; body: string }[]
  tasks: TaskView[]
  /** The lead's recent feed (agent.history items). */
  history: FeedItem[]
}

export const moveBundlePath = (root: string) => resolve(projectPaths(root).run, "moved-in.json")

const norm = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p))

// ── the warning (banner) ──

const warnings = new WeakMap<Runtime, { cwd: string; w: WrongProjectView | undefined }>()

/** project.check: cached per runtime and launch folder (looking at a home folder costs a readdir). */
export function projectWarning(rt: Runtime, cwd = process.cwd()): WrongProjectView | undefined {
  const hit = warnings.get(rt)
  if (hit && hit.cwd === cwd) return hit.w
  const found = wrongProjectWarning({ root: rt.projectRoot, cwd })
  const w = found ? { ...found, text: wrongProjectText(found) } : undefined
  warnings.set(rt, { cwd, w })
  return w
}

export function ignoreProjectWarning(rt: Runtime): void {
  ignoreWrongProject(rt.projectRoot)
  warnings.delete(rt)
}

// ── moving out ──

/** Who stops this daemon and starts the next one once a move is ready (set by the daemon). */
const handlers = new WeakMap<Runtime, (to: string) => void>()
const moving = new WeakSet<Runtime>()

export function setMoveHandler(rt: Runtime, fn: (to: string) => void): void {
  handlers.set(rt, fn)
}

/**
 * project.move, `/move` and the web view's Move button: prepare the move, then hand over
 * (this daemon stops shortly after the answer is out).
 */
export async function moveSession(rt: Runtime, p: { to: string; workers?: "merge" | "stop" }): Promise<ControlResult<"project.move">> {
  const handler = handlers.get(rt)
  if (!handler) return { ok: false, to: resolve(p.to), error: "this daemon can't move (it is not a standalone daemon)" }
  if (moving.has(rt)) return { ok: false, to: resolve(p.to), error: "already moving" }
  moving.add(rt)
  try {
    const r = await prepareMove(rt, p)
    if (r.ok) setTimeout(() => handler(r.to), 10)
    else moving.delete(rt)
    return r
  } catch (e) {
    moving.delete(rt)
    throw e
  }
}

/** Whether a live daemon holds `root`'s lock. */
function daemonRunningIn(root: string): boolean {
  try {
    const pid = Number(readFileSync(resolve(projectPaths(root).run, "daemon.lock"), "utf8").split(":")[0])
    if (!pid || pid === process.pid) return false
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Get ready to move the session to `to`. Not ok (nothing changed) when `to` is not a usable folder or
 * workers are running and no choice was given (`workers` names them). On ok the bundle is written
 * and the caller stops this daemon.
 */
export async function prepareMove(rt: Runtime, p: { to: string; workers?: "merge" | "stop" }): Promise<ControlResult<"project.move">> {
  const to = resolve(p.to)
  const fail = (error: string, workers?: string[]) => ({ ok: false, to, error, ...(workers ? { workers } : {}) })
  let dir = false
  try {
    dir = statSync(to).isDirectory()
  } catch {}
  if (!dir) return fail(`${to} is not a folder`)
  if (norm(to) === norm(rt.projectRoot)) return fail(`Baton already runs in ${to}`)
  if (daemonRunningIn(to)) return fail(`Baton is already running in ${to} — stop it there first (baton stop)`)
  const workers = [...rt.agents.values()].filter((a) => !a.closing && !a.info.isOrchestrator)
  if (workers.length && !p.workers)
    return fail(
      `${workers.length} worker${workers.length === 1 ? " is" : "s are"} still running in ${rt.projectRoot}: merge their work first or stop them`,
      workers.map((w) => w.info.name),
    )
  if (p.workers === "merge") {
    // busy workers stop their turn; what they have so far is merged
    await Promise.all(workers.filter((w) => w.busy).map((w) => rt.interrupt(w.info.agentId).catch(() => {})))
    for (const w of workers) {
      if (rt.state.workspaces.get(w.info.agentId)?.mode !== "worktree") continue
      const r = await rt.collab.merge(w.info.agentId).catch((e: unknown) => ({ status: "failed" as const, detail: e instanceof Error ? e.message : String(e) }))
      if (r.status !== "merged" && r.status !== "empty")
        return fail(`could not merge ${w.info.name} (${r.status}${r.detail ? `: ${r.detail}` : ""}) — nothing was moved; fix it or move with stop`)
    }
  }
  for (const w of workers) await rt.kill(w.info.agentId)

  const lead = rt.orchestrator()
  if (lead?.busy) {
    await rt.interrupt(lead.info.agentId).catch(() => {})
    const deadline = Date.now() + LEAD_STOP_MS
    while (lead.busy && Date.now() < deadline) await Bun.sleep(50)
  }
  const view = lead ? rt.state.agents.get(lead.info.agentId) : undefined
  const bundle: MoveBundle = {
    from: rt.projectRoot,
    to,
    runId: rt.runId,
    at: Date.now(),
    ...(lead
      ? {
          lead: {
            adapter: lead.info.adapter,
            ...(lead.info.model ? { model: lead.info.model } : {}),
            ...(lead.info.label ? { label: lead.info.label } : {}),
            ...(view?.sessionId ? { session: view.sessionId } : {}),
          },
        }
      : {}),
    inputs: (lead?.inputs ?? []).map((i) => ({ text: i.text, ...(i.author ? { author: i.author } : {}) })),
    inbox: (lead?.inbox ?? []).filter((m) => !m.quiet).map((m) => ({ from: m.fromName, kind: m.kind, body: m.body })),
    tasks: [...rt.state.tasks.values()].map((t) => ({ ...t })),
    history: lead ? rt.state.feed(lead.info.agentId).items.slice(-HISTORY_ITEMS).map(slimItem) : [],
  }
  writeMoveBundle(bundle)
  rt.emit({ type: "orch.note", data: { level: "info", text: `Moving this session to ${to}…` } })
  return { ok: true, to }
}

/**
 * Write the bundle into the new root. A folder that is neither a repo nor a Baton project gets a
 * .baton/config.toml, so clients that look for the project from there find this folder (not a parent).
 */
export function writeMoveBundle(b: MoveBundle): void {
  const paths = projectPaths(b.to)
  mkdirSync(paths.run, { recursive: true })
  if (!existsSync(paths.config) && !existsSync(resolve(b.to, ".git"))) writeFileSync(paths.config, "# Baton project settings (created by baton move)\n")
  ensureBatonGitignore(b.to, { create: true })
  writeFileSync(moveBundlePath(b.to), JSON.stringify(b))
}

// ── moving in ──

/** Read and remove the bundle (one daemon takes it, once). */
export function takeMoveBundle(root: string, now = Date.now()): MoveBundle | undefined {
  const path = moveBundlePath(root)
  if (!existsSync(path)) return undefined
  let b: MoveBundle | undefined
  try {
    b = JSON.parse(readFileSync(path, "utf8")) as MoveBundle
  } catch {}
  rmSync(path, { force: true })
  if (!b?.runId || typeof b.at !== "number" || now - b.at > BUNDLE_MAX_AGE_MS) return undefined
  return b
}

/** Tasks that were being worked on go back to waiting (their workers stayed behind). */
const RESET: ReadonlySet<string> = new Set(["working", "input_required", "auth_required"])

/**
 * Bring a moved session back in this daemon: the plan, then the lead (resuming its native session
 * where the adapter can), its conversation as it was shown, its queued messages. Returns the lead's name.
 */
export async function resumeMoved(rt: Runtime, b: MoveBundle): Promise<string | undefined> {
  rt.emit({ type: "orch.note", data: { level: "info", text: `Moved here from ${b.from}` } })
  const known = new Set(rt.state.tasks.keys())
  for (const t of [...b.tasks].sort((x, y) => (x.order ?? 0) - (y.order ?? 0))) {
    if (known.has(t.taskId)) continue
    rt.emit({
      type: "task.created",
      data: {
        taskId: t.taskId,
        title: t.title,
        deps: t.deps ?? [],
        ...(t.note ? { description: t.note } : {}),
        ...(t.files ? { files: t.files } : {}),
        ...(t.acceptance ? { acceptance: t.acceptance } : {}),
        ...(t.boundaries?.length ? { boundaries: t.boundaries } : {}),
        ...(t.doneWhen?.length ? { doneWhen: t.doneWhen } : {}),
        ...(t.evidence ? { evidence: t.evidence } : {}),
      },
    })
    const state = RESET.has(t.state) ? "submitted" : t.state
    if (state !== "submitted") rt.emit({ type: "task.state", data: { taskId: t.taskId, state } })
    if (t.agent) rt.emit({ type: "task.updated", data: { taskId: t.taskId, agent: t.agent } })
  }
  if (!b.lead && !b.inputs.length && !b.inbox.length) return undefined
  // a lead that hasn't done anything yet makes way for the moved one (which remembers the conversation)
  const cur = rt.orchestrator()
  if (cur && b.lead && !rt.state.feed(cur.info.agentId).items.some((it) => it.kind === "user" || it.kind === "message")) await rt.kill(cur.info.agentId)
  const lead = b.lead
    ? await rt.spawnLead({
        adapter: b.lead.adapter,
        ...(b.lead.model ? { model: b.lead.model } : {}),
        ...(b.lead.label ? { label: b.lead.label } : {}),
        ...(b.lead.session ? { resumeId: b.lead.session } : {}),
      })
    : await rt.ensureOrchestrator()
  const id = lead.info.agentId
  if (b.history.length) rt.emit({ type: "agent.history", data: { fromRun: b.runId, items: b.history as unknown as Record<string, unknown>[] } }, id)
  for (const m of b.inbox) {
    try {
      rt.send({ from: m.from, to: id, body: m.body, kind: m.kind, delivery: "queue" })
    } catch {}
  }
  for (const i of b.inputs) await rt.userInput(id, i.text, { mode: "queue", ...(i.author ? { who: i.author } : {}) }).catch(() => {})
  return lead.info.name
}
