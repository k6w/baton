import { expect, test } from "bun:test"
import { attentionItems, RunState, type SpecView } from "@batonsh/kernel"
import { loadTheme } from "@batonsh/themes"
import { SPEC_KEYS, specCard } from "./spec-card.ts"

const t = loadTheme("github-dark")
const rows = (s: SpecView, open: number[] = []) => specCard(s, { width: 80, theme: t, open: new Set(open) }).map((l) => l.map((x) => x.text).join(""))

const spec: SpecView = {
  specId: "spec_1",
  status: "proposed",
  markdown: "# Rate limiter\n\n## Acceptance criteria\n- the **6th** login in a minute gets 429\n",
  tests: [
    { path: "test/limit.test.ts", content: 'import { test, expect } from "bun:test"\ntest("6th login", () => {\n  expect(1).toBe(2)\n})\n' },
    { path: "test/reset.test.ts", content: "// reset\n" },
  ],
  command: "bun test test/limit",
  red: { status: "red", exitCode: 1, output: "1 fail\nerror: limit is not defined", note: "failed as expected (exit 1)" },
  ts: 1,
}

test("the card: red run, acceptance, the spec as Markdown, tests collapsed", () => {
  const r = rows(spec)
  expect(r[0]).toContain("red ✓")
  expect(r.some((l) => l.includes("error: limit is not defined"))).toBe(true)
  expect(r.some((l) => l.includes("Acceptance  bun test test/limit"))).toBe(true)
  // Markdown rendered: no literal ** markers
  expect(r.some((l) => l.includes("the 6th login in a minute gets 429"))).toBe(true)
  expect(r.join("\n")).not.toContain("**")
  expect(r).toContain("Tests (2)")
  expect(r.some((l) => l.startsWith("▸ 1 test/limit.test.ts") && l.includes("4 lines"))).toBe(true)
  expect(r.join("\n")).not.toContain("expect(1).toBe(2)")
  expect(SPEC_KEYS).toContain("request changes")
})

test("an opened test file is shown with line numbers and highlighting", () => {
  const card = specCard(spec, { width: 80, theme: t, open: new Set([0]) })
  const r = card.map((l) => l.map((x) => x.text).join(""))
  expect(r.some((l) => l.startsWith("▾ 1 test/limit.test.ts"))).toBe(true)
  const code = card.find((l) =>
    l
      .map((x) => x.text)
      .join("")
      .includes("expect(1).toBe(2)"),
  )!
  expect(code.map((x) => x.text).join("")).toMatch(/^\s+3 │ /)
  // highlighted: more than one colour on the import line
  const imp = card.find((l) =>
    l
      .map((x) => x.text)
      .join("")
      .includes("import {"),
  )!
  expect(new Set(imp.slice(1).map((x) => x.fg)).size).toBeGreaterThan(1)
  // the other file stays collapsed
  expect(r.join("\n")).not.toContain("// reset")
})

test("tests that already pass or fail for the wrong reason are flagged", () => {
  expect(rows({ ...spec, red: { status: "passed", exitCode: 0, note: "the tests PASS before any work" } })[0]).toContain("already PASS")
  const sus = rows({ ...spec, red: { status: "suspicious", exitCode: 127, note: "failed, but the command itself didn't run" } })
  expect(sus[0]).toContain("wrong reason")
  expect(sus[1]).toContain("the command itself didn't run")
})

test("a proposed spec is an inbox item until it is decided", () => {
  const run = new RunState()
  const ev = (data: Record<string, unknown>, seq: number) =>
    run.apply({ id: `e${seq}`, seq, runId: "r", ts: seq, type: "task.spec", data } as unknown as Parameters<RunState["apply"]>[0])
  ev({ specId: "s1", status: "proposed", markdown: spec.markdown, tests: spec.tests, command: spec.command, red: spec.red }, 1)
  const it = attentionItems(run).find((i) => i.kind === "spec")!
  expect(it.title).toBe("Spec proposed: Rate limiter — 2 test files")
  expect(it.detail).toContain("bun test test/limit")
  // ranks with approvals, before plans and problems
  expect(attentionItems(run)[0]?.kind).toBe("spec")
  ev({ specId: "s1", status: "approved", protected: ["SPEC.md", "test/limit.test.ts"] }, 2)
  expect(attentionItems(run).some((i) => i.kind === "spec")).toBe(false)
  // the approval keeps what the proposal brought
  expect(run.spec?.tests.length).toBe(2)
  expect(run.spec?.protected).toEqual(["SPEC.md", "test/limit.test.ts"])
})
