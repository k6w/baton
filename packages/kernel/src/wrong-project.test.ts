import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { detectWrongProject, ignoreWrongProject, type ProjectProbe, wrongProjectText, wrongProjectWarning } from "./wrong-project.ts"

const H = resolve("/u/me")
const p = (...s: string[]) => join(H, ...s)

/** A fake file system: `dirs` are folders, the ones in `repos` are git repos. */
function fake(dirs: string[], repos: string[]): ProjectProbe {
  const all = dirs.map((d) => resolve(d))
  const r = new Set(repos.map((d) => resolve(d)))
  return {
    isRepo: (d) => r.has(resolve(d)),
    children: (d) => all.filter((x) => resolve(x, "..") === resolve(d) && x !== resolve(d)).map((x) => x.slice(resolve(d).length + 1)),
  }
}

test("the home folder is the wrong project; the repo the user launched in is the guess", () => {
  const probe = fake([p("app"), p("app", "src"), p("site"), p("Downloads")], [p("app"), p("site")])
  const w = detectWrongProject({ root: H, home: H, cwd: p("app", "src"), probe })
  expect(w?.reason).toBe("home")
  expect(w?.guess).toBe(p("app"))
  expect(w?.repos).toEqual([p("app"), p("site")])
  expect(wrongProjectText(w!)).toContain("your home folder")
})

test("home with one repo below guesses it; with several and no launch repo there is no guess", () => {
  expect(detectWrongProject({ root: H, home: H, cwd: H, probe: fake([p("app"), p("docs")], [p("app")]) })?.guess).toBe(p("app"))
  const w = detectWrongProject({ root: H, home: H, cwd: H, probe: fake([p("a"), p("b")], [p("a"), p("b")]) })
  expect(w?.reason).toBe("home")
  expect(w?.guess).toBeUndefined()
})

test("a plain folder whose launch folder or single child is a repo", () => {
  const root = p("work")
  const launched = detectWrongProject({
    root,
    home: H,
    cwd: p("work", "api", "lib"),
    probe: fake([p("work", "api"), p("work", "api", "lib")], [p("work", "api")]),
  })
  expect(launched).toMatchObject({ reason: "not-repo", guess: p("work", "api") })
  const child = detectWrongProject({ root, home: H, cwd: root, probe: fake([p("work", "api"), p("work", "notes")], [p("work", "api")]) })
  expect(child).toMatchObject({ reason: "not-repo", guess: p("work", "api") })
})

test("a folder with several repos; the launch repo is the guess", () => {
  const root = p("code")
  const probe = fake(
    [p("code", "a"), p("code", "b"), p("code", "c"), p("code", "node_modules"), p("code", ".cache")],
    [p("code", "a"), p("code", "b"), p("code", "c"), p("code", ".cache")],
  )
  const w = detectWrongProject({ root, home: H, cwd: p("code", "b"), probe })
  expect(w).toMatchObject({ reason: "many-repos", guess: p("code", "b") })
  expect(w?.repos).toHaveLength(3) // dot folders are skipped
  expect(detectWrongProject({ root, home: H, cwd: root, probe })?.guess).toBeUndefined()
})

test("a repo root is always fine, and so is a plain folder with no repo near", () => {
  const root = p("mono")
  expect(
    detectWrongProject({ root, home: H, cwd: root, probe: fake([p("mono", "a"), p("mono", "b")], [root, p("mono", "a"), p("mono", "b")]) }),
  ).toBeUndefined()
  expect(detectWrongProject({ root: p("scratch"), home: H, cwd: p("scratch"), probe: fake([p("scratch", "x")], []) })).toBeUndefined()
  // a launch folder outside the root is not a hint
  expect(detectWrongProject({ root: p("scratch"), home: H, cwd: p("elsewhere"), probe: fake([p("elsewhere")], [p("elsewhere")]) })).toBeUndefined()
})

test("ignore is remembered per root (real folders)", () => {
  const state = mkdtempSync(join(tmpdir(), "baton-wp-"))
  const prev = process.env.BATON_STATE_DIR
  process.env.BATON_STATE_DIR = join(state, "state")
  try {
    const root = join(state, "parent")
    mkdirSync(join(root, "a", ".git"), { recursive: true })
    mkdirSync(join(root, "b", ".git"), { recursive: true })
    expect(wrongProjectWarning({ root, cwd: root, home: join(state, "home") })?.reason).toBe("many-repos")
    ignoreWrongProject(root)
    expect(wrongProjectWarning({ root, cwd: root, home: join(state, "home") })).toBeUndefined()
    // another root still warns
    const other = join(state, "other")
    mkdirSync(join(other, "x", ".git"), { recursive: true })
    expect(wrongProjectWarning({ root: other, cwd: other, home: join(state, "home") })?.guess).toBe(join(other, "x"))
  } finally {
    if (prev === undefined) delete process.env.BATON_STATE_DIR
    else process.env.BATON_STATE_DIR = prev
    rmSync(state, { recursive: true, force: true })
  }
})
