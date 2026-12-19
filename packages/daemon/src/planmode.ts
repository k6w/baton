/**
 * Per-agent plan mode: the agent may read and think, but not edit files or run commands that
 * change anything, until the user approves its plan; then it carries on in its normal mode.
 *
 * Two ways to hold an agent there:
 *   native — the adapter has its own plan mode (Claude Code's permissionMode "plan"). It asks to
 *            leave it with its plan (ExitPlanMode → a `plan` permission request); approving that
 *            request is the approval. Baton's policy also denies edits meanwhile.
 *   policy — the adapter surfaces permission requests: it runs at approval "ask" so every edit and
 *            command reaches Baton, whose policy denies the ones that change things. Its prompts
 *            say it is planning; when a turn ends, what it said is put to the user as its plan.
 * An adapter that can do neither is refused: "plan mode not supported by <agent>".
 *
 * Commands: /plan <agent> on|off · /plan <agent> approve · /plan <agent> changes <notes>
 * (the existing /plan approve|reject|show|note|export stay as they were: those words are never
 * agent names here).
 */
import {
  type AdapterCapabilities,
  type AgentAdapter,
  type ApprovalMode,
  newId,
  type PendingApproval,
  type PermissionOption,
  type SpawnParams,
} from "@batonsh/protocol"
import { saveAlwaysAllow } from "./permissions-cmd.ts"
import { type AgentRuntime, capApproval, effectiveApproval, type Runtime } from "./runtime.ts"

export type PlanKind = "native" | "policy"

interface PlanState {
  kind: PlanKind
  /** The policy path's own plan request waiting in the inbox. */
  requestId?: string
  /** Its next prompt still needs the full plan-mode instructions. */
  briefed?: boolean
}

const plans = new WeakMap<Runtime, Map<string, PlanState>>()
const stateOf = (rt: Runtime) => {
  let m = plans.get(rt)
  if (!m) {
    m = new Map()
    plans.set(rt, m)
  }
  return m
}

export const PLAN_OPTIONS: PermissionOption[] = [
  { optionId: "allow_once", name: "Approve plan", kind: "allow_once" },
  { optionId: "reject_once", name: "Ask for changes", kind: "reject_once" },
]

export const PLAN_PREAMBLE = [
  "[baton] You are in PLAN MODE. Read files, search and think, but do not edit, create or delete files and do not run",
  "commands that change anything (installs, builds that write, git commits, …): Baton denies them until the user approves.",
  "When you know what to do, end your turn with the plan: the steps, the files you will touch and how you will check the",
  "result. The user approves it (then you carry it out) or asks for changes.",
].join("\n")
const PLAN_REMINDER = "[baton] Still in plan mode: read and plan only; end your turn with the plan."

/** How an agent of this adapter can be held in plan mode (undefined: it can't). */
export function planSupport(adapter: Pick<AgentAdapter, "family">, caps: Pick<AdapterCapabilities, "permissions">): PlanKind | undefined {
  if (adapter.family === "claude") return "native"
  if (caps.permissions) return "policy"
  return undefined
}

export function notSupported(name: string): Error {
  return new Error(`plan mode not supported by ${name}`)
}

/** Whether a new agent starts in plan mode: asked for (`mode`), or the workers' default (`defaults.mode`). */
export function wantsPlan(rt: Runtime, params: Pick<SpawnParams, "mode"> & { isOrchestrator?: boolean }): boolean {
  if (params.mode) return params.mode === "plan"
  return !params.isOrchestrator && rt.config.defaults.mode === "plan"
}

const defaultWarned = new WeakMap<Runtime, Set<string>>()

/** At spawn: the plan kind for a new agent, or a refusal when its adapter can't be held read-only. */
export function planAtSpawn(
  rt: Runtime,
  params: Pick<SpawnParams, "mode"> & { isOrchestrator?: boolean },
  adapter: AgentAdapter,
  caps: AdapterCapabilities,
): PlanKind | undefined {
  if (!wantsPlan(rt, params)) return undefined
  const kind = planSupport(adapter, caps)
  if (kind) return kind
  // asked for: refused; only the default (defaults.mode): it starts normally, and says so
  if (params.mode === "plan") throw notSupported(adapter.displayName ?? adapter.id)
  // said once per adapter, not on every spawn
  const warned = defaultWarned.get(rt) ?? new Set<string>()
  defaultWarned.set(rt, warned)
  if (!warned.has(adapter.id)) {
    warned.add(adapter.id)
    rt.emit({
      type: "log",
      data: {
        level: "warn",
        message: `defaults.mode = "plan": plan mode not supported by ${adapter.displayName ?? adapter.id}, so its workers start in normal mode`,
      },
    })
  }
  return undefined
}

/** Record a new agent's plan mode (before its session starts). */
export function registerPlan(rt: Runtime, agentId: string, kind: PlanKind | undefined) {
  if (!kind) return
  stateOf(rt).set(agentId, { kind })
  rt.policy.setPlanMode(agentId, true)
}

export function planKind(rt: Runtime, agentId: string): PlanKind | undefined {
  return plans.get(rt)?.get(agentId)?.kind
}

/** The approval mode an agent runs at: the policy path needs every action to reach Baton. */
export function planCap(rt: Runtime, agentId: string, approval: ApprovalMode): ApprovalMode {
  return planKind(rt, agentId) === "policy" ? "ask" : approval
}

/** The text of a prompt to an agent in plan mode (policy path): the instructions first. */
export function planPrompt(rt: Runtime, agentId: string, text: string): string {
  const s = plans.get(rt)?.get(agentId)
  if (s?.kind !== "policy") return text
  const head = s.briefed ? PLAN_REMINDER : PLAN_PREAMBLE
  s.briefed = true
  return `${head}\n\n${text}`
}

function normalApproval(rt: Runtime, a: AgentRuntime): ApprovalMode {
  return capApproval(effectiveApproval(a.baseApproval, rt.autonomy), a.info.access ?? "write")
}

/** Put a running agent into plan mode. */
export async function enterPlan(rt: Runtime, a: AgentRuntime): Promise<PlanKind> {
  const id = a.info.agentId
  const have = planKind(rt, id)
  if (have) return have
  const name = `${a.info.name} (${a.adapter.displayName ?? a.info.adapter})`
  const s = a.session
  let kind = planSupport(a.adapter, a.caps)
  if (kind === "native" && s && !s.setPlanMode) kind = a.caps.permissions ? "policy" : undefined
  if (!kind) throw notSupported(name)
  if (kind === "policy" && s && a.info.approval !== "ask" && !s.setApproval)
    throw new Error(`plan mode not supported by ${name} while it runs at approval ${a.info.approval} (it can't switch live): start one with /spawn … --plan`)
  if (kind === "native" && s?.setPlanMode) await s.setPlanMode(true)
  if (kind === "policy" && s?.setApproval && a.info.approval !== "ask") {
    await s.setApproval("ask")
    a.info.approval = "ask"
    rt.emit({ type: "agent.updated", data: { approval: "ask" } }, id)
  }
  stateOf(rt).set(id, { kind })
  rt.policy.setPlanMode(id, true)
  // the approval it goes back to (a resumed run needs it: its approval reads "ask" meanwhile)
  rt.emit({ type: "agent.updated", data: { mode: "plan", ...(kind === "policy" ? { planApproval: a.baseApproval } : {}) } }, id)
  // a turn in progress hears it now (the instructions come with it: see planPrompt)
  if (kind === "policy" && a.busy) {
    try {
      rt.send({ from: "baton", to: id, body: "The user switched you to plan mode.", kind: "system", delivery: "steer" })
    } catch {}
  }
  return kind
}

/**
 * Leave plan mode. `native`: the adapter already left it (its plan request was approved);
 * otherwise the session is switched back to its normal approval mode here.
 */
export async function exitPlan(rt: Runtime, a: AgentRuntime, opts: { native?: boolean } = {}): Promise<boolean> {
  const id = a.info.agentId
  const st = plans.get(rt)?.get(id)
  if (!st) return false
  const s = a.session
  // the session first: if it can't leave its own plan mode, Baton keeps holding it there too (and says so)
  if (st.kind === "native" && !opts.native && s?.setPlanMode) await s.setPlanMode(false)
  plans.get(rt)?.delete(id)
  rt.policy.setPlanMode(id, false)
  if (st.requestId) cancelOwn(rt, id, st.requestId)
  rt.emit({ type: "agent.updated", data: { mode: "normal" } }, id)
  if (st.kind !== "policy") return true
  const next = normalApproval(rt, a)
  if (next === a.info.approval) return true
  const stuck = (why: string) =>
    rt.emit(
      {
        type: "orch.note",
        data: {
          level: "warn",
          text: `${a.info.name} left plan mode but ${why}: it keeps asking for every action (approval ${a.info.approval}) until restarted; Baton's policy still auto-decides what it allows`,
        },
      },
      id,
    )
  if (!s?.setApproval) {
    if (s) stuck("can't switch its approval live")
    return true
  }
  try {
    await s.setApproval(next)
    a.info.approval = next
    rt.emit({ type: "agent.updated", data: { approval: next } }, id)
  } catch (e) {
    stuck(`its approval switch failed (${e instanceof Error ? e.message : e})`)
  }
  return true
}

function cancelOwn(rt: Runtime, agentId: string, requestId: string) {
  if (!rt.state.approvals.has(requestId)) return
  rt.emit({ type: "permission.resolved", data: { requestId, optionId: null, kind: null, by: "cancelled" } }, agentId)
}

/** Policy path: a turn ended in plan mode — what it said goes to the user as its plan. */
function proposePlan(rt: Runtime, a: AgentRuntime, text: string) {
  const id = a.info.agentId
  const st = plans.get(rt)?.get(id)
  if (st?.kind !== "policy") return
  if (st.requestId) cancelOwn(rt, id, st.requestId)
  const requestId = newId("plan")
  st.requestId = requestId
  rt.emit(
    {
      type: "permission.requested",
      data: { requestId, title: `${a.info.name}'s plan — approve to let it start`, kind: "switch_mode", detail: text, options: PLAN_OPTIONS, plan: true },
    },
    id,
  )
}

/** Events of an agent (runtime hook): turn ends in plan mode, exits. */
export function onPlanEvent(rt: Runtime, a: AgentRuntime, ev: { type: string; data: unknown }) {
  const st = plans.get(rt)?.get(a.info.agentId)
  if (!st) return
  if (ev.type === "agent.exited") {
    plans.get(rt)?.delete(a.info.agentId)
    return
  }
  if (ev.type === "turn.started" && st.requestId) {
    // it is working on it again (e.g. you sent it a message): the plan it proposed is out of date
    cancelOwn(rt, a.info.agentId, st.requestId)
    st.requestId = undefined
  }
  if (ev.type === "turn.completed" && st.kind === "policy" && !a.closing) {
    const stop = (ev.data as { stopReason?: string }).stopReason
    const text = a.lastAssistantText.trim()
    if (stop !== "error" && text) proposePlan(rt, a, text)
  }
}

/**
 * Runtime hook, first thing in resolvePermission: answers to the policy path's own plan requests
 * are handled here (true = handled). Nothing goes to the adapter: approving switches the agent
 * out of plan mode and tells it to start; asking for changes sends it your notes.
 */
export function resolveOwnPlan(
  rt: Runtime,
  agentId: string,
  requestId: string,
  optionId: string | null,
  by: "user" | "policy" | "timeout" | "cancelled",
  who?: string,
  reason?: string,
): boolean {
  const st = plans.get(rt)?.get(agentId)
  if (!st || st.requestId !== requestId) return false
  const pending = rt.state.approvals.get(requestId)
  if (!pending) return true
  st.requestId = undefined
  const opt = pending.options.find((o) => o.optionId === optionId)
  const approved = !!opt && opt.kind.startsWith("allow")
  const why = reason?.replace(/\s+/g, " ").trim().slice(0, 2000) || undefined
  rt.emit(
    { type: "permission.resolved", data: { requestId, optionId, kind: opt?.kind ?? null, by, who, ...(why && !approved ? { reason: why } : {}) } },
    agentId,
  )
  if (by !== "user") return true
  const a = rt.agents.get(agentId)
  if (!a) return true
  void (async () => {
    if (approved) {
      await exitPlan(rt, a)
      await rt.promptAgent(agentId, `[baton] ${who ?? "The user"} approved your plan. Plan mode is off: carry it out now.`, { from: "user" }).catch(() => {})
    } else
      await rt
        .promptAgent(
          agentId,
          why
            ? `[baton] ${who ?? "The user"} wants changes to your plan: ${why}\nStay in plan mode: revise the plan and end your turn with it.`
            : `[baton] ${who ?? "The user"} did not approve your plan. Stay in plan mode and wait for their instructions.`,
          { from: "user" },
        )
        .catch(() => {})
  })()
  return true
}

/**
 * Runtime hook, when a request the adapter raised is answered: an approved native plan request
 * ends plan mode on Baton's side too; "always allow" saves a session rule.
 */
export function onPermissionAnswered(rt: Runtime, a: AgentRuntime, pending: PendingApproval, kind: string | undefined) {
  if (pending.plan && kind?.startsWith("allow")) {
    const st = plans.get(rt)?.get(a.info.agentId)
    if (st) void exitPlan(rt, a, { native: true })
    return
  }
  if (kind === "allow_always") saveAlwaysAllow(rt, a, pending, "session")
}

/** The plan request waiting for this agent (native or policy). */
export function pendingPlan(rt: Runtime, agentId: string): PendingApproval | undefined {
  return [...rt.state.approvals.values()].find((p) => p.agentId === agentId && p.plan)
}

export const PLAN_USAGE = "/plan <agent> on|off · /plan <agent> approve · /plan <agent> changes <notes>"

/** `/plan <agent> …` (input.ts calls it when the first word isn't one of /plan's own verbs). */
export async function planCommand(rt: Runtime, args: string[], who?: string): Promise<string> {
  const [name, verbRaw, ...rest] = args
  const a = name ? rt.findAgent(name.replace(/^@/, "")) : undefined
  if (!a) throw new Error(name ? `no agent "${name}" · ${PLAN_USAGE}` : PLAN_USAGE)
  const verb = (verbRaw ?? "").toLowerCase()
  const id = a.info.agentId
  if (!verb)
    return `${a.info.name}: ${planKind(rt, id) ? `plan mode (${planKind(rt, id)})` : "not in plan mode"}${pendingPlan(rt, id) ? " · its plan waits for you" : ""}`
  if (verb === "on") {
    const kind = await enterPlan(rt, a)
    return `${a.info.name} is in plan mode (${kind === "native" ? "its own plan mode" : "held read-only by Baton"}): it reads and plans; you approve its plan before it changes anything`
  }
  if (verb === "off") {
    const was = await exitPlan(rt, a)
    return was ? `${a.info.name} left plan mode (back to approval ${a.info.approval})` : `${a.info.name} wasn't in plan mode`
  }
  if (verb === "approve" || verb === "changes" || verb === "reject") {
    const p = pendingPlan(rt, id)
    if (!p) throw new Error(`${a.info.name} has no plan waiting for approval`)
    const approve = verb === "approve"
    const notes = rest.join(" ").trim()
    if (!approve && verb === "changes" && !notes) throw new Error(`usage: /plan ${a.info.name} changes <what to change>`)
    const opt =
      p.options.find((o) => o.kind === (approve ? "allow_once" : "reject_once")) ?? p.options.find((o) => o.kind.startsWith(approve ? "allow" : "reject"))
    await rt.resolvePermission(id, p.requestId, opt?.optionId ?? null, "user", who, approve ? undefined : notes || undefined)
    return approve ? `${a.info.name}'s plan approved: it carries it out now` : `changes requested: sent to ${a.info.name}`
  }
  throw new Error(PLAN_USAGE)
}

/**
 * send_message from a plan-mode agent: talking is fine, but steering or interrupting another
 * agent's turn changes what it does, so that waits for the plan too.
 */
export function planDelivery<D extends string | undefined>(rt: Runtime, agentId: string, delivery: D): D {
  if (delivery && delivery !== "queue" && rt.policy.inPlanMode(agentId))
    throw new Error(`plan mode: ${delivery} waits until the user approves your plan — send it with delivery "queue"`)
  return delivery
}

/**
 * Runtime hook in reportResult: a plan-mode agent's result is a plan (or a question about one),
 * not finished work — say so on top, so whoever gave it the work doesn't merge or build on it.
 */
export function planResultText(rt: Runtime, a: AgentRuntime, text: string, outcome: string): string {
  if (outcome !== "ok" || !planKind(rt, a.info.agentId)) return text
  return `📋 PLAN PROPOSED, awaiting the user's approval — ${a.info.name} is in plan mode and changed nothing. Don't merge or build on this; once the user approves, it carries the plan out and reports again.\n\n${text}`
}
