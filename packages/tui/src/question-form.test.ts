import { expect, test } from "bun:test"
import type { Question } from "@batonsh/protocol"
import { answersOf, formKey, isPicked, newForm } from "./question-form.ts"

const QS: Question[] = [
  {
    question: "Which database?",
    header: "DB",
    options: [
      { label: "Postgres", description: "" },
      { label: "SQLite", description: "" },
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
]

const typeText = (f: ReturnType<typeof newForm>, text: string) => {
  for (const ch of text) formKey(f, ch === " " ? "space" : ch, ch)
}

test("number keys pick, Enter moves on, then sends every answer", () => {
  const f = newForm(QS)
  formKey(f, "2")
  expect(isPicked(f, 1)).toBe(true)
  expect(formKey(f, "return")).toEqual({ kind: "none" })
  expect(f.tab).toBe(1)
  // multiSelect: space / digits toggle; labels are sent in option order
  formKey(f, "3")
  formKey(f, "1")
  formKey(f, "down") // row 1
  formKey(f, "space")
  formKey(f, "space") // toggled off again
  expect(formKey(f, "return")).toEqual({ kind: "submit", answers: { "Which database?": "SQLite", "Which features?": "Auth, Export" } })
})

test("Enter on a single-choice option picks it; arrows wrap; an unanswered question is reported", () => {
  const f = newForm([QS[0]!])
  formKey(f, "up") // wraps to Other
  expect(f.row).toBe(2)
  formKey(f, "down")
  expect(formKey(f, "return")).toEqual({ kind: "submit", answers: { "Which database?": "Postgres" } })
  const g = newForm(QS)
  formKey(g, "tab")
  expect(formKey(g, "return")).toEqual({ kind: "missing", header: "Features" })
})

test("Other: typed text is the answer (single) or added after the picks (multi)", () => {
  const f = newForm(QS)
  formKey(f, "1")
  formKey(f, "3") // Other row (single choice: replaces the pick)
  typeText(f, "MySQL 8")
  formKey(f, "backspace")
  formKey(f, "backspace")
  expect(isPicked(f, 0)).toBe(false)
  expect(answersOf(f)).toEqual({ "Which database?": "MySQL" })
  // digits typed on the Other row are text, not picks
  typeText(f, " 8")
  expect(answersOf(f)["Which database?"]).toBe("MySQL 8")
  formKey(f, "tab")
  formKey(f, "2")
  formKey(f, "up")
  formKey(f, "up") // Other (row 3)
  expect(f.row).toBe(3)
  typeText(f, "Billing")
  expect(formKey(f, "return")).toEqual({ kind: "submit", answers: { "Which database?": "MySQL 8", "Which features?": "Search, Billing" } })
})

test("ctrl+d declines", () => {
  expect(formKey(newForm(QS), "ctrl+d")).toEqual({ kind: "decline" })
})
