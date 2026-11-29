/**
 * Claude Code's AskUserQuestion tool. The SDK leaves collecting the answers to the host: Baton shows
 * the questions to the user (`question.requested`), waits for them, and hands the answers back
 * in `updatedInput.answers` (question text → chosen label(s) joined with ", ", or free text).
 */
import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk"
import type { AgentEvent, Question } from "@batonsh/protocol"
import { deferred, newId } from "@batonsh/protocol"

export const ASK_TOOL = "AskUserQuestion"
export const QUESTION_DECLINED =
  "The user declined to answer these questions via baton. Don't ask them again; carry on with your best judgment or say what you need."
export const QUESTION_CANCELLED = "The question was cancelled before the user answered."

type Input = Record<string, unknown>

/** The questions in a tool input, normalized (unknown fields dropped, defaults filled). */
export function parseQuestions(input: Input): Question[] {
  const raw = Array.isArray(input.questions) ? input.questions : []
  const out: Question[] = []
  for (const q of raw) {
    if (!q || typeof q !== "object") continue
    const r = q as Input
    if (typeof r.question !== "string" || !r.question.trim()) continue
    const options = (Array.isArray(r.options) ? r.options : [])
      .filter((o): o is Input => !!o && typeof o === "object" && typeof (o as Input).label === "string")
      .map((o) => ({
        label: o.label as string,
        description: typeof o.description === "string" ? o.description : "",
        ...(typeof o.preview === "string" ? { preview: o.preview } : {}),
      }))
    out.push({ question: r.question, header: typeof r.header === "string" ? r.header : "", options, multiSelect: r.multiSelect === true })
  }
  return out
}

/** Answers for exactly the asked questions (extra keys dropped, values trimmed, empty ones left out). */
export function cleanAnswers(questions: Question[], answers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const q of questions) {
    const v = answers[q.question]
    if (typeof v === "string" && v.trim()) out[q.question] = v.trim()
  }
  return out
}

export interface QuestionHost {
  emit(events: AgentEvent[]): void
  /** Open questions waiting for an answer, by request id: answers · null = declined by the user · false = cancelled here. */
  pending: Map<string, ReturnType<typeof deferred<Record<string, string> | null | false>>>
}

/** Cancel every open question (interrupt, close, the CLI went away). */
export function cancelQuestions(host: QuestionHost): void {
  for (const d of host.pending.values()) d.resolve(false)
}

/**
 * Ask the user and wait. Never decided by autonomy or "always allow": only the user answers.
 * Abort (turn interrupted / session closing) resolves as cancelled.
 */
export async function askUser(host: QuestionHost, input: Input, toolUseId: string | undefined, signal: AbortSignal): Promise<PermissionResult> {
  const questions = parseQuestions(input)
  if (!questions.length) return { behavior: "deny", message: "AskUserQuestion needs at least one question with options." }
  const requestId = newId("question")
  const d = deferred<Record<string, string> | null | false>()
  host.pending.set(requestId, d)
  const onAbort = () => d.resolve(false)
  if (signal.aborted) d.resolve(false)
  else signal.addEventListener("abort", onAbort, { once: true })
  host.emit([{ type: "question.requested", data: { requestId, ...(toolUseId ? { toolCallId: toolUseId } : {}), questions } }])
  const answers = await d.promise
  signal.removeEventListener("abort", onAbort)
  host.pending.delete(requestId)
  if (answers === false) {
    // the daemon records the user's own answer / decline; a cancel from this side is reported here
    host.emit([{ type: "question.answered", data: { requestId, answers: {}, by: "cancelled" } }])
    return { behavior: "deny", message: QUESTION_CANCELLED, interrupt: true }
  }
  if (answers === null) return { behavior: "deny", message: QUESTION_DECLINED }
  return { behavior: "allow", updatedInput: { ...input, answers: cleanAnswers(questions, answers) } }
}
