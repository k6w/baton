import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig, type ScoreRow } from "@batonsh/kernel"
import { handleInput } from "./input.ts"
import type { Runtime } from "./runtime.ts"
import { inlineMembers, readTeams, teamScore, writeTeam } from "./teams.ts"
import { harness } from "./testing.ts"

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

const row = (adapter: string, score: number, extra: Partial<ScoreRow> = {}): ScoreRow => ({
  key: adapter,
  adapter,
  kind: "all",
  agents: 4,
  merged: 2,
  mergeFailed: 0,
  approved: 1,
  changesRequested: 0,
  failedTurns: 0,
  interrupted: 0,
  acceptanceFailed: 0,
  costUsd: 1.5,
  score,
  ...extra,
})

describe("team templates", () => {
  test("/team save writes the live workers (folded into counts) into [teams], keeping the file's comments", async () => {
    const h = harness({}, { toml: "# my project\n[features]\nnotes = true # keep notes\n" })
    runtimes.push(h.rt)
    await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    await h.rt.spawn({ adapter: "fake", role: "tester", model: "m1", skills: [] })
    await h.rt.spawn({ adapter: "fake", role: "tester", model: "m1" })
    await h.rt.spawn({ adapter: "fake2", label: "docs pass" })
    const res = await handleInput(h.rt, "/team save web")
    expect(res.output).toContain("saved team web")
    const text = readFileSync(join(h.root, ".baton", "config.toml"), "utf8")
    expect(text).toContain("# my project")
    expect(text).toContain("notes = true # keep notes")
    // (the tester role brings its own skills)
    expect(text).toMatch(
      /web = \[\{ role = "tester", adapter = "fake", model = "m1", skills = \[[^\]]*\], count = 2 \}, \{ adapter = "fake2", label = "docs pass" \}\]/,
    )
    // the config loader still reads it (schema fields), and readTeams has all of it
    expect(loadConfig({ projectRoot: h.root, env: {}, trustAll: true }).config.teams.web?.[0]?.count).toBe(2)
    expect(readTeams(h.rt).find((t) => t.name === "web")?.members[0]?.model).toBe("m1")
  })

  test("/team <name> starts it with role, model, skills and label; a saved recipe gets the task", async () => {
    const h = harness(
      {},
      { toml: '[teams]\nduo = [{ adapter = "fake", role = "tester", model = "m2", recipe = "implement-review" }, { adapter = "fake2", label = "second" }]\n' },
    )
    runtimes.push(h.rt)
    await h.rt.spawn({ adapter: "fake", isOrchestrator: true })
    const res = await handleInput(h.rt, "/team duo add a login page")
    expect(res.routedTo.length).toBe(2)
    const started = [...h.rt.agents.values()].filter((a) => !a.info.isOrchestrator)
    expect(started.map((a) => [a.info.adapter, a.info.model, a.info.label])).toEqual([
      ["fake", "m2", "tester"],
      ["fake2", undefined, "second"],
    ])
    const leadPrompt = h.fake("orchestrator").prompts.at(-1)?.text ?? ""
    expect(leadPrompt).toContain('Team "duo" is ready')
    expect(leadPrompt).toContain("add a login page")
    expect(res.output).toContain("recipe implement-review")
  })

  test("/team lists teams with their score; /team remove drops one", async () => {
    const h = harness({ teams: { solo: [{ adapter: "fake" }] } })
    runtimes.push(h.rt)
    const list = await handleInput(h.rt, "/team")
    expect(list.output).toContain("solo")
    expect(list.output).toContain("no track record yet")
    writeTeam(h.root, "extra", [{ adapter: "fake2" }])
    const removed = await handleInput(h.rt, "/team remove extra")
    expect(removed.output).toBe("removed team extra")
    await expect(handleInput(h.rt, "/team nope")).rejects.toThrow('no team "nope"')
  })

  test("teamScore weights members by count and matches model", () => {
    const rows = [row("codex", 0.9), row("claude", 0.5, { model: "opus", key: "claude · opus" }), row("claude", 0.3)]
    const s = teamScore(rows, [
      { adapter: "codex", count: 3 },
      { adapter: "claude", model: "opus" },
    ])
    expect(s.score).toBeCloseTo((0.9 * 3 + 0.5) / 4)
    expect(s.agents).toBe(8)
    expect(s.costPerSuccess).toBeCloseTo(3 / 6)
    expect(teamScore(rows, [{ adapter: "gemini" }]).score).toBeUndefined()
  })

  test("inlineMembers / writeTeam round-trip", () => {
    const h = harness()
    runtimes.push(h.rt)
    const members = [{ role: "a b", skills: ["x", 'y"z'], count: 2 }]
    expect(inlineMembers(members)).toBe('[{ role = "a b", skills = ["x", "y\\"z"], count = 2 }]')
    writeTeam(h.root, "q", members)
    const parsed = Bun.TOML.parse(readFileSync(join(h.root, ".baton", "config.toml"), "utf8")) as { teams: Record<string, unknown> }
    expect(parsed.teams.q).toEqual(members)
    expect(() => writeTeam(h.root, "bad name", members)).toThrow()
  })
})
