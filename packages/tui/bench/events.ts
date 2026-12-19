/** A deterministic, heavy synthetic event stream: a lead and N workers streaming Markdown and running tools. */
import type { BatonEvent } from "@batonsh/protocol"

const PARA = [
  "## Plan\n\nI'll look at the **renderer** first, then the `state.ts` signal and the [docs](https://example.com).\n\n",
  "- read the transcript builder\n- measure `renderFeed` per frame\n- cache lines per item\n\n",
  "```ts\nconst x = renderFeed(items, ctx)\nfor (const it of items) total += it.text.length\n```\n\n",
  "| file | lines |\n| --- | --- |\n| lines.ts | 695 |\n| markdown.ts | 268 |\n\n",
  "Some plain prose that goes on for a while so that wrapping has real work to do, with *emphasis* and `code` sprinkled in. ",
]

export function streamEvents(opts: { workers: number; events: number; root: string }): BatonEvent[] {
  const out: BatonEvent[] = []
  let seq = 0
  let ts = 1_700_000_000_000
  const push = (agentId: string | undefined, type: string, data: unknown) => {
    seq++
    ts += 5
    out.push({ id: `e${seq}`, seq, ts, runId: "r1", ...(agentId ? { agentId } : {}), type, data } as BatonEvent)
  }
  push(undefined, "run.started", { cwd: opts.root, mode: "orchestrator" })
  const ids = ["lead", ...Array.from({ length: opts.workers }, (_, i) => `w${i}`)]
  for (const [i, id] of ids.entries()) {
    push(id, "agent.spawned", {
      agentId: id,
      name: i === 0 ? "orchestrator" : `worker-${i}`,
      adapter: i % 2 ? "codex" : "claude",
      cwd: opts.root,
      isOrchestrator: i === 0,
    })
    push(id, "turn.started", { turnId: `t_${id}`, prompt: "fix the bug in the renderer and add a test" })
  }
  // per agent state: current message (id, chunks left) or current tool
  const st = ids.map(() => ({ msg: 0, chunk: 0, tool: 0, toolStep: -1 }))
  let k = 0
  while (out.length < opts.events) {
    const ai = k++ % ids.length
    const id = ids[ai]!
    const s = st[ai]!
    if (s.toolStep >= 0) {
      const tcid = `${id}_tc${s.tool}`
      if (s.toolStep < 6) {
        push(id, "tool.update", {
          toolCallId: tcid,
          status: "in_progress",
          content: [{ type: "text", text: `line ${s.toolStep} of output from the build: compiling module ${s.toolStep}\n` }],
        })
        s.toolStep++
      } else {
        push(id, "tool.update", {
          toolCallId: tcid,
          status: "completed",
          content: [
            {
              type: "diff",
              path: "src/x.ts",
              lines: [
                { kind: "del", text: "const a = 1", oldLine: 10 },
                { kind: "add", text: "const a = 2", newLine: 10 },
              ],
            },
          ],
        })
        s.toolStep = -1
        s.tool++
      }
      continue
    }
    const text = PARA[(s.msg + s.chunk) % PARA.length]!
    // stream each paragraph in ~12-char chunks
    const mid = `${id}_m${s.msg}`
    for (let p = 0; p < text.length && out.length < opts.events; p += 12)
      push(id, "message.delta", { messageId: mid, role: "assistant", text: text.slice(p, p + 12) })
    s.chunk++
    if (s.chunk >= 8) {
      push(id, "message.completed", { messageId: mid, role: "assistant", text: "" })
      out.at(-1)!.data = { messageId: mid, role: "assistant", text: Array.from({ length: 8 }, (_, c) => PARA[(s.msg + c) % PARA.length]).join("") } as never
      s.msg++
      s.chunk = 0
      push(id, "tool.call", { toolCallId: `${id}_tc${s.tool}`, kind: "execute", name: "Bash", title: "Bash(bun test)", status: "pending" })
      s.toolStep = 0
    }
  }
  return out
}
