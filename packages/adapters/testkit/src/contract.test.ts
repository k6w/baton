import { describe, expect, test } from "bun:test"
import type { AgentEvent } from "@batonsh/protocol"
import { checkEventContract } from "./index.ts"

const good: AgentEvent[] = [
  { type: "agent.status", data: { status: "busy" } },
  { type: "turn.started", data: { turnId: "t" } },
  { type: "tool.call", data: { toolCallId: "c", kind: "edit", name: "Edit", title: "Edit(a.txt)" } },
  { type: "tool.update", data: { toolCallId: "c", content: [{ type: "diff", path: "a.txt", newText: "x" }] } },
  { type: "usage.updated", data: { input: 1, output: 1 } },
  { type: "turn.completed", data: { turnId: "t" } },
  { type: "agent.status", data: { status: "ready" } },
]

describe("checkEventContract", () => {
  test("a well-behaved turn passes", () => {
    expect(checkEventContract(good, { tool: true, edit: true, usage: true })).toEqual({ failures: [], warnings: [] })
  })

  test("names what is missing", () => {
    const r = checkEventContract([{ type: "turn.started", data: { turnId: "t" } }], { tool: true, edit: true, usage: true })
    expect(r.failures).toEqual(["no turn.completed (the turn never finished)", "no tool.call", "an edit came without a diff"])
    expect(r.warnings).toContain("never reported status busy")
    expect(r.warnings).toContain("no usage.updated")
  })

  test("untitled tool calls and fatal errors fail", () => {
    const r = checkEventContract(
      [
        ...good.map((e) => (e.type === "tool.call" ? { ...e, data: { ...e.data, title: " " } } : e)),
        { type: "error", data: { message: "boom\nstack", fatal: true } },
      ],
      { tool: true },
    )
    expect(r.failures).toEqual(["fatal error: boom", "tool calls have no title"])
  })
})
