/**
 * Tools that talk to Baton rather than the workspace: the todo list (`plan.updated`, shown on the
 * agent's card), questions to the user (`question.requested`, answered through answerQuestion) and
 * skills (SKILL.md know-how from Baton's catalog).
 */
import { readSkill, readSkillFile, type Skill } from "@batonsh/kernel"
import type { Question } from "@batonsh/protocol"
import { z } from "zod"
import type { BuiltinTool, ToolOutcome } from "./tools.ts"

export type PlanStatus = "pending" | "in_progress" | "completed"
export interface PlanEntry {
  content: string
  status: PlanStatus
  priority?: "high" | "medium" | "low"
}

/** What a session lends its tools. `ask` resolves to answers · null = declined · false = cancelled. */
export interface SessionHooks {
  setPlan(entries: PlanEntry[]): void
  ask(questions: Question[], toolCallId: string | undefined, signal: AbortSignal): Promise<Record<string, string> | null | false>
  skills(): Map<string, Skill>
}

const needHooks = (): ToolOutcome => ({ output: "This tool is not available in this session.", isError: true, summary: "Unavailable" })

// ───────────────────────────── todo_write ─────────────────────────────

const todoSchema = z.object({
  todos: z
    .array(
      z.object({
        content: z.string().min(1).describe('The step, imperative ("Add the retry wrapper")'),
        status: z.enum(["pending", "in_progress", "completed"]),
        priority: z.enum(["high", "medium", "low"]).optional(),
      }),
    )
    .max(50)
    .describe("The whole list, every time (it replaces the previous one)"),
})

export const todoWriteTool: BuiltinTool<z.infer<typeof todoSchema>> = {
  name: "todo_write",
  description:
    "Keep a todo list for multi-step work; Baton shows it on your card. Send the whole list each time. Keep exactly one item in_progress while working, and mark items completed as soon as they are done. Skip it for trivial one-step tasks.",
  schema: todoSchema,
  kind: "think",
  category: "other",
  readOnly: true,
  title: (i) => {
    const done = i.todos.filter((t) => t.status === "completed").length
    return `Todos(${done}/${i.todos.length})`
  },
  permissionKey: () => "todo_write",
  async run(i, ctx) {
    if (!ctx.hooks) return needHooks()
    const entries: PlanEntry[] = i.todos.map((t) => ({ content: t.content.trim(), status: t.status, ...(t.priority ? { priority: t.priority } : {}) }))
    ctx.hooks.setPlan(entries)
    const done = entries.filter((e) => e.status === "completed").length
    const now = entries.find((e) => e.status === "in_progress")
    const mark = (s: PlanStatus) => (s === "completed" ? "[x]" : s === "in_progress" ? "[>]" : "[ ]")
    return {
      output: `Todo list updated (${done}/${entries.length} done).\n${entries.map((e) => `${mark(e.status)} ${e.content}`).join("\n")}`,
      summary: now ? `${done}/${entries.length} · ${now.content.slice(0, 50)}` : `${done}/${entries.length} done`,
    }
  },
}

// ───────────────────────────── ask_user ─────────────────────────────

const askSchema = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().min(1).describe("The full question, ending with ?"),
        header: z.string().max(12).optional().describe("Very short label (≤12 chars)"),
        options: z
          .array(z.object({ label: z.string().min(1), description: z.string().optional() }))
          .min(2)
          .max(4)
          .describe("2-4 distinct choices; the user can always type their own answer instead"),
        multiSelect: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(4),
})

export const ASK_DECLINED = "The user declined to answer. Don't ask again; carry on with your best judgment, or say what you need in your final message."

export const askUserTool: BuiltinTool<z.infer<typeof askSchema>> = {
  name: "ask_user",
  description:
    "Ask the user multiple-choice questions and wait for the answers. Only for decisions that are genuinely theirs (requirements you cannot infer, trade-offs with no sensible default). Don't ask for permission to proceed or for facts you can check yourself.",
  schema: askSchema,
  kind: "other",
  category: "other",
  title: (i) => `Ask(${i.questions[0]?.header || i.questions[0]?.question.slice(0, 50) || ""})`,
  permissionKey: () => "ask_user",
  async run(i, ctx) {
    if (!ctx.hooks) return needHooks()
    const questions: Question[] = i.questions.map((q) => ({
      question: q.question,
      header: q.header ?? "",
      options: q.options.map((o) => ({ label: o.label, description: o.description ?? "" })),
      multiSelect: q.multiSelect === true,
    }))
    const answers = await ctx.hooks.ask(questions, ctx.toolCallId, ctx.signal)
    if (answers === false) return { output: "The question was cancelled before the user answered.", isError: true, summary: "Cancelled" }
    if (answers === null) return { output: ASK_DECLINED, isError: true, summary: "Declined" }
    const lines = questions.map((q) => `Q: ${q.question}\nA: ${answers[q.question]?.trim() || "(no answer)"}`)
    return { output: lines.join("\n\n"), summary: "Answered", content: [{ type: "text", text: lines.join("\n") }] }
  },
}

// ───────────────────────────── skills ─────────────────────────────

const skillSchema = z.object({
  name: z.string().min(1).describe("Skill name from the list in your instructions"),
  file: z.string().optional().describe("One of the skill's files, e.g. references/mocking.md (omit for the main instructions)"),
})

export const loadSkillTool: BuiltinTool<z.infer<typeof skillSchema>> = {
  name: "load_skill",
  description:
    "Load a skill's full instructions (and the list of files that come with it). Do it before the part of the work the skill covers. Pass `file` to read one of those files.",
  schema: skillSchema,
  kind: "read",
  category: "read",
  readOnly: true,
  title: (i) => `Skill(${i.name}${i.file ? `/${i.file}` : ""})`,
  permissionKey: (i) => `load_skill:${i.name}`,
  async run(i, ctx) {
    if (!ctx.hooks) return needHooks()
    const catalog = ctx.hooks.skills()
    // "<skill>/<file>" is an alias for (name, file)
    const slash = i.file ? -1 : i.name.indexOf("/")
    const name = (slash > 0 ? i.name.slice(0, slash) : i.name).trim().toLowerCase()
    const file = slash > 0 ? i.name.slice(slash + 1) : i.file
    const skill = catalog.get(name)
    if (!skill) {
      const known = [...catalog.keys()].join(", ")
      return { output: `No skill "${name}".${known ? ` Available: ${known}` : " No skills are available."}`, isError: true, summary: "Unknown skill" }
    }
    if (file) {
      const text = readSkillFile(skill, file)
      if (text === undefined)
        return { output: `Skill "${skill.name}" has no file "${file}" (load_skill("${skill.name}") lists them)`, isError: true, summary: "No such file" }
      return { output: text, summary: `Loaded ${skill.name}/${file}` }
    }
    return { output: readSkill(skill), summary: `Loaded ${skill.name}` }
  },
}

/** The skills section of the system prompt: assigned ones first, then the rest of the catalog (capped). */
export function skillsPrompt(catalog: Map<string, Skill>, assigned: string[], max = 40): string | undefined {
  if (!catalog.size) return undefined
  const mine = assigned.map((n) => catalog.get(n.toLowerCase())).filter((s): s is Skill => !!s)
  const rest = [...catalog.values()].filter((s) => !mine.includes(s)).slice(0, Math.max(0, max - mine.length))
  const line = (s: Skill) => `- ${s.name}: ${s.description.replace(/\s+/g, " ").trim()}`
  const parts = ["# Skills", "Skills are instructions for specific kinds of work. Load one with load_skill before the part of the work it covers."]
  if (mine.length) parts.push(`Assigned to you (load these before you start):\n${mine.map(line).join("\n")}`)
  if (rest.length) parts.push(`${mine.length ? "Also available" : "Available"}:\n${rest.map(line).join("\n")}`)
  return parts.join("\n")
}

export const SESSION_TOOLS = [todoWriteTool, askUserTool, loadSkillTool] as unknown as BuiltinTool<Record<string, unknown>>[]
