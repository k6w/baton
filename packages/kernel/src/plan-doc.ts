/**
 * The team's PLAN: one living markdown doc per run that every agent reads and updates (goal,
 * approach, decisions, open questions, who does what, a log). Pure text helpers shared by the
 * daemon (store, tools), the TUI pane and the web view. A section is a level-2 heading
 * (`## Decisions`) and everything up to the next one; text before the first is the preamble.
 */

import type { PlanDocEdit, PlanDocView } from "@batonsh/protocol"

export type { PlanDocEdit, PlanDocView }
export type PlanDocOp = PlanDocEdit["op"]

export const PLAN_SECTIONS = ["Goal", "Approach", "Decisions", "Open questions", "Who does what", "Log"] as const
export const PLAN_LOG = "Log"
/** Biggest doc Baton keeps (bytes); edits that would grow it past this are refused. */
export const PLAN_DOC_MAX = 64 * 1024

export interface PlanSection {
  title: string
  /** The body (without the heading line), trimmed of surrounding blank lines. */
  body: string
}

export interface ParsedPlan {
  preamble: string
  sections: PlanSection[]
}

const HEADING = /^##\s+(.+?)\s*#*\s*$/

/** Split a doc into its preamble and `## ` sections (headings inside code fences don't count). */
export function parsePlan(text: string): ParsedPlan {
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  const pre: string[] = []
  const sections: { title: string; lines: string[] }[] = []
  let fence = false
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const m = fence ? null : HEADING.exec(line)
    if (m) sections.push({ title: (m[1] ?? "").trim(), lines: [] })
    else (sections.at(-1)?.lines ?? pre).push(line)
  }
  const trim = (l: string[]) =>
    l
      .join("\n")
      .replace(/^\s*\n/, "")
      .trimEnd()
  return { preamble: trim(pre), sections: sections.map((s) => ({ title: s.title, body: trim(s.lines) })) }
}

export function renderPlan(p: ParsedPlan): string {
  const parts = [p.preamble.trim() ? p.preamble.trimEnd() : ""]
  for (const s of p.sections) parts.push(`## ${s.title}\n${s.body ? `\n${s.body}\n` : ""}`)
  return `${parts.filter(Boolean).join("\n\n").trimEnd()}\n`
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()

/** The section called `name` (case and punctuation don't matter). */
export function findSection(text: string, name: string): PlanSection | undefined {
  const n = norm(name)
  return parsePlan(text).sections.find((s) => norm(s.title) === n)
}

/** The canonical spelling of a section name: an existing heading's, else the name as given. */
export function sectionName(text: string, name: string): string {
  return findSection(text, name)?.title ?? name.replace(/^#+\s*/, "").trim()
}

/**
 * Replace or append to section `name` (created when missing: before the Log, which stays last).
 * A leading `## name` heading in `body` is dropped (agents often repeat it).
 */
export function editSection(text: string, name: string, body: string, mode: "append" | "replace"): string {
  const title = sectionName(text, name)
  if (!title) throw new Error("name the section to edit")
  let clean = body.replace(/\r\n/g, "\n").trim()
  const head = HEADING.exec(clean.split("\n")[0] ?? "")
  if (head && norm(head[1] ?? "") === norm(title)) clean = clean.split("\n").slice(1).join("\n").trim()
  const p = parsePlan(text)
  const n = norm(title)
  const s = p.sections.find((x) => norm(x.title) === n)
  if (s) s.body = mode === "append" && s.body && !isPlaceholder(s.body) ? `${s.body}\n${clean}` : clean
  else {
    const log = p.sections.findIndex((x) => norm(x.title) === norm(PLAN_LOG))
    const at = log >= 0 && n !== norm(PLAN_LOG) ? log : p.sections.length
    p.sections.splice(at, 0, { title, body: clean })
  }
  return renderPlan(p)
}

const PLACEHOLDER = "_(none yet)_"
const isPlaceholder = (body: string) => body.trim() === PLACEHOLDER

/** One Log line: `- 14:02 codex-1: text`. */
export function logLine(by: string, text: string, at: number): string {
  const d = new Date(at)
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  return `- ${hhmm} ${by}: ${text.replace(/\s+/g, " ").trim()}`
}

export interface PlanSeed {
  title?: string
  goal?: string
  approach?: string
  /** The plan's tasks: who does what. */
  tasks?: { taskId: string; title: string; owner?: string; state?: string; deps?: string[] }[]
}

/** The "Who does what" body for a task list. */
export function whoDoesWhat(tasks: NonNullable<PlanSeed["tasks"]>): string {
  if (!tasks.length) return PLACEHOLDER
  return tasks
    .map(
      (t) =>
        `- **${t.taskId}** ${t.title} — ${t.owner ?? "unassigned"}${t.state && t.state !== "submitted" ? ` (${t.state})` : ""}${t.deps?.length ? ` · after ${t.deps.join(", ")}` : ""}`,
    )
    .join("\n")
}

/** A fresh doc: the goal, the approach (the plan's steps), empty decisions / questions, who does what, the log. */
export function seedPlan(s: PlanSeed = {}): string {
  const tasks = s.tasks ?? []
  const approach = s.approach?.trim() || (tasks.length ? tasks.map((t, i) => `${i + 1}. ${t.title}`).join("\n") : PLACEHOLDER)
  return renderPlan({
    preamble: `# PLAN${s.title?.trim() ? ` — ${s.title.trim()}` : ""}\n\nThe team's living plan: read it with plan_read, record decisions with plan_edit, quick notes with plan_note.`,
    sections: [
      { title: "Goal", body: s.goal?.trim() || s.title?.trim() || PLACEHOLDER },
      { title: "Approach", body: approach },
      { title: "Decisions", body: PLACEHOLDER },
      { title: "Open questions", body: PLACEHOLDER },
      { title: "Who does what", body: whoDoesWhat(tasks) },
      { title: PLAN_LOG, body: PLACEHOLDER },
    ],
  })
}

/** Append a line to the Log section (created when missing). */
export function appendLog(text: string, by: string, note: string, at: number): string {
  return editSection(text, PLAN_LOG, logLine(by, note, at), "append")
}

/** The latest edit of each section (by canonical title; whole-doc edits count for every section). */
export function lastEdits(view: Pick<PlanDocView, "text" | "edits">): Map<string, PlanDocEdit> {
  const out = new Map<string, PlanDocEdit>()
  const titles = parsePlan(view.text).sections.map((s) => s.title)
  for (const e of view.edits) {
    if (e.section === "*") for (const t of titles) out.set(norm(t), e)
    else out.set(norm(e.section), e)
  }
  return out
}

/** The edit that last touched section `name`, if any. */
export function lastEditOf(view: Pick<PlanDocView, "text" | "edits">, name: string): PlanDocEdit | undefined {
  return lastEdits(view).get(norm(name))
}

/**
 * Has section `name` (or the whole doc) changed since `base`? Edits to other sections don't
 * conflict: two agents writing different sections from the same version both land.
 */
export function conflictsSince(edits: readonly PlanDocEdit[], base: number, name: string): PlanDocEdit | undefined {
  const n = norm(name)
  return edits.find((e) => e.version > base && (e.section === "*" || norm(e.section) === n))
}

/** A short summary for a new worker's instructions: goal, decisions and open questions, clipped to `max` chars. */
export function planSummary(text: string, max = 1500): string {
  const p = parsePlan(text)
  const want = ["goal", "approach", "decisions", "open questions"]
  const parts = p.sections.filter((s) => want.includes(norm(s.title)) && s.body && !isPlaceholder(s.body)).map((s) => `### ${s.title}\n${s.body}`)
  const out = parts.join("\n")
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out
}
