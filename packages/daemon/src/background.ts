/**
 * Background-job awareness: a worker that ends its turn with "waiting for the test run to
 * finish" while a background shell job (Claude Code's `run_in_background` Bash, a codex
 * background exec …) is still going has not finished. Its result is not final: Baton nudges it
 * once, and a second unfinished-looking result goes to the lead marked provisional.
 *
 * Two signals, either is enough:
 *  - jobs: tool calls started with `run_in_background: true` that nothing has seen end (no
 *    kill, no output read that shows an exit), or a count an adapter reports itself;
 *  - text: the end of the turn's summary says it is still waiting / running.
 */

/** Phrases (checked on the end of the summary) that say the work is not done yet. */
const PENDING = [
  /\b(?:i'?m |i am |now |currently |still )?(?:waiting|wait) (?:for|on|until) (?:the |a |my |it |this |that |them )?[\w\s/-]{0,40}?(?:tests?|build|run|job|jobs|command|process|ci|checks?|suite|install|compil\w*|deploy\w*|server|script|task|to (?:finish|complete|end))\b/i,
  /\b(?:is|are|'s|still|currently) (?:still )?(?:running|in progress|executing|building|compiling)\b(?! (?:fine|ok|correctly|green|clean|successfully))/i,
  /\b(?:running|started|launched|kicked off)\b[^.\n]{0,50}?\bin the background\b/i,
  /\bwill (?:report|update you|follow up|let you know|share|post|send)\b[^.\n]{0,60}\b(?:once|when|after|as soon as)\b/i,
  /\b(?:once|when|after|as soon as) (?:it|they|the [\w\s-]{1,30}) (?:finish(?:es)?|complete[sd]?|(?:is|are) done|end[s]?)\b[^.\n]{0,40}\b(?:i'?ll|i will|will)\b/i,
  /\b(?:i'?ll|i will) (?:check|wait|report)[^.\n]{0,40}\b(?:once|when) (?:it|they|the [\w\s-]{1,30}) (?:finish|complete|(?:is|are) done)/i,
]

/** Words in the summary that, with a background job still open, mean it's waiting on it. */
const WAITY = /\b(?:background|running|waiting|in progress|pending|not (?:yet )?finished|once (?:it|they)|still)\b/i

/** Only the end of a summary counts: that's where agents say what's left. */
const TAIL = 700

export function looksPending(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  const tail = t.length > TAIL ? t.slice(-TAIL) : t
  return PENDING.some((re) => re.test(tail))
}

/** Should this turn's result be held back (or flagged)? `open`: background jobs still running. */
export function pendingWork(text: string, open: number): { pending: boolean; why?: string } {
  if (looksPending(text))
    return { pending: true, why: open ? `${open} background job${open === 1 ? "" : "s"} still running` : "its summary says it is still waiting" }
  const t = text.trim()
  const tail = t.length > TAIL ? t.slice(-TAIL) : t
  if (open > 0 && (!t || WAITY.test(tail))) return { pending: true, why: `${open} background job${open === 1 ? "" : "s"} still running` }
  return { pending: false }
}

export const NUDGE =
  "Your background job is still running — wait for it (read its output until it exits), then report your final result. Don't end your turn while it is still going."

/** Tool calls that read or stop a background job (their input names it). */
const JOB_TOOLS = /^(?:BashOutput|TaskOutput|KillShell|KillBash|KillTask|TaskStop)$/

/** The job id in a background call's output ("Command running in background with ID: b3f9"). */
function jobIdIn(text: string): string | undefined {
  return /\b(?:background with ID|shell[_ ]?id|task[_ ]?id|bash_id|job id)[:\s"=]+([\w-]+)/i.exec(text)?.[1]
}

function rawString(raw: unknown, ...keys: string[]): string | undefined {
  if (!raw || typeof raw !== "object") return undefined
  for (const k of keys) {
    const v = (raw as Record<string, unknown>)[k]
    if (typeof v === "string" && v) return v
  }
  return undefined
}

/** One agent's background jobs: started from tool calls, ended by kills or exited output. */
export class BackgroundJobs {
  /** toolCallId → job id (once its output names one). */
  private open = new Map<string, string | undefined>()
  /** Calls that read or stop a job: toolCallId → the job they name. */
  private readers = new Map<string, { job?: string; kill: boolean }>()
  /** Count an adapter reported at turn end (wins when given). */
  reported?: number

  get size(): number {
    return this.reported ?? this.open.size
  }

  call(call: { toolCallId: string; name: string; rawInput?: unknown }): void {
    const raw = call.rawInput as Record<string, unknown> | undefined
    if (raw && typeof raw === "object" && raw.run_in_background === true) {
      this.open.set(call.toolCallId, undefined)
      return
    }
    if (JOB_TOOLS.test(call.name)) {
      const job = rawString(raw, "shell_id", "bash_id", "task_id", "id")
      this.readers.set(call.toolCallId, { job, kill: /^Kill|Stop$/.test(call.name) })
    }
  }

  update(u: { toolCallId: string; status?: string; output?: string }): void {
    const done = u.status === "completed" || u.status === "failed"
    if (this.open.has(u.toolCallId)) {
      const id = u.output ? jobIdIn(u.output) : undefined
      if (id) this.open.set(u.toolCallId, id)
      // the start call itself failed: no job
      if (u.status === "failed" && !id) this.open.delete(u.toolCallId)
      return
    }
    const r = this.readers.get(u.toolCallId)
    if (!r || !done) return
    this.readers.delete(u.toolCallId)
    const exited =
      r.kill ||
      /\b(?:status:\s*(?:completed|failed|killed|exited)|exit(?:ed)?(?: with)?(?: code)?[:\s]+-?\d+|exit_code|has (?:completed|finished|exited)|killed)\b/i.test(
        u.output ?? "",
      )
    if (!exited) return
    const match = [...this.open].find(([, job]) => r.job && job === r.job)
    // a reader that doesn't name its job ends the only one there is
    if (match) this.open.delete(match[0])
    else if (!r.job && this.open.size === 1) this.open.clear()
    else if (r.job && [...this.open.values()].every((j) => j === undefined) && this.open.size === 1) this.open.clear()
  }

  /** A turn ended interrupted / the session restarted: nothing is tracked any more. */
  clear(): void {
    this.open.clear()
    this.readers.clear()
    this.reported = undefined
  }
}
