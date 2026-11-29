import { describe, expect, test } from "bun:test"
import { parseArgs } from "./test-flaky.ts"
import {
  classify,
  emptyHistory,
  failingFiles,
  frequentlyFlaky,
  parseFailures,
  parseHistory,
  recordRun,
  renderMarkdown,
  renderSummary,
} from "./test-flaky-lib.ts"

const BUN_OUTPUT = `bun test v1.3.14 (abc)

packages\\collab\\src\\collab.test.ts:
(pass) collab > ok [0.10ms]
error: Test "changes are tracked" timed out after 5000ms
(fail) collab > changes are tracked [5001.20ms]

packages/git/src/git.test.ts:
\x1b[31m(fail)\x1b[0m index.lock [12.00ms]
(pass) other [1ms]
(fail) shell > !!command [5.00s]

 3 fail
Ran 5 tests across 2 files.
`

describe("parseFailures", () => {
  test("reads bun (fail) lines with their file", () => {
    expect(parseFailures(BUN_OUTPUT)).toEqual([
      { file: "packages\\collab\\src\\collab.test.ts", name: "collab > changes are tracked" },
      { file: "packages/git/src/git.test.ts", name: "index.lock" },
      { file: "packages/git/src/git.test.ts", name: "shell > !!command" },
    ])
  })
  test("counts a repeated recap once", () => {
    const out = "a.test.ts:\n(fail) x [1ms]\n\n1 tests failed:\n(fail) x [1ms]\n"
    expect(parseFailures(out)).toHaveLength(1)
  })
  test("GitHub Actions groups: the file is read without ::group::, and a recap after a later file isn't credited to it", () => {
    const out = [
      "::group::packages/protocol/src/util/windows-hide.test.ts:",
      "(fail) every spawn sets windowsHide [13.00ms]",
      "::endgroup::",
      "::group::packages/adapters/opencode/src/translate.test.ts:",
      "(pass) translates [1.00ms]",
      "::endgroup::",
      "(fail) every spawn sets windowsHide [13.00ms]",
    ].join("\n")
    expect(parseFailures(out)).toEqual([{ file: "packages/protocol/src/util/windows-hide.test.ts", name: "every spawn sets windowsHide" }])
  })
  test("reads TAP output without files", () => {
    expect(parseFailures("ok 1 - fine\nnot ok 2 - broken thing\nnot ok 3 slow # TODO\n")).toEqual([{ name: "broken thing" }, { name: "slow" }])
  })
  test("clean output has no failures", () => {
    expect(parseFailures("(pass) a [1ms]\n 1 pass\n 0 fail\n")).toEqual([])
  })
  test("failingFiles is distinct and ordered", () => {
    expect(failingFiles(parseFailures(BUN_OUTPUT))).toEqual(["packages\\collab\\src\\collab.test.ts", "packages/git/src/git.test.ts"])
  })
})

describe("classify", () => {
  const initial = parseFailures(BUN_OUTPUT)
  const rerunFiles = ["packages/collab/src/collab.test.ts", "packages/git/src/git.test.ts"]
  test("passes alone is FLAKY, fails alone is FAILING, paths compare across separators", () => {
    const r = classify(initial, [{ file: "packages/git/src/git.test.ts", name: "index.lock" }], rerunFiles)
    expect(r.map((x) => [x.name, x.verdict])).toEqual([
      ["collab > changes are tracked", "FLAKY"],
      ["index.lock", "FAILING"],
      ["shell > !!command", "FLAKY"],
    ])
  })
  test("a failure whose file was not rerun is FAILING", () => {
    expect(classify([{ file: "z.test.ts", name: "t" }], [], ["a.test.ts"])[0]?.verdict).toBe("FAILING")
    expect(classify([{ name: "t" }], [], ["a.test.ts"])[0]?.verdict).toBe("FAILING")
  })
  test("a whole-command rerun judges failures without a file", () => {
    expect(classify([{ name: "t" }], [], [""])[0]?.verdict).toBe("FLAKY")
  })
})

describe("history", () => {
  test("counts only flaky tests and lists the frequent ones", () => {
    let h = emptyHistory()
    const flaky = [{ file: "a.test.ts", name: "t1", verdict: "FLAKY" as const }]
    h = recordRun(h, [...flaky, { name: "real", verdict: "FAILING" }], "2026-01-01T00:00:00Z")
    expect(frequentlyFlaky(h)).toEqual([])
    h = recordRun(h, flaky, "2026-01-02T00:00:00Z")
    const f = frequentlyFlaky(h)
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ name: "t1", count: 2, firstSeen: "2026-01-01T00:00:00Z", lastSeen: "2026-01-02T00:00:00Z" })
    expect(h.runs).toBe(2)
  })
  test("parseHistory tolerates garbage", () => {
    expect(parseHistory("not json")).toEqual(emptyHistory())
    expect(parseHistory('{"runs":3,"tests":{}}').runs).toBe(3)
  })
})

describe("rendering and args", () => {
  const results = [
    { file: "a.test.ts", name: "p|q", verdict: "FLAKY" as const },
    { name: "boom", verdict: "FAILING" as const },
  ]
  test("summary and markdown name both verdicts", () => {
    const s = renderSummary(results, [])
    expect(s).toContain("FAILING  boom")
    expect(s).toContain("FLAKY    a.test.ts > p|q")
    expect(s).toContain("1 failing, 1 flaky")
    expect(renderMarkdown(results, [])).toContain("p\\|q")
    expect(renderMarkdown([], [])).toContain("No failures")
  })
  test("own flags are removed from the bun test passthrough", () => {
    const o = parseArgs(["packages/kernel", "--strict", "--report", "r.json", "--reruns", "3", "--cmd", "x", "--rerun", "y {file}", "-t", "foo"])
    expect(o).toMatchObject({ strict: true, report: "r.json", reruns: 3, cmd: "x", rerun: "y {file}" })
    expect(o.passthrough).toEqual(["packages/kernel", "-t", "foo"])
  })
})
