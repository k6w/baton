/**
 * Read-only previews for the TUI's command palette: what an action would do, computed from the
 * daemon's current state without changing any of it (no events, no refreshes, no git writes).
 */
import type { AgentPreview, AutonomyPreview, ForkPreview, MergePreview } from "@batonsh/protocol"
import type { Autonomy } from "./policy.ts"
import { staticRulesActive, staticViolations } from "./rules.ts"
import { capApproval, effectiveApproval, type Runtime } from "./runtime.ts"
import { forkPlans } from "./takeover.ts"
import { mergeMessage } from "./workspace.ts"

const nameOf = (rt: Runtime, agentId: string) => rt.agents.get(agentId)?.info.name ?? agentId

/** What `/merge <agent>` would land: files, the commit message, the house rules, predicted conflicts. */
export async function mergePreview(rt: Runtime, agentId: string): Promise<MergePreview> {
  const agent = rt.agents.get(agentId)
  if (!agent) throw new Error(`no agent ${agentId}`)
  const message = mergeMessage(agent.info.name, agent.info.label)
  const ws = rt.collab.workspaces.byAgent.get(agentId)
  if (!ws) return { mode: "none", files: [], added: 0, removed: 0, message, rules: "none", violations: [], conflicts: [] }
  const files = ws.files.map((f) => ({ path: f.path, added: f.added, removed: f.removed }))
  const added = files.reduce((n, f) => n + f.added, 0)
  const removed = files.reduce((n, f) => n + f.removed, 0)
  const rules = rt.config.rules
  const active = staticRulesActive(rules) && ws.mode === "worktree"
  const violations =
    active && files.length ? await staticViolations(rules, ws, message).catch((e) => [`couldn't check: ${e instanceof Error ? e.message : e}`]) : []
  // merge-tree predictions against every other worktree (read-only: no refs, no index)
  const conflicts =
    ws.mode === "worktree" && files.length
      ? (await rt.collab.workspaces.conflictsFor(agentId).catch(() => [])).map((c) => ({ with: nameOf(rt, c.with), files: c.files }))
      : []
  return {
    mode: ws.mode,
    ...(ws.branch ? { branch: ws.branch } : {}),
    files,
    added,
    removed,
    message,
    rules: active ? (violations.length ? "broken" : "ok") : "none",
    violations,
    conflicts,
    merged: ws.merged,
  }
}

/** Who `/fork <seq>` would start, and how (native session fork or a transcript summary). */
export function forkPreview(rt: Runtime, p: { runId?: string; seq: number; agents?: string[] }): ForkPreview {
  const runId = p.runId || rt.runId
  const events = rt.store.query({ runId, toSeq: p.seq })
  if (!events.length) return { seq: p.seq, agents: [] }
  const canFork = (adapter: string) => {
    try {
      return !!rt.registry.get(adapter)?.capabilities().fork
    } catch {
      return false
    }
  }
  const plans = forkPlans(events, p.seq, canFork, { only: p.agents })
  const at = events.at(-1)!
  return {
    seq: at.seq,
    ts: at.ts,
    agents: plans.map((x) => ({ name: x.name, from: x.name.replace(/-fork$/, ""), adapter: x.adapter, mode: x.mode })),
  }
}

const SAMPLES: { what: string; kind: "read" | "edit" | "execute" | "fetch" | "delete"; title: string }[] = [
  { what: "reads and searches", kind: "read", title: "Read(src/index.ts)" },
  { what: "file edits", kind: "edit", title: "Edit(src/index.ts)" },
  { what: "file deletes", kind: "delete", title: "Delete(src/old.ts)" },
  { what: "shell commands", kind: "execute", title: "Bash(bun test)" },
  { what: "risky commands (git push, rm -rf)", kind: "execute", title: "Bash(git push)" },
  { what: "web fetches", kind: "fetch", title: "Fetch(https://example.com)" },
]

/** What switching the run to `mode` would change: per-agent approval modes, waiting approvals it decides, the rules. */
export function autonomyPreview(rt: Runtime, mode: Autonomy): AutonomyPreview {
  const live: string[] = []
  const pending: string[] = []
  const unchanged: string[] = []
  for (const a of rt.agents.values()) {
    if (a.closing || !a.session) continue
    const next = capApproval(effectiveApproval(a.baseApproval, mode), a.info.access ?? "write")
    if (next === a.info.approval) unchanged.push(a.info.name)
    else if (a.session.setApproval) live.push(`${a.info.name}: ${a.info.approval ?? "?"} → ${next}`)
    else pending.push(a.info.name)
  }
  const decided: AutonomyPreview["decided"] = []
  for (const p of rt.state.approvals.values()) {
    // Baton's own questions (house-rule checks, acceptance runs) always stay with the user
    if (p.requestId.startsWith("ask")) continue
    const a = rt.agents.get(p.agentId)
    if (!a) continue
    const d = rt.policy.decide({ agentId: p.agentId, agentName: a.info.name, adapter: a.info.adapter, title: p.title, kind: p.kind, detail: p.detail }, mode)
    decided.push({ agent: a.info.name, title: p.title, decision: d })
  }
  const rules = SAMPLES.map((s) => ({
    what: s.what,
    decision: rt.policy.decide({ agentId: "", agentName: "", adapter: "", title: s.title, kind: s.kind }, mode),
  }))
  return { mode, current: rt.autonomy, live, pending, unchanged, decided, rules }
}

/** An agent's state right now: for kill / sleep / interrupt / message previews. */
export async function agentPreview(rt: Runtime, agentId: string): Promise<AgentPreview> {
  const a = rt.agents.get(agentId)
  if (!a) throw new Error(`no agent ${agentId}`)
  const canSteer = !!a.caps.steer && (!!a.session?.steer || !!a.sleeping)
  const waiting = a.waiters.size > 0
  const busy = a.busy || !!a.finishing
  const running = !a.closing && (!!a.session || !!a.sleeping)
  const ws = rt.collab.workspaces.byAgent.get(agentId)
  const view = rt.state.agents.get(agentId)
  // process tree: the last sample, if one comes quickly (never blocks the preview for long)
  const mem = await Promise.race([
    rt.resources
      .snapshot(false)
      .then((s) => s.agents.find((m) => m.agentId === agentId))
      .catch(() => undefined),
    Bun.sleep(1500).then(() => undefined),
  ])
  return {
    name: a.info.name,
    status: view?.status ?? "ready",
    running,
    busy,
    sleeping: !!a.sleeping,
    ...(a.lastToolTitle ? { currentTool: a.lastToolTitle } : {}),
    delivery: !running ? "none" : waiting ? "steer" : !busy ? "prompt" : canSteer ? "steer" : "queue",
    canSteer,
    queuedInputs: a.inputs.length,
    inbox: a.inbox.length,
    background: a.bg.size,
    worktree: ws?.mode === "worktree" ? { path: ws.path, ...(ws.branch ? { branch: ws.branch } : {}), unmerged: ws.merged ? 0 : ws.files.length } : undefined,
    processes: mem && !mem.noProcess ? mem.top.map((p) => ({ pid: p.pid, name: p.name, rss: p.rss })) : [],
  }
}
