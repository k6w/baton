import "./testing/env.ts"
import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { SessionConfig } from "@batonsh/protocol"
import { type Harness, startHarness, tempWorkspace } from "../../testkit/src/index.ts"
import { nativeAdapter } from "./index.ts"
import { systemPrompt } from "./prompt.ts"
import { skillsPrompt } from "./session-tools.ts"
import { contentText, type FakeLLM, type FakeScript, fakeLLM } from "./testing/fake-llm.ts"
import { fakeMcp } from "./testing/fake-mcp.ts"
import { applyEdit } from "./tools.ts"

const servers: { stop(): void }[] = []
afterAll(() => {
  for (const s of servers) s.stop()
})

function llm(script: FakeScript): FakeLLM {
  const s = fakeLLM(script)
  servers.push(s)
  return s
}

async function start(fake: FakeLLM, cfg: Partial<SessionConfig> & { cwd: string }): Promise<Harness> {
  return startHarness(nativeAdapter, {
    model: "gpt-4o-mini",
    provider: { id: "fake", kind: "openai-compatible", baseUrl: fake.baseUrl, apiKey: "test-key" },
    approval: "yolo",
    ...cfg,
  })
}

const toolResults = (fake: FakeLLM, i: number) =>
  (fake.requests[i]?.body.messages ?? [])
    .filter((m) => m.role === "tool")
    .map((m) => contentText(m.content))
    .join("\n")
const systemText = (fake: FakeLLM) => contentText(fake.requests[0]?.body.messages[0]?.content)
const toolNames = (fake: FakeLLM) => fake.requests[0]?.body.tools?.map((t) => t.function.name) ?? []

describe("multi_edit", () => {
  test("applies edits in order, all or nothing", async () => {
    const fake = llm([
      {
        toolCalls: [
          {
            name: "multi_edit",
            args: {
              path: "a.ts",
              edits: [
                { old_string: "one", new_string: "uno" },
                { old_string: "uno two", new_string: "uno dos" },
              ],
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            name: "multi_edit",
            args: {
              path: "a.ts",
              edits: [
                { old_string: "dos", new_string: "2" },
                { old_string: "missing", new_string: "x" },
              ],
            },
          },
        ],
      },
      { text: "done" },
    ])
    const cwd = tempWorkspace({ "a.ts": "one two three\n" })
    const h = await start(fake, { cwd })
    try {
      await h.session.prompt({ text: "edit" })
      await h.waitTurn(10_000)
      expect(readFileSync(join(cwd, "a.ts"), "utf8")).toBe("uno dos three\n")
      expect(toolResults(fake, 1)).toContain("2 replacements")
      expect(toolResults(fake, 2)).toContain("Edit 2 of 2 failed, nothing was written")
      const diffs = h
        .ofType("tool.update")
        .flatMap((e) => e.data.content ?? [])
        .filter((c) => c.type === "diff")
      expect(diffs).toHaveLength(1)
    } finally {
      await h.close()
    }
  })

  test("applyEdit: uniqueness, replace_all, whitespace hint", () => {
    expect(applyEdit("a a", { old_string: "a", new_string: "b" }, "f")).toMatchObject({ summary: "Ambiguous match" })
    expect(applyEdit("a a", { old_string: "a", new_string: "b", replace_all: true }, "f")).toEqual({ text: "b b", count: 2 })
    const miss = applyEdit("if (x) {\n    y()\n}", { old_string: "if (x) {\n  y()", new_string: "z" }, "f")
    expect("error" in miss && miss.error).toContain("whitespace")
  })
})

describe("todo_write", () => {
  test("emits plan.updated with the whole list and tells the model the progress", async () => {
    const todos = [
      { content: "Read the code", status: "completed" },
      { content: "Write the fix", status: "in_progress", priority: "high" },
      { content: "Run the tests", status: "pending" },
    ]
    const fake = llm([{ toolCalls: [{ name: "todo_write", args: { todos } }] }, { text: "ok" }])
    const h = await start(fake, { cwd: tempWorkspace(), approval: "ask" })
    try {
      await h.session.prompt({ text: "plan it" })
      await h.waitTurn(10_000)
      const plan = h.ofType("plan.updated")
      expect(plan).toHaveLength(1)
      expect(plan[0]?.data.entries).toEqual(todos as never)
      expect(h.ofType("permission.requested")).toHaveLength(0)
      expect(toolResults(fake, 1)).toContain("1/3 done")
      expect(h.ofType("tool.call")[0]?.data).toMatchObject({ kind: "think", title: "Todos(1/3)" })
    } finally {
      await h.close()
    }
  })
})

test("resume re-shows the todo list and keeps counting usage", async () => {
  const fake = llm([
    { toolCalls: [{ name: "todo_write", args: { todos: [{ content: "step one", status: "in_progress" }] } }], usage: { prompt: 100, completion: 10 } },
    { text: "ok", usage: { prompt: 100, completion: 10 } },
    { text: "again", usage: { prompt: 50, completion: 5 } },
  ])
  const cwd = tempWorkspace()
  const h1 = await start(fake, { cwd })
  await h1.session.prompt({ text: "plan" })
  await h1.waitTurn(10_000)
  const id = h1.session.resumeId() as string
  await h1.close()
  const h2 = await start(fake, { cwd, resumeId: id })
  try {
    const plan = await h2.waitFor("plan.updated", undefined, 5000)
    expect(plan.data.entries).toEqual([{ content: "step one", status: "in_progress" }])
    await h2.session.prompt({ text: "more" })
    await h2.waitTurn(10_000)
    expect(h2.ofType("usage.updated").at(-1)?.data).toMatchObject({ input: 250, output: 25 })
  } finally {
    await h2.close()
  }
})

describe("ask_user", () => {
  const ask = {
    questions: [{ question: "Which database?", header: "DB", options: [{ label: "Postgres" }, { label: "SQLite", description: "file based" }] }],
  }

  test("question.requested → answerQuestion → the answer reaches the model", async () => {
    const fake = llm([{ toolCalls: [{ name: "ask_user", args: ask }] }, { text: "Using SQLite." }])
    const h = await start(fake, { cwd: tempWorkspace() })
    try {
      await h.session.prompt({ text: "set up storage" })
      const q = await h.waitFor("question.requested", undefined, 10_000)
      expect(q.data.questions[0]).toMatchObject({ question: "Which database?", header: "DB", multiSelect: false })
      expect(q.data.questions[0]?.options[1]).toEqual({ label: "SQLite", description: "file based" })
      expect(q.data.toolCallId).toBe(h.ofType("tool.call")[0]?.data.toolCallId as string)
      await h.session.answerQuestion?.(q.data.requestId, { "Which database?": "SQLite" })
      await h.waitTurn(10_000)
      expect(toolResults(fake, 1)).toContain("A: SQLite")
    } finally {
      await h.close()
    }
  })

  test("declined → the model is told not to ask again; interrupt cancels an open question", async () => {
    const fake = llm([{ toolCalls: [{ name: "ask_user", args: ask }] }, { text: "ok" }, { toolCalls: [{ name: "ask_user", args: ask }] }])
    const h = await start(fake, { cwd: tempWorkspace() })
    try {
      await h.session.prompt({ text: "a" })
      const q = await h.waitFor("question.requested", undefined, 10_000)
      await h.session.answerQuestion?.(q.data.requestId, null)
      await h.waitTurn(10_000)
      expect(toolResults(fake, 1)).toContain("declined")

      await h.session.prompt({ text: "b" })
      await h.waitFor("question.requested", (e) => e.data.requestId !== q.data.requestId, 10_000)
      await h.session.interrupt()
      await h.waitFor("turn.interrupted", undefined, 10_000)
      expect(h.ofType("question.answered").map((e) => e.data.by)).toEqual(["cancelled"])
    } finally {
      await h.close()
    }
  })
})

describe("skills", () => {
  function withSkill(): string {
    const cwd = tempWorkspace()
    const dir = join(cwd, ".baton", "skills", "house-style")
    mkdirSync(join(dir, "references"), { recursive: true })
    writeFileSync(join(dir, "SKILL.md"), "---\nname: house-style\ndescription: How we write code here.\n---\nUse tabs.\n")
    writeFileSync(join(dir, "references", "naming.md"), "camelCase everywhere\n")
    return cwd
  }

  test("standalone: the catalog is in the system prompt; load_skill reads SKILL.md and its files", async () => {
    const fake = llm([
      {
        toolCalls: [
          { name: "load_skill", args: { name: "house-style" } },
          { name: "load_skill", args: { name: "house-style/references/naming.md" } },
        ],
      },
      {
        toolCalls: [
          { name: "load_skill", args: { name: "debugging" } },
          { name: "load_skill", args: { name: "nope" } },
        ],
      },
      { text: "ok" },
    ])
    const h = await start(fake, { cwd: withSkill(), options: { skills: ["house-style"] } })
    try {
      await h.session.prompt({ text: "go" })
      await h.waitTurn(10_000)
      const sys = systemText(fake)
      expect(sys).toContain("Assigned to you (load these before you start):\n- house-style: How we write code here.")
      expect(sys).toContain("- debugging:") // a built-in skill
      expect(toolNames(fake)).toContain("load_skill")
      const first = toolResults(fake, 1)
      expect(first).toContain("Use tabs.")
      expect(first).toContain("references/naming.md")
      expect(first).toContain("camelCase everywhere")
      const second = toolResults(fake, 2)
      expect(second).toContain("# Skill: debugging")
      expect(second).toContain('No skill "nope"')
    } finally {
      await h.close()
    }
  })

  test("on Baton's bus, its load_skill is used; a bus without one means skills are off", async () => {
    const bus = fakeMcp({ skills: true })
    const plain = fakeMcp()
    servers.push(bus, plain)
    const fake = llm([{ toolCalls: [{ name: "load_skill", args: { name: "house-style" } }] }, { text: "ok" }])
    const h = await start(fake, { cwd: withSkill(), mcpServers: [{ name: "baton", url: bus.url }] })
    try {
      await h.session.prompt({ text: "go" })
      await h.waitTurn(10_000)
      expect(toolNames(fake).filter((n) => n.includes("load_skill"))).toEqual(["load_skill"])
      expect(bus.calls.map((c) => c.tool)).toEqual(["load_skill"])
      expect(toolResults(fake, 1)).toContain("bus skill house-style")
      expect(systemText(fake)).toContain("- house-style: How we write code here.")
    } finally {
      await h.close()
    }

    const fake2 = llm([{ text: "ok" }])
    const h2 = await start(fake2, { cwd: withSkill(), mcpServers: [{ name: "baton", url: plain.url }] })
    try {
      await h2.session.prompt({ text: "go" })
      await h2.waitTurn(10_000)
      expect(toolNames(fake2)).not.toContain("load_skill")
      expect(systemText(fake2)).not.toContain("# Skills")
    } finally {
      await h2.close()
    }
  })

  test("skillsPrompt caps the list and puts assigned skills first", () => {
    const cat = new Map(["a", "b", "c"].map((n) => [n, { name: n, description: `skill ${n}`, dir: `builtin:${n}`, source: "builtin" as const }]))
    const p = skillsPrompt(cat, ["c"], 2) as string
    expect(p.indexOf("- c:")).toBeLessThan(p.indexOf("- a:"))
    expect(p).not.toContain("- b:")
    expect(skillsPrompt(new Map(), [])).toBeUndefined()
  })
})

describe("system prompt", () => {
  test("coding rules always; team etiquette only with the bus tools that exist", () => {
    const solo = systemPrompt({ cwd: "/w", tools: ["read_file", "edit_file"] })
    expect(solo).toContain("Read a file before you edit it")
    expect(solo).toContain("how you verified it")
    expect(solo).not.toContain("Baton team")
    const team = systemPrompt({ cwd: "/w", tools: ["read_file", "claim_files", "send_message"] })
    expect(team).toContain("# Working on a Baton team")
    expect(team).toContain("claim_files")
    expect(team).not.toContain("report_progress")
  })
})
