/**
 * House rules: format (changes kept) → checks → commit messages / forbidden paths, with the
 * acceptance check's retry budget, and the merge gate that only the user can override.
 */
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig } from "@batonsh/kernel"
import type { AdapterContext, AgentAdapter, AgentEvent, AgentSession, PromptInput } from "@batonsh/protocol"
import { git } from "./git.ts"
import { houseRulesBlock, messageViolations, pathViolations, staticViolations } from "./rules.ts"
import { Runtime } from "./runtime.ts"
import { parseBody } from "./web-view.ts"

// real git worktrees: slow machines need more than the 5s default
setDefaultTimeout(60_000)

interface Fake {
  emit: (ev: AgentEvent) => void
  prompts: PromptInput[]
  systemPrompt?: string
}

function fakeAdapter(sessions: Map<string, Fake>): AgentAdapter {
  return {
    id: "fake",
    displayName: "Fake",
    family: "exec",
    binaries: [],
    detect: async () => ({ installed: true, auth: "ok", protocols: ["exec"] }),
    capabilities: () => ({
      steer: false,
      interrupt: true,
      resume: false,
      fork: false,
      diff: false,
      usage: true,
      cost: true,
      permissions: true,
      mcp: true,
      models: [],
    }),
    async start(cfg, ctx: AdapterContext): Promise<AgentSession> {
      const f: Fake = { emit: ctx.emit, prompts: [], systemPrompt: cfg.systemPrompt }
      sessions.set(cfg.name, f)
      return {
        async prompt(input) {
          f.prompts.push(input)
          ctx.emit({ type: "turn.started", data: { turnId: `t${f.prompts.length}`, prompt: input.text } })
        },
        async interrupt() {},
        async respondPermission() {},
        async setApproval() {},
        resumeId: () => undefined,
        async close() {},
      }
    },
  }
}

const env = { state: process.env.BATON_STATE_DIR, cfg: process.env.BATON_CONFIG_DIR }
beforeAll(() => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
})
afterAll(() => {
  process.env.BATON_STATE_DIR = env.state
  process.env.BATON_CONFIG_DIR = env.cfg
})

const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

async function repo(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "baton-rules-"))
  await git(root, ["init", "-q", "-b", "main"])
  writeFileSync(join(root, "a.txt"), "one\n")
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
  return root
}

async function setup(rules: Record<string, unknown>) {
  const sessions = new Map<string, Fake>()
  const config = BatonConfig.parse({ bus: { heartbeat_s: 0 }, policy: { preset: "yolo" }, workspace: { review: "off" }, rules })
  const rt = new Runtime({ projectRoot: await repo(), config })
  rt.registry.register(fakeAdapter(sessions))
  runtimes.push(rt)
  const fake = (name: string) => sessions.get(name) as Fake
  const lead = await rt.spawn({ adapter: "fake", isOrchestrator: true })
  endTurn(fake("orchestrator"))
  const leadText = () => [...fake("orchestrator").prompts.map((p) => p.text), ...(rt.agents.get(lead.agentId)?.inbox.map((m) => m.body) ?? [])].join("\n")
  return { rt, fake, lead, leadText }
}

function endTurn(f: Fake, text = "done") {
  f.emit({ type: "message.completed", data: { messageId: `m${Math.random()}`, role: "assistant", text } })
  f.emit({ type: "turn.completed", data: { turnId: "t", stopReason: "end_turn" } })
}

async function until(pred: () => boolean, ms = 20_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(20)
  }
}

describe("house rules: pure parts", () => {
  const R = BatonConfig.parse({}).rules
  test("forbidden paths: globs, plain names at any depth, folders", () => {
    expect(pathViolations(["bun.lock", "pkg/x/bun.lock", "src/a.ts"], ["bun.lock"])).toEqual(["bun.lock", "pkg/x/bun.lock"])
    expect(pathViolations(["Cargo.lock", "a/yarn.lock", "a.ts"], ["*.lock"])).toEqual(["Cargo.lock", "a/yarn.lock"])
    expect(pathViolations(["dist/x.js", "src/dist.ts"], ["dist/"])).toEqual(["dist/x.js"])
    expect(pathViolations(["src/gen/a.ts", "src/b.ts"], ["src/gen/**"])).toEqual(["src/gen/a.ts"])
  })

  test("commit messages: forbid on any line, require only for the worker's own commits", () => {
    const r = { ...R, commit_forbid: ["^Co-Authored-By:"], commit_require: ["^(feat|fix): "] }
    expect(messageViolations("feat: x\n\nCo-Authored-By: A <a@b>", r)[0]).toContain("forbidden /^Co-Authored-By:/")
    expect(messageViolations("feat: x", r)).toEqual([])
    expect(messageViolations("wip", r)).toEqual(["doesn't match required /^(feat|fix): /"])
    expect(messageViolations("baton: w — task", r, false)).toEqual([])
    // a broken regex in config never blocks everything
    expect(messageViolations("x", { ...R, commit_forbid: ["("] })).toEqual([])
  })

  test("the worker playbook lists the rules", () => {
    expect(houseRulesBlock(R)).toBeUndefined()
    const b =
      houseRulesBlock({ ...R, format: "fmt", checks: ["lint"], commit_forbid: ["^Co-Authored-By:"], forbid_paths: ["bun.lock"], max_diff_lines: 500 }) ?? ""
    expect(b).toContain("## House rules")
    expect(b).toContain("`fmt`")
    expect(b).toContain("`lint` must pass")
    expect(b).toContain("/^Co-Authored-By:/m")
    expect(b).toContain("`bun.lock`")
    expect(b).toContain("500")
  })

  test("the web view turns the rules line into a badge", () => {
    expect(parseBody("w", "result", "result ok (+1 −0)\nfixed it\nhouse rules ✓ format, `lint`\nacceptance ✓ `t` passed").rules).toEqual({
      ok: true,
      detail: "format, `lint`",
    })
    const bad = parseBody("w", "result", "result failed\nfixed it\nhouse rules failed: check `lint` exited 1:\nboom")
    expect(bad.rules?.ok).toBe(false)
    expect(bad.rules?.detail).toContain("boom")
    expect(bad.text).toBe("fixed it")
  })
})

describe("house rules: enforcement", () => {
  test("the formatter's changes are kept and the result carries rules ✓; the playbook lists the rules", async () => {
    const { rt, fake, lead, leadText } = await setup({ format: "echo formatted> fmt.txt", checks: ["exit 0"] })
    const w = await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "work" })
    const ws = rt.collab.workspaces.byAgent.get(w.agentId)
    expect(ws?.mode).toBe("worktree")
    expect(fake("w").systemPrompt).toContain("## House rules")
    expect(fake("w").systemPrompt).toContain("`exit 0` must pass")
    expect(fake("orchestrator").systemPrompt).not.toContain("## House rules")
    writeFileSync(join(ws?.path as string, "a.txt"), "two\n")
    endTurn(fake("w"), "changed a")
    await until(() => leadText().includes("house rules ✓"))
    expect(leadText()).toContain("house rules ✓ format, `exit 0`\n")
    expect(readFileSync(join(ws?.path as string, "fmt.txt"), "utf8")).toContain("formatted")
    // the formatter's file is part of the worker's change (it gets merged)
    const r = await rt.collab.merge(w.agentId, lead.agentId)
    expect(r.status).toBe("merged")
    expect(existsSync(join(rt.projectRoot, "fmt.txt"))).toBe(true)
    expect(rt.state.feed(w.agentId).items.some((x) => x.kind === "tool" && x.title === "House rules: exit 0")).toBe(true)
  })

  test("a failing check sends the worker back with the output (two tries), then the lead hears house rules failed", async () => {
    const { rt, fake, lead, leadText } = await setup({ checks: ["echo lint-says-no && exit 4"] })
    await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "work" })
    for (let round = 0; round < 3; round++) {
      endTurn(fake("w"), "all checks pass")
      await until(() => fake("w").prompts.length >= round + 2 || leadText().includes("house rules failed"))
    }
    const back = fake("w").prompts.filter((p) => p.text.includes("House rules failed"))
    expect(back.length).toBe(2)
    expect(back[0]?.text).toContain("lint-says-no")
    expect(back[0]?.text).toContain("exited 4")
    await until(() => leadText().includes("house rules failed"))
    expect(leadText()).toContain("result failed")
    expect(leadText()).toContain("house rules failed: check `echo lint-says-no && exit 4` exited 4")
  })

  test("a commit with a forbidden trailer and a forbidden path are reported with the commit / file", async () => {
    const { rt, fake, lead, leadText } = await setup({ commit_forbid: ["^Co-Authored-By:"], forbid_paths: ["bun.lock"] })
    const w = await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, prompt: "work" })
    const path = rt.collab.workspaces.byAgent.get(w.agentId)?.path as string
    writeFileSync(join(path, "a.txt"), "two\n")
    writeFileSync(join(path, "bun.lock"), "{}\n")
    await git(path, ["add", "-A"])
    await git(path, ["commit", "-q", "-m", "feat: two\n\nCo-Authored-By: Someone <s@x>"])
    const sha = (await git(path, ["rev-parse", "HEAD"])).stdout.trim()
    endTurn(fake("w"))
    await until(() => fake("w").prompts.length >= 2)
    const msg = fake("w").prompts[1]?.text ?? ""
    expect(msg).toContain("House rules failed")
    expect(msg).toContain(`commit ${sha.slice(0, 8)} "feat: two"`)
    expect(msg).toContain("Co-Authored-By: Someone")
    expect(msg).toContain("forbidden path changed: bun.lock")
    expect(leadText()).not.toContain("result ok")
  })

  test("merge refuses a worktree that breaks the rules; force asks the user, and only their yes lands it", async () => {
    const { rt, lead } = await setup({ commit_forbid: ["^Co-Authored-By:"], forbid_paths: ["*.lock"] })
    const w = await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId })
    const path = rt.collab.workspaces.byAgent.get(w.agentId)?.path as string
    writeFileSync(join(path, "a.txt"), "two\n")
    writeFileSync(join(path, "yarn.lock"), "x\n")
    // the lead without force: refused, nothing asked
    const r1 = await rt.collab.merge(w.agentId, lead.agentId)
    expect(r1.status).toBe("failed")
    expect(r1.detail).toContain("house rules: forbidden path changed: yarn.lock")
    expect(r1.detail).toContain("force: true")
    expect(rt.state.approvals.size).toBe(0)
    expect(existsSync(join(rt.projectRoot, "yarn.lock"))).toBe(false)
    // force: the user is asked; no → refused
    const answer = async (yes: boolean) => {
      await until(() => rt.state.approvals.size > 0)
      const [id] = [...rt.state.approvals.keys()]
      await rt.resolvePermission(w.agentId, id as string, yes ? "yes" : "no")
    }
    const p2 = rt.collab.merge(w.agentId, lead.agentId, { force: true })
    await answer(false)
    const r2 = await p2
    expect(r2.status).toBe("failed")
    expect(r2.detail).toContain("didn't approve")
    // yes → it lands
    const p3 = rt.collab.merge(w.agentId, lead.agentId, { force: true })
    await answer(true)
    expect((await p3).status).toBe("merged")
    expect(existsSync(join(rt.projectRoot, "yarn.lock"))).toBe(true)
  })

  test("merge refuses when Baton's own merge commit message would break commit_forbid", async () => {
    const { rt, lead } = await setup({ commit_forbid: ["SECRET"] })
    const w = await rt.spawn({ adapter: "fake", name: "w", parentId: lead.agentId, label: "add SECRET thing" })
    writeFileSync(join(rt.collab.workspaces.byAgent.get(w.agentId)?.path as string, "a.txt"), "two\n")
    const r = await rt.collab.merge(w.agentId, lead.agentId)
    expect(r.status).toBe("failed")
    expect(r.detail).toContain("Baton's merge commit message")
  })

  test("staticViolations: diff size and commits after Baton's last merge only", async () => {
    const root = await repo()
    const base = (await git(root, ["rev-parse", "HEAD"])).stdout.trim()
    await git(root, ["commit", "-q", "--allow-empty", "-m", "old\n\nCo-Authored-By: x"])
    await git(root, ["commit", "-q", "--allow-empty", "-m", "baton: w — landed"])
    await git(root, ["commit", "-q", "--allow-empty", "-m", "new"])
    const R = { ...BatonConfig.parse({}).rules, commit_forbid: ["^Co-Authored-By:"], max_diff_lines: 3 }
    expect(await staticViolations(R, { path: root, base, files: [{ path: "a", added: 2, removed: 1 }] })).toEqual([])
    const v = await staticViolations(R, { path: root, base, files: [{ path: "a", added: 3, removed: 1 }] })
    expect(v).toEqual(["the change has 4 changed lines (max_diff_lines = 3)"])
  })
})
