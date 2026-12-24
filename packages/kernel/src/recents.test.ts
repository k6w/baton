import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { recentProjects, touchRecentProject } from "./recents.ts"

const before = process.env.BATON_STATE_DIR
let dir = ""
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "baton-recents-"))
  process.env.BATON_STATE_DIR = join(dir, "state")
})
afterEach(() => {
  if (before === undefined) delete process.env.BATON_STATE_DIR
  else process.env.BATON_STATE_DIR = before
  rmSync(dir, { recursive: true, force: true })
})
const project = (name: string) => {
  const p = join(dir, name)
  mkdirSync(p, { recursive: true })
  return p
}

test("latest first, once each, without folders that are gone", () => {
  const [a, b, c] = [project("a"), project("b"), project("c")]
  touchRecentProject(a, 1)
  touchRecentProject(b, 2)
  touchRecentProject(c, 3)
  touchRecentProject(a, 4)
  rmSync(b, { recursive: true })
  expect(recentProjects()).toEqual([
    { root: a, openedAt: 4 },
    { root: c, openedAt: 3 },
  ])
})

test("an agent's worktree is not a project", () => {
  touchRecentProject(project(join("state", "worktrees", "app-1", "codex")))
  expect(recentProjects()).toEqual([])
})

test("a broken file counts as empty and is replaced", () => {
  const a = project("a")
  project("state")
  writeFileSync(join(dir, "state", "recent-projects.json"), "{oops")
  expect(recentProjects()).toEqual([])
  touchRecentProject(a, 1)
  expect(recentProjects().map((p) => p.root)).toEqual([a])
})
