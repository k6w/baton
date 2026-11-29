/**
 * Poll the team: one read-only question to N agents, their answers side by side. For decisions
 * ("which approach?", "is this safe to ship?"), not code — compare is for code candidates.
 *
 * Targets: the given agents, else every live worker; with `fresh: n` (or nobody to ask) Baton
 * starts n read-only agents for the poll and stops them afterwards. Each agent gets the question
 * as an input (queued behind its current turn) and answers in its next turn, during which its
 * access is read-only (Baton refuses edits) — the poll never changes anything.
 */
import { newId } from "@batonsh/protocol"
import type { AgentRuntime, Runtime } from "./runtime.ts"

export interface PollAnswer {
  agent: string
  adapter: string
  model?: string
  status: "answered" | "failed" | "no_answer"
  text: string
  ms?: number
}

export interface PollResult {
  pollId: string
  question: string
  answers: PollAnswer[]
}

export interface PollOptions {
  question: string
  /** Agent names / ids to ask (default: every live worker). */
  agents?: string[]
  /** Start this many fresh read-only agents for the poll instead (stopped afterwards). */
  fresh?: number
  /** Adapters for fresh agents, used round-robin (default: the default worker). */
  adapters?: string[]
  /** Who asks (name shown to the agents; an agent id is excluded from the targets). */
  from?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export const POLL_TIMEOUT_MS = 5 * 60_000

export function pollPrompt(question: string, from: string): string {
  return `[poll from ${from}] ${question}\n\nThis is a read-only question: answer it in your reply (your own view, with your reasoning in a few lines). Don't edit files or change anything for it — Baton refuses edits during this answer. Then carry on with your own work if you had any.`
}

/** The answers side by side: one section per agent, plus a one-line-each summary on top. */
export function formatPoll(p: PollResult, maxEach = 2500): string {
  const label = (a: PollAnswer) => `${a.agent} (${a.adapter}${a.model ? ` · ${a.model}` : ""})`
  const first = (t: string) =>
    (
      t
        .split("\n")
        .map((l) => l.trim())
        .find(Boolean) ?? ""
    ).slice(0, 140)
  const summary = p.answers.map((a) => `| ${label(a)} | ${a.status === "answered" ? first(a.text).replace(/\|/g, "\\|") : `(${a.status.replace("_", " ")})`} |`)
  const sections = p.answers.map((a) => {
    const body =
      a.status === "answered"
        ? a.text.length > maxEach
          ? `${a.text.slice(0, maxEach)}…`
          : a.text
        : `(${a.status.replace("_", " ")}${a.text ? `: ${a.text}` : ""})`
    return `### ${label(a)}${a.ms !== undefined ? ` — ${Math.round(a.ms / 1000)}s` : ""}\n${body}`
  })
  return `## Poll: ${p.question}\n\n| agent | answer (first line) |\n|---|---|\n${summary.join("\n")}\n\n${sections.join("\n\n")}`
}

/** Who a poll asks when no names are given: every live worker (not the asker, not the lead). */
export function defaultTargets(rt: Runtime, exclude?: string): AgentRuntime[] {
  return [...rt.agents.values()].filter((a) => !a.closing && !a.info.isOrchestrator && a.info.agentId !== exclude && !!a.session)
}

export interface RunningPoll {
  pollId: string
  question: string
  /** Settles when every agent answered (or the timeout / abort). */
  done: Promise<PollResult>
  /** The answers so far (agents still thinking show as no_answer "still thinking"). */
  snapshot(): PollResult
}

const running = new WeakMap<Runtime, Map<string, RunningPoll>>()

/** A poll started earlier (MCP callers whose request can't be held that long pick it up again). */
export function getPoll(rt: Runtime, pollId: string): RunningPoll | undefined {
  return running.get(rt)?.get(pollId)
}

export async function pollTeam(rt: Runtime, o: PollOptions): Promise<PollResult> {
  return (await startPoll(rt, o)).done
}

export async function startPoll(rt: Runtime, o: PollOptions): Promise<RunningPoll> {
  const pollId = newId("poll")
  const question = o.question.trim()
  if (!question) throw new Error("the poll needs a question")
  const asker = o.from ? rt.findAgent(o.from) : undefined
  const fromName = asker?.info.name ?? o.from ?? "the user"
  let targets: AgentRuntime[] = []
  const spawned: string[] = []
  if (o.agents?.length) {
    for (const ref of o.agents) {
      const a = rt.findAgent(ref)
      if (!a || a.closing) throw new Error(`no agent "${ref}"`)
      if (!targets.includes(a)) targets.push(a)
    }
  } else if (!o.fresh) targets = defaultTargets(rt, asker?.info.agentId)
  const fresh = o.fresh ?? (targets.length ? 0 : 3)
  if (fresh > 0) {
    const adapters = o.adapters?.length ? o.adapters : [""]
    try {
      for (let i = 0; i < Math.min(8, fresh); i++) {
        const info = await rt.spawn({
          adapter: adapters[i % adapters.length] as string,
          access: "read-only",
          isolation: "shared",
          label: "poll",
          ...(asker ? { parentId: asker.info.agentId } : {}),
        })
        spawned.push(info.agentId)
        const a = rt.agents.get(info.agentId)
        if (a) targets.push(a)
      }
    } catch (e) {
      // the poll never starts: the agents it already started for it go again
      for (const id of spawned) void rt.kill(id).catch(() => {})
      throw e
    }
  }
  if (!targets.length) throw new Error("nobody to ask: no live workers (use fresh: n to start some)")

  const timeoutMs = o.timeoutMs ?? POLL_TIMEOUT_MS
  const started = Date.now()
  const answers = new Map<string, PollAnswer>()
  const text = pollPrompt(question, fromName)
  type Watch = { a: AgentRuntime; inputId?: string; inTurn: boolean; restore?: "read-only" | "write" }
  const watches = new Map<string, Watch>()
  let done: () => void = () => {}
  const allDone = new Promise<void>((r) => (done = r))
  const settle = (w: Watch, ans: PollAnswer) => {
    if (answers.has(w.a.info.agentId)) return
    if (w.restore) rt.policy.setAccess(w.a.info.agentId, w.restore)
    w.restore = undefined
    answers.set(w.a.info.agentId, ans)
    if (answers.size >= watches.size) done()
  }
  const base = (a: AgentRuntime) => ({ agent: a.info.name, adapter: a.info.adapter, ...(a.info.model ? { model: a.info.model } : {}) })
  /** The poll input reached the agent (handed to a prompt, or taken in a wait). */
  const handed = (w: Watch) => {
    const i = w.a.inputs.find((x) => x.inputId === w.inputId)
    return !i || i.handed
  }
  const unsubscribe = rt.store.subscribe((e) => {
    const w = e.agentId ? watches.get(e.agentId) : undefined
    if (!w || answers.has(w.a.info.agentId)) return
    if (e.type === "turn.started" && handed(w) && !w.inTurn) {
      w.inTurn = true
      // read-only for the length of the answer
      if (w.a.info.access !== "read-only") {
        w.restore = "write"
        rt.policy.setAccess(w.a.info.agentId, "read-only")
      }
    } else if ((e.type === "turn.completed" || e.type === "turn.interrupted") && (w.inTurn || handed(w))) {
      // the turn's last message (the runtime keeps it; this event comes before it resets)
      const out = w.a.lastAssistantText.trim()
      const failed = e.type === "turn.interrupted" || (e.type === "turn.completed" && e.data.stopReason === "error")
      settle(w, { ...base(w.a), status: failed && !out ? "failed" : out ? "answered" : "no_answer", text: out, ms: e.ts - started })
    } else if (e.type === "agent.exited") settle(w, { ...base(w.a), status: "failed", text: e.data.reason ?? "exited" })
    else if (e.type === "input.cancelled" && e.data.inputId === w.inputId) settle(w, { ...base(w.a), status: "failed", text: e.data.reason ?? "cancelled" })
  })
  rt.emit({
    type: "orch.note",
    data: { level: "info", text: `poll ${pollId}: asking ${targets.map((t) => t.info.name).join(", ")} — ${question.slice(0, 120)}` },
  })
  for (const a of targets) {
    const w: Watch = { a, inTurn: false }
    watches.set(a.info.agentId, w)
  }
  for (const w of watches.values()) {
    try {
      w.inputId = await rt.userInput(w.a.info.agentId, text, { who: fromName, mode: "queue" })
    } catch (e) {
      settle(w, { ...base(w.a), status: "failed", text: e instanceof Error ? e.message : String(e) })
    }
  }
  const timer = setTimeout(done, timeoutMs)
  timer.unref?.()
  const onAbort = () => done()
  o.signal?.addEventListener("abort", onAbort, { once: true })
  if (answers.size >= watches.size) done()
  const snapshot = (): PollResult => ({
    pollId,
    question,
    answers: targets.map((t) => answers.get(t.info.agentId) ?? { ...base(t), status: "no_answer", text: "still thinking" }),
  })
  const finished = allDone.then(() => {
    clearTimeout(timer)
    o.signal?.removeEventListener("abort", onAbort)
    unsubscribe()
    for (const w of watches.values())
      if (!answers.has(w.a.info.agentId)) {
        if (w.restore) rt.policy.setAccess(w.a.info.agentId, w.restore)
        answers.set(w.a.info.agentId, { ...base(w.a), status: "no_answer", text: `no answer within ${Math.round(timeoutMs / 1000)}s` })
      }
    for (const id of spawned) void rt.kill(id).catch(() => {})
    const result = snapshot()
    // kept a while for callers that come back for it, then dropped
    setTimeout(() => running.get(rt)?.delete(pollId), 30 * 60_000).unref?.()
    return result
  })
  const poll: RunningPoll = { pollId, question, done: finished, snapshot }
  const map = running.get(rt) ?? new Map<string, RunningPoll>()
  running.set(rt, map)
  map.set(pollId, poll)
  return poll
}
