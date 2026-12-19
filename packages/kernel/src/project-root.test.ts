import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findProjectRoot, isSamePath } from "./project"

let base: string
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "baton-root-")))
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const dir = (...p: string[]) => {
  const d = join(base, ...p)
  mkdirSync(d, { recursive: true })
  return d
}
const git = (d: string) => mkdirSync(join(d, ".git"), { recursive: true })
const gitFile = (d: string) => writeFileSync(join(d, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n")
const config = (d: string) => {
  mkdirSync(join(d, ".baton"), { recursive: true })
  writeFileSync(join(d, ".baton", "config.toml"), "")
}

describe("findProjectRoot", () => {
  test("starting at the repo root returns it", () => {
    const repo = dir("repo")
    git(repo)
    expect(findProjectRoot(repo, { home: base })).toBe(repo)
  })

  test("a subfolder of a repo resolves to the repo root", () => {
    const repo = dir("repo")
    git(repo)
    expect(findProjectRoot(dir("repo", "src", "deep"), { home: base })).toBe(repo)
  })

  test(".git as a file (worktree/submodule) counts as a marker", () => {
    const wt = dir("wt")
    gitFile(wt)
    expect(findProjectRoot(dir("wt", "pkg"), { home: base })).toBe(wt)
  })

  test("a baton config in the project root is found from a subfolder", () => {
    const p = dir("proj")
    config(p)
    expect(findProjectRoot(dir("proj", "a"), { home: base })).toBe(p)
  })

  test("a state.db without config.toml still marks a project", () => {
    const p = dir("proj")
    mkdirSync(join(p, ".baton"))
    writeFileSync(join(p, ".baton", "state.db"), "")
    expect(findProjectRoot(dir("proj", "a"), { home: base })).toBe(p)
  })

  test("the nearest marker wins: a nearer git repo beats a farther baton config", () => {
    const mono = dir("mono")
    config(mono)
    const inner = dir("mono", "services", "api")
    git(inner)
    expect(findProjectRoot(dir("mono", "services", "api", "src"), { home: base })).toBe(inner)
  })

  test("the nearest marker wins: a nearer baton config beats a farther git repo", () => {
    const repo = dir("repo")
    git(repo)
    const sub = dir("repo", "tool")
    config(sub)
    expect(findProjectRoot(dir("repo", "tool", "x"), { home: base })).toBe(sub)
  })

  test("a folder with no markers anywhere is used as is", () => {
    const d = dir("loose", "folder")
    expect(findProjectRoot(d, { home: base })).toBe(d)
  })

  test("a stray config in the home directory does not capture projects below it", () => {
    const home = dir("home")
    config(home)
    const noGit = dir("home", "scratch")
    expect(findProjectRoot(noGit, { home })).toBe(noGit)
    const repo = dir("home", "code", "app")
    git(repo)
    expect(findProjectRoot(dir("home", "code", "app", "src"), { home })).toBe(repo)
  })

  test("a dotfiles repo at the home directory is not chosen when walking up", () => {
    const home = dir("home")
    git(home)
    const d = dir("home", "notes")
    expect(findProjectRoot(d, { home })).toBe(d)
  })

  test("starting in the home directory itself uses it", () => {
    const home = dir("home")
    git(home)
    expect(findProjectRoot(home, { home })).toBe(home)
  })

  test("the filesystem root is never chosen by walking up", () => {
    // a start with no markers anywhere above falls back to start, never to "/"
    const d = dir("x")
    expect(findProjectRoot(d, { home: "/nonexistent-home" })).toBe(d)
  })
})

describe("isSamePath", () => {
  test("posix paths compare case-sensitively", () => {
    expect(isSamePath("/Users/Me", "/Users/me", "linux")).toBe(false)
    expect(isSamePath("/Users/me/", "/Users/me", "linux")).toBe(true)
  })
  test("windows paths ignore case and slash direction", () => {
    expect(isSamePath("C:\\Users\\Me", "c:/users/me", "win32")).toBe(true)
    expect(isSamePath("C:\\Users\\Me", "D:\\Users\\Me", "win32")).toBe(false)
  })
})
