import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expandMentions, FileIndex, formatBytes, REFRESH_MS, toEntries, walkFiles } from "./file-index.ts"

const FILES = ["src/app.tsx", "src/lib/util.ts", "README.md", "docs/guide.md"]

test("entries include every parent directory, ending in /", () => {
  const e = toEntries(FILES)
  expect(e.filter((x) => x.dir).map((x) => x.path)).toEqual(["src/", "src/lib/", "docs/"])
  expect(toEntries(["a\\b.ts"]).map((x) => x.path)).toEqual(["a/b.ts", "a/"])
})

test("fuzzy search over paths; `dir/` lists its children, directories first", () => {
  const ix = new FileIndex("/x", () => FILES)
  expect(ix.search("sap")[0]?.entry.path).toBe("src/app.tsx")
  expect(ix.search("src/").map((r) => r.entry.path)).toEqual(["src/lib/", "src/app.tsx"])
  expect(ix.search("").map((r) => r.entry.path)).toEqual(["docs/", "src/", "README.md"])
  expect(ix.search("zzz")).toEqual([])
})

test("refreshes in the background once the cache is older than 10 s", async () => {
  let t = 0
  let calls = 0
  let files = ["a.ts"]
  const ix = new FileIndex(
    "/x",
    () => {
      calls++
      return files
    },
    () => t,
  )
  expect(ix.list().map((e) => e.path)).toEqual(["a.ts"])
  files = ["a.ts", "b.ts"]
  t = REFRESH_MS / 2
  ix.list()
  expect(calls).toBe(1)
  t = REFRESH_MS + 1
  expect(ix.list().length).toBe(1) // still the old list this time
  await Bun.sleep(10)
  expect(ix.list().map((e) => e.path)).toEqual(["a.ts", "b.ts"])
  expect(calls).toBe(2)
})

test("async lister: empty until it resolves", async () => {
  const ix = new FileIndex("/x", async () => ["late.ts"])
  expect(ix.list()).toEqual([])
  await Bun.sleep(10)
  expect(ix.list().map((e) => e.path)).toEqual(["late.ts"])
})

test("walk skips node_modules and .git; sizes and formatting", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-fi-"))
  mkdirSync(join(root, "node_modules", "x"), { recursive: true })
  mkdirSync(join(root, "src"))
  writeFileSync(join(root, "node_modules", "x", "i.js"), "")
  writeFileSync(join(root, "src", "a.ts"), "x".repeat(4300))
  expect(walkFiles(root)).toEqual(["src/a.ts"])
  const ix = new FileIndex(root, walkFiles)
  expect(formatBytes(ix.sizeOf("src/a.ts")!)).toBe("4.2 KB")
  expect(formatBytes(12)).toBe("12 B")
})

test("expandMentions inlines small text files only", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-fx-"))
  writeFileSync(join(root, "a.ts"), "export const a = 1\n")
  writeFileSync(join(root, "big.txt"), "x".repeat(100))
  const out = expandMentions("look at @a.ts and @big.txt", root, ["a.ts", "big.txt", "missing.ts"], 50)
  expect(out).toBe('look at @a.ts and @big.txt\n\n<file path="a.ts">\nexport const a = 1\n</file>')
  expect(expandMentions("plain", root, [])).toBe("plain")
})

test("expandMentions: a total cap, the path escaped in its attribute, nothing from outside the repo", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-fx-"))
  const outside = mkdtempSync(join(tmpdir(), "baton-secret-"))
  writeFileSync(join(outside, "credentials"), "aws_secret_access_key = hunter2\n")
  symlinkSync(join(outside, "credentials"), join(root, "creds.txt"), "file")
  for (const n of ["a", "b", "c"]) writeFileSync(join(root, `${n}.txt`), n.repeat(40))
  const out = expandMentions("see", root, ["a.txt", "b.txt", "c.txt", "creds.txt", "../x.txt"], 50, 100)
  expect(out).toContain('<file path="a.txt">')
  expect(out).toContain('<file path="b.txt">')
  // a + b = 80 bytes: c would pass the 100-byte total
  expect(out).not.toContain('<file path="c.txt">')
  // a symlink in a cloned repo can't pull in a file from elsewhere
  expect(out).not.toContain("hunter2")
  // & (and, outside Windows, " < >) can't break out of the attribute
  const odd = process.platform === "win32" ? "x&y.txt" : 'x"y<z>&.txt'
  writeFileSync(join(root, odd), "z")
  const esc = expandMentions("see", root, [odd])
  expect(esc).toContain(process.platform === "win32" ? '<file path="x&amp;y.txt">' : '<file path="x&quot;y&lt;z&gt;&amp;.txt">')
})
