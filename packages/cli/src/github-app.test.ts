import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { diffStat, githubInit, readableTail } from "./github-action.ts"
import {
  buildTask,
  type GhEvent,
  type GhPull,
  hasWriteAccess,
  isBot,
  parseCommand,
  planEvent,
  pullBody,
  renderFailure,
  renderRefusal,
  renderSuccess,
  safeComment,
  summarizeRun,
  workflowYaml,
} from "./github-app.ts"

const FIX = join(import.meta.dir, "fixtures", "github")
const load = <T = GhEvent>(name: string): T => JSON.parse(readFileSync(join(FIX, name), "utf8")) as T
const withBody = (ev: GhEvent, body: string): GhEvent => ({ ...ev, comment: { ...ev.comment!, body } })

describe("parseCommand", () => {
  test("finds /baton on any line and takes the rest as the task", () => {
    expect(parseCommand("/baton fix the bug")).toEqual({ task: "fix the bug" })
    expect(parseCommand("Thanks!\n/baton fix it\nand add a test")).toEqual({ task: "fix it\nand add a test" })
    expect(parseCommand("  /Baton: tidy up")).toEqual({ task: "tidy up" })
    expect(parseCommand("/baton")).toEqual({ task: "" })
    expect(parseCommand("/baton\r\ndo it")).toEqual({ task: "do it" })
  })
  test("ignores look-alikes, quotes and code blocks", () => {
    expect(parseCommand("please /baton this")).toBeUndefined()
    expect(parseCommand("/batonize everything")).toBeUndefined()
    expect(parseCommand("> /baton fix it")).toBeUndefined()
    expect(parseCommand("```\n/baton fix it\n```")).toBeUndefined()
    expect(parseCommand("```\nx\n```\n/baton after the block")).toEqual({ task: "after the block" })
    expect(parseCommand("no command here")).toBeUndefined()
  })
  test("custom trigger", () => {
    expect(parseCommand("/bot go", "/bot")).toEqual({ task: "go" })
    expect(parseCommand("/baton go", "/bot")).toBeUndefined()
  })
})

describe("permission gating", () => {
  test("write, maintain and admin may run Baton; read, triage and none may not", () => {
    expect(hasWriteAccess({ permission: "admin", role_name: "admin" })).toBe(true)
    expect(hasWriteAccess({ permission: "write", role_name: "maintain" })).toBe(true)
    expect(hasWriteAccess({ permission: "write", role_name: "write" })).toBe(true)
    expect(hasWriteAccess({ permission: "read", role_name: "triage" })).toBe(false)
    expect(hasWriteAccess({ permission: "read", role_name: "read" })).toBe(false)
    expect(hasWriteAccess({ permission: "none" })).toBe(false)
    expect(hasWriteAccess(undefined)).toBe(false)
  })
  test("bots are recognised by type or [bot] suffix", () => {
    expect(isBot({ login: "dependabot[bot]" })).toBe(true)
    expect(isBot({ login: "ci", type: "Bot" })).toBe(true)
    expect(isBot({ login: "alice", type: "User" })).toBe(false)
    expect(isBot(undefined)).toBe(true)
  })
})

describe("planEvent", () => {
  test("issue comment → branch baton/issue-<n> from the default branch, open a PR, reply on the issue", () => {
    const p = planEvent("issue_comment", load("issue-comment.json"))
    if (p.action !== "run") throw new Error(`expected run, got ${p.action}`)
    expect(p.kind).toBe("issue")
    expect(p.actor).toBe("alice")
    expect(p.branch).toBe("baton/issue-12")
    expect(p.from).toBe("main")
    expect(p.create).toBe(true)
    expect(p.openPull).toBe(true)
    expect(p.reply).toEqual({ kind: "issue", number: 12 })
    expect(p.ackCommentId).toBe(9001)
    expect(p.task).toContain("fix this and add a test")
    expect(p.task).toContain("acme/app#12: Login button does nothing")
    expect(p.task).toContain("Safari")
  })
  test("bare /baton on an issue resolves the issue", () => {
    const p = planEvent("issue_comment", withBody(load("issue-comment.json"), "/baton"))
    expect(p.action === "run" && p.task.startsWith("Resolve issue #12.")).toBe(true)
  })
  test("custom branch prefix", () => {
    const p = planEvent("issue_comment", load("issue-comment.json"), { inputs: { branchPrefix: "bot/" } })
    expect(p.action === "run" && p.branch).toBe("bot/issue-12")
  })
  test("comments without the command, edits and bots are ignored", () => {
    const ev = load("issue-comment.json")
    expect(planEvent("issue_comment", withBody(ev, "looks good")).action).toBe("ignore")
    expect(planEvent("issue_comment", { ...ev, action: "edited" }).action).toBe("ignore")
    expect(planEvent("issue_comment", { ...ev, comment: { ...ev.comment!, user: { login: "github-actions[bot]", type: "Bot" } } }).action).toBe("ignore")
  })
  test("comment on a PR → needs the PR, then runs on its head branch and replies on the PR", () => {
    const ev = load("pr-comment.json")
    expect(planEvent("issue_comment", ev)).toEqual({ action: "need-pull", number: 40 })
    const p = planEvent("issue_comment", ev, { pull: load<GhPull>("pull-same-repo.json") })
    if (p.action !== "run") throw new Error(`expected run, got ${p.action}`)
    expect(p.kind).toBe("pull")
    expect(p.branch).toBe("feat/search")
    expect(p.create).toBe(false)
    expect(p.openPull).toBe(false)
    expect(p.reply).toEqual({ kind: "issue", number: 40 })
    expect(p.task).toContain("rename `q` to `query`")
  })
  test("PR from a fork is refused, with a reply", () => {
    const p = planEvent("issue_comment", load("pr-comment.json"), { pull: load<GhPull>("pull-fork.json") })
    expect(p.action).toBe("refuse")
    expect(p.action === "refuse" && p.reason).toContain("fork")
  })
  test("PR comment needs a task", () => {
    const p = planEvent("issue_comment", withBody(load("pr-comment.json"), "/baton"), { pull: load<GhPull>("pull-same-repo.json") })
    expect(p.action).toBe("refuse")
  })
  test("review comment → follow-up on the PR branch, reply in the thread, file context in the task", () => {
    const p = planEvent("pull_request_review_comment", load("review-comment.json"))
    if (p.action !== "run") throw new Error(`expected run, got ${p.action}`)
    expect(p.kind).toBe("review")
    expect(p.branch).toBe("baton/issue-12")
    expect(p.reply).toEqual({ kind: "review", pull: 55, commentId: 7001 })
    expect(p.ackKind).toBe("review")
    expect(p.task).toContain("use the shared helper")
    expect(p.task).toContain("src/login.ts:18")
    expect(p.task).toContain("doLogin()")
  })
  test("a reply in a thread answers the thread's first comment", () => {
    const ev = load("review-comment.json")
    const p = planEvent("pull_request_review_comment", { ...ev, comment: { ...ev.comment!, id: 7002, in_reply_to_id: 7001 } })
    expect(p.action === "run" && p.reply).toEqual({ kind: "review", pull: 55, commentId: 7001 })
  })
  test("review comment on a fork PR is refused", () => {
    const ev = load("review-comment.json")
    const p = planEvent("pull_request_review_comment", { ...ev, pull_request: load<GhPull>("pull-fork.json") })
    expect(p.action).toBe("refuse")
  })
  test("changes requested on a baton/* branch runs only with follow-reviews", () => {
    const ev = load("review-changes-requested.json")
    expect(planEvent("pull_request_review", ev).action).toBe("ignore")
    const p = planEvent("pull_request_review", ev, { inputs: { followReviews: true }, reviewComments: ["src/a.ts:3: avoid sleep()"] })
    if (p.action !== "run") throw new Error(`expected run, got ${p.action}`)
    expect(p.task).toContain("make it deterministic")
    expect(p.task).toContain("avoid sleep()")
    expect(p.reply).toEqual({ kind: "issue", number: 55 })
    // not a Baton branch
    const other = { ...ev, pull_request: { ...ev.pull_request!, head: { ...ev.pull_request!.head, ref: "feat/x" } } }
    expect(planEvent("pull_request_review", other, { inputs: { followReviews: true } }).action).toBe("ignore")
    // approvals never trigger
    expect(planEvent("pull_request_review", { ...ev, review: { ...ev.review!, state: "approved" } }, { inputs: { followReviews: true } }).action).toBe("ignore")
  })
  test("a review body with /baton runs on any same-repo branch", () => {
    const ev = load("review-changes-requested.json")
    const p = planEvent("pull_request_review", { ...ev, review: { ...ev.review!, state: "commented", body: "/baton add docs" } })
    expect(p.action === "run" && p.task.startsWith("add docs")).toBe(true)
  })
  test("pull_request_target and other events never run", () => {
    expect(planEvent("pull_request_target", load("review-comment.json")).action).toBe("ignore")
    expect(planEvent("push", load("issue-comment.json")).action).toBe("ignore")
  })
})

describe("summarizeRun", () => {
  test("lead summary, checks with results, cost across cumulative and delta usage", () => {
    const s = summarizeRun(readFileSync(join(FIX, "run.jsonl"), "utf8"))
    expect(s.summary).toBe("Fixed the Safari click handler and added a regression test.")
    expect(s.toolCalls).toBe(3)
    expect(s.tests).toEqual([
      { command: "Ran bun test src/login.test.ts", ok: true },
      { command: "Ran bunx tsc --noEmit", ok: false },
    ])
    expect(s.costUsd).toBeCloseTo(1.15, 5)
    expect(s.failed).toBe(false)
  })
  test("fatal errors mark the run failed", () => {
    const s = summarizeRun('{"type":"error","data":{"message":"adapter crashed","fatal":true}}')
    expect(s.failed).toBe(true)
    expect(s.errors).toEqual(["adapter crashed"])
  })
})

describe("comments are redacted", () => {
  const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"
  const gh = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"
  const base = summarizeRun("")
  test("success reply: summary, files, checks, cost — and no secrets", () => {
    const body = renderSuccess({
      summary: { ...base, summary: `Done. I used ANTHROPIC_API_KEY=${key} to test.`, costUsd: 0.42, toolCalls: 7, tests: [{ command: "bun test", ok: true }] },
      changed: { files: ["src/a.ts", "src/a.test.ts"], added: 12, removed: 3 },
      pushed: { branch: "baton/issue-12", commits: 1 },
      pullUrl: "https://github.com/acme/app/pull/55",
    })
    expect(body).not.toContain(key)
    expect(body).toContain("[REDACTED]")
    expect(body).toContain("`src/a.ts`")
    expect(body).toContain("+12 -3")
    expect(body).toContain("pass: `bun test`")
    expect(body).toContain("cost $0.42")
    expect(body).toContain("1 commit pushed to `baton/issue-12`")
    expect(body).toContain("https://github.com/acme/app/pull/55")
  })
  test("failure reply carries the redacted log tail", () => {
    const body = renderFailure({ reason: "the run failed (exit 1)", logTail: `● Ran curl -H "Authorization: token ${gh}"\n✗ boom`, costUsd: 0.1 })
    expect(body).not.toContain(gh)
    expect(body).toContain("✗ boom")
    expect(body).toContain("<details>")
    expect(body).toContain("cost $0.10")
  })
  test("refusal and PR body are redacted too", () => {
    expect(renderRefusal(`bad ${gh}`)).not.toContain(gh)
    expect(pullBody(12, { ...base, summary: `token=${gh}` })).not.toContain(gh)
    expect(pullBody(12, base)).toContain("Closes #12")
  })
  test("a reply never re-triggers Baton", () => {
    const out = safeComment("summary:\n/baton do it again")
    expect(parseCommand(out)).toBeUndefined()
  })
})

describe("helpers", () => {
  test("readableTail turns BEP into lines", () => {
    const t = readableTail(readFileSync(join(FIX, "run.jsonl"), "utf8"))
    expect(t).toContain("● Ran bun test src/login.test.ts")
    expect(t).toContain("✗ 1 error")
    expect(t).toContain("not json at all")
  })
  test("diffStat sums numstat", () => {
    expect(diffStat("3\t1\tsrc/a.ts\n-\t-\tlogo.png\n")).toEqual({ files: ["src/a.ts", "logo.png"], added: 3, removed: 1 })
  })
  test("buildTask clips huge bodies", () => {
    const t = buildTask("x", { kind: "issue", number: 1, title: "t", body: "a".repeat(10_000), repo: "o/r" })
    expect(t.length).toBeLessThan(7000)
    expect(t).toContain("(truncated)")
  })
})

describe("baton github init", () => {
  test("workflow has the triggers, permissions and secret names", () => {
    const y = workflowYaml({ secret: "both" })
    for (const s of [
      "issue_comment:",
      "pull_request_review_comment:",
      "pull_request_review:",
      "contents: write",
      "pull-requests: write",
      "issues: write",
      "secrets.ANTHROPIC_API_KEY",
      "secrets.OPENAI_API_KEY",
      "uses: k6w/baton@main",
      "github-token: $" + "{{ secrets.GITHUB_TOKEN }}",
    ])
      expect(y).toContain(s)
    expect(y).not.toContain("pull_request_target")
    expect(workflowYaml({ secret: "OPENAI_API_KEY" })).not.toContain("ANTHROPIC_API_KEY:")
  })
  test("writes .github/workflows/baton.yml and refuses to overwrite without --force", () => {
    const dir = mkdtempSync(join(tmpdir(), "baton-gh-"))
    try {
      const file = githubInit(dir, { secret: "anthropic", "follow-reviews": true })
      const y = readFileSync(file, "utf8")
      expect(file.replace(/\\/g, "/")).toEndWith(".github/workflows/baton.yml")
      expect(y).toContain("follow-reviews: true")
      expect(y).not.toContain("OPENAI_API_KEY:")
      expect(() => githubInit(dir, {})).toThrow(/already exists/)
      expect(() => githubInit(dir, { force: true })).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
