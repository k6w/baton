import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BatonEvent, EventType } from "@batonsh/protocol"
import { attentionItems } from "./attention.ts"
import {
  applyRule,
  baseVerb,
  type Correction,
  CorrectionDetector,
  correctionQuote,
  dismissRule,
  listLearned,
  mechanicalRule,
  proposeRule,
  ruleFromWords,
  similarRules,
  suppressedBy,
  undoLearned,
  writableSkills,
} from "./learn.ts"
import { readNotes } from "./notes.ts"
import { RunState } from "./projection.ts"

let seq = 0
function ev<T extends EventType>(type: T, data: unknown, agentId?: string, ts = 1_000_000 + seq * 1000): BatonEvent {
  seq++
  return { id: `e${seq}`, seq, ts, runId: "r1", type, data, ...(agentId ? { agentId } : {}) } as BatonEvent
}

function detector() {
  const d = new CorrectionDetector()
  d.observe(ev("agent.spawned", { agentId: "a1", name: "codex-1", adapter: "codex", cwd: "/p" }, "a1"))
  return d
}

const tmp = () => mkdtempSync(join(tmpdir(), "baton-learn-"))

describe("correction detection", () => {
  test("a telling-off in the user's message is a correction; a task is not", () => {
    expect(correctionQuote("no, don't use tabs here")?.quote).toBe("no, don't use tabs here")
    expect(correctionQuote("Always run bun test before you report.")).toBeDefined()
    expect(correctionQuote("I told you to keep the API in snake_case")).toBeDefined()
    expect(correctionQuote("stop adding comments to every line")).toBeDefined()
    expect(correctionQuote("Add a login page with email and password")).toBeUndefined()
    expect(correctionQuote("can you also fix the header?")).toBeUndefined()
    expect(correctionQuote("/merge codex-1")).toBeUndefined()
    // only the sentence that carries it
    expect(correctionQuote("Looks good overall. Never use default exports in this repo. Thanks")?.quote).toBe("Never use default exports in this repo.")
  })

  test("remember …", () => {
    const r = correctionQuote("remember that the API uses snake_case")
    expect(r?.remember).toBe(true)
  })

  test("milder words count right after an interrupt (a redirect)", () => {
    expect(correctionQuote("actually, use the existing Button component")).toBeUndefined()
    const d = detector()
    d.observe(ev("turn.interrupted", {}, "a1"))
    const c = d.observe(ev("input.pending", { inputId: "i1", text: "actually, use the existing Button component", mode: "queue" }, "a1"))
    expect(c?.kind).toBe("redirect")
    expect(c?.agent).toBe("codex-1")
  })

  test("user messages on the bus and in the composer; agents' messages never", () => {
    const d = detector()
    expect(
      d.observe(ev("bus.message", { messageId: "m1", from: "a2", to: "a1", kind: "chat", body: "never use tabs", delivery: "queue", priority: "normal" })),
    ).toBeUndefined()
    const c = d.observe(
      ev("bus.message", { messageId: "m2", from: "user", to: "a1", kind: "chat", body: "never use tabs", delivery: "queue", priority: "normal" }),
    )
    expect(c).toMatchObject({ kind: "message", agentId: "a1", agent: "codex-1", quote: "never use tabs" })
    // the same words again (the composer copy) are not a second correction
    expect(d.observe(ev("input.pending", { inputId: "i1", text: "never use tabs", mode: "queue" }, "a1"))).toBeUndefined()
  })

  test("an edited queued message is re-read", () => {
    const d = detector()
    expect(d.observe(ev("input.pending", { inputId: "i1", text: "fix the header", mode: "queue" }, "a1"))).toBeUndefined()
    expect(d.observe(ev("input.updated", { inputId: "i1", text: "fix the header, and don't touch package.json" }, "a1"))?.kind).toBe("edit")
  })

  test("a denied approval with a reason; without one it's not a correction", () => {
    const d = detector()
    d.observe(ev("permission.requested", { requestId: "p1", title: "Bash(npm install lodash)", options: [] }, "a1"))
    expect(d.observe(ev("permission.resolved", { requestId: "p1", optionId: "no", kind: "reject_once", by: "user" }, "a1"))).toBeUndefined()
    d.observe(ev("permission.requested", { requestId: "p2", title: "Bash(npm install lodash)", options: [] }, "a1"))
    const c = d.observe(ev("permission.resolved", { requestId: "p2", optionId: "no", kind: "reject_once", by: "user", reason: "we use bun, not npm" }, "a1"))
    expect(c).toMatchObject({ kind: "deny", quote: "we use bun, not npm", rejected: ["Bash(npm install lodash)"] })
    // policy denials are not the user's
    d.observe(ev("permission.requested", { requestId: "p3", title: "x", options: [] }, "a1"))
    expect(d.observe(ev("permission.resolved", { requestId: "p3", optionId: "no", kind: "reject_once", by: "policy", reason: "x" }, "a1"))).toBeUndefined()
  })

  test("a reverted hunk, a user review and a rejected plan", () => {
    const d = detector()
    const h = d.observe(ev("workspace.reverted", { file: "src/menu.ts", lines: ["-  duration: 180,", "+  duration: 400,"] }, "a1"))
    expect(h).toMatchObject({ kind: "hunk", file: "src/menu.ts", agent: "codex-1" })
    const r = d.observe(
      ev("review.verdict", { reviewId: "r", author: "a1", reviewer: "user", verdict: "changes_requested", notes: "Never log tokens. Otherwise fine." }),
    )
    expect(r).toMatchObject({ kind: "review", quote: "Never log tokens.", agentId: "a1" })
    // an agent's review is not the user correcting the team
    expect(
      d.observe(ev("review.verdict", { reviewId: "r2", author: "a1", reviewer: "a2", verdict: "changes_requested", notes: "never log tokens" })),
    ).toBeUndefined()
    expect(d.observe(ev("task.plan", { planId: "p", status: "rejected", notes: "Don't split the API into microservices." }))?.kind).toBe("plan")
  })

  test("the file an agent last edited is the correction's context", () => {
    const d = detector()
    d.observe(ev("tool.call", { toolCallId: "t", kind: "edit", name: "Edit", title: "Edit", status: "pending", locations: [{ path: "src/a.css" }] }, "a1"))
    expect(d.observe(ev("input.pending", { inputId: "i", text: "no, a soft shadow, not a border", mode: "queue" }, "a1"))?.file).toBe("src/a.css")
  })
})

describe("rule text", () => {
  const c = (quote: string, extra: Partial<Correction> = {}): Correction => ({ kind: "message", quote, ts: 0, ...extra })

  test("the user's words, as a rule", () => {
    expect(ruleFromWords("no, don't use tabs here")).toBe("Don't use tabs here.")
    expect(ruleFromWords("stop adding comments to every line!")).toBe("Don't add comments to every line.")
    expect(ruleFromWords("I told you not to touch the lockfile")).toBe("Don't touch the lockfile.")
    expect(ruleFromWords("remember that the API uses snake_case")).toBe("The API uses snake_case.")
    expect(ruleFromWords("from now on, always run the linter")).toBe("Always run the linter.")
    expect(baseVerb("using")).toBe("use")
    expect(baseVerb("putting")).toBe("put")
    expect(baseVerb("calling")).toBe("call")
  })

  test("mechanical corrections become house rules", () => {
    expect(mechanicalRule("never put Co-Authored-By in commit messages")).toEqual({ key: "commit_forbid", value: "Co-Authored-By" })
    expect(mechanicalRule('don\'t write "WIP" commits')).toEqual({ key: "commit_forbid", value: "WIP" })
    expect(mechanicalRule("commit messages must start with `feat`")).toEqual({ key: "commit_require", value: "^feat" })
    expect(mechanicalRule("don't touch package.json")).toEqual({ key: "forbid_paths", value: "package.json" })
    expect(mechanicalRule("never edit src/generated/ by hand")).toEqual({ key: "forbid_paths", value: "src/generated/" })
    expect(mechanicalRule("don't change the colors")).toBeUndefined()
    expect(proposeRule(c("I told you: don't touch package.json"))).toMatchObject({ target: "rule", rule: { key: "forbid_paths", value: "package.json" } })
    expect(proposeRule(c("no, a soft shadow, not a border")).target).toBe("note")
  })

  test("a reverted hunk and a short deny reason", () => {
    expect(proposeRule(c("", { kind: "hunk", file: "src/menu.ts", rejected: ["-  duration: 180,", "+  duration: 400,"] })).text).toBe(
      "In src/menu.ts, keep `duration: 180,`: the user rejected changing it to `duration: 400,`.",
    )
    expect(proposeRule(c("", { kind: "hunk", file: "a.ts", rejected: ["+console.log(x)"] })).text).toBe(
      "In a.ts, don't add `console.log(x)`: the user rejected it.",
    )
    expect(proposeRule(c("too slow", { kind: "deny", rejected: ["Bash(npm run e2e)"] })).text).toBe("Don't Bash(npm run e2e): too slow.")
  })

  test("similarity", () => {
    expect(similarRules("Don't use tabs.", "never use tabs")).toBe(true)
    expect(similarRules("Don't use tabs.", "The API uses snake_case.")).toBe(false)
  })
})

describe("applying, undoing and dismissing", () => {
  const source = { kind: "message" as const, quote: "no, a soft shadow, not a border", agent: "codex-1", context: "you told codex-1" }

  test("team note, then undo", () => {
    const root = tmp()
    const l = applyRule(root, { text: "Raised surfaces use a soft shadow, never a border.", target: "note", source })
    expect(readNotes(root).map((n) => n.text)).toContain("Raised surfaces use a soft shadow, never a border.")
    expect(l.where).toBe(".baton/notes.md")
    expect(listLearned(root)).toHaveLength(1)
    expect(() => applyRule(root, { text: "Raised surfaces use a soft shadow, never a border.", target: "note", source })).toThrow(/already/)
    undoLearned(root, l.id)
    expect(readNotes(root)).toHaveLength(0)
    expect(listLearned(root)).toHaveLength(0)
  })

  test("skill: creates house-style, appends with the user's words, undo removes it", () => {
    const root = tmp()
    const a = applyRule(root, { text: "Raised surfaces use a soft shadow.", target: "skill", source })
    const path = join(root, ".baton", "skills", "house-style", "SKILL.md")
    const text = readFileSync(path, "utf8")
    expect(text).toContain("name: house-style")
    expect(text).toContain("- **Raised surfaces use a soft shadow.**")
    expect(text).toContain('"no, a soft shadow, not a border" (you told codex-1)')
    expect(writableSkills(root)).toEqual(["house-style"])
    const b = applyRule(root, { text: "Menus open in 180ms or less.", target: "skill", source })
    undoLearned(root, a.id)
    const after = readFileSync(path, "utf8")
    expect(after).not.toContain("soft shadow.**")
    expect(after).toContain("Menus open in 180ms")
    undoLearned(root, b.id)
    // the file Baton created goes away with its last rule
    expect(existsSync(path)).toBe(false)
  })

  test("skill: appends to an existing hand-written skill, never to one installed from git", () => {
    const root = tmp()
    mkdirSync(join(root, ".baton", "skills", "ui"), { recursive: true })
    writeFileSync(join(root, ".baton", "skills", "ui", "SKILL.md"), "---\nname: ui\n---\n# UI\n\n- Use tokens.\n")
    applyRule(root, { text: "Menus open in 180ms.", target: "skill", skill: "ui", source })
    const t = readFileSync(join(root, ".baton", "skills", "ui", "SKILL.md"), "utf8")
    expect(t.startsWith("---\nname: ui\n---\n# UI\n\n- Use tokens.\n")).toBe(true)
    expect(t).toContain("## Learned from corrections\n- **Menus open in 180ms.**")
    mkdirSync(join(root, ".baton", "skills", "vendor"), { recursive: true })
    writeFileSync(join(root, ".baton", "skills", "vendor", "SKILL.md"), "# vendor\n")
    writeFileSync(join(root, ".baton", "skills.lock"), JSON.stringify({ skills: { vendor: {} } }))
    expect(() => applyRule(root, { text: "x y z", target: "skill", skill: "vendor", source })).toThrow(/installed/)
  })

  test("house rule: added to [rules] with the file's comments kept, undo takes it out", () => {
    const root = tmp()
    mkdirSync(join(root, ".baton"))
    const cfg = join(root, ".baton", "config.toml")
    const original = '# my project\n[features]\nnotes = true # team notes\n\n[rules]\n# keep the lockfile\nforbid_paths = ["bun.lock"]\n'
    writeFileSync(cfg, original)
    const l = applyRule(root, { text: "Don't touch package.json.", target: "rule", source })
    expect(l.rule).toEqual({ key: "forbid_paths", value: "package.json" })
    const t = readFileSync(cfg, "utf8")
    expect(t).toContain("# my project")
    expect(t).toContain("notes = true # team notes")
    expect(t).toContain("# keep the lockfile")
    expect(t).toContain('forbid_paths = [ "bun.lock", "package.json" ]')
    const c = applyRule(root, { text: "No WIP commits.", target: "rule", rule: { key: "commit_forbid", value: "WIP" }, source })
    expect(readFileSync(cfg, "utf8")).toContain('commit_forbid = [ "WIP" ]')
    undoLearned(root, l.id)
    undoLearned(root, c.id)
    expect(readFileSync(cfg, "utf8")).toBe(original.replace('["bun.lock"]', '[ "bun.lock" ]'))
    expect(() => applyRule(root, { text: "a soft shadow, not a border", target: "rule", source })).toThrow(/mechanical/)
    expect(() => applyRule(root, { text: "x", target: "rule", rule: { key: "commit_forbid", value: "(" }, source })).toThrow(/valid/)
  })

  test("dismissed (and learned) rules suppress similar offers", () => {
    const root = tmp()
    expect(suppressedBy(root, "Don't use tabs.")).toBeUndefined()
    dismissRule(root, "Don't use tabs.", "no, don't use tabs")
    expect(suppressedBy(root, "Never use tabs.")).toBe("dismissed")
    expect(suppressedBy(root, "The API uses snake_case.")).toBeUndefined()
    applyRule(root, { text: "The API uses snake_case.", target: "note", source })
    expect(suppressedBy(root, "the api uses snake_case")).toBe("learned")
  })
})

describe("offers in the run state and the inbox", () => {
  test("learn.offered shows in the inbox; learn.resolved clears it and says 'learned' in the lead's feed", () => {
    const run = new RunState()
    run.apply(ev("agent.spawned", { agentId: "lead", name: "orchestrator", adapter: "claude", cwd: "/p", isOrchestrator: true }, "lead"))
    const source = { kind: "message", quote: "never use tabs", agent: "codex-1", context: "you told codex-1" }
    run.apply(ev("learn.offered", { offerId: "o1", text: "Never use tabs.", target: "note", source }, "a1"))
    const items = attentionItems(run).filter((i) => i.kind === "learn")
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: "o1", requestId: "o1", title: "Turn this into a rule? Never use tabs." })
    // refined by the lead: same offer, new text
    run.apply(ev("learn.offered", { offerId: "o1", text: "Indent with two spaces, never tabs.", target: "note", source, by: "orchestrator" }, "a1"))
    expect(run.learnOffers.get("o1")?.text).toBe("Indent with two spaces, never tabs.")
    expect(RunState.fromSnapshot(run.snapshot()).learnOffers.size).toBe(1)
    run.apply(ev("learn.resolved", { offerId: "o1", status: "applied", text: "Indent with two spaces, never tabs.", where: ".baton/notes.md" }))
    expect(run.learnOffers.size).toBe(0)
    const feed = run.feed("lead").items
    expect(feed.at(-1)).toMatchObject({ kind: "note", text: "learned: Indent with two spaces, never tabs. (.baton/notes.md)" })
  })
})
