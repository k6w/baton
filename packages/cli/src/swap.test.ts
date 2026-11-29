import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { exeName, installDir, type Runner, rollback, swapInstall, verifyBinary } from "./swap.ts"

/**
 * Fake binaries: text files saying "ok <version>" (runs) or anything else (broken). The runner
 * reads them instead of executing anything; `failAt` makes one path fail (e.g. only once installed).
 */
const fakeRunner =
  (failAt?: (bin: string) => boolean, calls: string[] = []): Runner =>
  (bin, args) => {
    calls.push(`${bin} ${args.join(" ")}`)
    const body = readFileSync(bin, "utf8")
    if (failAt?.(bin) || !body.startsWith("ok ")) return { exitCode: 1, stdout: "", stderr: "boom" }
    return { exitCode: 0, stdout: args[0] === "--version" ? `${body.slice(3).trim()}\n` : "{}", stderr: "" }
  }

function setup(installed?: string, old?: string) {
  const dir = mkdtempSync(join(tmpdir(), "baton-install-"))
  const dest = join(dir, exeName())
  if (installed) writeFileSync(dest, installed)
  if (old) writeFileSync(`${dest}.old`, old)
  const src = mkdtempSync(join(tmpdir(), "baton-fresh-"))
  const fresh = (body: string) => {
    const p = join(src, exeName())
    writeFileSync(p, body)
    return p
  }
  const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : undefined)
  return { dir, dest, old: `${dest}.old`, fresh, read, files: () => readdirSync(dir).sort() }
}

describe("swapInstall", () => {
  test("installs the new binary and keeps the current one as the rollback (an older one goes)", () => {
    const s = setup("ok 1.0.0", "ok 0.9.0")
    const r = swapInstall({ dir: s.dir, fresh: s.fresh("ok 2.0.0"), run: fakeRunner() })
    expect(r.version).toBe("2.0.0")
    expect(r.previous).toBe(s.old)
    expect(s.read(s.dest)).toBe("ok 2.0.0")
    expect(s.read(s.old)).toBe("ok 1.0.0")
    // nothing staged or set aside is left behind
    expect(s.files()).toEqual([exeName(), `${exeName()}.old`].sort())
  })

  test("into an empty install dir: no rollback", () => {
    const s = setup()
    const r = swapInstall({ dir: s.dir, fresh: s.fresh("ok 2.0.0"), run: fakeRunner() })
    expect(r.previous).toBeUndefined()
    expect(s.read(s.dest)).toBe("ok 2.0.0")
    expect(s.files()).toEqual([exeName()])
  })

  test("a new binary that doesn't run is never installed", () => {
    const s = setup("ok 1.0.0", "ok 0.9.0")
    expect(() => swapInstall({ dir: s.dir, fresh: s.fresh("garbage"), run: fakeRunner() })).toThrow(/did not run/)
    expect(s.read(s.dest)).toBe("ok 1.0.0")
    expect(s.read(s.old)).toBe("ok 0.9.0")
    expect(s.files()).toEqual([exeName(), `${exeName()}.old`].sort())
  })

  test("the wrong version is refused before anything moves", () => {
    const s = setup("ok 1.0.0")
    expect(() => swapInstall({ dir: s.dir, fresh: s.fresh("ok 2.0.0"), expect: "3.0.0", run: fakeRunner() })).toThrow(/expected 3.0.0/)
    expect(s.read(s.dest)).toBe("ok 1.0.0")
  })

  test("checked before it moves (the staged copy), and again once installed", () => {
    const s = setup("ok 1.0.0")
    const calls: string[] = []
    swapInstall({ dir: s.dir, fresh: s.fresh("ok 2.0.0"), run: fakeRunner(undefined, calls) })
    expect(calls.map((c) => c.split(" ")[0])).toEqual(expect.arrayContaining([s.dest]))
    // the staged copy is verified first (--version + smoke), the installed binary last
    expect(calls[0]).toContain(".new")
    expect(calls.at(-1)).toBe(`${s.dest} config schema`)
  })

  test("fails once installed: the previous binary and the older rollback are put back", () => {
    const s = setup("ok 1.0.0", "ok 0.9.0")
    const run = fakeRunner((bin) => bin === s.dest && readFileSync(bin, "utf8") === "ok 2.0.0")
    expect(() => swapInstall({ dir: s.dir, fresh: s.fresh("ok 2.0.0"), run })).toThrow(/put back/)
    expect(s.read(s.dest)).toBe("ok 1.0.0")
    expect(s.read(s.old)).toBe("ok 0.9.0")
  })

  test("the move into place fails: the current binary is still (back) in place", () => {
    const s = setup("ok 1.0.0", "ok 0.9.0")
    const fs = {
      rename(from: string, to: string) {
        if (from.includes(".new")) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" })
        renameSync(from, to)
      },
    }
    expect(() => swapInstall({ dir: s.dir, fresh: s.fresh("ok 2.0.0"), run: fakeRunner(), fs })).toThrow(/still installed/)
    expect(s.read(s.dest)).toBe("ok 1.0.0")
    expect(s.read(s.old)).toBe("ok 0.9.0")
    expect(s.files()).toEqual([exeName(), `${exeName()}.old`].sort())
  })

  test("the running binary can't be moved aside: nothing changes", () => {
    const s = setup("ok 1.0.0", "ok 0.9.0")
    const fs = {
      rename(from: string, to: string) {
        if (from === s.dest) throw new Error("EPERM")
        renameSync(from, to)
      },
    }
    expect(() => swapInstall({ dir: s.dir, fresh: s.fresh("ok 2.0.0"), run: fakeRunner(), fs })).toThrow(/nothing changed/)
    expect(s.read(s.dest)).toBe("ok 1.0.0")
    expect(s.read(s.old)).toBe("ok 0.9.0")
  })

  test("leftovers of earlier updates are cleaned up", () => {
    const s = setup("ok 1.0.0")
    writeFileSync(join(s.dir, `${exeName()}.old.abc.del`), "x")
    writeFileSync(join(s.dir, ".baton-123.new"), "x")
    swapInstall({ dir: s.dir, fresh: s.fresh("ok 2.0.0"), run: fakeRunner() })
    expect(s.files()).toEqual([exeName(), `${exeName()}.old`].sort())
  })
})

describe("rollback", () => {
  test("swaps the previous binary back in; rolling back again goes forward", () => {
    const s = setup("ok 2.0.0", "ok 1.0.0")
    const r = rollback({ dir: s.dir, run: fakeRunner() })
    expect(r).toMatchObject({ version: "1.0.0", from: "2.0.0" })
    expect(s.read(s.dest)).toBe("ok 1.0.0")
    expect(s.read(s.old)).toBe("ok 2.0.0")
    rollback({ dir: s.dir, run: fakeRunner() })
    expect(s.read(s.dest)).toBe("ok 2.0.0")
    expect(s.read(s.old)).toBe("ok 1.0.0")
    expect(s.files()).toEqual([exeName(), `${exeName()}.old`].sort())
  })

  test("nothing to roll back to", () => {
    const s = setup("ok 2.0.0")
    expect(() => rollback({ dir: s.dir, run: fakeRunner() })).toThrow(/no previous version/)
  })

  test("a broken previous binary is not rolled back to", () => {
    const s = setup("ok 2.0.0", "garbage")
    expect(() => rollback({ dir: s.dir, run: fakeRunner() })).toThrow(/did not run/)
    expect(s.read(s.dest)).toBe("ok 2.0.0")
  })

  test("fails once in place: everything goes back as it was", () => {
    const s = setup("ok 2.0.0", "ok 1.0.0")
    let n = 0
    // the .old passes its check, then fails once it is the installed binary
    const run = fakeRunner((bin) => bin === s.dest && readFileSync(bin, "utf8") === "ok 1.0.0" && ++n > 0)
    expect(() => rollback({ dir: s.dir, run })).toThrow(/nothing changed/)
    expect(s.read(s.dest)).toBe("ok 2.0.0")
    expect(s.read(s.old)).toBe("ok 1.0.0")
  })
})

test("verifyBinary reads the version and runs the smoke check", () => {
  const s = setup()
  expect(verifyBinary(s.fresh("ok 1.2.3"), fakeRunner())).toBe("1.2.3")
  const smokeFails: Runner = (_b, args) => (args[0] === "--version" ? { exitCode: 0, stdout: "1.2.3\n", stderr: "" } : { exitCode: 1, stdout: "", stderr: "x" })
  expect(() => verifyBinary(s.fresh("ok 1.2.3"), smokeFails)).toThrow(/smoke check/)
  expect(() => verifyBinary(join(s.dir, "nope"), fakeRunner())).toThrow(/does not exist/)
})

test("install dir: the flag, then BATON_INSTALL_DIR (tests never touch a real install)", () => {
  expect(installDir({ dir: "/x/flag", env: { BATON_INSTALL_DIR: "/x/env" } })).toBe("/x/flag")
  expect(installDir({ env: { BATON_INSTALL_DIR: "/x/env" } })).toBe("/x/env")
})
