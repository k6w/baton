import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { git } from "./git.ts"
import {
  type Check,
  type CiStatus,
  ciStatus,
  classifyFailure,
  extractFailures,
  type Gh,
  parsePrList,
  prMerge,
  prUpdate,
  type ShipCtx,
  ship,
  Train,
  type TrainDeps,
  type UpdateResult,
} from "./train.ts"

const T = "2026-11-29T10:00:00.1234567Z"
/** `gh run view --log-failed` format: job \t step \t timestamp line */
const failed = (step: string, lines: string[], job = "test (ubuntu-latest)") => lines.map((l) => `${job}\t${step}\t${T} ${l}`).join("\n")

const BUN_LOG = failed("Run bun run test:ci", [
  "bun test v1.3.10",
  "packages/daemon/src/collab.test.ts:",
  "\x1b[32m(pass)\x1b[0m collab > merges [3.00ms]",
  "error: expect(received).toBe(expected)",
  "",
  "Expected: 3",
  "Received: 2",
  "",
  "      at <anonymous> (packages/daemon/src/collab.test.ts:42:17)",
  "\x1b[31m(fail)\x1b[0m collab > counts merges [12.00ms]",
  "(pass) collab > other [1.00ms]",
  " 412 pass",
  " 1 fail",
  "Ran 413 tests across 60 files. [55.00s]",
  "",
  "== test summary ==",
  "FAILING  packages/daemon/src/collab.test.ts > collab > counts merges  (fails alone too)",
  "1 failing, 0 flaky",
  "##[error]Process completed with exit code 1.",
])

const FLAKY_LOG = failed("Run bun run test:ci", [
  "(fail) shell > !!command [5001.00ms]",
  "== test summary ==",
  "FLAKY    packages/daemon/src/shell.test.ts > shell > !!command  (passed alone)",
  "0 failing, 1 flaky",
  "##[error]Process completed with exit code 1.",
])

// raw job log (actions/jobs/<id>/logs): timestamps only, ##[group] wrapping per step
const TSC_LOG = [
  `${T} ##[group]Run bunx tsc -p tsconfig.json --noEmit`,
  `${T} bunx tsc -p tsconfig.json --noEmit`,
  `${T} shell: /usr/bin/bash -e {0}`,
  `${T} ##[endgroup]`,
  `${T} packages/daemon/src/train.ts(12,7): error TS2322: Type 'string' is not assignable to type 'number'.`,
  `${T} packages/cli/src/main.ts(3,1): error TS2304: Cannot find name 'foo'.`,
  `${T} ##[error]Process completed with exit code 2.`,
].join("\r\n")

const BIOME_LOG = [
  "::group::Run bunx biome check .",
  "bunx biome check .",
  "::endgroup::",
  "packages/daemon/src/train.ts:10:3 lint/style/useConst  FIXABLE  ━━━━━━━━━━",
  "",
  "  × This let declares a variable that is only assigned once.",
  "",
  "packages/daemon/src/x.ts format ━━━━━━━━━━",
  "Checked 900 files in 2s. No fixes applied.",
  "Found 1 error.",
  "::error::Process completed with exit code 1.",
].join("\n")

const INFRA_LOG = failed(
  "Run oven-sh/setup-bun@v2",
  [
    "Downloading a new version of Bun: https://github.com/oven-sh/bun/releases/...",
    "Error: getaddrinfo EAI_AGAIN github.com",
    "##[error]Failed to download bun",
  ],
  "test (windows-latest)",
)

describe("extractFailures", () => {
  test("bun (fail) lines with the assertion above them, the summary, test:ci FAILING", () => {
    const x = extractFailures(BUN_LOG)
    expect(x.bunFails).toEqual(["(fail) collab > counts merges [12.00ms]"])
    expect(x.failing).toHaveLength(1)
    expect(x.lines).toContain("error: expect(received).toBe(expected)")
    expect(x.lines).toContain("Received: 2")
    expect(x.lines).toContain(" 1 fail")
    expect(x.lines.some((l) => l.includes("(pass)"))).toBe(false)
    expect(x.lines.join("\n")).not.toContain("\x1b[")
    expect(x.errors).toEqual(["Process completed with exit code 1."])
    expect(x.steps).toEqual(["Run bun run test:ci"])
    expect(classifyFailure(x)).toBe("real")
  })

  test("test:ci FLAKY only → flaky", () => {
    const x = extractFailures(FLAKY_LOG)
    expect(x.flaky).toHaveLength(1)
    expect(x.failing).toHaveLength(0)
    expect(classifyFailure(x)).toBe("flaky")
  })

  test("tsc errors from a raw job log, ##[group] names the step, CRLF and timestamps stripped", () => {
    const x = extractFailures(TSC_LOG)
    expect(x.tsc).toEqual([
      "packages/daemon/src/train.ts(12,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "packages/cli/src/main.ts(3,1): error TS2304: Cannot find name 'foo'.",
    ])
    expect(x.lines.some((l) => l.includes("##[group]") || l.includes("shell:"))).toBe(false)
    expect(x.steps).toEqual(["Run bunx tsc -p tsconfig.json --noEmit"])
    expect(classifyFailure(x)).toBe("real")
  })

  test("biome diagnostics inside ::group:: wrapping, with the message line", () => {
    const x = extractFailures(BIOME_LOG)
    expect(x.biome[0]).toStartWith("packages/daemon/src/train.ts:10:3 lint/style/useConst")
    expect(x.lines).toContain("  × This let declares a variable that is only assigned once.")
    expect(x.lines).toContain("Found 1 error.")
    expect(x.lines).not.toContain("bunx biome check .")
    expect(classifyFailure(x)).toBe("real")
  })

  test("runner setup / network failures → infra", () => {
    const x = extractFailures(INFRA_LOG)
    expect(x.infra.length).toBeGreaterThan(0)
    expect(classifyFailure(x)).toBe("infra")
    // a failing setup step without a known message is infra too
    expect(classifyFailure(extractFailures(failed("Set up job", ["##[error]something odd"])))).toBe("infra")
  })

  test("a flaky verdict next to a type error is not retried", () => {
    expect(classifyFailure(extractFailures(`${FLAKY_LOG}\n${TSC_LOG}`))).toBe("real")
  })

  test("long excerpts are capped", () => {
    const many = Array.from({ length: 100 }, (_, i) => `(fail) t${i}`).join("\n")
    const x = extractFailures(many, 10)
    expect(x.lines).toHaveLength(10)
    expect(x.lines.at(-1)).toBe("… 91 more lines")
  })
})

test("parsePrList", () => {
  expect(parsePrList(["41", "#42,43", "https://github.com/o/r/pull/44"])).toEqual([41, 42, 43, 44])
  expect(() => parsePrList(["x"])).toThrow("not a PR number")
})

// ───────────── fake gh ─────────────

type Handler = (args: string[], input?: string) => { code?: number; stdout?: string; stderr?: string } | undefined
function fakeGh(handler: Handler): Gh & { calls: { args: string[]; input?: string }[] } {
  const calls: { args: string[]; input?: string }[] = []
  const fn = (async (args: string[], opts?: { input?: string }) => {
    calls.push({ args, input: opts?.input })
    const r = handler(args, opts?.input)
    if (!r) return { code: 1, stdout: "", stderr: `fake gh: unexpected ${args.join(" ")}` }
    return { code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" }
  }) as Gh & { calls: { args: string[]; input?: string }[] }
  fn.calls = calls
  return fn
}

const baseCtx = (gh: Gh, extra: Partial<ShipCtx> = {}): ShipCtx => ({ cwd: process.cwd(), remote: "origin", gh, trainDir: tmpdir(), ...extra })

const CHECKS = JSON.stringify([
  { name: "test (ubuntu-latest)", state: "SUCCESS", bucket: "pass", link: "https://github.com/o/r/actions/runs/7/job/70", workflow: "ci" },
  { name: "test (windows-latest)", state: "FAILURE", bucket: "fail", link: "https://github.com/o/r/actions/runs/7/job/71", workflow: "ci" },
  { name: "test (macos-latest)", state: "IN_PROGRESS", bucket: "pending", link: "https://github.com/o/r/actions/runs/7/job/72", workflow: "ci" },
])

describe("ciStatus", () => {
  test("per-check buckets, run/job ids, and excerpts from the failed job's log", async () => {
    const gh = fakeGh((a) => {
      if (a[0] === "pr" && a[1] === "checks") return { code: 1, stdout: CHECKS }
      if (a[0] === "run" && a[1] === "view" && a.includes("71")) return { stdout: BUN_LOG }
      return undefined
    })
    const s = await ciStatus(baseCtx(gh), 42)
    expect(s).toMatchObject({ pr: 42, passed: 1, failed: 1, pending: 1, green: false })
    const win = s.checks.find((c) => c.name === "test (windows-latest)") as Check
    expect(win).toMatchObject({ runId: "7", jobId: "71", kind: "real" })
    expect(win.excerpt?.bunFails).toHaveLength(1)
  })

  test("falls back to the job log API when --log-failed is empty", async () => {
    const gh = fakeGh((a) => {
      if (a[1] === "checks") return { stdout: JSON.stringify([JSON.parse(CHECKS)[1]]) }
      if (a[0] === "run") return { stdout: "" }
      if (a[0] === "api" && a[1] === "repos/{owner}/{repo}/actions/jobs/71/logs") return { stdout: TSC_LOG }
      return undefined
    })
    const s = await ciStatus(baseCtx(gh), 42)
    expect(s.checks[0]?.excerpt?.tsc).toHaveLength(2)
  })
})

describe("prMerge", () => {
  const view = JSON.stringify({ number: 5, title: "Fix it", state: "OPEN", body: "", headRefName: "baton/ship-fix", headRefOid: "abc123", baseRefName: "main" })
  const gh = (bucket: string) =>
    fakeGh((a) => {
      if (a[1] === "checks") return { stdout: JSON.stringify([{ name: "test", state: "X", bucket, link: "" }]) }
      if (a[1] === "view") return { stdout: view }
      if (a[1] === "merge") return { stdout: "merged" }
      return undefined
    })

  test("green: squash-merges the checked head, never with --admin", async () => {
    const g = gh("pass")
    const r = await prMerge(baseCtx(g), 5)
    expect(r.merged).toBe(true)
    const m = g.calls.find((c) => c.args[1] === "merge")?.args ?? []
    expect(m).toContain("--squash")
    expect(m).not.toContain("--admin")
    expect(m.slice(m.indexOf("--match-head-commit"))).toEqual(["--match-head-commit", "abc123"])
    expect(m[m.indexOf("--subject") + 1]).toBe("Fix it (#5)")
  })

  test("failing or pending: refuses; force asks the user and only a yes merges", async () => {
    for (const bucket of ["fail", "pending"]) {
      const g = gh(bucket)
      expect((await prMerge(baseCtx(g), 5)).merged).toBe(false)
      expect(g.calls.some((c) => c.args[1] === "merge")).toBe(false)
    }
    const asked: string[] = []
    const no = gh("fail")
    const r = await prMerge(
      baseCtx(no, {
        ask: async (t) => {
          asked.push(t)
          return false
        },
      }),
      5,
      { force: true },
    )
    expect(r.merged).toBe(false)
    expect(asked[0]).toContain("PR #5")
    expect(no.calls.some((c) => c.args[1] === "merge")).toBe(false)
    const yes = gh("fail")
    expect((await prMerge(baseCtx(yes, { ask: async () => true }), 5, { force: true })).merged).toBe(true)
    // force without anyone to ask: refused
    expect((await prMerge(baseCtx(gh("fail")), 5, { force: true })).merged).toBe(false)
  })

  test("the squash message is held to commit_forbid", async () => {
    const rules = { checks: [], commit_forbid: ["Fix it"], commit_require: [], forbid_paths: [] }
    const g = gh("pass")
    await expect(prMerge(baseCtx(g, { rules }), 5)).rejects.toThrow("house rules")
    expect(g.calls.some((c) => c.args[1] === "merge")).toBe(false)
  })
})

// ───────────── train state machine ─────────────

const check = (name: string, bucket: Check["bucket"], kind?: Check["kind"]): Check => ({ name, bucket, state: bucket, runId: "9", ...(kind ? { kind } : {}) })
const status = (pr: number, checks: Check[]): CiStatus => {
  const failed = checks.filter((c) => c.bucket === "fail").length
  const pending = checks.filter((c) => c.bucket === "pending").length
  return { pr, checks, failed, pending, passed: checks.length - failed - pending, green: checks.length > 0 && !failed && !pending }
}

function harness(script: Record<number, CiStatus[]>, o: { update?: (pr: number) => UpdateResult; mergeOk?: boolean } = {}) {
  const log: string[] = []
  const progress: string[] = []
  const reports: string[] = []
  const sleeps: number[] = []
  const deps: TrainDeps = {
    update: async (pr) => {
      log.push(`update ${pr}`)
      return o.update?.(pr) ?? { pr, status: "up-to-date", head: `b${pr}`, base: "main" }
    },
    status: async (pr) => {
      const q = script[pr] ?? []
      const s = q.length > 1 ? (q.shift() as CiStatus) : (q[0] as CiStatus)
      log.push(`status ${pr}`)
      return s
    },
    merge: async (pr) => {
      log.push(`merge ${pr}`)
      return { pr, merged: o.mergeOk ?? true, detail: o.mergeOk === false ? "GitHub refused the merge: required review" : "ok" }
    },
    rerun: async (run) => {
      log.push(`rerun ${run}`)
    },
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    progress: (l) => progress.push(l),
    report: (t) => reports.push(t),
    pollMs: { first: 100, max: 300 },
  }
  return { train: new Train(deps), log, progress, reports, sleeps }
}

describe("Train", () => {
  test("one at a time: update, wait (with backoff), merge, then the next", async () => {
    const h = harness({
      41: [status(41, [check("test (ubuntu-latest)", "pending")]), status(41, [check("test (ubuntu-latest)", "pending")]), status(41, [check("t", "pass")])],
      42: [status(42, []), status(42, [check("test (ubuntu-latest)", "pass")])],
    })
    h.train.add([41, 42])
    await h.train.run()
    expect(h.log).toEqual(["update 41", "status 41", "status 41", "status 41", "merge 41", "update 42", "status 42", "status 42", "merge 42"])
    expect(h.sleeps).toEqual([100, 150, 100])
    expect(h.progress).toContain("train: #41 ⏳ 0/1 ubuntu · #42 waiting")
    expect(h.progress.at(-1)).toBe("train: #41 ✓ merged · #42 ✓ merged")
    expect(h.reports).toHaveLength(1)
    expect(h.reports[0]).toStartWith("train done: merged #41, #42")
    expect(h.train.running).toBe(false)
  })

  test("a flaky failure is retried once, then merges", async () => {
    const h = harness({ 7: [status(7, [check("test (windows-latest)", "fail", "flaky")]), status(7, [check("test (windows-latest)", "pass")])] })
    h.train.add([7])
    await h.train.run()
    expect(h.log).toEqual(["update 7", "status 7", "rerun 9", "status 7", "merge 7"])
    expect(h.progress.some((l) => l.includes("retrying windows (flaky)"))).toBe(true)
  })

  test("infra failures are retried once; failing again stops the train with the excerpt", async () => {
    const bad = check("test (macos-latest)", "fail", "infra")
    bad.excerpt = extractFailures(INFRA_LOG)
    const h = harness({ 8: [status(8, [bad])], 9: [status(9, [check("t", "pass")])] })
    h.train.add([8, 9])
    await h.train.run()
    expect(h.log.filter((l) => l.startsWith("rerun"))).toHaveLength(1)
    expect(h.log).not.toContain("merge 8")
    expect(h.log).not.toContain("update 9")
    expect(h.reports[0]).toContain("train stopped at #8")
    expect(h.reports[0]).toContain("EAI_AGAIN")
    expect(h.train.cars.map((c) => c.state)).toEqual(["stopped", "waiting"])
  })

  test("a real failure stops at once, no retry", async () => {
    const h = harness({ 3: [status(3, [check("test (ubuntu-latest)", "fail", "real"), check("lint", "pass")])] })
    h.train.add([3])
    await h.train.run()
    expect(h.log).toEqual(["update 3", "status 3"])
    expect(h.reports[0]).toContain("checks failed")
    expect(h.progress.at(-1)).toBe("train: #3 ✗ 1 check failed")
  })

  test("conflicts stop the train and name the files and who got them", async () => {
    const h = harness(
      { 4: [status(4, [check("t", "pass")])] },
      { update: (pr) => ({ pr, status: "conflict", head: "b4", base: "main", files: ["a.ts", "b.ts"], worktree: "/wt/pr-4", handedTo: "claude-2" }) },
    )
    h.train.add([4])
    await h.train.run()
    expect(h.log).toEqual(["update 4"])
    expect(h.reports[0]).toContain("a.ts, b.ts")
    expect(h.reports[0]).toContain("claude-2 was asked to resolve it")
  })

  test("a refused merge stops; stop() halts between steps; adding while running queues", async () => {
    const h = harness({ 5: [status(5, [check("t", "pass")])] }, { mergeOk: false })
    h.train.add([5])
    await h.train.run()
    expect(h.reports[0]).toContain("required review")

    const s = harness({ 6: [status(6, [check("t", "pending")])], 10: [status(10, [check("t", "pass")])] })
    s.train.add([6])
    const p = s.train.run()
    expect(s.train.add([10, 6])).toBe(false)
    expect(s.train.cars.map((c) => c.pr)).toEqual([6, 10])
    s.train.stop()
    await p
    expect(s.reports[0]).toContain("train stopped")
    expect(s.log).not.toContain("merge 6")
  })

  test("gives up on checks that never finish", async () => {
    let t = 0
    const h = harness({ 11: [status(11, [check("t", "pending")])] })
    ;(h.train as unknown as { deps: TrainDeps }).deps.now = () => (t += 60_000)
    ;(h.train as unknown as { deps: TrainDeps }).deps.maxWaitMs = 5 * 60_000
    h.train.add([11])
    await h.train.run()
    expect(h.reports[0]).toContain("didn't finish in time")
  })
})

// ───────────── git: ship + pr_update against a local "remote" ─────────────

describe("ship and pr_update (local bare remote, fake gh)", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-train-"))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const origin = join(root, "origin.git")
  const repo = join(root, "repo")
  const trainDir = join(root, "train")
  const run = (cwd: string, args: string[]) => git(cwd, args)
  const setup = async () => {
    await git(root, ["init", "-q", "--bare", "-b", "main", origin])
    await git(root, ["init", "-q", "-b", "main", repo])
    await run(repo, ["config", "user.name", "Test"])
    await run(repo, ["config", "user.email", "test@example.com"])
    await run(repo, ["remote", "add", "origin", origin])
    writeFileSync(join(repo, "a.txt"), "one\ntwo\nthree\n")
    await run(repo, ["add", "a.txt"])
    await run(repo, ["commit", "-q", "-m", "init"])
    await run(repo, ["push", "-q", "origin", "main"])
  }
  const ready = setup()
  const remoteFile = async (ref: string, file: string) => (await git(repo, ["--git-dir", origin, "show", `${ref}:${file}`], { allowFail: true })).stdout

  test("ship a branch: one commit off origin/main on a fresh branch, PR body with verification", async () => {
    await ready
    await run(repo, ["checkout", "-q", "-b", "feat"])
    writeFileSync(join(repo, "b.txt"), "new\n")
    await run(repo, ["add", "b.txt"])
    await run(repo, ["commit", "-q", "-m", "Add b"])
    await run(repo, ["checkout", "-q", "main"])
    const gh = fakeGh((a) => {
      if (a[0] === "repo") return { stdout: "main\n" }
      if (a[0] === "pr" && a[1] === "create") return { stdout: "https://github.com/o/r/pull/12\n" }
      return undefined
    })
    const r = await ship(baseCtx(gh, { cwd: repo, trainDir }), "feat")
    expect(r).toMatchObject({ number: 12, branch: "baton/ship-add-b", base: "main", files: ["b.txt"] })
    expect(await remoteFile("baton/ship-add-b", "b.txt")).toBe("new\n")
    const create = gh.calls.find((c) => c.args[1] === "create")
    expect(create?.args).toContain("--head")
    expect(create?.input).toContain("### Verification")
    // the same title again gets a new branch, never an overwrite
    const again = await ship(baseCtx(gh, { cwd: repo, trainDir }), "feat")
    expect(again.branch).toBe("baton/ship-add-b-2")
    // house rules apply to the generated commit message
    const rules = { checks: [], commit_forbid: ["^Add"], commit_require: [], forbid_paths: [] }
    await expect(ship(baseCtx(gh, { cwd: repo, trainDir, rules }), "feat")).rejects.toThrow("house rules")
  })

  const viewOf = (head: string, body = "") =>
    JSON.stringify({ number: 3, title: "T", state: "OPEN", body, headRefName: head, headRefOid: "x", baseRefName: "main" })

  test("pr_update: clean merge is pushed; already up to date says so", async () => {
    await ready
    await run(repo, ["checkout", "-q", "-b", "clean", "origin/main"])
    writeFileSync(join(repo, "c.txt"), "c\n")
    await run(repo, ["add", "c.txt"])
    await run(repo, ["commit", "-q", "-m", "c"])
    await run(repo, ["push", "-q", "origin", "clean"])
    const gh = fakeGh((a) => (a[1] === "view" ? { stdout: viewOf("clean") } : undefined))
    const ctx = baseCtx(gh, { cwd: repo, trainDir })
    expect((await prUpdate(ctx, 3)).status).toBe("up-to-date")
    // main moves (unrelated file)
    await run(repo, ["checkout", "-q", "main"])
    writeFileSync(join(repo, "d.txt"), "d\n")
    await run(repo, ["add", "d.txt"])
    await run(repo, ["commit", "-q", "-m", "d"])
    await run(repo, ["push", "-q", "origin", "main"])
    expect((await prUpdate(ctx, 3)).status).toBe("updated")
    expect(await remoteFile("clean", "d.txt")).toBe("d\n")
    expect(existsSync(join(trainDir, "repo-pr-3"))).toBe(false)
  })

  test("pr_update: conflicts are reported, handed to the PR's worker, and its fix is committed and pushed", async () => {
    await ready
    await run(repo, ["checkout", "-q", "-b", "clash", "origin/main"])
    writeFileSync(join(repo, "a.txt"), "one\nTWO (branch)\nthree\n")
    await run(repo, ["commit", "-q", "-am", "branch edit"])
    await run(repo, ["push", "-q", "origin", "clash"])
    await run(repo, ["checkout", "-q", "main"])
    await run(repo, ["merge", "-q", "--ff-only", "origin/main"])
    writeFileSync(join(repo, "a.txt"), "one\nTWO (main)\nthree\n")
    await run(repo, ["commit", "-q", "-am", "main edit"])
    await run(repo, ["push", "-q", "origin", "main"])

    const handed: { agent: string; body: string }[] = []
    const gh = fakeGh((a) => (a[1] === "view" ? { stdout: viewOf("clash", "work\n<!-- baton:agent=claude-7 -->") } : undefined))
    const ctx = baseCtx(gh, {
      cwd: repo,
      trainDir,
      handoff: (agent, body) => {
        handed.push({ agent, body })
        return true
      },
    })
    const r = await prUpdate(ctx, 3)
    expect(r).toMatchObject({ status: "conflict", files: ["a.txt"], handedTo: "claude-7" })
    expect(handed[0]?.body).toContain("a.txt")
    expect(handed[0]?.body).toContain(r.worktree as string)
    const wt = r.worktree as string
    expect(readFileSync(join(wt, "a.txt"), "utf8")).toContain("<<<<<<<")

    // not fixed yet: still a conflict, nothing pushed
    const still = await prUpdate(ctx, 3)
    expect(still).toMatchObject({ status: "conflict", files: ["a.txt"] })
    expect(await remoteFile("clash", "a.txt")).toBe("one\nTWO (branch)\nthree\n")

    // the worker resolves the markers (no staging, no commit)
    writeFileSync(join(wt, "a.txt"), "one\nTWO (both)\nthree\n")
    expect((await prUpdate(ctx, 3)).status).toBe("resolved")
    expect(await remoteFile("clash", "a.txt")).toBe("one\nTWO (both)\nthree\n")
    expect(existsSync(wt)).toBe(false)
  })

  test("pr_update refuses to push to the default branch", async () => {
    await ready
    const gh = fakeGh((a) => (a[1] === "view" ? { stdout: viewOf("main") } : undefined))
    await expect(prUpdate(baseCtx(gh, { cwd: repo, trainDir }), 3)).rejects.toThrow("never pushes")
  })
})
