/**
 * The answering state of a question card (an agent's multiple-choice questions to the user), kept
 * apart from drawing so the keys can be tested. Rows of a question: its options, then "Other…"
 * (free text). Single choice: one pick (an option or Other) · multiSelect: any options, plus text.
 */
import { type Question, questionAnswer } from "@batonsh/protocol"

export interface QuestionDraft {
  /** Picked option labels (single choice: at most one). */
  picked: string[]
  /** "Other…" text. Single choice: the answer when `other` is picked. */
  text: string
  /** Single choice: Other is the pick. */
  other: boolean
}

export interface QuestionForm {
  questions: Question[]
  drafts: QuestionDraft[]
  /** Which question is shown. */
  tab: number
  /** Row under the cursor (options…, Other). */
  row: number
}

export type FormAction =
  | { kind: "none" }
  /** Every question has an answer: send these. */
  | { kind: "submit"; answers: Record<string, string> }
  /** The user declines to answer. */
  | { kind: "decline" }
  | { kind: "missing"; header: string }

export function newForm(questions: Question[]): QuestionForm {
  return { questions, drafts: questions.map(() => ({ picked: [], text: "", other: false })), tab: 0, row: 0 }
}

const otherRow = (q: Question) => q.options.length

/** This question's answer as it would be sent ("" = not answered yet). */
export function draftAnswer(q: Question, d: QuestionDraft): string {
  if (q.multiSelect) return questionAnswer(q, d.picked, d.text)
  if (d.other) return d.text.trim()
  return d.picked[0] ?? ""
}

export function answersOf(f: QuestionForm): Record<string, string> {
  const out: Record<string, string> = {}
  f.questions.forEach((q, i) => {
    const a = draftAnswer(q, f.drafts[i]!)
    if (a) out[q.question] = a
  })
  return out
}

/** Is the row picked (drawn as ● / [x])? */
export function isPicked(f: QuestionForm, row: number, tab = f.tab): boolean {
  const q = f.questions[tab]!
  const d = f.drafts[tab]!
  if (row === otherRow(q)) return q.multiSelect ? !!d.text.trim() : d.other
  return d.picked.includes(q.options[row]!.label)
}

/** Pick / toggle a row (Other: picks it; its text is typed). */
function toggle(f: QuestionForm, row: number): void {
  const q = f.questions[f.tab]!
  const d = f.drafts[f.tab]!
  if (row === otherRow(q)) {
    if (!q.multiSelect) {
      d.other = true
      d.picked = []
    }
    return
  }
  const label = q.options[row]!.label
  if (q.multiSelect) d.picked = d.picked.includes(label) ? d.picked.filter((l) => l !== label) : [...d.picked, label]
  else {
    d.picked = [label]
    d.other = false
  }
}

/** Enter: on to the next unanswered question, or submit when all are answered. */
function advance(f: QuestionForm): FormAction {
  const answers = answersOf(f)
  const open = f.questions.map((q, i) => (answers[q.question] ? -1 : i)).filter((i) => i >= 0)
  if (!open.length) return { kind: "submit", answers }
  const cur = f.questions[f.tab]!
  if (!answers[cur.question]) return { kind: "missing", header: cur.header || cur.question }
  // this one is answered: on to the next one still open
  f.tab = open.find((i) => i > f.tab) ?? open[0]!
  f.row = 0
  return { kind: "none" }
}

/**
 * Apply a key. `key`: "up" "down" "left" "right" "tab" "shift+tab" "space" "return" "backspace"
 * "ctrl+d" (decline), a digit, or `ch` = a printable character typed on the Other row.
 * Mutates `f`; returns what the caller has to do.
 */
export function formKey(f: QuestionForm, key: string, ch?: string): FormAction {
  const q = f.questions[f.tab]!
  const d = f.drafts[f.tab]!
  const rows = q.options.length + 1
  const onOther = f.row === otherRow(q)
  switch (key) {
    case "ctrl+d":
      return { kind: "decline" }
    case "up":
      f.row = (f.row - 1 + rows) % rows
      return { kind: "none" }
    case "down":
      f.row = (f.row + 1) % rows
      return { kind: "none" }
    case "tab":
    case "right":
      if (key === "right" && onOther) return { kind: "none" }
      f.tab = (f.tab + 1) % f.questions.length
      f.row = 0
      return { kind: "none" }
    case "shift+tab":
    case "left":
      if (key === "left" && onOther) return { kind: "none" }
      f.tab = (f.tab - 1 + f.questions.length) % f.questions.length
      f.row = 0
      return { kind: "none" }
    case "return":
    case "enter":
      // single choice: Enter on an option picks it on the way
      if (!q.multiSelect && !onOther) toggle(f, f.row)
      return advance(f)
    case "backspace":
      if (onOther) d.text = d.text.slice(0, -1)
      return { kind: "none" }
    case "space":
      if (onOther) return type(f, " ")
      toggle(f, f.row)
      return { kind: "none" }
  }
  // digits pick a row (1-based; the last one is Other) — unless you're typing your own answer
  if (/^[1-9]$/.test(key) && !onOther) {
    const r = Number(key) - 1
    if (r < rows) {
      f.row = r
      toggle(f, r)
    }
    return { kind: "none" }
  }
  if (onOther && ch && ch.length === 1 && ch >= " ") return type(f, ch)
  return { kind: "none" }
}

function type(f: QuestionForm, ch: string): FormAction {
  const q = f.questions[f.tab]!
  const d = f.drafts[f.tab]!
  d.text += ch
  if (!q.multiSelect) {
    d.other = true
    d.picked = []
  }
  return { kind: "none" }
}
