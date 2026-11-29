/**
 * Take the wheel and fork from replay.
 *
 * - `takeOver`: park a worker for the user. Its turn is interrupted, its session closed (as idle
 *   sleep does) and it is marked held: nothing wakes it, and messages / inputs to it wait. The
 *   user drives the native session in its own CLI (`claude --resume <id>` in the worktree).
 * - `handBack`: Baton drives it again: the next prompt resumes the same session (with whatever
 *   the user did in it), and what waited meanwhile is delivered.
 * - `forkRun`: new workers branched from a past moment (an event of this or an earlier run).
 *   Adapters that can fork a session (Claude `forkSession`, Codex / native `fork`) branch the
 *   native session; others start fresh with a transcript summary up to that moment.
 */
import { RunState } from "@batonsh/kernel"
import type { AgentView, BatonEvent } from "@batonsh/protocol"
import type { Runtime } from "./runtime.ts"

export interface TakeoverInfo {
  agentId: string
  name: string
  adapter: string
  sessionId: string
  cwd: string
}

/** Park `agentId` for the user. Throws with a readable reason when it can't be done. */
export async function takeOver(rt: Runtime, agentId: string, opts: { by?: string; waitMs?: number; conn?: string } = {}): Promise<TakeoverInfo> {
  const a = rt.agents.get(agentId)
  if (!a || a.closing) throw new Error(`agent ${agentId} is not running`)
  if (a.info.isOrchestrator) throw new Error("the lead can't be taken over (talk to it in the orchestrator pane)")
  if (!a.caps.resume) throw new Error(`${a.info.name} (${a.info.adapter}) can't resume its session, so it can't be taken over`)
  const cwd = rt.state.workspaces.get(agentId)?.path ?? a.info.cwd
  if (a.held && a.sleeping) {
    // a window opened again on a hold whose window went away
    if (opts.conn) a.held = { ...a.held, conn: opts.conn, staleNoticed: false }
    return { agentId, name: a.info.name, adapter: a.info.adapter, sessionId: a.sleeping.resumeId, cwd }
  }
  // hold first: nothing new starts while we wait for the turn to stop
  a.held = { since: Date.now(), ...(opts.by ? { by: opts.by } : {}), ...(opts.conn ? { conn: opts.conn } : {}) }
  try {
    // a prompt already on its way (busy only shows once the turn starts) is interrupted too
    const until = Date.now() + (opts.waitMs ?? 15_000)
    let interruptedAt = 0
    while ((a.busy || a.finishing || a.waking || a.prompting) && Date.now() < until) {
      if ((a.busy || a.prompting) && a.session && Date.now() - interruptedAt > 1000) {
        interruptedAt = Date.now()
        await a.session.interrupt().catch(() => {})
      }
      await Bun.sleep(50)
    }
    if (!a.sleeping) {
      const ok = await rt.sleepAgent(agentId, Date.now(), { keepQueued: true })
      if (!ok || !a.sleeping) throw new Error(`${a.info.name} is busy (an open approval, a merge or a tool call): try again in a moment`)
    }
  } catch (e) {
    a.held = undefined
    throw e
  }
  const sleeping = a.sleeping as { resumeId: string }
  rt.emit({ type: "agent.status", data: { status: "sleeping", detail: `taken over by ${opts.by ?? "you"}: Baton is not driving it` } }, agentId)
  return { agentId, name: a.info.name, adapter: a.info.adapter, sessionId: sleeping.resumeId, cwd }
}

/** Baton drives it again; the session resumes on the next prompt (now, if anything waited). */
export function handBack(rt: Runtime, agentId: string): { ok: boolean } {
  const a = rt.agents.get(agentId)
  if (!a?.held) return { ok: false }
  a.held = undefined
  rt.emit({ type: "agent.status", data: { status: "sleeping", detail: "handed back: wakes on the next message" } }, agentId)
  rt.deliverWaiting(agentId)
  return { ok: true }
}

/** A hold with no take-over window this long gets a notice (it blocks messages and merges). */
export const STALE_HOLD_MS = 10 * 60_000

/** The take-over window on `conn` went away (TUI closed or crashed): its holds have nobody at the wheel. */
export function detachHolds(rt: Runtime, conn: string): void {
  for (const a of rt.agents.values()) if (a.held?.conn === conn) a.held = { ...a.held, conn: undefined }
}

/** Tell the user once about each worker held for STALE_HOLD_MS with no take-over window open. Returns their names. */
export function noticeStaleHolds(rt: Runtime, now = Date.now()): string[] {
  const out: string[] = []
  for (const a of rt.agents.values()) {
    const h = a.held
    if (!h || a.closing || h.staleNoticed || now - h.since < STALE_HOLD_MS) continue
    if (h.conn) continue
    h.staleNoticed = true
    out.push(a.info.name)
    const min = Math.round((now - h.since) / 60_000)
    rt.emit({
      type: "orch.note",
      data: {
        level: "warn",
        text: `${a.info.name} has been taken over for ${min} min with no take-over window open: its messages and merges wait. /handback ${a.info.name} gives it back to Baton (or T on its card to drive it again).`,
      },
    })
  }
  return out
}

// ───────────────────────────── fork ─────────────────────────────

export interface ForkPlan {
  /** The agent forked (in the source run). */
  from: string
  name: string
  adapter: string
  model?: string
  role?: string
  label?: string
  /** native: resume the session as a fork · summary: a fresh session told what happened. */
  mode: "native" | "summary"
  resumeId?: string
  options?: Record<string, unknown>
  prompt: string
}

/** The adapter option that makes a resumed session a fork. */
export function forkOption(adapter: string): Record<string, unknown> {
  return adapter === "claude" ? { forkSession: true } : { fork: true }
}

const SUMMARY_CHARS = 6000

/** What an agent had done up to the fork point, for a fresh session (newest last, trimmed from the start). */
export function transcriptSummary(st: RunState, agentId: string, max = SUMMARY_CHARS): string {
  const lines: string[] = []
  for (const it of st.feed(agentId).items) {
    if (it.kind === "user") lines.push(`[task${it.from ? ` from ${it.from}` : ""}] ${it.text}`)
    else if (it.kind === "message" && it.role === "assistant" && it.text.trim()) lines.push(`[you] ${it.text.trim()}`)
    else if (it.kind === "tool") lines.push(`[tool${it.status === "failed" ? " failed" : ""}] ${it.title}`)
    else if (it.kind === "bus") lines.push(`[${it.direction === "in" ? `from ${it.from}` : `to ${it.to}`}] ${it.body}`)
    else if (it.kind === "error") lines.push(`[error] ${it.text}`)
  }
  let text = lines.join("\n")
  if (text.length > max) text = `…\n${text.slice(text.length - max)}`
  return text
}

/**
 * Plans for forking the run in `events` at `seq` (events after it are ignored): every worker
 * alive then, or just `only` (names or ids). `canFork(adapter)`: whether its sessions fork.
 */
export function forkPlans(
  events: readonly BatonEvent[],
  seq: number,
  canFork: (adapter: string) => boolean,
  opts: { only?: string[]; note?: string } = {},
): ForkPlan[] {
  const st = new RunState()
  st.trimExited = false
  for (const e of events) if (e.seq <= seq) st.apply(e)
  const at = events.filter((e) => e.seq <= seq).at(-1)
  const when = at ? new Date(at.ts).toISOString().replace("T", " ").slice(0, 19) : "the start"
  const wanted = opts.only?.map((s) => s.toLowerCase())
  const pick = (a: AgentView) => (wanted ? wanted.includes(a.name.toLowerCase()) || wanted.includes(a.agentId.toLowerCase()) : a.status !== "exited")
  const out: ForkPlan[] = []
  for (const a of st.agents.values()) {
    if (a.isOrchestrator || !pick(a)) continue
    const lastTask = [...st.feed(a.agentId).items].reverse().find((it) => it.kind === "user")
    const base = {
      from: a.agentId,
      name: `${a.name}-fork`,
      adapter: a.adapter,
      ...(a.model ? { model: a.model } : {}),
      ...(a.role ? { role: a.role } : {}),
      ...(a.label ? { label: `fork: ${a.label}` } : { label: "fork" }),
    }
    const note = opts.note?.trim() ? `\n\n${opts.note.trim()}` : ""
    const worktree = "Your worktree is fresh from the base branch: redo any edits you need."
    if (a.sessionId && canFork(a.adapter)) {
      out.push({
        ...base,
        mode: "native",
        resumeId: a.sessionId,
        options: forkOption(a.adapter),
        prompt: `You are a fork of ${a.name}, branched at ${when} (event #${seq})${lastTask && lastTask.kind === "user" ? `, while working on: ${oneLine(lastTask.text)}` : ""}. Anything this conversation shows after that point happened in the original, not to you: continue from that moment and try a different approach. ${worktree}${note}`,
      })
    } else {
      const summary = transcriptSummary(st, a.agentId)
      out.push({
        ...base,
        mode: "summary",
        prompt: `You are a fork of ${a.name} (a ${a.adapter} agent), starting from its state at ${when}. What it had done until then:\n\n${summary || "(nothing yet)"}\n\nContinue the work from that point and try a different approach. ${worktree}${note}`,
      })
    }
  }
  return out
}

/** Fork `runId` (default: this run) at `seq`: spawns the planned workers into this run. */
export async function forkRun(
  rt: Runtime,
  p: { runId?: string; seq: number; agents?: string[]; note?: string },
): Promise<{ agents: { name: string; mode: "native" | "summary"; from: string }[] }> {
  const runId = p.runId ?? rt.runId
  const events = rt.store.query({ runId, toSeq: p.seq })
  if (!events.length) throw new Error(`no events up to #${p.seq} in run ${runId}`)
  const canFork = (adapter: string) => {
    const a = rt.registry.get(adapter)
    try {
      return !!a?.capabilities().fork
    } catch {
      return false
    }
  }
  const plans = forkPlans(events, p.seq, canFork, { only: p.agents, note: p.note })
  if (!plans.length) throw new Error("no workers were running at that point")
  const started: { name: string; mode: "native" | "summary"; from: string }[] = []
  for (const plan of plans) {
    try {
      const info = await rt.spawn({
        adapter: plan.adapter,
        name: plan.name,
        model: plan.model,
        role: plan.role,
        label: plan.label,
        prompt: plan.prompt,
        ...(plan.resumeId ? { resumeId: plan.resumeId } : {}),
        ...(plan.options ? { options: plan.options } : {}),
      })
      // forking is for this first start only: a later wake from sleep resumes the fork itself
      const r = rt.agents.get(info.agentId)
      if (r?.startCfg?.options && plan.options) {
        const rest = { ...r.startCfg.options }
        for (const k of Object.keys(plan.options)) delete rest[k]
        r.startCfg = { ...r.startCfg, options: rest }
      }
      started.push({ name: info.name, mode: plan.mode, from: plan.from })
    } catch (e) {
      rt.emit({ type: "log", data: { level: "warn", message: `fork ${plan.name}: ${e instanceof Error ? e.message : String(e)}` } })
    }
  }
  if (!started.length) throw new Error("no fork could be started (see the log)")
  rt.emit({ type: "orch.note", data: { level: "info", text: `forked at #${p.seq}: ${started.map((s) => `${s.name} (${s.mode})`).join(", ")}` } })
  return { agents: started }
}

const oneLine = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim()
  return t.length > 120 ? `${t.slice(0, 119)}…` : t
}
