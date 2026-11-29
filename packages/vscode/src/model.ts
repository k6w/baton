/**
 * Pure view models: RunState → inbox entries, tree nodes and status-bar text. Nothing here
 * imports vscode, so all of it is unit-tested directly; views.ts turns nodes into TreeItems.
 */
import type { AgentView, PendingApproval, PendingQuestion, PermissionOption } from "@batonsh/protocol"
import { type AttentionItem, attentionItems, displayStatus, urgentCount } from "../../kernel/src/attention.ts"
import type { RunState, WorkspaceView } from "../../kernel/src/projection.ts"

/** What a tree row shows; `id` is stable across refreshes. */
export interface Node {
  id: string
  label: string
  description?: string
  tooltip?: string
  /** Codicon id. */
  icon?: string
  /** Matched by `view/item/context` menus in package.json. */
  contextValue?: string
  collapsible?: boolean
  /** Command run on click: [command id, ...args]. */
  command?: [string, ...unknown[]]
  children?: Node[]
  /** What the row is about, for its context-menu commands. */
  ref?: { agentId?: string; file?: string; entryId?: string }
}

// ── inbox ──

export type InboxEntry =
  | { type: "approval"; item: AttentionItem; agentName: string; approval: PendingApproval }
  | { type: "question"; item: AttentionItem; agentName: string; question: PendingQuestion }
  | { type: "plan"; item: AttentionItem; tasks: { title: string; owner?: string }[] }
  | { type: "ready"; item: AttentionItem; agentId: string; agentName: string; files: number }
  | { type: "notice"; item: AttentionItem; agentId?: string }

export function inboxEntries(run: RunState): InboxEntry[] {
  const name = (id?: string) => (id ? (run.agents.get(id)?.name ?? id) : "baton")
  const out: InboxEntry[] = []
  for (const item of attentionItems(run)) {
    if (item.kind === "approval" && item.requestId) {
      const approval = run.approvals.get(item.requestId)
      if (approval) out.push({ type: "approval", item, agentName: name(approval.agentId), approval })
    } else if (item.kind === "question" && item.requestId) {
      const question = run.questions.get(item.requestId)
      if (question) out.push({ type: "question", item, agentName: name(question.agentId), question })
    } else if (item.kind === "plan") out.push({ type: "plan", item, tasks: run.orderedTasks().map((t) => ({ title: t.title, owner: t.owner })) })
    else if (item.kind === "ready" && item.agentId)
      out.push({ type: "ready", item, agentId: item.agentId, agentName: name(item.agentId), files: run.workspaces.get(item.agentId)?.files.length ?? 0 })
    else out.push({ type: "notice", item, agentId: item.agentId })
  }
  return out
}

/** Badge / status-bar count: everything that waits on the user except finished work. */
export function attentionCount(run: RunState): number {
  return urgentCount(attentionItems(run))
}

/** The full command an approval is for (never cut): the command field, else the title. */
export function approvalCommand(a: PendingApproval): string {
  return (a.command ?? "").trim() || a.title
}

/** Everything the user must see before approving, as plain text. */
export function approvalText(agentName: string, a: PendingApproval): string {
  const lines = [`${agentName} wants to ${a.kind ? `run a ${a.kind} tool` : "use a tool"}: ${a.title}`, "", "Command:", approvalCommand(a)]
  if (a.cwd) lines.push("", `Working directory: ${a.cwd}`)
  if (a.detail && a.detail !== a.command) lines.push("", a.detail)
  return lines.join("\n")
}

const isAllow = (o: PermissionOption) => o.kind === "allow_once" || o.kind === "allow_always"

/** Choices for an approval, in the agent's order; deny options are marked so they can be styled. */
export function approvalChoices(a: PendingApproval): { label: string; optionId: string | null; allow: boolean }[] {
  const opts = a.options.map((o) => ({ label: o.name, optionId: o.optionId as string | null, allow: isAllow(o) }))
  if (!opts.some((o) => !o.allow)) opts.push({ label: "Deny", optionId: null, allow: false })
  return opts
}

/** The answer an agent gets for one question: picked labels in option order, then free text. */
export function questionAnswer(q: { options: readonly { label: string }[] }, picked: readonly string[], other?: string): string {
  const labels = q.options.map((o) => o.label).filter((l) => picked.includes(l))
  const text = other?.trim()
  return [...labels, ...(text ? [text] : [])].join(", ")
}

export function inboxNodes(run: RunState): Node[] {
  return inboxEntries(run).map((e): Node => {
    const base = { id: `inbox:${e.item.id}`, label: e.item.title, tooltip: e.item.detail, ref: { entryId: e.item.id, agentId: e.item.agentId } }
    switch (e.type) {
      case "approval":
        return {
          ...base,
          label: `${e.agentName}: ${e.approval.title}`,
          description: e.approval.cwd,
          tooltip: approvalText(e.agentName, e.approval),
          icon: "shield",
          contextValue: "baton.approval",
          command: ["baton.inbox.open", e.item.id],
          collapsible: true,
          children: [
            { id: `${base.id}:cmd`, label: approvalCommand(e.approval), icon: "terminal", tooltip: approvalCommand(e.approval) },
            ...(e.approval.cwd ? [{ id: `${base.id}:cwd`, label: e.approval.cwd, icon: "folder", description: "cwd" }] : []),
          ],
        }
      case "question":
        return {
          ...base,
          icon: "question",
          contextValue: "baton.question",
          command: ["baton.inbox.open", e.item.id],
          collapsible: true,
          children: e.question.questions.map((q, i) => ({
            id: `${base.id}:q${i}`,
            label: q.question,
            description: q.header || undefined,
            icon: "comment",
            tooltip: q.options.map((o) => `• ${o.label}${o.description ? ` — ${o.description}` : ""}`).join("\n"),
          })),
        }
      case "plan":
        return {
          ...base,
          icon: "checklist",
          contextValue: "baton.plan",
          command: ["baton.inbox.open", e.item.id],
          collapsible: true,
          children: e.tasks.map((t, i) => ({ id: `${base.id}:t${i}`, label: t.title, description: t.owner, icon: "circle-outline" })),
        }
      case "ready":
        return {
          ...base,
          icon: "git-merge",
          contextValue: "baton.ready",
          description: `${e.files} file${e.files === 1 ? "" : "s"}`,
          command: ["baton.inbox.open", e.item.id],
        }
      default:
        return { ...base, icon: noticeIcon(e.item.kind), contextValue: "baton.notice", description: e.item.detail }
    }
  })
}

function noticeIcon(kind: AttentionItem["kind"]): string {
  if (kind === "failed" || kind === "merge") return "error"
  if (kind === "conflict") return "git-compare"
  if (kind === "budget") return "credit-card"
  return "warning"
}

// ── agents ──

const STATUS_ICON: Record<string, string> = {
  starting: "loading~spin",
  ready: "circle-large-outline",
  busy: "sync~spin",
  awaiting_approval: "shield",
  question: "question",
  sleeping: "debug-pause",
  error: "error",
  exited: "circle-slash",
}

export const money = (usd: number) => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`

export function agentDescription(run: RunState, a: AgentView): string {
  const parts = [displayStatus(run, a.agentId) ?? a.status]
  if (a.label) parts.push(a.label)
  if (a.progress !== undefined) parts.push(`${Math.round(a.progress * 100)}%`)
  if (a.usage.costUsd > 0) parts.push(money(a.usage.costUsd))
  if (a.usage.contextPct !== undefined) parts.push(`ctx ${Math.round(a.usage.contextPct)}%`)
  return parts.join(" · ")
}

/** Lead first, then live agents by start time, exited ones last. */
export function orderedAgents(run: RunState): AgentView[] {
  const rank = (a: AgentView) => (a.agentId === run.orchestratorId ? 0 : a.status === "exited" ? 2 : 1)
  return [...run.agents.values()].sort((x, y) => rank(x) - rank(y) || x.startedAt - y.startedAt)
}

const TODO_ICON = { pending: "circle-outline", in_progress: "arrow-circle-right", completed: "pass" } as const

export function agentNodes(run: RunState): Node[] {
  return orderedAgents(run).map((a): Node => {
    const status = displayStatus(run, a.agentId) ?? a.status
    const lead = a.agentId === run.orchestratorId
    const todos = (a.planEntries ?? []).map((t, i) => ({
      id: `agent:${a.agentId}:todo${i}`,
      label: t.content,
      icon: TODO_ICON[t.status],
      description: t.status === "in_progress" ? "now" : undefined,
    }))
    return {
      id: `agent:${a.agentId}`,
      label: lead ? `${a.name} (lead)` : a.name,
      description: agentDescription(run, a),
      tooltip: [
        `${a.name} — ${a.adapter}${a.model ? ` · ${a.model}` : ""}`,
        a.statusDetail,
        a.lastActivity,
        a.usage.contextLimit ? `context ${a.usage.contextTokens ?? 0} / ${a.usage.contextLimit}` : undefined,
      ]
        .filter(Boolean)
        .join("\n"),
      icon: STATUS_ICON[status] ?? "circle-filled",
      contextValue: a.status === "exited" ? "baton.agent.exited" : lead ? "baton.agent.lead" : "baton.agent",
      ref: { agentId: a.agentId },
      command: ["baton.openTranscript", a.agentId],
      collapsible: todos.length > 0,
      children: todos,
    }
  })
}

// ── changes ──

export function changeNodes(run: RunState): Node[] {
  const out: Node[] = []
  for (const [agentId, w] of run.workspaces) {
    const a = run.agents.get(agentId)
    if (!w.files.length || w.mode !== "worktree") continue
    out.push({
      id: `ws:${agentId}`,
      label: a?.name ?? agentId,
      description: `${w.files.length} file${w.files.length === 1 ? "" : "s"} +${w.added} −${w.removed}${mergeNote(w)}`,
      tooltip: `${w.path}${w.branch ? `\nbranch ${w.branch}` : ""}`,
      icon: "git-branch",
      contextValue: "baton.workspace",
      ref: { agentId },
      collapsible: true,
      children: w.files.map((f) => ({
        id: `ws:${agentId}:${f.path}`,
        label: f.path,
        description: `+${f.added} −${f.removed}`,
        icon: "diff",
        contextValue: "baton.changedFile",
        ref: { agentId, file: f.path },
        command: ["baton.openDiff", agentId, f.path],
      })),
    })
  }
  return out
}

function mergeNote(w: WorkspaceView): string {
  if (w.conflicts.length) return " · conflict"
  if (w.merge && w.merge.status !== "merged" && w.merge.status !== "undone") return ` · ${w.merge.status}`
  if (w.review) return ` · review ${w.review.status.replace("_", " ")}`
  return ""
}

// ── status bar ──

export function statusText(run: RunState | undefined, connected: boolean): { text: string; tooltip: string } {
  if (!connected || !run) return { text: "$(circle-slash) Baton", tooltip: "Baton: not attached — click to start or attach" }
  const lead = run.orchestratorId ? run.agents.get(run.orchestratorId) : undefined
  const leadStatus = lead ? (displayStatus(run, lead.agentId) ?? lead.status) : "no lead"
  const n = attentionCount(run)
  const icon = lead?.status === "busy" ? "$(sync~spin)" : "$(organization)"
  const text = `${icon} Baton ${leadStatus}${n ? ` $(bell-dot) ${n}` : ""} ${money(run.totals.costUsd)}`
  const live = [...run.agents.values()].filter((a) => a.status !== "exited").length
  return { text, tooltip: `Baton · ${run.projectName} · ${live} agent${live === 1 ? "" : "s"} · ${n} waiting on you · run cost ${money(run.totals.costUsd)}` }
}
