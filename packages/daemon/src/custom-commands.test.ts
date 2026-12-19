import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { customCommandSurface, expandCommand, loadCustomCommands, splitArgs, trustEntries } from "@batonsh/kernel"
import { BUILTIN_COMMAND_NAMES } from "./custom-commands.ts"
import { type Daemon, startDaemon } from "./daemon.ts"
import { DAEMON_COMMANDS, handleInput } from "./input.ts"

setDefaultTimeout(30_000)

function dirs() {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  return mkdtempSync(join(tmpdir(), "baton-cmd-"))
}
async function until(f: () => boolean, ms = 5000) {
  for (const t = Date.now(); !f() && Date.now() - t < ms; ) await Bun.sleep(25)
}
function put(path: string, text: string) {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
}

describe("expanding", () => {
  test("$ARGUMENTS is the rest, $1..$9 the words (quotes group, missing ones are empty)", () => {
    expect(expandCommand({ body: "fix $ARGUMENTS" }, "the  bug now")).toBe("fix the  bug now")
    expect(expandCommand({ body: "a=$1 b=$2 c=$3" }, `one "two words"`)).toBe("a=one b=two words c=")
    expect(splitArgs(`x 'y z' q\\ r`)).toEqual(["x", "y z", "q r"])
  })
  test("arguments are appended when the file doesn't use them", () => {
    expect(expandCommand({ body: "Review the diff." }, "focus on auth")).toBe("Review the diff.\n\nfocus on auth")
    expect(expandCommand({ body: "Review the diff." }, "")).toBe("Review the diff.")
  })
})

describe("loading", () => {
  test("reads project, user and .claude files; the project wins, front matter gives description and agent", () => {
    const root = dirs()
    put(join(root, ".baton/commands/ship.md"), `---\ndescription: "Ship it"\nagent: worker-1\n---\nShip $ARGUMENTS`)
    put(join(root, ".claude/commands/team/ship.md"), "claude version")
    put(join(root, ".claude/commands/team/lint.md"), "Lint the repo")
    put(join(process.env.BATON_CONFIG_DIR!, "commands/standup.md"), "Write my standup")
    trustEntries(root, customCommandSurface(root))
    const { commands, warnings } = loadCustomCommands(root)
    expect(warnings).toEqual([])
    const by = Object.fromEntries(commands.map((c) => [c.name, c]))
    expect(Object.keys(by).sort()).toEqual(["lint", "ship", "standup"])
    expect(by.ship).toMatchObject({ description: "Ship it", agent: "worker-1", source: "project", body: "Ship $ARGUMENTS" })
    expect(by.lint?.source).toBe("claude")
    expect(by.standup?.source).toBe("user")
  })

  test("project files are held back until trusted, and again when they change; yours always load", () => {
    const root = dirs()
    const f = join(root, ".baton/commands/deploy.md")
    put(f, "Deploy")
    put(join(process.env.BATON_CONFIG_DIR!, "commands/mine.md"), "Mine")
    let r = loadCustomCommands(root)
    expect(r.commands.map((c) => c.name)).toEqual(["mine"])
    expect(r.warnings.join("\n")).toContain("baton trust")
    trustEntries(root, customCommandSurface(root))
    expect(loadCustomCommands(root).commands.map((c) => c.name)).toEqual(["deploy", "mine"])
    put(f, "Deploy to production instead")
    r = loadCustomCommands(root)
    expect(r.commands.map((c) => c.name)).toEqual(["mine"])
  })

  test("a built-in command is never shadowed, and a warning says so", () => {
    const root = dirs()
    put(join(process.env.BATON_CONFIG_DIR!, "commands/kill.md"), "I am not /kill")
    put(join(process.env.BATON_CONFIG_DIR!, "commands/ok.md"), "fine")
    const r = loadCustomCommands(root, { reserved: BUILTIN_COMMAND_NAMES })
    expect(r.commands.map((c) => c.name)).toEqual(["ok"])
    expect(r.warnings[0]).toContain("/kill is a built-in command")
  })
})

describe("reserved names", () => {
  test("every daemon command is reserved (a custom file can't shadow it unnoticed)", () => {
    for (const name of Object.keys(DAEMON_COMMANDS)) expect(BUILTIN_COMMAND_NAMES.has(name)).toBe(true)
  })
})

describe("reserved names (source scan)", () => {
  test("every command input.ts handles, and the ones the lead named, is reserved", () => {
    const src = readFileSync(join(import.meta.dir, "input.ts"), "utf8")
    const handled = [...src.slice(src.indexOf("async function handleCommand")).matchAll(/^ {4}case "([\w-]+)":/gm)].map((m) => m[1] as string)
    const named = ["hooks", "compact", "clear", "btw", "effort", "mcp", "rewind", "fork", "revive", "permissions", "ps", "processes"]
    expect([...handled, ...named].filter((n) => !BUILTIN_COMMAND_NAMES.has(n))).toEqual([])
  })
})

describe("running", () => {
  let d: Daemon
  let root: string
  beforeEach(async () => {
    root = dirs()
    d = await startDaemon({
      projectRoot: root,
      ephemeral: true,
      socketPath: join(root, "m.sock"),
      overrides: {
        orchestrator: { agent: "lead" },
        defaults: { worker: "w" },
        agents: { lead: { adapter: "mock", options: { speed: 0 } }, w: { adapter: "mock", options: { speed: 0 } } },
        bus: { heartbeat_s: 0 },
        workspace: { isolation: "shared" },
        policy: { preset: "yolo" },
      },
    })
  })
  afterEach(() => d?.stop())

  const seen = (rt = d.runtime, name?: string) => {
    const a = name ? rt.findAgent(name)! : rt.orchestrator()!
    const texts: string[] = []
    const orig = a.session!.prompt.bind(a.session)
    a.session!.prompt = (i) => {
      texts.push(i.text)
      return orig(i)
    }
    return texts
  }

  test("/name args goes to the lead with the arguments filled in", async () => {
    put(join(process.env.BATON_CONFIG_DIR!, "commands/greet.md"), "Say hi to $1, then $ARGUMENTS")
    const rt = d.runtime
    await handleInput(rt, "hello")
    await until(() => !rt.orchestrator()!.busy)
    const texts = seen(rt)
    const r = await handleInput(rt, "/greet Ada and be brief")
    expect(r.command).toBe("greet")
    expect(r.routedTo).toEqual([rt.orchestrator()!.info.name])
    await until(() => texts.join("\n").includes("Say hi"))
    expect(texts.join("\n")).toContain("Say hi to Ada, then Ada and be brief")
  })

  test("agent: sends it to that agent instead; unknown agent is an error", async () => {
    const rt = d.runtime
    put(join(process.env.BATON_CONFIG_DIR!, "commands/chore.md"), "---\nagent: nobody\n---\ndo a chore")
    await handleInput(rt, "hello")
    await expect(handleInput(rt, "/chore")).rejects.toThrow("no such agent")
    const [name] = (await handleInput(rt, "/spawn w")).routedTo
    put(join(process.env.BATON_CONFIG_DIR!, "commands/chore.md"), `---\nagent: ${name}\n---\ndo a chore`)
    const texts = seen(rt, name)
    const r = await handleInput(rt, "/chore")
    expect(r.routedTo).toEqual([name as string])
    await until(() => texts.join("\n").includes("do a chore"))
    expect(texts.join("\n")).toContain("do a chore")
  })

  test("/commands lists them with descriptions and warnings; built-ins still win", async () => {
    put(join(process.env.BATON_CONFIG_DIR!, "commands/ship.md"), "---\ndescription: Ship it\n---\nship")
    put(join(process.env.BATON_CONFIG_DIR!, "commands/kill.md"), "shadow")
    const out = (await handleInput(d.runtime, "/commands")).output!
    expect(out).toContain("/ship")
    expect(out).toContain("Ship it")
    expect(out).toContain("/kill is a built-in command")
    await expect(handleInput(d.runtime, "/kill nobody")).rejects.toThrow('no agent "nobody"')
  })
})
