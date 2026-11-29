/**
 * `baton github action` — the GitHub Action's entry point (action.yml runs it after installing Baton).
 * Reads the event GitHub hands the job, decides through github-app.ts, checks out the branch, runs
 * `baton run --json` with the configured budget, then pushes, opens/updates the pull request and
 * replies. Every comment and log line it writes is redacted.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { redactSecrets } from "@batonsh/kernel"
import {
  type ActionInputs,
  type GhEvent,
  type GhPull,
  hasWriteAccess,
  type Plan,
  planEvent,
  pullBody,
  type Reply,
  type RunSummary,
  renderFailure,
  renderRefusal,
  renderSuccess,
  summarizeRun,
  workflowYaml,
} from "./github-app.ts"

type Env = Record<string, string | undefined>

const log = (s: string) => console.log(redactSecrets(s).text)

/** Action inputs arrive as INPUT_<NAME> (uppercased, spaces → _); `-` is kept. */
function input(env: Env, name: string, fallback = ""): string {
  return (env[`INPUT_${name.toUpperCase().replace(/ /g, "_")}`] ?? fallback).trim() || fallback
}

const truthy = (v: string) => /^(1|true|yes|on)$/i.test(v)

class Gh {
  constructor(
    private api: string,
    private token: string,
    readonly repo: string,
  ) {}
  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.api.replace(/\/$/, "")}${path.replace("{repo}", this.repo)}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "baton-github-action",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) throw new Error(`GitHub API ${method} ${path} → ${res.status} ${redactSecrets((await res.text()).slice(0, 300)).text}`)
    return (res.status === 204 ? undefined : await res.json()) as T
  }
  reply(r: Reply, body: string) {
    return r.kind === "issue"
      ? this.call("POST", `/repos/{repo}/issues/${r.number}/comments`, { body })
      : this.call("POST", `/repos/{repo}/pulls/${r.pull}/comments/${r.commentId}/replies`, { body })
  }
}

function sh(cwd: string, cmd: string[], opts: { env?: Env; allowFail?: boolean } = {}): { code: number; out: string } {
  const p = Bun.spawnSync(cmd, { cwd, env: { ...process.env, ...opts.env }, stdout: "pipe", stderr: "pipe", windowsHide: true })
  const out = `${p.stdout.toString()}${p.stderr.toString()}`.trim()
  if (p.exitCode !== 0 && !opts.allowFail) throw new Error(`${cmd.slice(0, 3).join(" ")} failed (${p.exitCode}): ${redactSecrets(out.slice(-800)).text}`)
  return { code: p.exitCode ?? 1, out }
}

function setOutput(env: Env, key: string, value: string) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${key}=${value.replace(/\n/g, " ")}\n`)
}

export async function runGithubAction(env: Env = process.env, cwd = process.cwd()): Promise<number> {
  const eventName = env.GITHUB_EVENT_NAME ?? ""
  const eventPath = env.GITHUB_EVENT_PATH
  if (!eventPath || !existsSync(eventPath)) {
    console.error("baton github action: no GITHUB_EVENT_PATH — this runs inside a GitHub Actions job")
    return 2
  }
  const ev = JSON.parse(readFileSync(eventPath, "utf8")) as GhEvent
  const token = input(env, "github-token", env.GITHUB_TOKEN ?? "")
  if (!token) {
    console.error("baton github action: no github-token input (pass secrets.GITHUB_TOKEN)")
    return 2
  }
  const gh = new Gh(env.GITHUB_API_URL ?? "https://api.github.com", token, env.GITHUB_REPOSITORY ?? ev.repository.full_name)
  const inputs: Partial<ActionInputs> = {
    trigger: input(env, "trigger", "/baton"),
    followReviews: truthy(input(env, "follow-reviews", "false")),
    branchPrefix: input(env, "branch-prefix", "baton/"),
  }
  const runUrl = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${gh.repo}/actions/runs/${env.GITHUB_RUN_ID}` : undefined

  let plan: Plan = planEvent(eventName, ev, { inputs })
  if (plan.action === "need-pull") {
    const pull = await gh.call<GhPull>("GET", `/repos/{repo}/pulls/${plan.number}`)
    plan = planEvent(eventName, ev, { inputs, pull })
  }
  if (plan.action === "run" && eventName === "pull_request_review" && ev.review && ev.pull_request) {
    const comments = await gh
      .call<{ body: string; path?: string; line?: number }[]>("GET", `/repos/{repo}/pulls/${ev.pull_request.number}/reviews/${ev.review.id}/comments`)
      .catch(() => [])
    plan = planEvent(eventName, ev, { inputs, reviewComments: comments.map((c) => `${c.path ? `${c.path}${c.line ? `:${c.line}` : ""}: ` : ""}${c.body}`) })
  }
  if (plan.action === "ignore") {
    log(`baton: nothing to do — ${plan.reason}`)
    return 0
  }

  // only people who could push this change themselves may ask for it
  const actor = plan.action === "run" ? plan.actor : (ev.comment?.user.login ?? ev.review?.user.login ?? ev.sender?.login ?? "")
  const perm = await gh
    .call<{ permission?: string; role_name?: string }>("GET", `/repos/{repo}/collaborators/${encodeURIComponent(actor)}/permission`)
    .catch(() => undefined)
  if (!hasWriteAccess(perm)) {
    log(`baton: ignored — ${actor} has ${perm?.role_name ?? perm?.permission ?? "no"} access; Baton runs for write, maintain or admin only`)
    return 0
  }
  if (plan.action === "refuse") {
    await gh.reply(plan.reply, renderRefusal(plan.reason))
    log(`baton: refused — ${plan.reason}`)
    return 0
  }
  if (plan.action !== "run") return 0
  const p = plan
  if (p.ackCommentId) {
    const path =
      p.ackKind === "review" ? `/repos/{repo}/pulls/comments/${p.ackCommentId}/reactions` : `/repos/{repo}/issues/comments/${p.ackCommentId}/reactions`
    await gh.call("POST", path, { content: "eyes" }).catch(() => {})
  }

  const baton = input(env, "baton-bin", "baton")
  const logFile = join(env.RUNNER_TEMP ?? cwd, "baton-run.jsonl")
  let summary: RunSummary | undefined
  let tail = ""
  try {
    // ---- the branch
    sh(cwd, ["git", "config", "user.name", input(env, "git-user-name", "baton[bot]")])
    sh(cwd, ["git", "config", "user.email", input(env, "git-user-email", "baton[bot]@users.noreply.github.com")])
    const remote = sh(cwd, ["git", "ls-remote", "--exit-code", "--heads", "origin", p.branch], { allowFail: true }).code === 0
    if (remote) {
      sh(cwd, ["git", "fetch", "--no-tags", "origin", `+refs/heads/${p.branch}:refs/remotes/origin/${p.branch}`])
      sh(cwd, ["git", "checkout", "-B", p.branch, `origin/${p.branch}`])
    } else if (p.create) {
      sh(cwd, ["git", "fetch", "--no-tags", "origin", `+refs/heads/${p.from}:refs/remotes/origin/${p.from}`])
      sh(cwd, ["git", "checkout", "-B", p.branch, `origin/${p.from}`])
    } else throw new Error(`branch ${p.branch} is not on origin`)
    const baseSha = sh(cwd, ["git", "rev-parse", "HEAD"]).out

    // ---- the run
    if (truthy(input(env, "trust-project", "true"))) sh(cwd, [baton, "trust", "--yes"], { allowFail: true })
    const timeoutS = Math.max(60, Math.round(Number(input(env, "timeout-minutes", "45")) * 60))
    const runEnv: Env = {
      BATON_BUDGET__RUN_USD: String(Number(input(env, "max-cost-usd", "5")) || 5),
      BATON_BUDGET__MAX_AGENTS: String(Number(input(env, "max-agents", "4")) || 4),
      BATON_BUDGET__SOFT_MAX_AGENTS: "0",
      BATON_FEATURES__ACCEPTANCE: "true",
      NO_COLOR: "1",
    }
    const agent = input(env, "agent")
    if (agent) runEnv.BATON_ORCHESTRATOR__AGENT = JSON.stringify(agent)
    const autonomy = input(env, "autonomy", "auto")
    log(`baton: ${p.kind} #${p.number} on ${p.branch} (budget $${runEnv.BATON_BUDGET__RUN_USD}, ${Math.round(timeoutS / 60)} min, autonomy ${autonomy})`)
    const proc = Bun.spawn([baton, "run", "--json", "--approve", "none", "--autonomy", autonomy, "--timeout", String(timeoutS), "--", p.task], {
      cwd,
      env: { ...process.env, ...runEnv },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    })
    const errText = new Response(proc.stderr).text()
    let out = ""
    const dec = new TextDecoder()
    for await (const chunk of proc.stdout) {
      const s = dec.decode(chunk, { stream: true })
      out += s
      appendFileSync(logFile, s)
    }
    const code = await proc.exited
    const stderr = await errText
    sh(cwd, [baton, "stop"], { allowFail: true })
    summary = summarizeRun(out)
    tail = [readableTail(out), stderr].filter(Boolean).join("\n")
    for (const l of readableTail(out, 200).split("\n")) log(l)
    if (code !== 0 || summary.failed)
      throw new Error(
        code === 124
          ? `timed out after ${Math.round(timeoutS / 60)} minutes`
          : `the run failed (exit ${code})${summary.errors.length ? `: ${summary.errors.at(-1)}` : ""}`,
      )

    // ---- commit what's left uncommitted (Baton's own state stays out)
    sh(cwd, ["git", "add", "-A", "--", ".", ":(exclude).baton"])
    if (sh(cwd, ["git", "diff", "--cached", "--quiet"], { allowFail: true }).code !== 0) {
      const subject = (p.task.split("\n")[0] ?? "").slice(0, 60)
      sh(cwd, ["git", "commit", "-m", `baton: ${subject}`, "-m", `Requested by @${p.actor} in #${p.number}.`])
    }
    const commits = Number(sh(cwd, ["git", "rev-list", "--count", `${baseSha}..HEAD`]).out) || 0
    const changed = diffStat(sh(cwd, ["git", "diff", "--numstat", baseSha, "HEAD"]).out)
    let pullUrl: string | undefined
    if (commits > 0) {
      sh(cwd, ["git", "push", "origin", `HEAD:refs/heads/${p.branch}`])
      if (p.openPull) {
        const owner = gh.repo.split("/")[0]
        const open = await gh.call<{ html_url: string }[]>("GET", `/repos/{repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${p.branch}`)}`)
        pullUrl = open[0]?.html_url
        if (!pullUrl) {
          const title = `Baton: ${ev.issue?.title ?? `issue #${p.number}`}`.slice(0, 200)
          const draft = truthy(input(env, "draft", "false"))
          const pr = await gh.call<{ html_url: string }>("POST", "/repos/{repo}/pulls", {
            title,
            head: p.branch,
            base: p.from,
            body: pullBody(p.number, summary),
            draft,
          })
          pullUrl = pr.html_url
        }
        setOutput(env, "pull-request", pullUrl)
      }
    }
    await gh.reply(p.reply, renderSuccess({ summary, changed, pushed: commits ? { branch: p.branch, commits } : undefined, pullUrl, runUrl }))
    setOutput(env, "cost-usd", summary.costUsd.toFixed(4))
    log(`baton: done — ${commits} commit(s), $${summary.costUsd.toFixed(2)}`)
    return 0
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    sh(cwd, [baton, "stop"], { allowFail: true })
    log(`baton: failed — ${reason}`)
    await gh
      .reply(p.reply, renderFailure({ reason, logTail: tail, costUsd: summary?.costUsd, runUrl }))
      .catch((e) => log(`baton: could not post the failure comment: ${e}`))
    return 1
  }
}

/** The last readable lines of a BEP stream: messages, tool titles and errors instead of raw JSON. */
export function readableTail(jsonl: string, max = 40): string {
  const lines: string[] = []
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue
    let e: any
    try {
      e = JSON.parse(line)
    } catch {
      lines.push(line)
      continue
    }
    const d = e?.data ?? {}
    if (e.type === "tool.call") lines.push(`● ${d.title}`)
    else if (e.type === "tool.update" && d.status === "failed") lines.push(`  ✗ ${d.summary ?? "failed"}`)
    else if (e.type === "message.completed" && d.role === "assistant") lines.push(String(d.text ?? "").split("\n")[0] ?? "")
    else if (e.type === "error") lines.push(`✗ ${d.message}`)
  }
  return lines.slice(-max).join("\n")
}

export function diffStat(numstat: string): { files: string[]; added: number; removed: number } {
  const out = { files: [] as string[], added: 0, removed: 0 }
  for (const l of numstat.split("\n")) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l.trim())
    if (!m) continue
    out.files.push(m[3] as string)
    out.added += Number(m[1]) || 0
    out.removed += Number(m[2]) || 0
  }
  return out
}

/** `baton github init [--force] [--secret anthropic|openai|both] [--follow-reviews] [--ref <action ref>]` → the workflow file. */
export function githubInit(root: string, flags: Record<string, string | boolean>): string {
  const target = join(root, ".github", "workflows", "baton.yml")
  if (existsSync(target) && !flags.force) throw new Error(`${target} already exists (--force to overwrite)`)
  const s = typeof flags.secret === "string" ? flags.secret.toLowerCase() : "both"
  const secret = s === "anthropic" ? "ANTHROPIC_API_KEY" : s === "openai" ? "OPENAI_API_KEY" : "both"
  const uses = typeof flags.ref === "string" ? flags.ref : undefined
  mkdirSync(join(root, ".github", "workflows"), { recursive: true })
  writeFileSync(target, workflowYaml({ uses, secret, followReviews: !!flags["follow-reviews"] }))
  return target
}
