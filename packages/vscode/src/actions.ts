/**
 * What the inbox and commands do, written against a small UI interface so the flows (which
 * control call follows which choice) are tested without VS Code. Nothing here approves on its
 * own: an approval is only sent after the user picked an option in a dialog that shows the
 * full command and working directory.
 */
import type { AgentView } from "@batonsh/protocol"
import type { RunState } from "../../kernel/src/projection.ts"
import { takeoverCommand } from "../../tui/src/takeover.ts"
import type { Control } from "./client.ts"
import { approvalChoices, approvalText, type InboxEntry, questionAnswer } from "./model.ts"

export interface PickItem<T> {
  label: string
  description?: string
  detail?: string
  value: T
}

export interface Ui {
  /** A modal dialog: resolves to the chosen button, undefined when dismissed. */
  choose(message: string, detail: string, buttons: string[]): Promise<string | undefined>
  pick<T>(items: PickItem<T>[], opts: { title: string; placeholder?: string }): Promise<T | undefined>
  pickMany<T>(items: PickItem<T>[], opts: { title: string; placeholder?: string }): Promise<T[] | undefined>
  input(opts: { title: string; prompt?: string; placeholder?: string }): Promise<string | undefined>
  info(message: string): void
  error(message: string): void
  openExternal(url: string): Promise<void>
  /** A terminal running `argv` in `cwd`; `onExit` runs when it closes. */
  terminal(name: string, argv: string[], cwd: string, onExit: () => void): void
}

export const AUTONOMY = ["normal", "ask", "auto", "yolo"] as const
export type Autonomy = (typeof AUTONOMY)[number]

const AUTONOMY_INFO: Record<Autonomy, string> = {
  normal: "each agent's own approval setting",
  ask: "every tool call asks you first",
  auto: "edits and safe commands run; risky ones ask",
  yolo: "nothing asks — agents run anything",
}

/** Approve or deny: the dialog shows the full command and cwd; dismissing it decides nothing. */
export async function reviewApproval(ctl: Control, ui: Ui, e: Extract<InboxEntry, { type: "approval" }>): Promise<string | null | undefined> {
  const choices = approvalChoices(e.approval)
  const picked = await ui.choose(
    `${e.agentName} asks for approval`,
    approvalText(e.agentName, e.approval),
    choices.map((c) => c.label),
  )
  const choice = choices.find((c) => c.label === picked)
  if (!choice) return undefined
  await ctl.call("permission.respond", { agentId: e.approval.agentId, requestId: e.approval.requestId, optionId: choice.optionId })
  return choice.optionId
}

export async function denyApproval(ctl: Control, e: Extract<InboxEntry, { type: "approval" }>): Promise<void> {
  const deny = e.approval.options.find((o) => o.kind === "reject_once") ?? e.approval.options.find((o) => o.kind === "reject_always")
  await ctl.call("permission.respond", { agentId: e.approval.agentId, requestId: e.approval.requestId, optionId: deny?.optionId ?? null })
}

const OTHER = "\u0000other"

/** Ask each question with its options (plus a free-text answer); cancelling any of them sends nothing. */
export async function answerQuestion(ctl: Control, ui: Ui, e: Extract<InboxEntry, { type: "question" }>): Promise<Record<string, string> | undefined> {
  const answers: Record<string, string> = {}
  const qs = e.question.questions
  for (const [i, q] of qs.entries()) {
    const title = `${e.agentName} asks${qs.length > 1 ? ` (${i + 1}/${qs.length})` : ""}: ${q.question}`
    const items: PickItem<string>[] = [
      ...q.options.map((o) => ({ label: o.label, detail: o.description || undefined, value: o.label })),
      { label: "Other…", detail: "type your own answer", value: OTHER },
    ]
    const picked = q.multiSelect ? await ui.pickMany(items, { title }) : await ui.pick(items, { title }).then((v) => (v === undefined ? undefined : [v]))
    if (!picked) return undefined
    let other: string | undefined
    if (picked.includes(OTHER)) {
      other = await ui.input({ title, prompt: "Your answer" })
      if (other === undefined) return undefined
    }
    answers[q.question] = questionAnswer(
      q,
      picked.filter((p) => p !== OTHER),
      other,
    )
  }
  await ctl.call("question.answer", { agentId: e.question.agentId, requestId: e.question.requestId, answers })
  return answers
}

export async function declineQuestion(ctl: Control, e: Extract<InboxEntry, { type: "question" }>): Promise<void> {
  await ctl.call("question.answer", { agentId: e.question.agentId, requestId: e.question.requestId, answers: null })
}

export async function reviewPlan(ctl: Control, ui: Ui, e: Extract<InboxEntry, { type: "plan" }>): Promise<boolean | undefined> {
  const detail = e.tasks.map((t, i) => `${i + 1}. ${t.title}${t.owner ? ` (${t.owner})` : ""}`).join("\n")
  const picked = await ui.choose("Approve the proposed plan?", detail || "(no tasks)", ["Approve", "Reject…"])
  if (picked === "Approve") {
    await ctl.call("plan.decide", { approved: true })
    return true
  }
  if (picked === "Reject…") {
    const notes = await ui.input({ title: "Reject the plan", prompt: "What should change? (optional)" })
    if (notes === undefined) return undefined
    await ctl.call("plan.decide", { approved: false, ...(notes.trim() ? { notes: notes.trim() } : {}) })
    return false
  }
  return undefined
}

export async function mergeWork(ctl: Control, ui: Ui, agentId: string, agentName: string, files: number): Promise<boolean> {
  const picked = await ui.choose(`Merge ${agentName}'s work?`, `${files} file${files === 1 ? "" : "s"} go into the project working tree.`, ["Merge"])
  if (picked !== "Merge") return false
  const r = await ctl.call("workspace.merge", { agentId })
  if (r.status === "merged") ui.info(`Merged ${agentName}: ${r.files.length} file${r.files.length === 1 ? "" : "s"}`)
  else ui.error(`Merge of ${agentName} ${r.status}${r.detail ? `: ${r.detail}` : ""}`)
  return r.status === "merged"
}

/** Act on an inbox entry (click / "Review…"). */
export async function openEntry(ctl: Control, ui: Ui, e: InboxEntry): Promise<void> {
  if (e.type === "approval") await reviewApproval(ctl, ui, e)
  else if (e.type === "question") await answerQuestion(ctl, ui, e)
  else if (e.type === "plan") await reviewPlan(ctl, ui, e)
  else if (e.type === "ready") await mergeWork(ctl, ui, e.agentId, e.agentName, e.files)
}

export function agentItems(run: RunState, filter: (a: AgentView) => boolean = (a) => a.status !== "exited"): PickItem<string>[] {
  return [...run.agents.values()].filter(filter).map((a) => ({
    label: a.name,
    description: `${a.agentId === run.orchestratorId ? "lead · " : ""}${a.status}${a.label ? ` · ${a.label}` : ""}`,
    value: a.agentId,
  }))
}

export async function pickAgent(run: RunState, ui: Ui, title: string, filter?: (a: AgentView) => boolean): Promise<string | undefined> {
  const items = agentItems(run, filter)
  if (!items.length) {
    ui.info("No agents to pick from.")
    return undefined
  }
  return ui.pick(items, { title })
}

export async function sendToLead(ctl: Control, ui: Ui, text?: string): Promise<boolean> {
  const t = text ?? (await ui.input({ title: "Send a task to the lead", placeholder: "What should the team do?" }))
  if (!t?.trim()) return false
  await ctl.call("input.submit", { text: t.trim() })
  return true
}

export async function messageAgent(ctl: Control, ui: Ui, run: RunState, agentId?: string): Promise<boolean> {
  const id = agentId ?? (await pickAgent(run, ui, "Message which agent?"))
  if (!id) return false
  const name = run.agents.get(id)?.name ?? id
  const text = await ui.input({ title: `Message ${name}` })
  if (!text?.trim()) return false
  await ctl.call("agent.prompt", { agentId: id, text: text.trim() })
  return true
}

export async function interruptAgent(ctl: Control, ui: Ui, run: RunState, agentId?: string): Promise<boolean> {
  const id = agentId ?? (await pickAgent(run, ui, "Interrupt which agent?", (a) => a.status === "busy" || a.status === "awaiting_approval"))
  if (!id) return false
  await ctl.call("agent.interrupt", { agentId: id })
  return true
}

export async function stopAgent(ctl: Control, ui: Ui, run: RunState, agentId?: string): Promise<boolean> {
  const id = agentId ?? (await pickAgent(run, ui, "Stop which agent?"))
  if (!id) return false
  const name = run.agents.get(id)?.name ?? id
  if ((await ui.choose(`Stop ${name}?`, "Its session ends; unmerged work stays in its worktree.", ["Stop"])) !== "Stop") return false
  await ctl.call("agent.kill", { agentId: id })
  return true
}

export async function switchAutonomy(ctl: Control, ui: Ui, run: RunState): Promise<Autonomy | undefined> {
  const mode = await ui.pick(
    AUTONOMY.map((m) => ({ label: m, description: `${AUTONOMY_INFO[m]}${m === run.autonomy ? " (current)" : ""}`, value: m })),
    { title: "Run autonomy" },
  )
  if (!mode) return undefined
  if (mode === "yolo" && (await ui.choose("Switch to yolo?", "Agents will run every command without asking you.", ["Switch to yolo"])) !== "Switch to yolo")
    return undefined
  const r = await ctl.call("run.autonomy", { mode })
  ui.info(`Autonomy: ${r.mode}${r.pending.length ? ` (applies to ${r.pending.join(", ")} after a restart)` : ""}`)
  return mode
}

export async function openWebView(ctl: Control, ui: Ui): Promise<string> {
  const r = await ctl.call("remote.start", {})
  // this machine's own link pairs the browser with full control (an older daemon doesn't send one)
  const link = r.localPairUrl || r.openUrl || r.url
  await ui.openExternal(link)
  return link
}

/** Park the agent, run its own CLI on its session in a terminal, and hand it back when that closes. */
export async function takeOver(ctl: Control, ui: Ui, run: RunState, agentId?: string, binary?: string): Promise<boolean> {
  const id = agentId ?? (await pickAgent(run, ui, "Take over which agent?", (a) => a.status !== "exited" && a.agentId !== run.orchestratorId))
  if (!id) return false
  const t = await ctl.call("agent.takeover", { agentId: id })
  const cmd = takeoverCommand({ adapter: t.adapter, sessionId: t.sessionId, cwd: t.cwd, name: t.name }, { binary })
  if ("error" in cmd) {
    await ctl.call("agent.handback", { agentId: id }).catch(() => {})
    ui.error(cmd.error)
    return false
  }
  ui.terminal(`Baton: ${t.name}`, cmd.argv, cmd.cwd, () => {
    void ctl.call("agent.handback", { agentId: id }).then(
      () => ui.info(`${t.name} is back with Baton.`),
      (e) => ui.error(`Hand back of ${t.name} failed: ${e instanceof Error ? e.message : e}`),
    )
  })
  return true
}

export type NotifyLevel = "all" | "questions" | "off"

/** Inbox entries worth a notification at this level that haven't been notified yet. */
export function toNotify(entries: InboxEntry[], level: NotifyLevel, seen: Set<string>): InboxEntry[] {
  if (level === "off") return []
  return entries.filter((e) => {
    if (seen.has(e.item.id)) return false
    const want = e.type === "approval" || e.type === "question" || (level === "all" && (e.type === "plan" || e.item.kind === "failed"))
    if (want) seen.add(e.item.id)
    return want
  })
}
