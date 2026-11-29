import { expect, test } from "bun:test"
import { RunState } from "@batonsh/kernel"
import { globMatch, radarFiles, radarSummary, radarTree } from "./radar.ts"
import { T0, teamRun } from "./team-fixture.ts"

/** The run before the merges (conflict predictions still standing). */
function state() {
  const st = new RunState()
  for (const e of teamRun()) if (e.ts < T0 + 50_000) st.apply(e)
  return st
}

test("globMatch: segments, depth, plain prefixes", () => {
  expect(globMatch("src/login/**", "src/login/form.tsx")).toBe(true)
  expect(globMatch("src/*.ts", "src/a/b.ts")).toBe(false)
  expect(globMatch("src/api", "src/api/x.ts")).toBe(true)
  expect(globMatch("./README.md", "README.md")).toBe(true)
})

test("heat: predicted conflict and double edits are overlap; claims count", () => {
  const files = radarFiles(state().workspaces)
  const by = new Map(files.map((f) => [f.path, f]))
  expect(by.get("src/api/routes.ts")).toMatchObject({ heat: "overlap", editors: ["a1", "a2"], conflicts: ["a1", "a2"], added: 15 })
  expect(by.get("src/api/login.ts")).toMatchObject({ heat: "owned", editors: ["a2"] })
  expect(by.get("src/login/form.tsx")).toMatchObject({ editors: ["a1"], claimers: ["a1"], heat: "owned" })
  expect(radarSummary(files)).toEqual({ files: 3, contended: 0, overlap: 1 })
})

test("contended: one edits, another claims; unmatched claims stay as globs", () => {
  const ws = new Map([
    ["x", { mode: "worktree" as const, path: "/x", files: [{ path: "a/b.ts", added: 1, removed: 0 }], added: 1, removed: 0, conflicts: [], leases: [] }],
    [
      "y",
      {
        mode: "worktree" as const,
        path: "/y",
        files: [],
        added: 0,
        removed: 0,
        conflicts: [],
        leases: [{ leaseId: "l", globs: ["a/**", "docs/**"], exclusive: false }],
      },
    ],
  ])
  const files = radarFiles(ws)
  expect(files.map((f) => [f.path, f.heat])).toEqual([
    ["a/b.ts", "contended"],
    ["docs/**", "owned"],
  ])
})

test("tree: dirs first, single-child chains joined, worst heat bubbles up, collapse", () => {
  const files = radarFiles(state().workspaces)
  const tree = radarTree(files)
  expect(tree.map((n) => `${"  ".repeat(n.depth)}${n.name}${n.dir ? "/" : ""} ${n.heat} ${n.agents.join(",")}`)).toMatchSnapshot()
  expect(tree[0]).toMatchObject({ name: "src", dir: true, heat: "overlap", agents: ["a1", "a2"] })
  const folded = radarTree(files, new Set(["src/api"]))
  expect(folded.some((n) => n.path === "src/api/login.ts")).toBe(false)
  expect(folded.some((n) => n.path === "src/api" && n.dir)).toBe(true)
})
