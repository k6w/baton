/**
 * The team's PLAN: a living markdown doc per run that every agent reads (plan_read) and updates
 * (plan_edit, plan_note), shown as a pane in the TUI and a tab in the web view.
 *
 * - Stored in the run state dir (`.baton/run/plan/<runId>.json`: the text, its version and every
 *   edit with who and when), never in the user's repo unless they `/plan export` it to PLAN.md.
 * - Seeded from the lead's plan (plan_tasks) — or from the run's title the first time anyone reads
 *   it — with Goal, Approach, Decisions, Open questions, Who does what and a Log.
 * - Optimistic concurrency: an edit names the version it was based on; if the section it writes
 *   (or the whole doc) changed since, it is refused with the current doc so the agent can merge
 *   and retry. Edits to different sections from the same version both land.
 * - Every change emits `plandoc.updated` with the whole doc, so every view renders it live.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  appendLog,
  conflictsSince,
  editSection,
  PLAN_DOC_MAX,
  PLAN_LOG,
  type PlanDocEdit,
  type PlanDocView,
  planSummary,
  projectPaths,
  sectionName,
  seedPlan,
  whoDoesWhat,
} from "@batonsh/kernel"
import type { Runtime } from "./runtime.ts"

interface PlanFile {
  runId: string
  version: number
  text: string
  edits: PlanDocEdit[]
}

/** Edits kept in the file (the views get the latest 100). */
const KEEP_EDITS = 500
/** What `/plan export` writes first, so a later export knows the file is Baton's to overwrite. */
export const EXPORT_MARK = "<!-- exported by baton from the team's PLAN -->"

export const planDocDir = (root: string) => join(projectPaths(root).run, "plan")
const fileOf = (root: string, runId: string) => join(planDocDir(root), `${runId.replace(/[^\w.-]/g, "_")}.json`)

export function readPlanFile(root: string, runId: string): PlanFile | undefined {
  const p = fileOf(root, runId)
  if (!existsSync(p)) return undefined
  try {
    const f = JSON.parse(readFileSync(p, "utf8")) as PlanFile
    return typeof f.text === "string" && typeof f.version === "number" ? { ...f, edits: f.edits ?? [] } : undefined
  } catch {
    return undefined
  }
}

export type EditResult = { ok: true; doc: PlanDocView } | { ok: false; doc: PlanDocView; error: string; conflict?: PlanDocEdit }

export class SharedPlan {
  constructor(private rt: Runtime) {}

  private get root() {
    return this.rt.projectRoot
  }

  private load(): PlanFile | undefined {
    return readPlanFile(this.root, this.rt.runId)
  }

  /** Is there a doc for this run yet? */
  exists(): boolean {
    return !!this.load()
  }

  private viewOf(f: PlanFile): PlanDocView {
    return { version: f.version, text: f.text, edits: f.edits.slice(-100) }
  }

  private save(cur: PlanFile | undefined, text: string, edit: Omit<PlanDocEdit, "version" | "at">): PlanFile {
    if (Buffer.byteLength(text, "utf8") > PLAN_DOC_MAX)
      throw new Error(`the PLAN would be over ${PLAN_DOC_MAX / 1024} KB: trim it (replace a section with a shorter one)`)
    const version = (cur?.version ?? 0) + 1
    const e: PlanDocEdit = { ...edit, version, at: Date.now() }
    const next: PlanFile = { runId: this.rt.runId, version, text, edits: [...(cur?.edits ?? []), e].slice(-KEEP_EDITS) }
    const path = fileOf(this.root, this.rt.runId)
    mkdirSync(planDocDir(this.root), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(next, null, 2))
    renameSync(tmp, path)
    this.rt.emit({ type: "plandoc.updated", data: { version, section: e.section, by: e.by, op: e.op, text } })
    return next
  }

  private tasks() {
    const name = (id?: string) => (id ? (this.rt.state.agents.get(id)?.name ?? id) : undefined)
    return this.rt.state.orderedTasks().map((t) => ({ taskId: t.taskId, title: t.title, owner: name(t.owner) ?? t.agent, state: t.state, deps: t.deps }))
  }

  /** The doc, seeded from the run (title, plan tasks) when there is none yet. */
  read(): PlanDocView {
    return this.viewOf(this.load() ?? this.seed())
  }

  /** Write a fresh doc from the run's title and plan (only when there is none, unless `force`). */
  seed(by?: string, force = false): PlanFile {
    const cur = this.load()
    if (cur && !force) return cur
    const lead = by ?? this.rt.orchestrator()?.info.name ?? "baton"
    return this.save(cur, seedPlan({ title: this.rt.state.title, tasks: this.tasks() }), { section: "*", by: lead, op: "seed" })
  }

  /** After plan_tasks / an assignment: seed the doc, or bring "Who does what" up to date. */
  syncTasks(by?: string): void {
    const cur = this.load()
    if (!cur) {
      this.seed(by)
      return
    }
    const next = editSection(cur.text, "Who does what", whoDoesWhat(this.tasks()), "replace")
    if (next !== cur.text) this.save(cur, next, { section: sectionName(cur.text, "Who does what"), by: "baton", op: "replace" })
  }

  /**
   * Replace or append to one section. `base`: the version the caller read; when that section (or
   * the whole doc) changed since, nothing is written and the current doc comes back to merge with.
   */
  edit(o: { section: string; text: string; mode?: "append" | "replace"; base?: number; by: string; user?: boolean }): EditResult {
    const cur = this.load() ?? this.seed()
    const section = sectionName(cur.text, o.section)
    if (!section) return { ok: false, doc: this.viewOf(cur), error: "name the section to edit" }
    if (o.base !== undefined) {
      const c = conflictsSince(cur.edits, o.base, section)
      if (c)
        return {
          ok: false,
          doc: this.viewOf(cur),
          conflict: c,
          error: `stale: "${section}" was changed by ${c.by} in v${c.version} after your v${o.base}`,
        }
    }
    const mode = o.mode ?? "replace"
    const text = editSection(cur.text, section, o.text, mode)
    return { ok: true, doc: this.viewOf(this.save(cur, text, { section, by: o.by, op: o.user ? "user" : mode })) }
  }

  /** A quick line in the Log ("- 14:02 codex-1: text"). */
  note(text: string, by: string, user = false): PlanDocView {
    const clean = text.replace(/\s+/g, " ").trim().slice(0, 1000)
    if (!clean) throw new Error("the note is empty")
    const cur = this.load() ?? this.seed()
    return this.viewOf(this.save(cur, appendLog(cur.text, by, clean, Date.now()), { section: sectionName(cur.text, PLAN_LOG), by, op: user ? "user" : "note" }))
  }

  /** The user's own edit of the whole doc (e.g. saved from $EDITOR). Refused when anyone edited it after `base`. */
  replaceAll(text: string, by: string, base?: number): EditResult {
    const cur = this.load() ?? this.seed()
    if (base !== undefined && cur.version !== base) {
      const c = cur.edits.find((e) => e.version > base)
      return {
        ok: false,
        doc: this.viewOf(cur),
        error: `stale: ${c?.by ?? "someone"} changed the PLAN (now v${cur.version}) while you edited v${base}`,
        ...(c ? { conflict: c } : {}),
      }
    }
    const clean = `${text.replace(/\r\n/g, "\n").trimEnd()}\n`
    if (clean === cur.text) return { ok: true, doc: this.viewOf(cur) }
    return { ok: true, doc: this.viewOf(this.save(cur, clean, { section: "*", by, op: "user" })) }
  }

  /** The block a new worker gets: where the PLAN is and its summary. */
  spawnBlock(): string | undefined {
    const cur = this.load()
    if (!cur) return undefined
    const sum = planSummary(cur.text)
    return `\n## The team's PLAN (v${cur.version})\n${sum ? `${sum}\n` : ""}Read all of it with plan_read; record decisions and answers with plan_edit, quick notes with plan_note.`
  }

  /** Carry the doc of the run this one continues (resume), when this run has none yet. */
  adopt(fromRunId: string): boolean {
    if (this.exists() || fromRunId === this.rt.runId) return false
    const old = readPlanFile(this.root, fromRunId)
    if (!old) return false
    this.save(undefined, old.text, { section: "*", by: "baton", op: "seed" })
    return true
  }

  /** Write the doc to PLAN.md in the project. A PLAN.md Baton didn't write is only overwritten with `force`. */
  export(force = false): { ok: boolean; path: string; error?: string } {
    const path = join(this.root, "PLAN.md")
    if (existsSync(path) && !force && !readFileSync(path, "utf8").startsWith(EXPORT_MARK))
      return { ok: false, path, error: "PLAN.md already exists and Baton didn't write it: /plan export --force overwrites it" }
    writeFileSync(path, `${EXPORT_MARK}\n${this.read().text}`)
    return { ok: true, path }
  }
}
