/**
 * /permissions: rules listed with their source (session · user · project · local), added and
 * removed — config files edited in place, comments kept — and "always allow" on a prompt saving
 * a rule (session by default, the project's config with /permissions allow … --project).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { alwaysAllowRule, appendRuleText, loadConfig, parseRuleSpec, removeRuleText } from "@batonsh/kernel"
import type { PermissionOption } from "@batonsh/protocol"

const parse = (s: string) => Bun.TOML.parse(s) as Record<string, unknown>

import { handleInput } from "./input.ts"
import { listRules, proposeRule } from "./permissions-cmd.ts"
import { Runtime } from "./runtime.ts"
import { type FakeSession, harness } from "./testing.ts"

const runtimes: Runtime[] = []
let cfgDir = ""
beforeEach(() => {
  cfgDir = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_CONFIG_DIR = cfgDir
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
})
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

async function waitFor(fn: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 5))
  }
}

const PROJECT = `# my project
[policy]
preset = "balanced" # keep it balanced

# let the tests run
[[policy.rules]]
kinds = ["execute"]
match = "^Bash\\\\(bun test"
action = "allow"

# never push
[[policy.rules]]
match = "git push"
action = "deny"

[ui]
theme = "nord"
`

describe("rule files (kernel)", () => {
  test("adding a rule appends a [[policy.rules]] block and keeps every comment", () => {
    const out = appendRuleText(PROJECT, { kinds: ["edit"], match: "^Edit\\(docs/", action: "allow" })
    expect(out.startsWith(PROJECT.trimEnd())).toBe(true)
    expect(out).toContain("# never push")
    expect(out).toContain('theme = "nord"')
    const rules = (parse(out) as { policy: { rules: unknown[] } }).policy.rules
    expect(rules).toHaveLength(3)
    expect(rules[2]).toEqual({ kinds: ["edit"], match: "^Edit\\(docs/", action: "allow" })
    // into an empty file too
    expect(parse(appendRuleText("", { action: "deny", match: "x" }))).toEqual({ policy: { rules: [{ match: "x", action: "deny" }] } })
  })

  test("removing a rule cuts its block (and the comment above it), the rest stays as written", () => {
    const out = removeRuleText(PROJECT, 0)
    expect(out).not.toContain("# let the tests run")
    expect(out).not.toContain("bun test")
    expect(out).toContain("# never push")
    expect(out).toContain('preset = "balanced" # keep it balanced')
    expect((parse(out) as { policy: { rules: unknown[] } }).policy.rules).toEqual([{ match: "git push", action: "deny" }])
    const last = removeRuleText(PROJECT, 1)
    expect(last).toContain("# let the tests run")
    expect(last).not.toContain("git push")
    expect(last).toContain("[ui]")
    expect(() => removeRuleText(PROJECT, 5)).toThrow("no rule #6")
  })

  test("a file with an inline rules = [...] array is edited in place", () => {
    const inline = `# top\n[policy]\n# my rules\nrules = [{ match = "a", action = "deny" }]\n\n[ui]\ntheme = "x" # mine\n`
    const added = appendRuleText(inline, { match: "b", action: "ask" })
    expect(added).toContain("# my rules")
    expect(added).toContain('theme = "x" # mine')
    expect((parse(added) as { policy: { rules: unknown[] } }).policy.rules).toEqual([
      { match: "a", action: "deny" },
      { match: "b", action: "ask" },
    ])
    const removed = removeRuleText(added, 0)
    expect((parse(removed) as { policy: { rules: unknown[] } }).policy.rules).toEqual([{ match: "b", action: "ask" }])
    expect(removed).toContain("# top")
  })

  test("/permissions add arguments", () => {
    expect(parseRuleSpec("allow execute ^Bash\\(npm (test|run lint)")).toEqual({
      rule: { action: "allow", kinds: ["execute"], match: "^Bash\\(npm (test|run lint)" },
      source: "session",
    })
    expect(parseRuleSpec("--project deny edit,delete @codex,claude-2 secrets/")).toEqual({
      rule: { action: "deny", kinds: ["edit", "delete"], agents: ["codex", "claude-2"], match: "secrets/" },
      source: "project",
    })
    expect(parseRuleSpec("ask git push --user").source).toBe("user")
    expect(() => parseRuleSpec("allow")).toThrow("needs a kind")
    expect(() => parseRuleSpec("maybe x")).toThrow("allow, deny or ask")
    expect(() => parseRuleSpec("deny (")).toThrow("bad regex")
  })

  test("rules from the user's and the project's files both apply, the user's first", () => {
    const root = mkdtempSync(join(tmpdir(), "baton-proj-"))
    mkdirSync(join(root, ".baton"))
    writeFileSync(join(root, ".baton", "config.toml"), '[[policy.rules]]\nmatch = "p"\naction = "deny"\n')
    writeFileSync(join(cfgDir, "config.toml"), '[[policy.rules]]\nmatch = "u"\naction = "ask"\n')
    const rules = loadConfig({ projectRoot: root, trustAll: true }).config.policy.rules
    expect(rules.map((r) => r.match)).toEqual(["u", "p"])
  })
})

describe("/permissions", () => {
  function setup(toml?: string) {
    const h = harness({ defaults: { approval: "ask", worker: "fake" } }, toml ? { toml } : {})
    runtimes.push(h.rt)
    return h
  }

  test("saving a rule re-reads the config the way the runtime loaded it (its overrides' rules stay)", async () => {
    const root = mkdtempSync(join(tmpdir(), "baton-perm-load-"))
    const configLoad = { projectRoot: root, overrides: { policy: { rules: [{ action: "deny", match: "^rm " }] } } }
    const rt = new Runtime({ projectRoot: root, config: loadConfig(configLoad).config, configLoad })
    runtimes.push(rt)
    await handleInput(rt, "/permissions add --project allow edit ^Edit\\(docs/")
    expect(rt.config.policy.rules.map((r) => r.match)).toEqual(["^Edit\\(docs/", "^rm "])
    expect(rt.policy.decide({ agentId: "a", agentName: "a", adapter: "fake", title: "rm -rf x", kind: "execute" })).toBe("deny")
  })

  test("lists every rule with its source and an id, in the order they're tried (deny rules from files first)", async () => {
    const h = setup(PROJECT)
    // the harness config doesn't load files: pick them up the way /permissions does
    writeFileSync(join(cfgDir, "config.toml"), '# mine\n[[policy.rules]]\nkinds = ["fetch"]\naction = "deny"\n')
    await handleInput(h.rt, "/permissions add ask execute ^Bash\\(make")
    const out = (await handleInput(h.rt, "/permissions")).output!
    const lines = out.split("\n")
    expect(lines[0]).toMatch(/^u1\s+user\s+deny\s+fetch/)
    expect(lines[1]).toMatch(/^p2\s+project\s+deny\s+any ~ git push/)
    expect(lines[2]).toMatch(/^s1\s+session\s+ask\s+execute ~ \^Bash\\\(make/)
    expect(lines[3]).toMatch(/^p1\s+project\s+allow\s+execute ~ \^Bash\\\(bun test/)
    // the project's allow rule wasn't trusted by the user: it says so
    expect(lines[3]).toContain("not trusted")
    const json = JSON.parse((await handleInput(h.rt, "/permissions --json")).output!)
    expect(json.map((r: { id: string; source: string }) => `${r.id}:${r.source}`)).toEqual(["u1:user", "p2:project", "s1:session", "p1:project"])
  })

  test("add --project writes .baton/config.toml in place (trusted: you added it) and applies at once; remove takes it out", async () => {
    const h = setup(PROJECT)
    const r = await handleInput(h.rt, "/permissions add --project allow edit ^Edit\\(docs/")
    expect(r.output).toBe("added p3 (project): allow edit ~ ^Edit\\(docs/")
    const file = join(h.root, ".baton", "config.toml")
    const text = readFileSync(file, "utf8")
    expect(text.startsWith(PROJECT.trimEnd())).toBe(true)
    expect(text).toContain('[[policy.rules]]\nkinds = ["edit"]\nmatch = "^Edit\\\\(docs/"\naction = "allow"')
    // in force now, and not held back for trust
    expect(listRules(h.rt).find((x) => x.id === "p3")?.untrusted).toBeUndefined()
    expect(h.rt.policy.decide({ agentId: "a", agentName: "a", adapter: "fake", title: "Edit(docs/x.md)", kind: "edit" })).toBe("allow")
    expect(loadConfig({ projectRoot: h.root }).untrusted.some((e) => e.path === "policy.rules[2]")).toBe(false)

    const gone = await handleInput(h.rt, "/permissions remove p2")
    expect(gone.output).toBe("removed p2: deny  any ~ git push")
    const after = readFileSync(file, "utf8")
    expect(after).not.toContain("git push")
    expect(after).toContain("# let the tests run")
    expect(after).toContain('preset = "balanced" # keep it balanced')
    // the rule that moved up (p3 → p2) is still trusted, still applies
    expect(listRules(h.rt).find((x) => x.id === "p2")?.rule.match).toBe("^Edit\\(docs/")
    expect(listRules(h.rt).find((x) => x.id === "p2")?.untrusted).toBeUndefined()
    expect(h.rt.policy.decide({ agentId: "a", agentName: "a", adapter: "fake", title: "Edit(docs/x.md)", kind: "edit" })).toBe("allow")
    await expect(handleInput(h.rt, "/permissions remove p9")).rejects.toThrow("no rule #9")
    await expect(handleInput(h.rt, "/permissions remove zz")).rejects.toThrow('no rule "zz"')
  })

  test("a broad session allow never beats a deny rule from a config file", async () => {
    const h = setup(PROJECT)
    // the harness started without the file's rules: adding one loads them the way /permissions does
    await handleInput(h.rt, "/permissions add --project ask fetch")
    await handleInput(h.rt, "/permissions add allow execute ^Bash\\(git")
    const d = (title: string) => h.rt.policy.decide({ agentId: "a", agentName: "a", adapter: "fake", title, kind: "execute" })
    expect(d("Bash(git push origin main)")).toBe("deny")
    expect(d("Bash(git status)")).toBe("allow")
  })

  test("session rules live only in memory and come before the files' allow rules", async () => {
    const h = setup()
    await handleInput(h.rt, "/permissions add deny execute ^Bash\\(curl")
    expect(h.rt.policy.decide({ agentId: "a", agentName: "a", adapter: "fake", title: "Bash(curl x)", kind: "execute" })).toBe("deny")
    expect(existsSync(join(h.root, ".baton", "config.toml"))).toBe(false)
    await handleInput(h.rt, "/permissions add --user allow fetch")
    expect(readFileSync(join(cfgDir, "config.toml"), "utf8")).toContain('kinds = ["fetch"]')
    expect((await handleInput(h.rt, "/permissions remove s1")).output).toContain("removed s1")
    expect(h.rt.policy.sessionRules()).toHaveLength(0)
  })
})

describe("always allow from a prompt", () => {
  const OPTIONS: PermissionOption[] = [
    { optionId: "allow_once", name: "Allow", kind: "allow_once" },
    { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
    { optionId: "reject_once", name: "Deny", kind: "reject_once" },
  ]
  async function withRequest(extra: Record<string, unknown> = {}, title = "Bash(npm test)") {
    const h = harness({ defaults: { approval: "ask", worker: "fake" }, policy: { preset: "strict" } })
    runtimes.push(h.rt)
    const info = await h.rt.spawn({ adapter: "fake", name: "w" })
    const f = h.fake("w") as FakeSession
    f.emit({ type: "permission.requested", data: { requestId: "r1", title, kind: "execute", options: OPTIONS, ...extra } })
    await waitFor(() => h.rt.state.approvals.has("r1"))
    return { h, info, f }
  }

  test("'always allow' saves a session rule for exactly that request, and the next one like it is allowed", async () => {
    const { h, info, f } = await withRequest()
    await h.rt.resolvePermission(info.agentId, "r1", "allow_always", "user")
    const rows = listRules(h.rt)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: "s1", source: "session", rule: { kinds: ["execute"], action: "allow" } })
    // another agent, same command: allowed by the rule; a different command still asks
    const req = (title: string) => h.rt.policy.decide({ agentId: "other", agentName: "o", adapter: "fake", title, kind: "execute" })
    expect(req("Bash(npm test)")).toBe("allow")
    expect(req("Bash(npm test && rm -rf /)")).toBe("ask")
    expect(req("Bash(npm publish)")).toBe("ask")
    void f
  })

  test("the agent's own suggestion (Claude's Bash(npm test:*)) is the rule it saves", async () => {
    const { h, info } = await withRequest({ rule: { kinds: ["execute"], match: "^Bash\\(npm test(\\s[^;&|<>`$\\n]*)?\\)(\\n|$)" } })
    await h.rt.resolvePermission(info.agentId, "r1", "allow_always", "user")
    const decide = (title: string) => h.rt.policy.decide({ agentId: "x", agentName: "x", adapter: "fake", title, kind: "execute" })
    expect(decide("Bash(npm test src/a.test.ts)")).toBe("allow")
    expect(decide("Bash(npm test; rm x)")).toBe("ask")
  })

  test("/permissions allow <request> --project approves it and saves the rule in .baton/config.toml", async () => {
    const { h } = await withRequest()
    const out = (await handleInput(h.rt, "/permissions allow r1 --project")).output!
    expect(out).toContain("saved rule p1 in .baton/config.toml")
    expect(h.rt.state.approvals.has("r1")).toBe(false)
    expect(readFileSync(join(h.root, ".baton", "config.toml"), "utf8")).toContain("[[policy.rules]]")
    // the project rule covers it: no session rule on top
    expect(h.rt.policy.sessionRules()).toHaveLength(0)
    expect(h.rt.policy.decide({ agentId: "x", agentName: "x", adapter: "fake", title: "Bash(npm test)", kind: "execute" })).toBe("allow")
  })

  test("a cut-off command saves no rule (it could allow more than you saw)", async () => {
    const { h, info } = await withRequest({}, "Bash(npm test …(+40 chars))")
    await h.rt.resolvePermission(info.agentId, "r1", "allow_always", "user")
    expect(listRules(h.rt)).toHaveLength(0)
    expect(proposeRule({ title: "Edit(src/a.ts)", kind: "edit" })).toEqual({ kinds: ["edit"], match: "^Edit\\(src/a\\.ts\\)(\\n|$)", action: "allow" })
  })

  test("always allow says when its rule allows more than the exact request (the card asks once more then)", () => {
    expect(alwaysAllowRule({ title: "git status", kind: "execute" })).toEqual({
      rule: { kinds: ["execute"], match: "^git status(\\n|$)", action: "allow" },
      broader: false,
    })
    const suggested = alwaysAllowRule({ title: "git status", kind: "execute", rule: { kinds: ["execute"], match: "^git( |$)" } })
    expect(suggested).toEqual({ rule: { kinds: ["execute"], match: "^git( |$)", action: "allow" }, broader: true })
    // the agent suggesting exactly this request is not broader
    expect(alwaysAllowRule({ title: "git status", kind: "execute", rule: { kinds: ["execute"], match: "^git status(\\n|$)" } }).broader).toBe(false)
    expect(alwaysAllowRule({ title: "Bash(npm test …(+40 chars))", kind: "execute" })).toEqual({ broader: false })
  })
})
