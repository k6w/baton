import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendMemory, listMemoryFiles, memoryForEdit, saveMemory } from "@batonsh/kernel"
import { type Daemon, startDaemon } from "./daemon.ts"
import { handleInput } from "./input.ts"

setDefaultTimeout(30_000)

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))

describe("memory files", () => {
  test("lists project and user-level instruction files with who reads them", () => {
    const root = tmp("baton-mem-")
    const home = tmp("baton-home-")
    writeFileSync(join(root, "AGENTS.md"), "# a\n- one\n")
    writeFileSync(join(root, "CLAUDE.md"), "@AGENTS.md\n")
    mkdirSync(join(home, ".gemini"), { recursive: true })
    writeFileSync(join(home, ".gemini", "GEMINI.md"), "mine")
    const files = listMemoryFiles(root, { home, env: {} })
    const by = (suffix: string) => files.find((f) => f.path.endsWith(suffix))!
    expect(by("AGENTS.md").exists && by("AGENTS.md").lines === 2).toBe(true)
    expect(by("CLAUDE.md")).toMatchObject({ exists: true, importsAgents: true })
    expect(by("GEMINI.md").exists).toBe(false)
    expect(files.find((f) => f.scope === "user" && f.exists)?.readers).toContain("Gemini")
  })

  test("add creates AGENTS.md, appends one-line bullets, skips duplicates, warns about a CLAUDE.md that doesn't import it", () => {
    const root = tmp("baton-mem-")
    writeFileSync(join(root, "CLAUDE.md"), "my own rules\n")
    const a = appendMemory(root, "run `bun test`\nbefore pushing")
    expect(a).toMatchObject({ added: true, created: true, line: "- run `bun test` before pushing" })
    expect(a.hint).toContain("@AGENTS.md")
    expect(appendMemory(root, "- run `bun test` before pushing").added).toBe(false)
    expect(appendMemory(root, "second").created).toBe(false)
    expect(readFileSync(join(root, "AGENTS.md"), "utf8").endsWith("- run `bun test` before pushing\n- second\n")).toBe(true)
    expect(() => appendMemory(root, "  ")).toThrow("usage")
  })

  test("edit helpers: a template for a missing file, no write when nothing changed", () => {
    const root = tmp("baton-mem-")
    const e = memoryForEdit(root)
    expect(e.exists).toBe(false)
    expect(saveMemory(root, e.text, e.text)).toBe(false)
    expect(existsSync(join(root, "AGENTS.md"))).toBe(false)
    expect(saveMemory(root, `${e.text}- hi\r\n\r\n`, e.text)).toBe(true)
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toEndWith("- hi\n")
  })
})

describe("/memory", () => {
  let d: Daemon
  let root: string
  beforeEach(async () => {
    process.env.BATON_CONFIG_DIR = tmp("baton-cfg-")
    process.env.BATON_STATE_DIR = tmp("baton-state-")
    root = tmp("baton-memcmd-")
    d = await startDaemon({
      projectRoot: root,
      ephemeral: true,
      socketPath: join(root, "m.sock"),
      overrides: { orchestrator: { agent: "lead" }, agents: { lead: { adapter: "mock", options: { speed: 0 } } }, bus: { heartbeat_s: 0 } },
    })
  })
  afterEach(() => d?.stop())

  test("lists files, adds a line (terminal only), shows it", async () => {
    const rt = d.runtime
    expect((await handleInput(rt, "/memory")).output).toContain("AGENTS.md")
    await expect(handleInput(rt, "/memory add use tabs")).rejects.toThrow("terminal")
    const r = await handleInput(rt, "/memory add use tabs, not spaces", { shell: true })
    expect(r.output).toContain("created AGENTS.md")
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("- use tabs, not spaces\n")
    expect((await handleInput(rt, "/memory add use tabs, not spaces", { shell: true })).output).toContain("already in")
    expect((await handleInput(rt, "/memory show")).output).toContain("use tabs, not spaces")
    expect((await handleInput(rt, "/memory")).output).toContain("✓ AGENTS.md")
  })

  test("/memory edit explains that it needs the terminal app", async () => {
    await expect(handleInput(d.runtime, "/memory edit", { shell: true })).rejects.toThrow("$EDITOR")
  })
})
