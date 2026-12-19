import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig, BUILTIN_STYLES, findStyle, listStyles } from "@batonsh/kernel"
import { type Daemon, startDaemon } from "./daemon.ts"
import { handleInput } from "./input.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"
import { prepareStyle, styleNote } from "./styles.ts"

const withStyle = (rt: Runtime, a: AgentRuntime, text: string) => prepareStyle(rt, a, text).text

setDefaultTimeout(30_000)

describe("style presets", () => {
  test("three built-ins; config styles add to them and win by name", () => {
    expect(Object.keys(BUILTIN_STYLES).sort()).toEqual(["concise", "explanatory", "review-only"])
    const styles = {
      pirate: { instructions: "Talk like a pirate.", description: "arr" },
      concise: { instructions: "Max 3 words." },
      empty: { instructions: " " },
    }
    const all = listStyles(styles)
    expect(all.map((s) => s.name)).toEqual(["concise", "explanatory", "review-only", "pirate"])
    expect(findStyle(styles, "CONCISE")).toMatchObject({ instructions: "Max 3 words.", source: "config" })
    expect(findStyle(styles, "nope")).toBeUndefined()
  })
  test("config accepts [styles.x], orchestrator.style and defaults.style", () => {
    const c = BatonConfig.parse({ styles: { a: { instructions: "x" } }, orchestrator: { style: "concise" }, defaults: { style: "review-only" } })
    expect([c.styles.a?.instructions, c.orchestrator.style, c.defaults.style]).toEqual(["x", "concise", "review-only"])
  })
})

describe("/style", () => {
  let d: Daemon
  beforeEach(async () => {
    process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
    process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
    const root = mkdtempSync(join(tmpdir(), "baton-style-"))
    d = await startDaemon({
      projectRoot: root,
      ephemeral: true,
      socketPath: join(root, "m.sock"),
      overrides: {
        orchestrator: { agent: "lead", style: "concise" },
        defaults: { worker: "w", style: "review-only" },
        agents: { lead: { adapter: "mock", options: { speed: 0 } }, w: { adapter: "mock", options: { speed: 0 } } },
        styles: { pirate: { instructions: "Talk like a pirate.", description: "arr" } },
        bus: { heartbeat_s: 0 },
        workspace: { isolation: "shared" },
        policy: { preset: "yolo" },
      },
    })
  })
  afterEach(() => d?.stop())

  test("a style named like a look preset is flagged in the list, with the way to reach it", async () => {
    d.runtime.config.styles.classic = { instructions: "Be classic." }
    const out = (await handleInput(d.runtime, "/style list")).output!
    expect(out).toContain("! [styles.classic]")
    expect(out).toContain("/style set classic")
    expect((await handleInput(d.runtime, "/style set classic")).output).toContain('"classic"')
  })

  test("lists built-ins and yours, and who uses which", async () => {
    const out = (await handleInput(d.runtime, "/style")).output!
    for (const n of ["concise", "explanatory", "review-only", "pirate"]) expect(out).toContain(n)
    expect(out).toContain("lead: concise")
    expect(out).toContain("workers (default): review-only")
  })

  test("the configured style rides on the first turn once; a change applies on the next turn; off says so", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const lead = rt.orchestrator()!
    // what the lead's next prompts look like (the text goes through the same function promptAgent uses)
    expect(withStyle(rt, lead, "hi again")).toBe("hi again") // already told with the first turn
    const r = await handleInput(rt, "/style pirate")
    expect(r.routedTo).toEqual([lead.info.name])
    const next = withStyle(rt, lead, "do it")
    expect(next).toContain('Output style "pirate"')
    expect(next).toContain("Talk like a pirate.")
    expect(next.endsWith("do it")).toBe(true)
    expect(withStyle(rt, lead, "again")).toBe("again")
    await handleInput(rt, "/style off")
    expect(withStyle(rt, lead, "plain")).toContain("Output style off")
    expect(styleNote(undefined)).toContain("off")
  })

  test("a worker follows defaults.style; /style <name> <agent> overrides one; unknown names and agents are errors", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const [w1, w2] = [(await handleInput(rt, "/spawn w")).routedTo[0] as string, (await handleInput(rt, "/spawn w")).routedTo[0] as string]
    const a1 = rt.findAgent(w1)!
    const a2 = rt.findAgent(w2)!
    expect(withStyle(rt, a1, "go")).toContain('Output style "review-only"')
    await handleInput(rt, `/style explanatory ${w2}`)
    expect(withStyle(rt, a2, "go")).toContain('Output style "explanatory"')
    expect(withStyle(rt, a1, "go2")).toBe("go2")
    await expect(handleInput(rt, "/style nope")).rejects.toThrow("no output style")
    await expect(handleInput(rt, "/style concise ghost")).rejects.toThrow('no agent "ghost"')
  })

  test("through promptAgent the note really precedes the message the agent gets", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const lead = rt.orchestrator()!
    for (const t = Date.now(); lead.busy && Date.now() - t < 5000; ) await Bun.sleep(25)
    const texts: string[] = []
    const orig = lead.session!.prompt.bind(lead.session)
    lead.session!.prompt = (i) => {
      texts.push(i.text)
      return orig(i)
    }
    await handleInput(rt, "/style pirate")
    await rt.promptAgent(lead.info.agentId, "status?", { from: "user" })
    expect(texts[0]).toContain("Talk like a pirate.")
    expect(texts[0]).toEndWith("status?")
  })

  test("the user_prompt hook gets what the user typed, not the style note in front of it", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const lead = rt.orchestrator()!
    for (const t = Date.now(); lead.busy && Date.now() - t < 5000; ) await Bun.sleep(25)
    const prompts: (string | undefined)[] = []
    const fire = rt.hooks.fire.bind(rt.hooks)
    rt.hooks.fire = (ctx) => {
      if (ctx.event === "user_prompt") prompts.push(ctx.prompt)
      fire(ctx)
    }
    await handleInput(rt, "/style pirate")
    await rt.promptAgent(lead.info.agentId, "status?", { from: "user" })
    expect(prompts).toEqual(["status?"])
  })

  test("a restarted or resumed session (a new session object) is told its style again", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const lead = rt.orchestrator()!
    await handleInput(rt, "/style pirate")
    expect(withStyle(rt, lead, "one")).toContain("Talk like a pirate.")
    expect(withStyle(rt, lead, "two")).toBe("two")
    const old = lead.session
    lead.session = { ...old } as typeof lead.session // what a restart / resume / wake leaves: a different session
    expect(withStyle(rt, lead, "three")).toContain("Talk like a pirate.")
    expect(withStyle(rt, lead, "four")).toBe("four")
    lead.session = old
  })

  test("a prompt that was not delivered does not use up the note", async () => {
    const rt = d.runtime
    await handleInput(rt, "hello")
    const lead = rt.orchestrator()!
    for (const t = Date.now(); lead.busy && Date.now() - t < 5000; ) await Bun.sleep(25)
    await handleInput(rt, "/style pirate")
    const p = prepareStyle(rt, lead, "lost")
    expect(p.text).toContain("pirate")
    p.rollback()
    expect(withStyle(rt, lead, "retry")).toContain("Talk like a pirate.")
    // and through promptAgent: a failing session.prompt leaves the note owed
    await handleInput(rt, "/style explanatory")
    const orig = lead.session!.prompt.bind(lead.session)
    lead.session!.prompt = () => Promise.reject(new Error("boom"))
    await expect(rt.promptAgent(lead.info.agentId, "x", { from: "user" })).rejects.toThrow("boom")
    lead.session!.prompt = orig
    expect(withStyle(rt, lead, "y")).toContain('Output style "explanatory"')
  })
})
