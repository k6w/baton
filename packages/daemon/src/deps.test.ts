import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findDepDirs, provisionDeps, removeTree } from "./deps.ts"

const dirs: string[] = []
const tmp = (p = "baton-deps-") => {
  const d = mkdtempSync(join(tmpdir(), p))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      chmodSync(d, 0o755)
    } catch {}
    rmSync(d, { recursive: true, force: true })
  }
})

/** A link to a directory the way the platform makes one without admin rights (junction on Windows). */
const linkDir = (target: string, path: string) => symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir")

describe("removeTree", () => {
  test("deletes a tree but never what its links point to (a worktree's node_modules link must not take your project's with it)", async () => {
    const project = tmp()
    mkdirSync(join(project, "node_modules", "dep"), { recursive: true })
    writeFileSync(join(project, "node_modules", "dep", "index.js"), "module.exports = 1\n")
    const wt = tmp()
    mkdirSync(join(wt, "src", "deep"), { recursive: true })
    writeFileSync(join(wt, "src", "a.ts"), "x")
    linkDir(join(project, "node_modules"), join(wt, "node_modules"))
    linkDir(join(project, "node_modules", "dep"), join(wt, "src", "deep", "dep"))
    symlinkSync(join(project, "node_modules", "dep", "index.js"), join(wt, "src", "file-link.js"))
    const r = await removeTree(wt)
    expect(r).toEqual({ ok: true, failed: [] })
    expect(existsSync(wt)).toBe(false)
    expect(readFileSync(join(project, "node_modules", "dep", "index.js"), "utf8")).toBe("module.exports = 1\n")
  })

  test("a path it can't delete is retried, then reported — it never hangs", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return // permissions work differently there
    const d = tmp()
    mkdirSync(join(d, "locked"))
    writeFileSync(join(d, "locked", "f"), "x")
    chmodSync(join(d, "locked"), 0o555) // like a file a running program holds open on Windows
    const t = Date.now()
    const r = await removeTree(d, { retries: 2, delayMs: 5 })
    expect(Date.now() - t).toBeLessThan(5_000)
    expect(r.ok).toBe(false)
    expect(r.failed.some((p) => p.endsWith(join("locked", "f")))).toBe(true)
    chmodSync(join(d, "locked"), 0o755)
  })

  test("a missing path is fine", async () => {
    expect((await removeTree(join(tmpdir(), "baton-nope-does-not-exist"))).ok).toBe(true)
  })
})

describe("dependency folders", () => {
  /** A bun workspace with isolated installs: packages link into the root store with relative links. */
  const workspace = () => {
    const p = tmp("baton-ws-")
    mkdirSync(join(p, "node_modules", ".bun", "dep@1", "node_modules", "dep"), { recursive: true })
    writeFileSync(join(p, "node_modules", ".bun", "dep@1", "node_modules", "dep", "index.js"), "export default 1\n")
    mkdirSync(join(p, "packages", "app", "node_modules"), { recursive: true })
    symlinkSync("../../../node_modules/.bun/dep@1/node_modules/dep", join(p, "packages", "app", "node_modules", "dep"), "dir")
    writeFileSync(join(p, "packages", "app", "index.ts"), "x")
    mkdirSync(join(p, "packages", "lib")) // no dependencies of its own
    writeFileSync(join(p, "packages", "lib", "index.ts"), "x")
    // the worktree: what git tracks (no node_modules anywhere)
    const wt = tmp("baton-ws-wt-")
    mkdirSync(join(wt, "packages", "app"), { recursive: true })
    mkdirSync(join(wt, "packages", "lib"), { recursive: true })
    return { p, wt }
  }

  test("finds nested dependency folders, not only the root one", async () => {
    const { p, wt } = workspace()
    expect((await findDepDirs(p, wt, ["node_modules", ".venv"])).sort()).toEqual(["node_modules", "packages/app/node_modules"])
  })

  test("nested node_modules come in too, and their relative links resolve inside the worktree", async () => {
    const { p, wt } = workspace()
    const got = await provisionDeps(p, wt, { link: ["node_modules"], clone: ["node_modules"] })
    expect(got.sort()).toEqual(["node_modules", "packages/app/node_modules"])
    const dep = join(wt, "packages", "app", "node_modules", "dep", "index.js")
    expect(readFileSync(dep, "utf8")).toBe("export default 1\n")
    if (process.platform === "darwin") {
      // copy-on-write clones, not links: the store a package's links point into is the worktree's own
      expect(lstatSync(join(wt, "node_modules")).isSymbolicLink()).toBe(false)
      expect(lstatSync(join(wt, "packages", "app", "node_modules")).isSymbolicLink()).toBe(false)
      expect(realpathSync(dep).startsWith(realpathSync(wt))).toBe(true)
    }
    // deleting the worktree leaves the project's dependencies alone
    await removeTree(wt)
    expect(readFileSync(join(p, "packages", "app", "node_modules", "dep", "index.js"), "utf8")).toBe("export default 1\n")
  })

  test("a folder that isn't cloned is linked (on Windows: a junction)", async () => {
    const { p, wt } = workspace()
    mkdirSync(join(p, ".venv"))
    const got = await provisionDeps(p, wt, { link: [".venv"], clone: [] }, { platform: process.platform })
    expect(got).toEqual([".venv"])
    expect(lstatSync(join(wt, ".venv")).isSymbolicLink()).toBe(true)
  })
})
