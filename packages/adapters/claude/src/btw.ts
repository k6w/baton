/**
 * `/btw` for Claude Code: a side question answered by a throwaway fork of the live session.
 *
 * A second, one-shot query() resumes the session's transcript with `forkSession: true` (a new
 * session id: the original transcript is only read) and `persistSession: false` (the fork is
 * never written to disk, so it can't be resumed or found later). It forks at the last point where
 * no tool call was still waiting for its result (`resumeSessionAt`), so a fork taken mid-turn
 * sees everything up to the agent's latest completed step. No tools, no MCP servers, no setting
 * sources (no hooks run), one turn; every permission request is denied. The live session keeps
 * streaming in its own process and is never told.
 */
import { type Options, query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { SideQuestionInput, SideQuestionResult } from "@batonsh/protocol"

/** Tracks the live session's latest fork-safe transcript entry (and its running cost). */
export class ForkPoint {
  /** uuid of the newest entry after which no tool_use is waiting for its result. */
  at: string | undefined
  /** The prompt of the turn now running (a mid-turn fork branches off before it). */
  current: string | undefined
  private pending = new Set<string>()

  /**
   * A prompt was sent to the live session. Its images reach a fork through the resumed transcript
   * once the turn completes; a mid-turn fork only gets this text, so it names them (their saved paths).
   */
  prompted(text: string, images?: readonly { path: string }[]): void {
    if (images?.length) text += `\n${images.map((i) => `[image attached: ${i.path}]`).join("\n")}`
    this.current = this.current ? `${this.current}\n\n${text}` : text
  }

  see(m: SDKMessage): void {
    // sub-agent (Task) frames live in sidechains, not the main chain
    if ((m.type === "assistant" || m.type === "user") && m.parent_tool_use_id) return
    if (m.type === "assistant") {
      const content = m.message.content as { type: string; id?: string }[]
      for (const b of content) if (b.type === "tool_use" && b.id) this.pending.add(b.id)
      if (!this.pending.size && m.uuid) this.at = m.uuid
    } else if (m.type === "user") {
      const content = m.message.content
      if (!Array.isArray(content)) return
      let results = false
      for (const b of content as { type: string; tool_use_id?: string }[])
        if (b.type === "tool_result" && b.tool_use_id) {
          this.pending.delete(b.tool_use_id)
          results = true
        }
      if (results && !this.pending.size && m.uuid) this.at = m.uuid
    } else if (m.type === "result") {
      this.pending.clear()
      this.current = undefined
    }
  }
}

export interface ForkAsk {
  /** The live session's options (cwd, binary, env, model, system prompt). */
  base: Options
  sessionId: string
  point: ForkPoint
  q: SideQuestionInput
  /** Test seam: the SDK's query(). */
  run?: typeof query
}

/** Answer `q` from a discarded fork of `sessionId`. */
export async function forkAnswer(a: ForkAsk): Promise<SideQuestionResult> {
  const { base, q } = a
  const abort = new AbortController()
  const onAbort = () => abort.abort()
  if (q.signal.aborted) throw new Error("closed")
  q.signal.addEventListener("abort", onAbort, { once: true })
  const append = [typeof base.systemPrompt === "object" && "append" in base.systemPrompt ? base.systemPrompt.append : undefined, q.systemPrompt]
    .filter(Boolean)
    .join("\n\n")
  const options: Options = {
    cwd: base.cwd,
    pathToClaudeCodeExecutable: base.pathToClaudeCodeExecutable,
    env: base.env,
    ...(base.model ? { model: base.model } : {}),
    systemPrompt: { type: "preset", preset: "claude_code", ...(append ? { append } : {}) },
    resume: a.sessionId,
    forkSession: true,
    persistSession: false,
    ...(a.point.at ? { resumeSessionAt: a.point.at } : {}),
    // read-only and side-effect free: no tools, no MCP, no hooks/settings, one turn
    tools: [],
    strictMcpConfig: true,
    settingSources: [],
    maxTurns: 1,
    permissionMode: "default",
    canUseTool: async () => ({ behavior: "deny", message: "side question: read-only" }),
    includePartialMessages: true,
    abortController: abort,
  }
  const run = a.run ?? query
  // mid-turn the fork ends before the running turn's latest steps: say what it is working on
  const now = a.point.current
  const prompt = now
    ? `[You are in the middle of a turn; this fork of your context ends before its latest steps. The turn's prompt:]\n${now.length > 4000 ? `${now.slice(0, 4000)}…` : now}\n\n[Side question:]\n${q.text}`
    : q.text
  const it = run({ prompt, options })
  let text = ""
  let streamed = ""
  let total: number | undefined
  let error: string | undefined
  try {
    for await (const m of it) {
      if (m.type === "stream_event" && !m.parent_tool_use_id) {
        const ev = m.event as { type: string; delta?: { type: string; text?: string } }
        if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
          streamed += ev.delta.text
          q.onDelta(ev.delta.text)
        }
      } else if (m.type === "assistant" && !m.parent_tool_use_id) {
        for (const b of m.message.content as { type: string; text?: string }[]) if (b.type === "text" && b.text) text += (text ? "\n\n" : "") + b.text
      } else if (m.type === "result") {
        total = m.total_cost_usd
        if (m.subtype === "success") text = m.result || text
        else if (!text) error = `${m.subtype}${"errors" in m && Array.isArray(m.errors) && m.errors.length ? `: ${m.errors.join("; ")}` : ""}`
      }
    }
  } finally {
    q.signal.removeEventListener("abort", onAbort)
    abort.abort()
  }
  if (q.signal.aborted) throw new Error("closed")
  if (error) throw new Error(error)
  if (!text && streamed) text = streamed
  if (!text) throw new Error("the fork gave no answer")
  // measured with claude 2.x / SDK 0.3.296: a fork that isn't persisted reports its own spend only
  // (a one-turn session's fork cost $0.0047 against the parent's $0.0050), not the parent's total
  const costUsd = total
  if (!streamed) q.onDelta(text)
  return { text, ...(costUsd ? { costUsd } : {}) }
}
