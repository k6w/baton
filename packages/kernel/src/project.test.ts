import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findProjectRoot } from "./project.ts"

describe("findProjectRoot", () => {
  const make = () => mkdtempSync(join(tmpdir(), "baton-root-"))
  const batonDir = (dir: string) => {
    mkdirSync(join(dir, ".baton"), { recursive: true })
    writeFileSync(join(dir, ".baton", "config.toml"), "")
  }

  test("a git repo below a stray .baton/ (e.g. in the home folder) wins", () => {
    const home = make()
    batonDir(home)
    const repo = join(home, "Desktop", "baton")
    mkdirSync(join(repo, ".git"), { recursive: true })
    mkdirSync(join(repo, "packages", "x"), { recursive: true })
    expect(findProjectRoot(repo)).toBe(repo)
    expect(findProjectRoot(join(repo, "packages", "x"))).toBe(repo)
  })

  test("a .baton/ at the repo root is found from a subfolder", () => {
    const repo = make()
    batonDir(repo)
    mkdirSync(join(repo, ".git"))
    mkdirSync(join(repo, "src", "deep"), { recursive: true })
    expect(findProjectRoot(join(repo, "src", "deep"))).toBe(repo)
  })

  test("a worktree (.git file) counts as a repo", () => {
    const outer = make()
    batonDir(outer)
    const wt = join(outer, "wt")
    mkdirSync(wt)
    writeFileSync(join(wt, ".git"), "gitdir: elsewhere\n")
    expect(findProjectRoot(wt)).toBe(wt)
  })

})
