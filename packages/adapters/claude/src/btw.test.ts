import { describe, expect, test } from "bun:test"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { ForkPoint, forkAnswer } from "./btw.ts"

const asst = (uuid: string, content: unknown[]) => ({ type: "assistant", uuid, parent_tool_use_id: null, message: { content } }) as unknown as SDKMessage
const user = (uuid: string, content: unknown[]) =>
  ({ type: "user", uuid, parent_tool_use_id: null, message: { role: "user", content } }) as unknown as SDKMessage

describe("claude /btw fork", () => {
  test("the fork point is the newest entry with no tool call in flight", () => {
    const p = new ForkPoint()
    p.see(asst("a1", [{ type: "text", text: "hi" }]))
    expect(p.at).toBe("a1")
    p.prompted("do it")
    p.see(asst("a2", [{ type: "tool_use", id: "t1" }]))
    expect(p.at).toBe("a1")
    p.see(user("u1", [{ type: "tool_result", tool_use_id: "t1" }]))
    expect(p.at).toBe("u1")
    expect(p.current).toBe("do it")
    p.see({ type: "result", subtype: "success", total_cost_usd: 0.1 } as unknown as SDKMessage)
    expect(p.current).toBeUndefined()
  })

  test("a mid-turn fork is told the running prompt's images (by saved path)", () => {
    const p = new ForkPoint()
    p.prompted("what is this", [{ path: "/p/.baton/attachments/x/shot.png" }])
    expect(p.current).toBe("what is this\n[image attached: /p/.baton/attachments/x/shot.png]")
  })

  test("forks without persisting, with no tools, and streams the answer", async () => {
    let seen: { prompt: unknown; options: Options } | undefined
    const run = ((args: { prompt: unknown; options: Options }) => {
      seen = args
      return (async function* () {
        yield { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "PINE" } } }
        yield { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "APPLE" } } }
        yield { type: "result", subtype: "success", result: "PINEAPPLE", total_cost_usd: 0.004 }
      })()
    }) as never
    const point = new ForkPoint()
    point.see(asst("a1", [{ type: "text", text: "OK" }]))
    const deltas: string[] = []
    const base: Options = { cwd: "/w", model: "haiku", systemPrompt: { type: "preset", preset: "claude_code", append: "role" }, mcpServers: {} }
    const r = await forkAnswer({
      base,
      sessionId: "s1",
      point,
      run,
      q: { text: "the word?", systemPrompt: "side", signal: new AbortController().signal, onDelta: (t) => deltas.push(t) },
    })
    expect(r).toEqual({ text: "PINEAPPLE", costUsd: 0.004 })
    expect(deltas).toEqual(["PINE", "APPLE"])
    const o = seen!.options
    expect(o).toMatchObject({
      resume: "s1",
      forkSession: true,
      persistSession: false,
      resumeSessionAt: "a1",
      tools: [],
      strictMcpConfig: true,
      settingSources: [],
      maxTurns: 1,
    })
    expect(o.mcpServers).toBeUndefined()
    expect(o.systemPrompt).toEqual({ type: "preset", preset: "claude_code", append: "role\n\nside" })
    expect(seen!.prompt).toBe("the word?")
  })
})
