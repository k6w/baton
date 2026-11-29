import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { memoryCheck, strayHomeBaton } from "./doctor.ts"

const GIB = 1024 ** 3

function home() {
  const h = mkdtempSync(join(tmpdir(), "baton-home-"))
  const repo = join(h, "code", "app")
  mkdirSync(join(repo, ".git"), { recursive: true })
  mkdirSync(join(repo, "src"), { recursive: true })
  return { h, repo }
}

test("a .baton/config.toml in the home folder is flagged while inside a repo below it", () => {
  const { h, repo } = home()
  expect(strayHomeBaton({ cwd: join(repo, "src"), home: h, configDir: "/cfg" })).toBeUndefined()
  mkdirSync(join(h, ".baton"))
  writeFileSync(join(h, ".baton", "config.toml"), "")
  const c = strayHomeBaton({ cwd: join(repo, "src"), home: h, configDir: "/cfg" })
  expect(c?.level).toBe("warn")
  expect(c?.text).toContain(join(h, ".baton", "config.toml"))
  expect(c?.text).toContain(repo)
  expect(c?.text).toContain(join("/cfg", "config.toml"))
  // outside any repo, or the home folder itself a repo: nothing to say
  expect(strayHomeBaton({ cwd: h, home: h, configDir: "/cfg" })).toBeUndefined()
  mkdirSync(join(h, ".git"))
  expect(strayHomeBaton({ cwd: h, home: h, configDir: "/cfg" })).toBeUndefined()
})

test("free memory against resources.min_free_gib", () => {
  expect(memoryCheck(8 * GIB, 16 * GIB, 1.5).level).toBe("ok")
  const low = memoryCheck(1 * GIB, 16 * GIB, 1.5)
  expect(low.level).toBe("warn")
  expect(low.text).toContain("below resources.min_free_gib = 1.5")
  expect(memoryCheck(2 * GIB, 16 * GIB, 1.5).text).toContain("close to")
  expect(memoryCheck(0.2 * GIB, 16 * GIB, 0).level).toBe("ok")
})
