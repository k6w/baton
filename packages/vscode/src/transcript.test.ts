import { expect, test } from "bun:test"
import type { BatonEvent } from "@batonsh/protocol"
import { fixtureRun } from "./fixture.ts"
import { fence, renderTranscript } from "./transcript.ts"

test("a fence is longer than any backtick run inside", () => {
  expect(fence("a ``` b", "sh")).toBe("````sh\na ``` b\n````")
  expect(fence("plain\n\n")).toBe("```\nplain\n```")
})

test("unknown agent", () => {
  expect(renderTranscript(fixtureRun(), "nope")).toContain("No agent nope")
})

test("renders the agent's feed and follows new events", () => {
  const run = fixtureRun()
  const ev = (seq: number, type: string, data: unknown) =>
    ({ id: `e${seq}`, seq, ts: 1_700_000_000_000 + seq, runId: "r1", agentId: "w1", type, data }) as unknown as BatonEvent
  run.apply(ev(1, "message.delta", { messageId: "m1", role: "assistant", text: "Looking at the parser." }))
  run.apply(ev(2, "tool.call", { toolCallId: "t1", name: "Bash", kind: "execute", title: "bun test", status: "in_progress" }))
  run.apply(ev(3, "tool.update", { toolCallId: "t1", status: "completed", content: [{ type: "terminal", output: "```\n3 pass\n```", exitCode: 0 }] }))
  const md = renderTranscript(run, "w1")
  expect(md).toStartWith("# claude-1\n")
  expect(md).toContain("Looking at the parser.")
  expect(md).toContain("**tool** `execute` bun test — completed (exit 0)")
  expect(md).toContain("claude · awaiting_approval · fix tests · $1.25\n\n_Read-only")
  expect(md).toContain("````\n```\n3 pass\n```\n````")
})
