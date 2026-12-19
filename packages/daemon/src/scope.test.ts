import { describe, expect, test } from "bun:test"
import { matchGlob, outsideScope } from "./scope.ts"

/** A monorepo where every `packages/<x>` has a package.json. */
const packageRoot = (dir: string) => /^packages\/[^/]+/.exec(dir)?.[0] ?? ""
const edit = (path: string) => ({ path, isNew: false })
const add = (path: string) => ({ path, isNew: true })
const run = (files: { path: string; isNew: boolean }[], claims: string[], brief = "") => outsideScope({ files, claims, brief, packageRoot })

describe("outsideScope: what is really outside the claim", () => {
  test("files matching a claimed glob or path are inside", () => {
    expect(run([edit("src/ui/a.ts"), edit("docs/x.md")], ["src/ui/**"])).toEqual(["docs/x.md"])
    expect(run([edit("packages/kernel/src/project.ts")], ["packages/kernel/src/project.ts"])).toEqual([])
  })

  test("an existing file outside the claim is still flagged", () => {
    expect(run([edit("packages/kernel/src/config.ts")], ["packages/kernel/src/project.ts"])).toEqual(["packages/kernel/src/config.ts"])
  })

  test("a test / spec / bench / snapshot of a claimed file belongs to it (new or existing)", () => {
    const claim = ["packages/daemon/src/runtime.ts"]
    expect(run([add("packages/daemon/src/runtime.test.ts")], claim)).toEqual([])
    expect(run([edit("packages/daemon/src/runtime.test.ts")], claim)).toEqual([])
    expect(run([edit("packages/daemon/src/runtime.spec.tsx")], claim)).toEqual([])
    expect(run([edit("packages/daemon/bench/runtime.bench.ts")], claim)).toEqual([])
    expect(run([edit("packages/daemon/src/__tests__/runtime.ts")], claim)).toEqual([])
    expect(run([edit("packages/daemon/src/__snapshots__/runtime.test.ts.snap")], claim)).toEqual([])
    expect(run([edit("packages/daemon/test/fixtures/runtime.json")], claim)).toEqual([])
  })

  test("a test of an UNclaimed file is not covered by the stem rule", () => {
    expect(run([edit("packages/daemon/src/collab.test.ts")], ["packages/daemon/src/runtime.ts"])).toEqual(["packages/daemon/src/collab.test.ts"])
  })

  test("a test of a file the agent changed inside its claim belongs to it too", () => {
    expect(run([edit("src/ui/button.ts"), edit("tests/button.test.ts")], ["src/ui/**"])).toEqual([])
  })

  test("new files in a package where the agent has a claim are fine; existing ones there are not", () => {
    const claim = ["packages/tui/src/MessageInput.tsx"]
    expect(run([add("packages/tui/bench/stream.bench.tsx"), add("packages/tui/bench/events.ts")], claim)).toEqual([])
    expect(run([edit("packages/tui/src/other.ts")], claim)).toEqual(["packages/tui/src/other.ts"])
    expect(run([add("packages/kernel/src/new.ts")], claim)).toEqual(["packages/kernel/src/new.ts"])
  })

  test("new files next to a claim without a package: same directory only", () => {
    expect(run([add("src/ui/new.ts"), add("src/other/new.ts")], ["src/ui/button.ts"])).toEqual(["src/other/new.ts"])
  })

  test("a claim at the repository root doesn't excuse every new file", () => {
    expect(run([add("stray.ts")], ["README.md"])).toEqual(["stray.ts"])
  })

  test("lockfiles and generated files are never flagged", () => {
    const files = [
      "bun.lock",
      "package-lock.json",
      "pnpm-lock.yaml",
      "Cargo.lock",
      "yarn.lock",
      "dist/index.js",
      "packages/x/dist/a.js",
      "web/app.min.js",
      "a.tsbuildinfo",
      ".baton/notes.md",
    ].map(edit)
    expect(run(files, ["src/ui/**"])).toEqual([])
  })

  test("a file the task brief names is expected", () => {
    expect(run([edit("packages/kernel/src/config.ts")], ["src/ui/**"], "Add a key to packages/kernel/src/config.ts")).toEqual([])
    expect(run([edit("packages/kernel/src/config.ts")], ["src/ui/**"], "also touch config.ts for the default")).toEqual([])
    expect(run([edit("packages/kernel/src/settings.ts")], ["src/ui/**"], "also touch config.ts for the default")).toEqual(["packages/kernel/src/settings.ts"])
  })

  test("matchGlob keeps its meaning", () => {
    expect(matchGlob("src", "src/a.ts")).toBe(true)
    expect(matchGlob("src/**/*.ts", "src/a/b.ts")).toBe(true)
    expect(matchGlob("src/*.ts", "src/a/b.ts")).toBe(false)
  })
})
