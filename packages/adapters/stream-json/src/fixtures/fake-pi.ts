/**
 * A fake `pi --mode rpc` for tests: reads {type:"prompt"} lines, answers each with Pi-shaped
 * events — an assistant message calling `edit`, the tool result, a closing text, agent_end.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`)
let n = 0
let buf = ""
process.stdin.on("data", (d) => {
  buf += d.toString()
  let i = buf.indexOf("\n")
  while (i >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    i = buf.indexOf("\n")
    if (!line) continue
    const cmd = JSON.parse(line) as { type: string; message?: string }
    if (cmd.type !== "prompt") {
      out({ type: "response", command: cmd.type, success: false, error: `unknown command ${cmd.type}` })
      continue
    }
    n++
    out({ type: "response", command: "prompt", success: true })
    out({ type: "agent_start" })
    out({ type: "message_start", message: { role: "assistant", content: [] } })
    out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Fixing" } })
    const file = join(process.cwd(), "notes.txt")
    const args = { path: file, oldText: "teh", newText: "the" }
    out({
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: `Fixing it (${cmd.message?.split("\n").at(-1)}).` },
          { type: "toolCall", id: `call_${n}`, name: "edit", arguments: args },
        ],
        usage: { input: 100, output: 20, cacheRead: 0 },
      },
    })
    out({ type: "tool_execution_start", toolCallId: `call_${n}`, toolName: "edit", args })
    writeFileSync(file, readFileSync(file, "utf8").replace("teh", "the"))
    out({
      type: "tool_execution_end",
      toolCallId: `call_${n}`,
      toolName: "edit",
      result: { content: [{ type: "text", text: "Edited notes.txt" }] },
      isError: false,
    })
    out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Done." }] } })
    out({ type: "agent_end", messages: [] })
  }
})
