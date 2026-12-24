/**
 * A long synthetic run for the benchmarks: a lead and six workers with thousands of feed items,
 * shaped like real event logs: streamed Markdown, tool calls, now and then a huge output or diff.
 */
import type { BatonEvent } from "@batonsh/protocol"

export interface RunEvent {
  agentId?: string
  type: string
  data: unknown
}

const PROSE = [
  "## Findings\n\nThe **renderer** keeps every line of the `feed` in one [text node](https://example.com/docs), so a change at the end re-measures all of it.\n\n",
  "- read the transcript builder\n- measure `renderFeed` per frame\n- cache the lines per item\n\n",
  "```ts\nexport function total(items: readonly Item[]): number {\n  let n = 0\n  for (const it of items) n += it.text.length // unchanged\n  return n\n}\n```\n\n",
  "| file | lines | time |\n| --- | --- | --- |\n| lines.ts | 695 | 12 ms |\n| markdown.ts | 268 | 4 ms |\n\n",
  "Some plain prose that goes on for a while so that wrapping has real work to do, with *emphasis* and `code` sprinkled in, and a second sentence. ",
]
const message = (n: number, paras: number) => Array.from({ length: paras }, (_, i) => PROSE[(n + i) % PROSE.length]).join("")

export const LEAD = "lead"
export const WORKERS = ["w1", "w2", "w3", "w4", "w5", "w6"]
const AGENTS = [LEAD, ...WORKERS]

const buildLog = (kb: number, n: number) => {
  let s = ""
  for (let i = 0; s.length < kb * 1024; i++) s += `[${n}.${i}] compiling packages/module-${i % 40}/src/file-${i}.ts ... ok (${(i * 7) % 90} ms)\n`
  return s
}
const bigDiff = (lines: number, n: number) => {
  const out: { kind: string; text: string; oldLine?: number; newLine?: number }[] = []
  for (let i = 0; i < lines; i++) {
    out.push({ kind: "del", text: `  const value${i} = compute(${n}, "${i}") // old`, oldLine: i + 1 })
    out.push({ kind: "add", text: `  const value${i} = computeAll(${n}, "${i}", { cache: true })`, newLine: i + 1 })
  }
  return out
}

/** One message as its stream: ~40-character deltas (what the daemon stores), then the whole text. */
export function* streamMessage(agentId: string, messageId: string, text: string, size = 40): Generator<RunEvent> {
  for (let p = 0; p < text.length; p += size) yield { agentId, type: "message.delta", data: { messageId, role: "assistant", text: text.slice(p, p + size) } }
  yield { agentId, type: "message.completed", data: { messageId, role: "assistant", text } }
}

export function* longRun(items: number, root: string): Generator<RunEvent> {
  for (const id of AGENTS)
    yield {
      agentId: id,
      type: "agent.spawned",
      data: { agentId: id, name: id, adapter: id === "w2" || id === "w5" ? "codex" : "claude", cwd: root, isOrchestrator: id === LEAD },
    }
  for (const id of AGENTS) yield { agentId: id, type: "turn.started", data: { turnId: `t_${id}`, prompt: `long task for ${id}` } }
  for (let n = 0; n < items; n++) {
    const id = AGENTS[n % AGENTS.length] as string
    if (n % 5 < 2) {
      yield* streamMessage(id, `m${n}`, `item ${n}\n\n${message(n, 2 + (n % 5))}`)
      continue
    }
    const toolCallId = `c${n}`
    const edit = n % 5 === 2
    yield {
      agentId: id,
      type: "tool.call",
      data: {
        toolCallId,
        kind: edit ? "edit" : "execute",
        name: edit ? "Edit" : "Bash",
        title: edit ? `Edit(src/file-${n}.ts)` : `Bash(bun test ${n})`,
        status: "in_progress",
      },
    }
    const huge = n % 50 === 3 || n % 50 === 2
    yield {
      agentId: id,
      type: "tool.update",
      data: edit
        ? { toolCallId, status: "completed", content: [{ type: "diff", path: `src/file-${n}.ts`, lines: bigDiff(huge ? 1500 : 6, n) }] }
        : { toolCallId, status: "completed", content: [{ type: "terminal", output: buildLog(huge ? 200 : 1, n), exitCode: 0 }] },
    }
  }
}

/** Number the events like the store does. */
export function numbered(events: Iterable<RunEvent>, fromSeq = 0): BatonEvent[] {
  let seq = fromSeq
  const t0 = Date.now() - 3_600_000
  return Array.from(events, (e) => ({ id: `e${++seq}`, seq, ts: t0 + seq, runId: "r1", ...e }) as unknown as BatonEvent)
}
