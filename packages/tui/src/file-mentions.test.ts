import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig, RunState } from "@batonsh/kernel"
import { inlineFileMentions, MENTION_FILE_MAX, MENTION_TOTAL_MAX, mentionedPaths } from "../../daemon/src/file-mentions.ts"
import { completions } from "./completion.ts"
import { FileIndex } from "./file-index.ts"

const root = mkdtempSync(join(tmpdir(), "baton-mention-"))
const outside = mkdtempSync(join(tmpdir(), "baton-outside-"))
const config = loadConfig({ projectRoot: root, env: {} }).config

beforeAll(() => {
  mkdirSync(join(root, "src", "lib"), { recursive: true })
  writeFileSync(join(root, "src", "app.ts"), "export const a = 1\n")
  writeFileSync(join(root, "src", "lib", "util.ts"), "u")
  writeFileSync(join(root, "README.md"), "hello")
  writeFileSync(join(root, "bin.dat"), Buffer.from([1, 2, 0, 3]))
  writeFileSync(join(root, "big.txt"), "x".repeat(MENTION_FILE_MAX + 1))
  writeFileSync(join(outside, "secret.txt"), "TOP SECRET")
  symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"))
})
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

function run(): RunState {
  const r = new RunState()
  r.projectRoot = root
  r.agents.set("a1", { agentId: "a1", name: "src-bot", adapter: "claude", status: "ready" } as never)
  return r
}

test("@ completes agent names next to project files; an agent prefix ranks first", () => {
  const c = completions("@src", run(), config).map((x) => x.label)
  expect(c[0]).toBe("@src-bot")
  expect(c).toContain("@src/app.ts")
  expect(completions("look at @app", run(), config).map((x) => x.label)).toContain("@src/app.ts")
})

test("the index stays fast on 50k files", () => {
  const files = Array.from({ length: 50_000 }, (_, i) => `pkg${i % 200}/mod${i % 50}/file${i}.ts`)
  const ix = new FileIndex("/x", () => files)
  ix.search("warm")
  const t = performance.now()
  const hit = ix.search("pkg7/mod7/file4207")
  expect(performance.now() - t).toBeLessThan(1000)
  expect(hit[0]?.entry.path).toBe("pkg7/mod7/file4207.ts")
})

test("mentionedPaths: files only — agents, @all and roles are addresses", () => {
  expect(mentionedPaths("@bot see @src/app.ts, `@README.md` @all @role:x @someone", ["bot"])).toEqual(["src/app.ts", "README.md"])
})

test("a mentioned file is inlined with its path and content", () => {
  const out = inlineFileMentions("fix @src/app.ts", root)
  expect(out).toContain('<file path="src/app.ts">\nexport const a = 1\n</file>')
  expect(inlineFileMentions("no mentions", root)).toBe("")
  expect(inlineFileMentions("@missing/none.ts", root)).toBe("")
})

test("a directory lists its entries", () => {
  const out = inlineFileMentions("@src/", root)
  expect(out).toContain('<directory path="src/">')
  expect(out).toContain("app.ts")
  expect(out).toContain("lib/")
})

test("binary, oversized and outside-the-project files are refused with a note", () => {
  expect(inlineFileMentions("@bin.dat", root)).toContain("binary")
  expect(inlineFileMentions("@big.txt", root)).toContain("not inlined")
  for (const p of ["@link.txt", `@${join(outside, "secret.txt")}`, "@../x.ts"]) {
    const out = inlineFileMentions(p, root)
    expect(out).not.toContain("TOP SECRET")
  }
  expect(inlineFileMentions("@link.txt", root)).toBe("")
})

test("the total is capped; a file the client already inlined isn't repeated", () => {
  const files = Array.from({ length: 6 }, (_, i) => `part${i}.txt`)
  for (const f of files) writeFileSync(join(root, f), "y".repeat(MENTION_FILE_MAX - 10))
  const out = inlineFileMentions(files.map((f) => `@${f}`).join(" "), root)
  expect(out.split("<file path=").length - 1).toBe(6)
  expect(out.match(/<file path="part\d.txt">\n/g)?.length).toBe(Math.floor(MENTION_TOTAL_MAX / (MENTION_FILE_MAX - 10)))
  expect(out).toContain("together are over the size limit")
  expect(inlineFileMentions('@src/app.ts\n<file path="src/app.ts">\nx\n</file>', root)).toBe("")
})
