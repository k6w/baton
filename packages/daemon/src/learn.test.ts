/**
 * Learning from corrections, end to end in the daemon: the user's words / a denial with a reason
 * become an inbox offer, the lead can reword it, applying writes the target (house rules hold for
 * the next worker at once), dismissing stops similar offers, undo takes it back out.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { readNotes } from "@batonsh/kernel"
import { houseRulesBlock } from "./rules.ts"
import type { Runtime } from "./runtime.ts"
import { harness } from "./testing.ts"

const tick = () => new Promise((r) => setTimeout(r, 10))
let rts: Runtime[] = []
afterEach(async () => {
  for (const rt of rts) await rt.close().catch(() => {})
  rts = []
})

async function setup(toml?: string) {
  const h = harness({}, toml ? { toml } : {})
  rts.push(h.rt)
  const w = await h.rt.spawn({ adapter: "fake", name: "w1" })
  await tick()
  return { ...h, w }
}

const offers = (rt: Runtime) => [...rt.state.learnOffers.values()]

describe("learning from corrections", () => {
  test("the user telling a worker off becomes an offer; applying it as a note writes notes.md and says 'learned' in the feed", async () => {
    const { rt, w, root } = await setup()
    await rt.userInput(w.agentId, "no, don't use tabs in this repo")
    await tick()
    expect(offers(rt)).toHaveLength(1)
    const o = offers(rt)[0]!
    expect(o).toMatchObject({ text: "Don't use tabs in this repo.", target: "note", agentId: w.agentId })
    expect(o.source).toMatchObject({ kind: "message", agent: "w1", quote: "no, don't use tabs in this repo" })
    const r = rt.learning.apply(o.offerId)
    expect(r.learned.where).toBe(".baton/notes.md")
    expect(r.warning).toMatch(/notes are off/)
    expect(readNotes(root).map((n) => n.text)).toEqual(["Don't use tabs in this repo."])
    expect(offers(rt)).toHaveLength(0)
    expect(rt.state.feed(w.agentId).items.some((i) => i.kind === "note" && i.text.startsWith("learned: Don't use tabs"))).toBe(true)
    // the same correction again: already learned, no new offer
    await rt.userInput(w.agentId, "never use tabs in this repo")
    await tick()
    expect(offers(rt)).toHaveLength(0)
  })

  test("a plain task is not a correction", async () => {
    const { rt, w } = await setup()
    await rt.userInput(w.agentId, "add a dark mode toggle to the settings page")
    await tick()
    expect(offers(rt)).toHaveLength(0)
  })

  test("dismissed: similar corrections are not offered again", async () => {
    const { rt, w } = await setup()
    await rt.userInput(w.agentId, "stop adding emoji to the docs")
    await tick()
    rt.learning.dismiss(offers(rt)[0]!.offerId)
    expect(offers(rt)).toHaveLength(0)
    await rt.userInput(w.agentId, "don't add emoji to the docs")
    await tick()
    expect(offers(rt)).toHaveLength(0)
  })

  test("a mechanical correction becomes a house rule: config keeps its comments, the next worker is told, undo takes it out", async () => {
    const toml = '# project settings\n[rules]\n# never the lockfile\nforbid_paths = ["bun.lock"]\n'
    const { rt, w, root } = await setup(toml)
    await rt.userInput(w.agentId, "I told you: don't touch package.json")
    await tick()
    const o = offers(rt)[0]!
    expect(o).toMatchObject({ target: "rule", rule: { key: "forbid_paths", value: "package.json" } })
    const r = rt.learning.apply(o.offerId)
    expect(r.learned.where).toBe("[rules] forbid_paths")
    const cfg = readFileSync(join(root, ".baton", "config.toml"), "utf8")
    expect(cfg).toContain("# project settings")
    expect(cfg).toContain("# never the lockfile")
    expect(cfg).toContain('"package.json"')
    expect(rt.config.rules.forbid_paths).toContain("package.json")
    const block = houseRulesBlock(rt.config.rules, rt.learning.learnedHouseRules()) ?? ""
    expect(block).toContain("`package.json`")
    expect(block).toContain("Learned from the user's corrections: Don't touch package.json.")
    rt.learning.undo(r.learned.id)
    expect(rt.config.rules.forbid_paths).not.toContain("package.json")
    expect(readFileSync(join(root, ".baton", "config.toml"), "utf8")).not.toContain("package.json")
    expect(rt.learning.list().learned).toHaveLength(0)
  })

  test("the lead rewords the offer with propose_rule; the user's edit wins when applying", async () => {
    const { rt, w, root } = await setup()
    await rt.userInput(w.agentId, "no, a soft shadow, not a border")
    await tick()
    const id = offers(rt)[0]!.offerId
    rt.learning.propose("Raised surfaces (cards, menus) use a soft shadow, never a solid border.", "skill", "orchestrator")
    expect(offers(rt)).toHaveLength(1)
    expect(offers(rt)[0]).toMatchObject({ offerId: id, target: "skill", by: "orchestrator" })
    const r = rt.learning.apply(id, { text: "Cards and menus use a soft shadow, never a border." })
    expect(r.learned.where).toBe("skill house-style")
    const skill = readFileSync(join(root, ".baton", "skills", "house-style", "SKILL.md"), "utf8")
    expect(skill).toContain("- **Cards and menus use a soft shadow, never a border.**")
    expect(skill).toContain('"no, a soft shadow, not a border"')
    // new workers get the house-style skill
    const w2 = await rt.spawn({ adapter: "fake", name: "w2" })
    expect(rt.state.agents.get(w2.agentId)?.skills).toContain("house-style")
  })

  test("denying an approval with a reason tells the agent and offers a rule", async () => {
    const { rt, w, fake } = await setup()
    const f = fake("w1")
    f.emit({
      type: "permission.requested",
      data: { requestId: "p1", title: "Bash(npm install left-pad)", options: [{ optionId: "no", name: "Deny", kind: "reject_once" }] },
    })
    await tick()
    await rt.resolvePermission(w.agentId, "p1", "no", "user", undefined, "we use bun here, never npm")
    await tick()
    expect(offers(rt)[0]).toMatchObject({ text: "We use bun here, never npm.", source: { kind: "deny" } })
    const told =
      rt.agents
        .get(w.agentId)
        ?.inbox.map((m) => m.body)
        .join("\n") ?? ""
    const prompts = f.prompts.map((p) => p.text).join("\n")
    expect(`${told}\n${prompts}`).toContain('The user denied "Bash(npm install left-pad)": we use bun here, never npm')
  })

  test("learn.offer = false: no offers", async () => {
    const h = harness({ learn: { offer: false } })
    rts.push(h.rt)
    const w = await h.rt.spawn({ adapter: "fake", name: "w1" })
    await h.rt.userInput(w.agentId, "never use tabs")
    await tick()
    expect(offers(h.rt)).toHaveLength(0)
  })
})
