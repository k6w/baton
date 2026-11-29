/**
 * GitHub app mode, the pure half: what a `/baton <task>` comment (or a review on a Baton PR) asks
 * for, who may ask, and what Baton posts back. No network, no git: github-action.ts does the I/O.
 *
 * Security model (docs/github.md):
 * - only humans with write / maintain / admin on the repository can trigger a run (checked through
 *   the API, never from the payload's author_association alone); bots are ignored
 * - a pull request whose head lives in a fork is refused: its code is untrusted and the job holds
 *   the repository's secrets; `pull_request_target` never runs at all
 * - everything Baton posts goes through redactSecrets first
 */
import { redactSecrets } from "@batonsh/kernel"

// ---------- event payloads (the fields we read) ----------

export interface GhUser {
  login: string
  type?: string
}

export interface GhRepo {
  full_name: string
  default_branch?: string
  fork?: boolean
}

export interface GhPullRef {
  ref: string
  sha?: string
  repo: GhRepo | null
}

export interface GhPull {
  number: number
  title: string
  body?: string | null
  html_url?: string
  head: GhPullRef
  base: GhPullRef
}

export interface GhEvent {
  action?: string
  sender?: GhUser
  repository: GhRepo
  comment?: { id: number; body: string; user: GhUser; path?: string; line?: number | null; diff_hunk?: string; in_reply_to_id?: number }
  issue?: { number: number; title: string; body?: string | null; html_url?: string; pull_request?: unknown; labels?: { name: string }[] }
  pull_request?: GhPull
  review?: { id: number; body?: string | null; state: string; user: GhUser }
}

export interface ActionInputs {
  /** Comment prefix, `/baton` by default. */
  trigger: string
  /** A review requesting changes on a `baton/*` branch starts a follow-up run without `/baton`. */
  followReviews: boolean
  /** Branch prefix for issue runs. */
  branchPrefix: string
}

export const DEFAULT_INPUTS: ActionInputs = { trigger: "/baton", followReviews: false, branchPrefix: "baton/" }

// ---------- 1. the comment ----------

/**
 * `/baton <task>` at the start of any line of the comment → the task (the rest of that line and every
 * line after it). Quoted lines (`> /baton …`) and code blocks never trigger. `undefined` = not for us.
 */
export function parseCommand(body: string, trigger = DEFAULT_INPUTS.trigger): { task: string } | undefined {
  const lines = body.replace(/\r\n?/g, "\n").split("\n")
  let fenced = false
  const t = trigger.toLowerCase()
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).trim()
    if (/^(```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced || line.startsWith(">")) continue
    const low = line.toLowerCase()
    if (!low.startsWith(t)) continue
    const after = line.slice(trigger.length)
    // `/batonize` is not `/baton`
    if (after && !/^[\s:,]/.test(after)) continue
    const rest = [after.replace(/^[\s:,]+/, ""), ...lines.slice(i + 1)].join("\n").trim()
    return { task: rest }
  }
  return undefined
}

// ---------- 2. who may ask ----------

export function isBot(user: GhUser | undefined): boolean {
  if (!user) return true
  return user.type === "Bot" || /\[bot\]$/i.test(user.login)
}

/**
 * The response of GET /repos/{owner}/{repo}/collaborators/{user}/permission → may this user run Baton?
 * `role_name` carries maintain (and custom roles); `permission` is the legacy admin/write/read/none.
 */
export function hasWriteAccess(perm: { permission?: string; role_name?: string } | undefined): boolean {
  if (!perm) return false
  const role = (perm.role_name ?? "").toLowerCase()
  const p = (perm.permission ?? "").toLowerCase()
  return ["admin", "maintain", "write"].includes(role) || p === "admin" || p === "write"
}

// ---------- 3. event → plan ----------

export type Reply =
  | { kind: "issue"; number: number }
  /** a reply in the review-comment thread */
  | { kind: "review"; pull: number; commentId: number }

export type Plan =
  | { action: "ignore"; reason: string }
  /** a refusal we tell the user about (they did ask) */
  | { action: "refuse"; reason: string; reply: Reply }
  /** fetch the pull request first, then plan again with it (issue_comment on a PR carries only the number) */
  | { action: "need-pull"; number: number }
  | {
      action: "run"
      kind: "issue" | "pull" | "review"
      /** who asked (checked for write access before running) */
      actor: string
      number: number
      task: string
      /** the branch to check out; `create` = start it from `from` when it does not exist yet */
      branch: string
      from: string
      create: boolean
      /** open a PR from `branch` into `from` when there is none yet */
      openPull: boolean
      reply: Reply
      /** React to this comment (eyes) when the run starts. */
      ackCommentId?: number
      ackKind?: "issue" | "review"
    }

function sameRepo(pull: GhPull): boolean {
  return !!pull.head.repo && !!pull.base.repo && pull.head.repo.full_name === pull.base.repo.full_name
}

const clip = (s: string | null | undefined, n: number) => {
  const t = (s ?? "").trim()
  return t.length > n ? `${t.slice(0, n)}\n…(truncated)` : t
}

export function issueBranch(n: number, prefix = DEFAULT_INPUTS.branchPrefix): string {
  return `${prefix}issue-${n}`
}

/** The task Baton gets: the ask, plus where it came from. */
export function buildTask(
  ask: string,
  ctx:
    | { kind: "issue"; number: number; title: string; body?: string | null; repo: string }
    | { kind: "pull"; number: number; title: string; body?: string | null; repo: string }
    | { kind: "review"; number: number; title: string; repo: string; path?: string; line?: number | null; diffHunk?: string; comments?: string[] },
): string {
  const parts: string[] = []
  if (ctx.kind === "issue") {
    parts.push(ask || `Resolve issue #${ctx.number}.`)
    parts.push(`\n---\nGitHub issue ${ctx.repo}#${ctx.number}: ${ctx.title}\n\n${clip(ctx.body, 6000) || "(no description)"}`)
  } else if (ctx.kind === "pull") {
    parts.push(ask)
    parts.push(`\n---\nThis runs on pull request ${ctx.repo}#${ctx.number} (${ctx.title}); its branch is checked out.\n\n${clip(ctx.body, 4000)}`)
  } else {
    parts.push(ask || "Address this review feedback.")
    let where = `\n---\nReview feedback on pull request ${ctx.repo}#${ctx.number} (${ctx.title}); its branch is checked out.`
    if (ctx.path) where += `\nFile: ${ctx.path}${ctx.line ? `:${ctx.line}` : ""}`
    if (ctx.diffHunk) where += `\n\n\`\`\`diff\n${clip(ctx.diffHunk, 3000)}\n\`\`\``
    for (const c of ctx.comments ?? []) where += `\n\n- ${clip(c, 2000)}`
    parts.push(where)
  }
  parts.push("\nWork in the checked-out repository, keep the change focused, run the project's tests, and commit nothing outside it.")
  return parts.join("\n").trim()
}

/**
 * What to do for this event. `pull` = the pull request, when the payload lacks it (issue_comment on a
 * PR: plan once, get `need-pull`, fetch it, plan again). `reviewComments` = bodies of a review's line comments.
 */
export function planEvent(eventName: string, ev: GhEvent, opts: { inputs?: Partial<ActionInputs>; pull?: GhPull; reviewComments?: string[] } = {}): Plan {
  const inputs = { ...DEFAULT_INPUTS, ...opts.inputs }
  const repo = ev.repository.full_name
  if (eventName === "pull_request_target") return { action: "ignore", reason: "pull_request_target is never handled: it runs fork code with secrets" }

  if (eventName === "issue_comment") {
    if (ev.action !== "created" || !ev.comment || !ev.issue) return { action: "ignore", reason: "not a new comment" }
    if (isBot(ev.comment.user)) return { action: "ignore", reason: `comment by a bot (${ev.comment.user.login})` }
    const cmd = parseCommand(ev.comment.body, inputs.trigger)
    if (!cmd) return { action: "ignore", reason: `no ${inputs.trigger} command` }
    const n = ev.issue.number
    const actor = ev.comment.user.login
    if (!ev.issue.pull_request) {
      const base = ev.repository.default_branch ?? "main"
      return {
        action: "run",
        kind: "issue",
        actor,
        number: n,
        task: buildTask(cmd.task, { kind: "issue", number: n, title: ev.issue.title, body: ev.issue.body, repo }),
        branch: issueBranch(n, inputs.branchPrefix),
        from: base,
        create: true,
        openPull: true,
        reply: { kind: "issue", number: n },
        ackCommentId: ev.comment.id,
        ackKind: "issue",
      }
    }
    const pull = opts.pull
    if (!pull) return { action: "need-pull", number: n }
    if (!cmd.task) return { action: "refuse", reason: `say what to do: \`${inputs.trigger} <task>\``, reply: { kind: "issue", number: n } }
    if (!sameRepo(pull))
      return {
        action: "refuse",
        reason: "this pull request comes from a fork — Baton only runs on branches in this repository (fork code is untrusted and the job holds secrets)",
        reply: { kind: "issue", number: n },
      }
    return {
      action: "run",
      kind: "pull",
      actor,
      number: n,
      task: buildTask(cmd.task, { kind: "pull", number: n, title: pull.title, body: pull.body, repo }),
      branch: pull.head.ref,
      from: pull.base.ref,
      create: false,
      openPull: false,
      reply: { kind: "issue", number: n },
      ackCommentId: ev.comment.id,
      ackKind: "issue",
    }
  }

  if (eventName === "pull_request_review_comment") {
    const pull = ev.pull_request
    if (ev.action !== "created" || !ev.comment || !pull) return { action: "ignore", reason: "not a new review comment" }
    if (isBot(ev.comment.user)) return { action: "ignore", reason: `comment by a bot (${ev.comment.user.login})` }
    const cmd = parseCommand(ev.comment.body, inputs.trigger)
    if (!cmd) return { action: "ignore", reason: `no ${inputs.trigger} command` }
    const reply: Reply = { kind: "review", pull: pull.number, commentId: ev.comment.in_reply_to_id ?? ev.comment.id }
    if (!sameRepo(pull)) return { action: "refuse", reason: "this pull request comes from a fork — Baton only runs on branches in this repository", reply }
    return {
      action: "run",
      kind: "review",
      actor: ev.comment.user.login,
      number: pull.number,
      task: buildTask(cmd.task, {
        kind: "review",
        number: pull.number,
        title: pull.title,
        repo,
        path: ev.comment.path,
        line: ev.comment.line,
        diffHunk: ev.comment.diff_hunk,
      }),
      branch: pull.head.ref,
      from: pull.base.ref,
      create: false,
      openPull: false,
      reply,
      ackCommentId: ev.comment.id,
      ackKind: "review",
    }
  }

  if (eventName === "pull_request_review") {
    const pull = ev.pull_request
    const review = ev.review
    if (ev.action !== "submitted" || !pull || !review) return { action: "ignore", reason: "not a submitted review" }
    if (isBot(review.user)) return { action: "ignore", reason: `review by a bot (${review.user.login})` }
    const cmd = parseCommand(review.body ?? "", inputs.trigger)
    const follow = inputs.followReviews && review.state.toLowerCase() === "changes_requested" && pull.head.ref.startsWith(inputs.branchPrefix)
    if (!cmd && !follow)
      return { action: "ignore", reason: `no ${inputs.trigger} command (and not a change request on a ${inputs.branchPrefix}* branch with follow-reviews on)` }
    const reply: Reply = { kind: "issue", number: pull.number }
    if (!sameRepo(pull)) return { action: "refuse", reason: "this pull request comes from a fork — Baton only runs on branches in this repository", reply }
    const ask = cmd?.task || clip(review.body, 4000)
    return {
      action: "run",
      kind: "review",
      actor: review.user.login,
      number: pull.number,
      task: buildTask(ask, { kind: "review", number: pull.number, title: pull.title, repo, comments: opts.reviewComments }),
      branch: pull.head.ref,
      from: pull.base.ref,
      create: false,
      openPull: false,
      reply,
    }
  }

  return { action: "ignore", reason: `event ${eventName} is not handled` }
}

// ---------- 4. what the run did (from `baton run --json`) ----------

export interface RunSummary {
  /** the lead's last words */
  summary: string
  toolCalls: number
  /** commands that look like tests / checks */
  tests: { command: string; ok: boolean | undefined }[]
  costUsd: number
  failed: boolean
  errors: string[]
}

const TEST_RE =
  /\b(?:bun test|npm (?:run )?test|pnpm (?:run )?test|yarn test|npx (?:vitest|jest)|vitest|jest|pytest|go test|cargo test|mvn test|gradle test|make (?:test|check)|tsc\b|biome check|eslint|ruff|mypy|deno test|rspec|phpunit|dotnet test)/i

/** Fold the BEP JSON lines into what the reply needs. Bad lines are skipped. */
export function summarizeRun(jsonl: string): RunSummary {
  const out: RunSummary = { summary: "", toolCalls: 0, tests: [], costUsd: 0, failed: false, errors: [] }
  const lead = new Set<string>()
  const cumulative = new Map<string, number>()
  let delta = 0
  const testCalls = new Map<string, { command: string; ok: boolean | undefined }>()
  let lastAny = ""
  for (const line of jsonl.split("\n")) {
    if (!line.trim().startsWith("{")) continue
    let e: any
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    const d = e?.data ?? {}
    switch (e?.type) {
      case "agent.spawned":
        if (d.isOrchestrator || d.role === "orchestrator") lead.add(e.agentId)
        break
      case "tool.call": {
        out.toolCalls++
        const cmd = typeof d.title === "string" ? d.title : ""
        if (TEST_RE.test(cmd) && d.toolCallId) testCalls.set(d.toolCallId, { command: cmd.slice(0, 200), ok: undefined })
        break
      }
      case "tool.update": {
        const t = testCalls.get(d.toolCallId)
        if (t && d.status === "completed") t.ok = true
        if (t && d.status === "failed") t.ok = false
        break
      }
      case "usage.updated":
        if (typeof d.costUsd === "number") {
          if (d.mode === "delta") delta += d.costUsd
          else cumulative.set(e.agentId ?? "?", d.costUsd)
        }
        break
      case "message.completed":
        if (d.role === "assistant" && typeof d.text === "string" && d.text.trim()) {
          lastAny = d.text
          if (lead.has(e.agentId) || lead.size === 0) out.summary = d.text
        }
        break
      case "error":
        if (typeof d.message === "string") out.errors.push(d.message)
        if (d.fatal) out.failed = true
        break
      case "turn.completed":
        if (d.stopReason === "error" && lead.has(e.agentId)) out.failed = true
        break
    }
  }
  if (!out.summary) out.summary = lastAny
  out.costUsd = delta + [...cumulative.values()].reduce((a, b) => a + b, 0)
  // one line per distinct command, last result wins
  const seen = new Map<string, { command: string; ok: boolean | undefined }>()
  for (const t of testCalls.values()) seen.set(t.command, t)
  out.tests = [...seen.values()].slice(-10)
  return out
}

// ---------- 5. what Baton posts ----------

/** Every comment goes through this: secrets redacted, and nothing that pings people or runs Baton again. */
export function safeComment(text: string, trigger = DEFAULT_INPUTS.trigger): string {
  let t = redactSecrets(text).text
  // a reply quoting "/baton …" must not trigger another run
  t = t
    .split("\n")
    .map((l) => (l.trimStart().toLowerCase().startsWith(trigger.toLowerCase()) ? `​${l}` : l))
    .join("\n")
  // GitHub's body limit is 65536; stay well under it
  return t.length > 60000 ? `${t.slice(0, 60000)}\n…(truncated)` : t
}

const MARK = "<!-- baton -->"

export function renderSuccess(r: {
  summary: RunSummary
  changed: { files: string[]; added: number; removed: number }
  pushed?: { branch: string; commits: number }
  pullUrl?: string
  runUrl?: string
}): string {
  const s = r.summary
  const lines = [MARK, "**Baton finished.**", ""]
  if (s.summary) lines.push(clip(s.summary, 6000), "")
  if (r.changed.files.length) {
    lines.push(`**Changed** ${r.changed.files.length} file${r.changed.files.length === 1 ? "" : "s"} (+${r.changed.added} -${r.changed.removed})`)
    for (const f of r.changed.files.slice(0, 30)) lines.push(`- \`${f}\``)
    if (r.changed.files.length > 30) lines.push(`- …and ${r.changed.files.length - 30} more`)
  } else lines.push("**No file changes.**")
  lines.push("")
  if (s.tests.length) {
    lines.push("**Checks run**")
    for (const t of s.tests) lines.push(`- ${t.ok === true ? "pass" : t.ok === false ? "FAIL" : "ran"}: \`${t.command.replace(/`/g, "'")}\``)
  } else lines.push("**Checks run:** none detected")
  lines.push("")
  const facts = [`cost $${s.costUsd.toFixed(2)}`, `${s.toolCalls} tool calls`]
  if (r.pushed) facts.push(`${r.pushed.commits} commit${r.pushed.commits === 1 ? "" : "s"} pushed to \`${r.pushed.branch}\``)
  if (r.pullUrl) facts.push(`pull request: ${r.pullUrl}`)
  if (r.runUrl) facts.push(`[log](${r.runUrl})`)
  lines.push(facts.join(" · "))
  return safeComment(lines.join("\n"))
}

export function renderFailure(r: { reason: string; logTail?: string; costUsd?: number; runUrl?: string }): string {
  const lines = [MARK, `**Baton could not finish:** ${r.reason}`]
  if (r.logTail?.trim()) {
    const tail = r.logTail.trim().split("\n").slice(-40).join("\n").replace(/```/g, "'''")
    lines.push("", "<details><summary>Last log lines</summary>", "", "```", clip(tail, 8000), "```", "", "</details>")
  }
  const facts: string[] = []
  if (r.costUsd !== undefined) facts.push(`cost $${r.costUsd.toFixed(2)}`)
  if (r.runUrl) facts.push(`[full log](${r.runUrl})`)
  if (facts.length) lines.push("", facts.join(" · "))
  return safeComment(lines.join("\n"))
}

export function renderRefusal(reason: string): string {
  return safeComment(`${MARK}\n**Baton did not run:** ${reason}`)
}

export function pullBody(issue: number, s: RunSummary): string {
  return safeComment(
    [
      MARK,
      `Closes #${issue}`,
      "",
      s.summary ? clip(s.summary, 8000) : "Opened by Baton.",
      "",
      `Comment \`/baton <what to change>\` here (or on a line in the diff) to have Baton follow up.`,
    ].join("\n"),
  )
}

// ---------- 6. the workflow `baton github init` writes ----------

export function workflowYaml(opts: { uses?: string; secret?: "ANTHROPIC_API_KEY" | "OPENAI_API_KEY" | "both"; followReviews?: boolean } = {}): string {
  const uses = opts.uses ?? "k6w/baton@main"
  const secret = opts.secret ?? "both"
  // GitHub expressions: `${{ … }}` in the YAML, built here so it is not read as a template slot
  const expr = (e: string) => `\${{ ${e} }}`
  const env: string[] = []
  if (secret === "ANTHROPIC_API_KEY" || secret === "both") env.push(`          ANTHROPIC_API_KEY: ${expr("secrets.ANTHROPIC_API_KEY")}`)
  if (secret === "OPENAI_API_KEY" || secret === "both") env.push(`          OPENAI_API_KEY: ${expr("secrets.OPENAI_API_KEY")}`)
  return `# Baton: comment \`/baton <task>\` on an issue or pull request. See https://k6w.github.io/baton/github
# Agent keys are repository secrets (Settings → Secrets and variables → Actions). A Claude Pro/Max
# subscription login can't be used here: Anthropic's terms keep it to Claude Code and its apps.
name: baton

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  pull_request_review:
    types: [submitted]

permissions:
  contents: write
  pull-requests: write
  issues: write

concurrency:
  group: baton-\${{ github.event.issue.number || github.event.pull_request.number }}
  cancel-in-progress: false

jobs:
  baton:
    # cheap pre-filter; the action checks the commenter's permission through the API
    if: >-
      contains(github.event.comment.body, '/baton') ||
      contains(github.event.review.body, '/baton') ||
      github.event.review.state == 'changes_requested'
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: ${uses}
        with:
          github-token: \${{ secrets.GITHUB_TOKEN }}
          timeout-minutes: 45
          max-cost-usd: 5
          follow-reviews: ${opts.followReviews ? "true" : "false"}
        env:
${env.join("\n")}
`
}
