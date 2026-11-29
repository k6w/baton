import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig, RunState } from "@batonsh/kernel"
import { completions, fileMentions, quoteLeadingFiles } from "./completion.ts"

const root = mkdtempSync(join(tmpdir(), "baton-comp-"))
mkdirSync(join(root, "src", "lib"), { recursive: true })
writeFileSync(join(root, "src", "app.tsx"), "x".repeat(4300))
writeFileSync(join(root, "src", "lib", "util.ts"), "")
writeFileSync(join(root, "README.md"), "")
const config = loadConfig({ projectRoot: root, env: {} }).config

function run(): RunState {
  const r = new RunState()
  r.projectRoot = root
  const add = (agentId: string, name: string, role?: string) => r.agents.set(agentId, { agentId, name, adapter: "claude", status: "ready", role } as never)
  add("a1", "claude-1", "tester")
  add("a2", "codex-2")
  return r
}

test("slash commands match fuzzily, with the matched characters", () => {
  const c = completions("/mrg", run(), config)
  expect(c[0]?.label).toBe("/merge")
  expect(c[0]?.hits).toEqual([1, 3, 4])
})

test("command arguments match fuzzily", () => {
  const c = completions("/layout wd", run(), config)
  expect(c.map((x) => x.label)).toEqual(["wide"])
})

test("@: agents first, then roles, then files with size", () => {
  const c = completions("hey @cl", run(), config)
  expect(c[0]?.label).toBe("@claude-1")
  expect(c[0]?.replace).toBe("hey @claude-1 ")
  expect(
    completions("@c", run(), config)
      .slice(0, 2)
      .map((x) => x.label)
      .sort(),
  ).toEqual(["@claude-1", "@codex-2"])
  const r = completions("@role", run(), config)
  expect(r[0]?.label).toBe("@role:tester")
  const f = completions("look at @sapp", run(), config)
  const app = f.find((x) => x.label === "@src/app.tsx")
  expect(app?.detail).toBe("file · 4.2 KB")
  expect(app?.replace).toBe("look at @src/app.tsx ")
})

test("@dir/ lists its children; a directory completion stays open for tab", () => {
  const c = completions("@src/", run(), config)
  expect(c.map((x) => x.label)).toEqual(["@src/lib/", "@src/app.tsx"])
  expect(c[0]?.replace).toBe("@src/lib/")
  expect(c[0]?.detail).toBe("directory")
})

test("file mentions in a message, and leading ones quoted for the daemon", () => {
  const r = run()
  expect(fileMentions("@claude-1 see @src/app.tsx, and @README.md.", r)).toEqual(["src/app.tsx", "README.md"])
  expect(fileMentions("@all hi @role:tester", r)).toEqual([])
  expect(quoteLeadingFiles("@src/app.tsx fix it", ["src/app.tsx"])).toBe("`@src/app.tsx` fix it")
  expect(quoteLeadingFiles("@claude-1 fix @src/app.tsx", ["src/app.tsx"])).toBe("@claude-1 fix @src/app.tsx")
})
