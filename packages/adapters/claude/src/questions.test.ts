import { describe, expect, test } from "bun:test"
import { type AgentEvent, questionAnswer } from "@batonsh/protocol"
import { askUser, cancelQuestions, QUESTION_CANCELLED, QUESTION_DECLINED, type QuestionHost } from "./questions.ts"

const INPUT = {
  questions: [
    {
      question: "Which database?",
      header: "DB",
      options: [
        { label: "Postgres", description: "relational server" },
        { label: "SQLite", description: "a single file", preview: "db.sqlite" },
      ],
      multiSelect: false,
    },
    {
      question: "Which features?",
      header: "Features",
      options: [
        { label: "Auth", description: "" },
        { label: "Search", description: "" },
        { label: "Export", description: "" },
      ],
      multiSelect: true,
    },
  ],
}

function host() {
  const events: AgentEvent[] = []
  const h: QuestionHost = { emit: (e) => events.push(...e), pending: new Map() }
  return { h, events }
}

const requested = (events: AgentEvent[]) => {
  const e = events.find((x) => x.type === "question.requested")
  if (e?.type !== "question.requested") throw new Error("no question.requested")
  return e.data
}

describe("AskUserQuestion", () => {
  test("emits the questions and returns the answers in updatedInput", async () => {
    const { h, events } = host()
    const p = askUser(h, INPUT, "toolu_1", new AbortController().signal)
    const req = requested(events)
    expect(req.toolCallId).toBe("toolu_1")
    expect(req.questions).toHaveLength(2)
    expect(req.questions[0]!.options[1]).toEqual({ label: "SQLite", description: "a single file", preview: "db.sqlite" })
    const multi = req.questions[1]!
    h.pending.get(req.requestId)!.resolve({
      "Which database?": questionAnswer(req.questions[0]!, ["SQLite"]),
      // multiSelect: labels in option order, joined with ", "
      "Which features?": questionAnswer(multi, ["Export", "Auth"]),
      "Not asked": "dropped",
    })
    const r = await p
    expect(r.behavior).toBe("allow")
    if (r.behavior !== "allow") return
    expect(r.updatedInput).toEqual({ ...INPUT, answers: { "Which database?": "SQLite", "Which features?": "Auth, Export" } })
    expect(h.pending.size).toBe(0)
    // the daemon records the user's answer: the adapter adds no question.answered of its own
    expect(events.filter((e) => e.type === "question.answered")).toHaveLength(0)
  })

  test("Other: the user's own text is the answer (after any picked labels)", async () => {
    const { h, events } = host()
    const p = askUser(h, INPUT, undefined, new AbortController().signal)
    const req = requested(events)
    expect(req.toolCallId).toBeUndefined()
    h.pending.get(req.requestId)!.resolve({
      "Which database?": questionAnswer(req.questions[0]!, [], "  MySQL, we already run it "),
      "Which features?": questionAnswer(req.questions[1]!, ["Search"], "Billing"),
    })
    const r = await p
    expect(r.behavior === "allow" && r.updatedInput?.answers).toEqual({ "Which database?": "MySQL, we already run it", "Which features?": "Search, Billing" })
  })

  test("declined by the user: deny with a clear message, the turn goes on", async () => {
    const { h, events } = host()
    const p = askUser(h, INPUT, "t", new AbortController().signal)
    h.pending.get(requested(events).requestId)!.resolve(null)
    expect(await p).toEqual({ behavior: "deny", message: QUESTION_DECLINED })
  })

  test("abort → cancelled: deny + question.answered(cancelled)", async () => {
    const { h, events } = host()
    const ac = new AbortController()
    const p = askUser(h, INPUT, "t", ac.signal)
    ac.abort()
    const r = await p
    expect(r).toEqual({ behavior: "deny", message: QUESTION_CANCELLED, interrupt: true })
    const done = events.find((e) => e.type === "question.answered")
    expect(done?.type === "question.answered" && done.data).toMatchObject({ requestId: requested(events).requestId, by: "cancelled" })
    expect(h.pending.size).toBe(0)
  })

  test("cancelQuestions (interrupt / close) cancels every open question", async () => {
    const { h } = host()
    const p = askUser(h, INPUT, "t", new AbortController().signal)
    cancelQuestions(h)
    expect((await p).behavior).toBe("deny")
  })

  test("an already-aborted signal and an empty question list never wait", async () => {
    const { h, events } = host()
    const ac = new AbortController()
    ac.abort()
    expect((await askUser(h, INPUT, "t", ac.signal)).behavior).toBe("deny")
    expect((await askUser(h, { questions: [] }, "t", new AbortController().signal)).behavior).toBe("deny")
    expect(events.filter((e) => e.type === "question.requested")).toHaveLength(1)
  })
})
