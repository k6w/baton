/**
 * Shipping with a merge train: what a lead does by hand at the end of a day of parallel work, as tools.
 *
 * - ship: a worker's work (merged into the project or still in its worktree) or a branch becomes one
 *   commit on a fresh branch off <remote>/<default>, pushed, and opened as a pull request.
 * - ciStatus: per-check state of a PR, and for failed jobs the log lines that matter (bun `(fail)`
 *   lines, test:ci FLAKY / FAILING verdicts, tsc and biome errors).
 * - prUpdate: merge <remote>/<default> into the PR branch; on conflicts the merge is left in a
 *   worktree and handed to the worker that wrote it (a second prUpdate commits and pushes the fix).
 * - prMerge: squash-merge when every check passed; otherwise only with the user's yes in the inbox.
 * - Train: PRs one at a time — update, wait for checks, retry a flaky or infrastructural failure
 *   once, merge, next — stopping with the log excerpt for anything else.
 *
 * Guardrails: pushes are never forced, the default branch is never pushed to, `gh pr merge` never
 * gets `--admin`, and generated commit messages are checked against the house rules (commit_forbid).
 * Everything talks to GitHub through an injectable `gh` runner, so tests never reach the network.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { stateDir } from "@batonsh/kernel"
import { diffPatch, git, userIdentity } from "./git.ts"
import { messageViolations, type Rules } from "./rules.ts"
import type { Runtime } from "./runtime.ts"

// ───────────────────────────── gh runner ─────────────────────────────

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

/** Runs `gh <args>`. Injectable: tests pass a fake. */
export type Gh = (args: string[], opts?: { input?: string; timeoutMs?: number }) => Promise<RunResult>

export function realGh(cwd: string): Gh {
  return async (args, opts = {}) => {
    if (!Bun.which("gh")) throw new Error("the GitHub CLI (gh) isn't installed: https://cli.github.com — then `gh auth login`")
    const proc = Bun.spawn(["gh", ...args], {
      cwd,
      windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1", GH_NO_UPDATE_NOTIFIER: "1" },
      stdin: opts.input !== undefined ? new TextEncoder().encode(opts.input) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? 120_000)
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    const code = await proc.exited
    clearTimeout(timer)
    return { code, stdout, stderr }
  }
}

async function ghOk(gh: Gh, args: string[], opts?: { input?: string; timeoutMs?: number }): Promise<string> {
  const r = await gh(args, opts)
  if (r.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || r.stdout).trim().slice(0, 600)}`)
  return r.stdout
}

async function ghJson<T>(gh: Gh, args: string[]): Promise<T> {
  const out = await ghOk(gh, args)
  try {
    return JSON.parse(out) as T
  } catch {
    throw new Error(`gh ${args.slice(0, 2).join(" ")}: unexpected output ${out.slice(0, 200)}`)
  }
}

// ───────────────────────────── log excerpts (pure) ─────────────────────────────

export interface LogExcerpt {
  /** What to show: the matched lines in log order, capped. */
  lines: string[]
  /** test:ci verdict lines. */
  flaky: string[]
  failing: string[]
  /** bun's `(fail) …` lines. */
  bunFails: string[]
  tsc: string[]
  biome: string[]
  /** `##[error]` / `::error::` annotations. */
  errors: string[]
  /** Lines that point at the runner / network / install, not the code. */
  infra: string[]
  /** Steps (from `gh run view --log-failed`'s step column, or ::group:: names) the excerpt came from. */
  steps: string[]
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
// (a log may start with a byte-order mark)
const STAMP = /^[^\d\s]?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/

const INFRA = [
  /The runner has received a shutdown signal/i,
  /lost communication with the server/i,
  /The operation was canceled/i,
  /No space left on device/i,
  /Could not resolve host/i,
  /\bE(?:CONNRESET|TIMEDOUT|AI_AGAIN|CONNREFUSED)\b/,
  /\b(?:502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out)\b/i,
  /\bAPI rate limit exceeded\b/i,
  /Unable to (?:resolve|download) action/i,
  /failed to download|error downloading|download failed|tarball .* failed/i,
  /error: .*(?:fetch|request|GET|connect).*(?:failed|timed out)/i,
  /Unable to reserve cache|Failed to restore cache|Cache service responded with/i,
  /The hosted runner .* lost/i,
  /Process completed with exit code 143/,
]
/** Step names whose failure is the runner's, not the change's. */
const SETUP_STEP =
  /^(?:Set up job|Run actions\/checkout|Run actions\/setup-|Run oven-sh\/setup-bun|Set up runner|Initialize containers|Post |Complete job|Run bun install)/i

/** One raw log line → its text (no gh step columns, timestamps or colour) and the step it came from. */
function parseLine(raw: string): { text: string; step?: string } {
  let text = raw.replace(/\r$/, "")
  let step: string | undefined
  // `gh run view --log(-failed)`: "<job>\t<step>\t<timestamp> <line>"
  const cols = text.split("\t")
  if (cols.length >= 3 && STAMP.test(cols.slice(2).join("\t"))) {
    step = cols[1]?.trim() || undefined
    text = cols.slice(2).join("\t")
  }
  text = text.replace(STAMP, "").replace(ANSI, "")
  return { text, step }
}

/**
 * The lines that explain a failed job, from its raw log (job log API, or `gh run view --log-failed`).
 * ::group:: / ##[group] blocks only name the step; their contents are matched like the rest.
 */
export function extractFailures(log: string, max = 40): LogExcerpt {
  const out: LogExcerpt = { lines: [], flaky: [], failing: [], bunFails: [], tsc: [], biome: [], errors: [], infra: [], steps: [] }
  const keep = new Set<number>()
  const parsed = log.split("\n").map(parseLine)
  const texts = parsed.map((p) => p.text)
  let group: string | undefined
  const steps = new Set<string>()
  const hit = (i: number) => {
    keep.add(i)
    const s = parsed[i]?.step ?? group
    if (s) steps.add(s)
  }
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i] as string
    const g = /^(?:##\[group\]|::group::)(.*)$/.exec(t)
    if (g) {
      group = g[1]?.trim() || undefined
      continue
    }
    if (/^(?:##\[endgroup\]|::endgroup::)/.test(t)) continue
    const s = t.trim()
    if (!s) continue
    if (/^FLAKY\s+\S/.test(s)) {
      out.flaky.push(s)
      hit(i)
    } else if (/^FAILING\s+\S/.test(s)) {
      out.failing.push(s)
      hit(i)
    } else if (/^\d+ failing, \d+ flaky$/.test(s)) hit(i)
    else if (/^\(fail\)\s/.test(s)) {
      out.bunFails.push(s)
      hit(i)
      // the assertion bun printed above it: back to the nearest `error:` (at most 12 lines)
      for (let j = i - 1; j >= Math.max(0, i - 12); j--) {
        const p = (texts[j] ?? "").trim()
        if (/^\((?:fail|pass|skip|todo)\)\s/.test(p)) break
        if (/^(?:error|Error)\b|^expect\(/.test(p)) {
          for (let k = j; k < i; k++) if ((texts[k] ?? "").trim()) keep.add(k)
          break
        }
      }
    } else if (/^\d+ fail$/.test(s) || /^Ran \d+ tests? across/.test(s)) hit(i)
    else if (/\berror TS\d+:/.test(s)) {
      out.tsc.push(s)
      hit(i)
    } else if (
      /^\S+:\d+:\d+\s+(?:lint|format|assist|parse|organizeImports)\b/.test(s) ||
      /^Found \d+ (?:errors?|warnings?)\.?$/.test(s) ||
      /^check ━+$/.test(s)
    ) {
      out.biome.push(s)
      hit(i)
      // the diagnostic's message: biome puts it a couple of lines below, after `×` / `!`
      for (let k = i + 1; k < Math.min(texts.length, i + 4); k++) {
        const n = (texts[k] ?? "").trim()
        if (/^[×✖!ℹ]\s/.test(n)) {
          keep.add(k)
          break
        }
      }
    } else if (/^(?:##\[error\]|::error\b)/.test(s)) {
      out.errors.push(s.replace(/^##\[error\]|^::error[^:]*::/, "").trim())
      hit(i)
    }
    if (INFRA.some((re) => re.test(s))) {
      out.infra.push(s)
      hit(i)
    }
  }
  out.steps = [...steps]
  const idx = [...keep].sort((a, b) => a - b)
  const lines = idx.map((i) => (texts[i] ?? "").trimEnd())
  out.lines = lines.length > max ? [...lines.slice(0, max - 1), `… ${lines.length - max + 1} more lines`] : lines
  return out
}

export type FailureKind = "flaky" | "infra" | "real"

/**
 * Worth one automatic retry? `flaky`: test:ci said every failure passed alone (and nothing else
 * broke); `infra`: the job died in runner setup / install / network, with no test or type error.
 */
export function classifyFailure(x: LogExcerpt): FailureKind {
  const codeErrors = x.failing.length + x.tsc.length + x.biome.length
  if (x.flaky.length && !codeErrors) return "flaky"
  const realStep = x.steps.some((s) => !SETUP_STEP.test(s))
  if (!codeErrors && !x.bunFails.length && !x.flaky.length && (x.infra.length || (x.steps.length > 0 && !realStep))) return "infra"
  return "real"
}

// ───────────────────────────── context ─────────────────────────────

/** A worker's work, as patches that apply at the repository top (oldest first). */
export interface WorkSource {
  agent?: string
  patches: string[]
  summary?: string
  verification: string[]
  files: string[]
}

export interface ShipCtx {
  /** The project's repository (any directory inside it). */
  cwd: string
  remote: string
  gh: Gh
  rules?: Rules
  /** Where conflicted PR merges wait for their fix. */
  trainDir: string
  /** An agent's work (undefined: no such agent). */
  work?: (ref: string) => Promise<WorkSource | undefined>
  /** Hand a message to a live agent; false when it isn't alive. */
  handoff?: (agent: string, body: string) => boolean
  /** Ask the user yes / no in the inbox. */
  ask?: (title: string, detail: string) => Promise<boolean>
  note?: (text: string, level?: "info" | "warn" | "error") => void
}

const shippedBy = new Map<string, Map<number, { agent?: string; branch: string }>>()
const shipped = (ctx: ShipCtx) => {
  let m = shippedBy.get(ctx.cwd)
  if (!m) {
    m = new Map()
    shippedBy.set(ctx.cwd, m)
  }
  return m
}

export async function defaultBranch(ctx: ShipCtx): Promise<string> {
  const r = await ctx.gh(["repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"])
  const name = r.code === 0 ? r.stdout.trim() : ""
  if (name) return name
  const head = await git(ctx.cwd, ["symbolic-ref", "--short", `refs/remotes/${ctx.remote}/HEAD`], { allowFail: true })
  if (head.code === 0 && head.stdout.trim()) return head.stdout.trim().replace(`${ctx.remote}/`, "")
  return "main"
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "changes"

function checkMessage(ctx: ShipCtx, message: string, what: string) {
  if (!ctx.rules) return
  const bad = messageViolations(message, ctx.rules, false)
  if (bad.length) throw new Error(`${what} breaks the house rules: ${bad.join("; ")} — pick another title`)
}

/** Refuse anything that would write to the default branch or a branch named like a protected one. */
function guardBranch(branch: string, base: string) {
  if (!branch || branch === base || /^(?:main|master|trunk|develop|release\/.*)$/.test(branch))
    throw new Error(`refusing to push to ${branch || "(no branch)"}: Baton never pushes to the default or a protected branch`)
}

// ───────────────────────────── ship ─────────────────────────────

export interface ShipResult {
  number: number
  url: string
  branch: string
  base: string
  files: string[]
}

/** `ref`: an agent's name, or a branch (local or on the remote). */
export async function ship(ctx: ShipCtx, ref: string, o: { title?: string; body?: string; draft?: boolean } = {}): Promise<ShipResult> {
  const base = await defaultBranch(ctx)
  const top = (await git(ctx.cwd, ["rev-parse", "--show-toplevel"])).stdout.trim()
  await git(top, ["fetch", "-q", ctx.remote, base])
  const onto = (await git(top, ["rev-parse", `refs/remotes/${ctx.remote}/${base}`])).stdout.trim()
  let src = await ctx.work?.(ref)
  if (!src) {
    const local = await git(top, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { allowFail: true })
    let tip = local.code === 0 ? local.stdout.trim() : ""
    if (!tip) {
      await git(top, ["fetch", "-q", ctx.remote, ref], { allowFail: true })
      const r = await git(top, ["rev-parse", "--verify", "-q", `refs/remotes/${ctx.remote}/${ref}^{commit}`], { allowFail: true })
      tip = r.code === 0 ? r.stdout.trim() : ""
    }
    if (!tip) throw new Error(`"${ref}" is neither an agent nor a branch`)
    const fork = (await git(top, ["merge-base", onto, tip])).stdout.trim()
    const patch = await diffPatch(top, fork, tip)
    const files = (await git(top, ["diff", "--name-only", fork, tip])).stdout.split("\n").filter(Boolean)
    const subject = (await git(top, ["log", "-1", "--format=%s", tip])).stdout.trim()
    src = { patches: [patch], files, verification: [], summary: o.body ? undefined : subject }
  }
  const patches = src.patches.filter((p) => p.trim())
  if (!patches.length) throw new Error(`${ref} has no changes to ship`)
  const title = (o.title?.trim() || src.summary?.split("\n")[0]?.trim() || `Changes from ${src.agent ?? ref}`).slice(0, 72)
  const message = `${title}\n`
  checkMessage(ctx, message, `the commit message "${title}"`)

  // the work as one commit on <remote>/<base>, built in a temporary index: nothing local changes
  const dir = mkdtempSync(join(tmpdir(), "baton-ship-"))
  const env = { GIT_INDEX_FILE: join(dir, "index"), ...(await userIdentity(top)) }
  let commit: string
  try {
    await git(top, ["read-tree", onto], { env })
    for (const p of patches) {
      let r = await git(top, ["apply", "--cached", "--binary", "--whitespace=nowarn", "-"], { env, input: p, allowFail: true })
      if (r.code !== 0) r = await git(top, ["apply", "--cached", "--binary", "--3way", "--whitespace=nowarn", "-"], { env, input: p, allowFail: true })
      if (r.code !== 0)
        throw new Error(
          `${ref}'s work doesn't apply on ${ctx.remote}/${base} (it moved): ${(r.stderr || r.stdout).trim().slice(0, 500)} — sync the worker first`,
        )
    }
    const tree = (await git(top, ["write-tree"], { env })).stdout.trim()
    if (tree === (await git(top, ["rev-parse", `${onto}^{tree}`])).stdout.trim()) throw new Error(`${ref}'s work is already on ${ctx.remote}/${base}`)
    commit = (await git(top, ["commit-tree", tree, "-p", onto, "-m", message], { env })).stdout.trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // a fresh branch: never one that exists already (no overwriting, no force)
  const stem = `baton/ship-${slug(title)}`
  let branch = stem
  for (let i = 2; ; i++) {
    const r = await git(top, ["ls-remote", "--heads", ctx.remote, `refs/heads/${branch}`], { allowFail: true })
    if (r.code === 0 && !r.stdout.trim()) break
    if (r.code !== 0) throw new Error(`can't reach ${ctx.remote}: ${r.stderr.trim().slice(0, 300)}`)
    branch = `${stem}-${i}`
  }
  guardBranch(branch, base)
  await git(top, ["push", "-q", ctx.remote, `${commit}:refs/heads/${branch}`])

  const body = prBody(src, o.body)
  const args = ["pr", "create", "--base", base, "--head", branch, "--title", title, "--body-file", "-"]
  if (o.draft) args.push("--draft")
  const out = await ghOk(ctx.gh, args, { input: body })
  const url = out.trim().split("\n").filter(Boolean).at(-1) ?? ""
  const number = Number(/\/pull\/(\d+)/.exec(url)?.[1])
  if (!number) throw new Error(`opened a PR but couldn't read its number from: ${out.trim().slice(0, 200)}`)
  shipped(ctx).set(number, { agent: src.agent, branch })
  ctx.note?.(`shipped ${src.agent ?? ref} as #${number}: ${url}`)
  return { number, url, branch, base, files: src.files }
}

export function prBody(src: WorkSource, body?: string): string {
  const lines: string[] = []
  const text = (body ?? src.summary ?? "").trim()
  lines.push(text || "(no description)", "")
  lines.push("### Verification")
  if (src.verification.length) for (const v of src.verification) lines.push(`- ${v}`)
  else lines.push("- CI on this pull request")
  if (src.files.length) {
    lines.push("", "### Files")
    for (const f of src.files.slice(0, 40)) lines.push(`- \`${f}\``)
    if (src.files.length > 40) lines.push(`- … ${src.files.length - 40} more`)
  }
  if (src.agent) lines.push("", `<!-- baton:agent=${src.agent} -->`)
  return lines.join("\n")
}

// ───────────────────────────── ci status ─────────────────────────────

export type Bucket = "pass" | "fail" | "pending" | "skipping" | "cancel"

export interface Check {
  name: string
  bucket: Bucket
  state: string
  workflow?: string
  link?: string
  runId?: string
  jobId?: string
  excerpt?: LogExcerpt
  kind?: FailureKind
}

export interface CiStatus {
  pr: number
  checks: Check[]
  passed: number
  failed: number
  pending: number
  /** Every check finished and none failed (and there is at least one). */
  green: boolean
}

export async function ciStatus(ctx: ShipCtx, pr: number, o: { logs?: boolean } = {}): Promise<CiStatus> {
  // `gh pr checks` exits non-zero while checks fail or are pending: its JSON is still on stdout
  const r = await ctx.gh(["pr", "checks", String(pr), "--json", "name,state,bucket,link,workflow"])
  let rows: { name: string; state: string; bucket: string; link?: string; workflow?: string }[]
  try {
    rows = JSON.parse(r.stdout || "[]")
  } catch {
    if (/no checks reported/i.test(r.stderr)) rows = []
    else throw new Error(`gh pr checks ${pr} failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`)
  }
  if (!Array.isArray(rows)) rows = []
  const checks: Check[] = rows.map((x) => {
    const m = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(x.link ?? "")
    const bucket = (["pass", "fail", "pending", "skipping", "cancel"].includes(x.bucket) ? x.bucket : "pending") as Bucket
    return { name: x.name, bucket, state: x.state, workflow: x.workflow || undefined, link: x.link || undefined, runId: m?.[1], jobId: m?.[2] }
  })
  if (o.logs !== false)
    for (const c of checks) {
      if (c.bucket !== "fail" && c.bucket !== "cancel") continue
      const log = await jobLog(ctx.gh, c)
      if (log === undefined) continue
      c.excerpt = extractFailures(log)
      c.kind = classifyFailure(c.excerpt)
    }
  const failed = checks.filter((c) => c.bucket === "fail" || c.bucket === "cancel").length
  const pending = checks.filter((c) => c.bucket === "pending").length
  const passed = checks.filter((c) => c.bucket === "pass" || c.bucket === "skipping").length
  return { pr, checks, passed, failed, pending, green: checks.length > 0 && !failed && !pending }
}

async function jobLog(gh: Gh, c: Check): Promise<string | undefined> {
  if (c.runId && c.jobId) {
    const r = await gh(["run", "view", c.runId, "--job", c.jobId, "--log-failed"], { timeoutMs: 60_000 })
    if (r.code === 0 && r.stdout.trim()) return r.stdout
    const api = await gh(["api", `repos/{owner}/{repo}/actions/jobs/${c.jobId}/logs`], { timeoutMs: 60_000 })
    if (api.code === 0 && api.stdout.trim()) return api.stdout
  }
  return undefined
}

export function formatCi(s: CiStatus): string {
  const mark: Record<Bucket, string> = { pass: "✓", fail: "✗", pending: "⏳", skipping: "–", cancel: "✗" }
  const lines = [
    `#${s.pr}: ${s.green ? "all checks passed" : s.pending ? `${s.passed}/${s.checks.length} done, ${s.pending} running` : s.checks.length ? `${s.failed} failed` : "no checks reported yet"}`,
  ]
  for (const c of s.checks) {
    lines.push(
      `${mark[c.bucket]} ${c.name}${c.bucket === "cancel" ? " (cancelled)" : ""}${c.kind ? ` — ${c.kind}` : ""}${c.link && c.bucket !== "pass" ? ` ${c.link}` : ""}`,
    )
    if (c.excerpt?.lines.length) for (const l of c.excerpt.lines) lines.push(`    ${l}`)
  }
  return lines.join("\n")
}

// ───────────────────────────── update ─────────────────────────────

interface PrView {
  number: number
  title: string
  state: string
  body: string
  headRefName: string
  headRefOid: string
  baseRefName: string
  isDraft?: boolean
  isCrossRepository?: boolean
}

async function viewPr(ctx: ShipCtx, pr: number): Promise<PrView> {
  return ghJson<PrView>(ctx.gh, ["pr", "view", String(pr), "--json", "number,title,state,body,headRefName,headRefOid,baseRefName,isDraft,isCrossRepository"])
}

export interface UpdateResult {
  pr: number
  status: "up-to-date" | "updated" | "conflict" | "resolved"
  head: string
  base: string
  /** Conflicted files (status conflict). */
  files?: string[]
  /** Where the conflicted merge waits for its fix. */
  worktree?: string
  /** The worker the conflict was handed to. */
  handedTo?: string
}

const unmerged = async (wt: string) => (await git(wt, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true })).stdout.split("\n").filter(Boolean)

/** Merge <remote>/<base> into the PR's branch (plain push: never forced). */
export async function prUpdate(ctx: ShipCtx, pr: number): Promise<UpdateResult> {
  const v = await viewPr(ctx, pr)
  if (v.state !== "OPEN") throw new Error(`#${pr} is ${v.state.toLowerCase()}`)
  if (v.isCrossRepository) throw new Error(`#${pr} comes from a fork: Baton can't push to it`)
  const head = v.headRefName
  const base = v.baseRefName
  guardBranch(head, base)
  const top = (await git(ctx.cwd, ["rev-parse", "--show-toplevel"])).stdout.trim()
  const wt = join(ctx.trainDir, `${basename(top)}-pr-${pr}`)
  const msg = `Merge ${ctx.remote}/${base} into ${head}`
  checkMessage(ctx, msg, "the merge commit message")
  const identity = await userIdentity(top)
  const drop = async () => {
    await git(top, ["worktree", "remove", "--force", wt], { allowFail: true })
    if (existsSync(wt)) rmSync(wt, { recursive: true, force: true })
    await git(top, ["worktree", "prune"], { allowFail: true })
  }

  // a conflict left here earlier: is it fixed?
  if (existsSync(wt)) {
    const merging = (await git(wt, ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { allowFail: true })).code === 0
    if (merging) {
      // the worker edits files without staging: stage every tracked change, then look for markers left behind
      await git(wt, ["add", "-u"], { allowFail: true })
      const markers = await git(wt, ["diff", "--cached", "--check"], { allowFail: true })
      const still = [...new Set(markers.stdout.split("\n").flatMap((l) => (/conflict marker/.test(l) ? [l.split(":")[0] as string] : [])))]
      if (still.length) return { pr, status: "conflict", head, base, files: still, worktree: wt }
      await git(wt, ["commit", "-q", "--no-edit", "-m", msg], { env: identity })
      await git(wt, ["push", "-q", ctx.remote, `HEAD:refs/heads/${head}`])
      await drop()
      ctx.note?.(`#${pr}: conflicts resolved, ${head} pushed`)
      return { pr, status: "resolved", head, base }
    }
    await drop()
  }

  await git(top, ["fetch", "-q", ctx.remote, base, head])
  const baseRef = `refs/remotes/${ctx.remote}/${base}`
  const headRef = `refs/remotes/${ctx.remote}/${head}`
  if ((await git(top, ["merge-base", "--is-ancestor", baseRef, headRef], { allowFail: true })).code === 0) return { pr, status: "up-to-date", head, base }
  mkdirSync(ctx.trainDir, { recursive: true })
  await git(top, ["worktree", "add", "-q", "--detach", wt, headRef])
  const m = await git(wt, ["merge", "--no-ff", "--no-edit", "-m", msg, baseRef], { env: identity, allowFail: true })
  if (m.code === 0) {
    try {
      await git(wt, ["push", "-q", ctx.remote, `HEAD:refs/heads/${head}`])
    } finally {
      await drop()
    }
    return { pr, status: "updated", head, base }
  }
  const files = await unmerged(wt)
  if (!files.length) {
    await git(wt, ["merge", "--abort"], { allowFail: true })
    await drop()
    throw new Error(`merging ${base} into ${head} failed: ${(m.stderr || m.stdout).trim().slice(0, 400)}`)
  }
  const agent = shipped(ctx).get(pr)?.agent ?? /<!-- baton:agent=([\w.:-]+) -->/.exec(v.body ?? "")?.[1]
  let handedTo: string | undefined
  if (agent && ctx.handoff) {
    const body = [
      `PR #${pr} ("${v.title}", your work) conflicts with ${base}: ${base} moved since it was opened.`,
      `I started the merge in a worktree for it: ${wt}`,
      `Resolve the conflict markers in: ${files.join(", ")} — keep both intents. Edit the files there only; don't commit or push.`,
      `Then tell the lead it's done: the lead calls pr_update(${pr}) again, which commits the merge and pushes it.`,
    ].join("\n")
    if (ctx.handoff(agent, body)) handedTo = agent
  }
  return { pr, status: "conflict", head, base, files, worktree: wt, ...(handedTo ? { handedTo } : {}) }
}

export function formatUpdate(r: UpdateResult): string {
  switch (r.status) {
    case "up-to-date":
      return `#${r.pr}: ${r.head} already contains ${r.base}`
    case "updated":
      return `#${r.pr}: merged ${r.base} into ${r.head} and pushed (CI runs again)`
    case "resolved":
      return `#${r.pr}: the conflict fix was committed and pushed to ${r.head}`
    case "conflict":
      return `#${r.pr}: ${r.head} conflicts with ${r.base} in ${r.files?.join(", ")}. The merge waits in ${r.worktree}: ${
        r.handedTo ? `${r.handedTo} was asked to resolve it there` : "resolve the markers there (or send the files to a worker)"
      }, then call pr_update(${r.pr}) again.`
  }
}

// ───────────────────────────── merge ─────────────────────────────

export interface MergeResult {
  pr: number
  merged: boolean
  detail: string
}

/** Squash-merge when every check passed. `force`: otherwise too, but only after the user's yes. */
export async function prMerge(ctx: ShipCtx, pr: number, o: { force?: boolean } = {}): Promise<MergeResult> {
  const s = await ciStatus(ctx, pr, { logs: !o.force })
  if (!s.green) {
    const why = s.checks.length === 0 ? "no checks reported yet" : s.pending ? `${s.pending} check(s) still running` : `${s.failed} check(s) failed`
    if (!o.force) return { pr, merged: false, detail: `not merged: ${why}.\n${formatCi(s)}` }
    if (!ctx.ask) return { pr, merged: false, detail: `not merged: ${why}, and there is nobody to approve merging anyway` }
    const bad = s.checks.filter((c) => c.bucket !== "pass" && c.bucket !== "skipping").map((c) => `${c.name}: ${c.bucket}`)
    const yes = await ctx.ask(`squash-merge PR #${pr} although ${why}?`, bad.join("\n") || why)
    if (!yes) return { pr, merged: false, detail: `not merged: ${why}, and the user didn't approve merging anyway` }
  }
  const v = await viewPr(ctx, pr)
  if (v.state !== "OPEN") return { pr, merged: false, detail: `#${pr} is ${v.state.toLowerCase()}` }
  const subject = `${v.title} (#${pr})`
  const body = `Squash-merged from #${pr}.`
  checkMessage(ctx, `${subject}\n\n${body}`, "the squash commit message")
  if (v.isDraft) await ghOk(ctx.gh, ["pr", "ready", String(pr)])
  // no --admin: repository rules and required checks still apply; --match-head-commit: merge what was checked
  const r = await ctx.gh(["pr", "merge", String(pr), "--squash", "--subject", subject, "--body", body, "--match-head-commit", v.headRefOid])
  if (r.code !== 0) return { pr, merged: false, detail: `GitHub refused the merge: ${(r.stderr || r.stdout).trim().slice(0, 500)}` }
  ctx.note?.(`merged #${pr}: ${v.title}`)
  return { pr, merged: true, detail: `squash-merged #${pr} (${subject})` }
}

// ───────────────────────────── train ─────────────────────────────

export type CarState = "waiting" | "updating" | "checking" | "retrying" | "merging" | "merged" | "stopped"

export interface Car {
  pr: number
  state: CarState
  /** "2/3 checks", the reason it stopped, … */
  detail?: string
  /** Checks retried once already (name). */
  retried: Set<string>
}

export interface TrainDeps {
  update: (pr: number) => Promise<UpdateResult>
  status: (pr: number) => Promise<CiStatus>
  merge: (pr: number) => Promise<MergeResult>
  /** Rerun the failed jobs of a workflow run. */
  rerun: (runId: string) => Promise<void>
  /** Block until a run finishes (gh run watch); absent: poll with backoff. */
  watch?: (runId: string) => Promise<void>
  sleep: (ms: number) => Promise<void>
  /** The progress line changed. */
  progress: (line: string) => void
  /** The train stopped or finished: tell the lead. */
  report: (text: string) => void
  /** Polling backoff. */
  pollMs?: { first: number; max: number }
  /** Give up waiting for one PR's checks after this long. */
  maxWaitMs?: number
  now?: () => number
}

export class Train {
  cars: Car[] = []
  running = false
  private stopFlag = false
  private lastLine = ""
  constructor(private deps: TrainDeps) {}

  /** Queue PRs (ones already queued are skipped); returns whether the train was idle. */
  add(prs: number[]): boolean {
    for (const pr of prs)
      if (!this.cars.some((c) => c.pr === pr && c.state !== "merged" && c.state !== "stopped")) this.cars.push({ pr, state: "waiting", retried: new Set() })
    this.emit()
    return !this.running
  }

  stop() {
    this.stopFlag = true
  }

  line(): string {
    if (!this.cars.length) return "train: empty"
    const show = (c: Car) => {
      switch (c.state) {
        case "merged":
          return `#${c.pr} ✓ merged`
        case "waiting":
          return `#${c.pr} waiting`
        case "stopped":
          return `#${c.pr} ✗ ${c.detail ?? "stopped"}`
        default:
          return `#${c.pr} ⏳ ${c.detail ?? c.state}`
      }
    }
    return `train: ${this.cars.map(show).join(" · ")}`
  }

  private emit() {
    const l = this.line()
    if (l !== this.lastLine) {
      this.lastLine = l
      this.deps.progress(l)
    }
  }

  private set(c: Car, state: CarState, detail?: string) {
    c.state = state
    c.detail = detail
    this.emit()
  }

  /** Run until the queue is empty or something needs the lead. Resolves when it stops. */
  async run(): Promise<void> {
    if (this.running) return
    this.running = true
    this.stopFlag = false
    try {
      for (let c = this.next(); c; c = this.next()) {
        if (this.stopFlag) {
          this.halt(c, "stopped by the lead", `train stopped before #${c.pr}`)
          return
        }
        const ok = await this.one(c).catch((e: unknown) => {
          this.halt(c, "error", `train stopped at #${c.pr}: ${e instanceof Error ? e.message : String(e)}`)
          return false
        })
        if (!ok) return
      }
      const merged = this.cars.filter((c) => c.state === "merged").map((c) => `#${c.pr}`)
      this.deps.report(`train done: ${merged.length ? `merged ${merged.join(", ")}` : "nothing merged"}\n${this.line()}`)
    } finally {
      this.running = false
    }
  }

  private next(): Car | undefined {
    return this.cars.find((c) => c.state === "waiting")
  }

  private halt(c: Car, detail: string, report: string): false {
    this.set(c, "stopped", detail)
    this.deps.report(`${report}\n${this.line()}`)
    return false
  }

  private async one(c: Car): Promise<boolean> {
    this.set(c, "updating", "updating")
    const u = await this.deps.update(c.pr)
    if (u.status === "conflict") return this.halt(c, "conflict", formatUpdate(u))
    const now = this.deps.now ?? Date.now
    const started = now()
    const { first, max } = this.deps.pollMs ?? { first: 10_000, max: 60_000 }
    let wait = first
    for (;;) {
      if (this.stopFlag) return this.halt(c, "stopped by the lead", `train stopped at #${c.pr} (its checks were still running)`)
      const s = await this.deps.status(c.pr)
      if (s.pending || !s.checks.length) {
        if (now() - started > (this.deps.maxWaitMs ?? 90 * 60_000))
          return this.halt(c, "timed out", `train stopped at #${c.pr}: its checks didn't finish in time\n${formatCi(s)}`)
        const running = s.checks.find((x) => x.bucket === "pending")
        if (c.state !== "retrying")
          this.set(c, "checking", s.checks.length ? `${s.passed}/${s.checks.length}${running ? ` ${shortName(running.name)}` : ""}` : "waiting for checks")
        if (running?.runId && this.deps.watch) await this.deps.watch(running.runId)
        else {
          await this.deps.sleep(wait)
          wait = Math.min(max, Math.round(wait * 1.5))
        }
        continue
      }
      if (s.failed) {
        const bad = s.checks.filter((x) => x.bucket === "fail" || x.bucket === "cancel")
        const retry = bad.every((x) => (x.kind === "flaky" || x.kind === "infra") && !c.retried.has(x.name) && x.runId)
        if (retry) {
          for (const x of bad) c.retried.add(x.name)
          for (const run of new Set(bad.map((x) => x.runId as string))) await this.deps.rerun(run)
          this.set(c, "retrying", `retrying ${bad.map((x) => `${shortName(x.name)} (${x.kind})`).join(", ")}`)
          // GitHub takes a moment to flip the rerun jobs back to pending
          await this.deps.sleep(first)
          wait = first
          continue
        }
        return this.halt(c, `${bad.length} check${bad.length === 1 ? "" : "s"} failed`, `train stopped at #${c.pr}: checks failed\n${formatCi(s)}`)
      }
      this.set(c, "merging", "merging")
      const m = await this.deps.merge(c.pr)
      if (!m.merged) return this.halt(c, "not merged", `train stopped at #${c.pr}: ${m.detail}`)
      this.set(c, "merged")
      return true
    }
  }
}

/** "test (ubuntu-latest)" → "ubuntu" */
function shortName(n: string): string {
  const os = /\((ubuntu|macos|windows)[^)]*\)/i.exec(n)?.[1]
  return os ? os.toLowerCase() : n.slice(0, 30)
}

// ───────────────────────────── runtime wiring ─────────────────────────────

/** The ship context for a Baton run (real gh, the run's house rules, its agents). */
export function shipCtx(rt: Runtime, gh: Gh = realGh(rt.projectRoot)): ShipCtx {
  const lead = () => rt.orchestrator()?.info.agentId
  return {
    cwd: rt.projectRoot,
    remote: rt.config.github.remote,
    gh,
    rules: rt.config.rules,
    trainDir: join(stateDir(), "train"),
    work: (ref) => agentWork(rt, ref),
    handoff: (agent, body) => {
      const a = rt.findAgent(agent)
      if (!a || a.closing || a.info.isOrchestrator) return false
      try {
        rt.send({ from: "baton", to: a.info.agentId, body, kind: "request", delivery: "queue" })
        return true
      } catch {
        return false
      }
    },
    ask: async (title, detail) => {
      const id = lead()
      return id ? rt.askUser(id, title, detail) : false
    },
    note: (text, level = "info") => rt.emit({ type: "orch.note", data: { text, level } }, lead()),
  }
}

/** An agent's merged commits from this run plus what is still unmerged in its worktree. */
async function agentWork(rt: Runtime, ref: string): Promise<WorkSource | undefined> {
  const a = rt.findAgent(ref)
  const info = a?.info ?? rt.state.findAgent(ref)
  if (!info || info.isOrchestrator) return undefined
  const id = info.agentId
  const patches: string[] = []
  const files = new Set<string>()
  const top = (await git(rt.projectRoot, ["rev-parse", "--show-toplevel"])).stdout.trim()
  for (const e of rt.store.query({ runId: rt.runId, types: ["workspace.merge"] })) {
    if (e.type !== "workspace.merge" || e.agentId !== id || e.data.status !== "merged" || !e.data.commit) continue
    const p = await diffPatch(top, `${e.data.commit}^`, e.data.commit).catch(() => "")
    if (p.trim()) patches.push(p)
    for (const f of e.data.files ?? []) files.add(f)
  }
  const ws = await rt.collab.workspaces.refresh(id).catch(() => undefined)
  if (ws?.mode === "worktree" && ws.base && ws.snapshot && !ws.merged) {
    const p = await diffPatch(ws.path, ws.base, ws.snapshot)
    if (p.trim()) patches.push(p)
    for (const f of ws.files) files.add(f.path)
  }
  const summary = a?.lastSummary || a?.lastAssistantText || undefined
  const verification: string[] = []
  if (a?.acceptanceNote) verification.push(a.acceptanceNote.trim().split("\n")[0] as string)
  if (a?.rulesNote) verification.push(a.rulesNote.trim().split("\n")[0] as string)
  if (rt.config.workspace.verify) verification.push(`\`${rt.config.workspace.verify}\` ran before each merge into the project`)
  for (const r of rt.store.query({ runId: rt.runId, types: ["review.verdict"] }))
    if (r.type === "review.verdict" && r.data.author === id)
      verification.push(`review by ${rt.state.agents.get(r.data.reviewer)?.name ?? "a reviewer"}: ${r.data.verdict}`)
  verification.push("CI on this pull request")
  return { agent: info.name, patches, summary: summary?.trim(), verification, files: [...files].sort() }
}

const trains = new WeakMap<Runtime, Train>()

/** The run's train (one per run), wired to gh, the lead's notes and its inbox. */
export function trainFor(rt: Runtime, ctx: ShipCtx = shipCtx(rt)): Train {
  let t = trains.get(rt)
  if (t) return t
  const lead = () => rt.orchestrator()?.info.agentId
  const canWatch = !!Bun.which("gh")
  t = new Train({
    update: (pr) => prUpdate(ctx, pr),
    status: (pr) => ciStatus(ctx, pr),
    merge: (pr) => prMerge(ctx, pr),
    rerun: async (runId) => {
      await ghOk(ctx.gh, ["run", "rerun", runId, "--failed"])
    },
    // gh run watch blocks until the run finishes; capped so a stop request is noticed
    watch: canWatch
      ? async (runId) => {
          await ctx.gh(["run", "watch", runId, "--interval", "15", "--exit-status"], { timeoutMs: 10 * 60_000 })
        }
      : undefined,
    sleep: (ms) => Bun.sleep(ms),
    progress: (line) => rt.emit({ type: "orch.note", data: { text: line, level: "info" } }, lead()),
    report: (text) => {
      const id = lead()
      if (!id) {
        rt.emit({ type: "orch.note", data: { text, level: "warn" } })
        return
      }
      try {
        rt.send({ from: "baton", to: id, body: `[baton] ${text}`, kind: "system", delivery: "queue" })
      } catch {
        rt.emit({ type: "orch.note", data: { text, level: "warn" } }, id)
      }
    },
  })
  trains.set(rt, t)
  return t
}

/** Queue PRs on the run's train and start it if it was idle (runs in the background). */
export function startTrain(rt: Runtime, prs: number[]): string {
  const t = trainFor(rt)
  const idle = t.add(prs)
  if (idle) void t.run()
  return `${idle ? "train started" : "added to the running train"}: ${t.line()}`
}

/** "41 #42 43" → [41, 42, 43] */
export function parsePrList(args: string[]): number[] {
  const out: number[] = []
  for (const a of args.flatMap((x) => x.split(/[,\s]+/)).filter(Boolean)) {
    const n = Number(/(?:\/pull\/|#)?(\d+)$/.exec(a)?.[1])
    if (!Number.isInteger(n) || n <= 0) throw new Error(`not a PR number: ${a}`)
    out.push(n)
  }
  return out
}
