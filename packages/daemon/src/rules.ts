/**
 * House rules: project rules Baton enforces itself instead of trusting a prompt. When a worker
 * finishes, Baton runs the formatter in its worktree (changes kept), then the checks; commit
 * messages, forbidden paths and the diff size are checked too. A failure sends the worker back
 * with the exact output (same retry budget as the acceptance check). A merge refuses a worktree
 * that breaks the commit / path / size rules unless the user approves it in the inbox.
 */
import type { BatonConfig } from "@batonsh/kernel"
import { matchGlob } from "./collab.ts"
import { git } from "./git.ts"

export type Rules = BatonConfig["rules"]

/**
 * The house rules plus paths nobody may change (spec-first's approved tests): they join
 * forbid_paths, so the result gate and the merge gate both refuse a worker that edits them.
 */
export function withProtected(r: Rules | undefined, paths: readonly string[]): Rules | undefined {
  if (!paths.length) return r
  const base: Rules = r ?? { checks: [], commit_forbid: [], commit_require: [], forbid_paths: [] }
  return { ...base, forbid_paths: [...new Set([...base.forbid_paths, ...paths])] }
}

/** Any rule set at all? */
export function rulesActive(r: Rules | undefined): r is Rules {
  return !!r && !!(r.format || r.checks.length || r.commit_forbid.length || r.commit_require.length || r.max_diff_lines || r.forbid_paths.length)
}

/** Rules that don't run a command (checked at result time and again at merge time). */
export function staticRulesActive(r: Rules | undefined): boolean {
  return !!r && !!(r.commit_forbid.length || r.commit_require.length || r.max_diff_lines || r.forbid_paths.length)
}

/** The "House rules" block of a worker's prompt. */
export function houseRulesBlock(r: Rules | undefined, learned: { key: string; value: string; text: string }[] = []): string | undefined {
  if (!rulesActive(r)) return undefined
  const lines = ["\n## House rules (Baton enforces these: your result counts only if they hold)"]
  if (r.format) lines.push(`- Baton runs the formatter \`${r.format}\` in your workspace when you finish (its changes are kept).`)
  for (const c of r.checks) lines.push(`- \`${c}\` must pass. Run it yourself before you report.`)
  for (const re of r.commit_forbid) lines.push(`- No commit message may match /${re}/m.`)
  for (const re of r.commit_require) lines.push(`- Every commit message must match /${re}/m.`)
  if (r.forbid_paths.length) lines.push(`- Don't change: ${r.forbid_paths.map((p) => `\`${p}\``).join(", ")}.`)
  if (r.max_diff_lines) lines.push(`- Keep your change under ${r.max_diff_lines} changed lines.`)
  // rules the user taught the team by correcting it: say so (and why, in their words)
  const has = (key: string, value: string) => (key === "commit_forbid" || key === "commit_require" || key === "forbid_paths") && r[key].includes(value)
  const live = learned.filter((l) => has(l.key, l.value))
  if (live.length) lines.push(`- Learned from the user's corrections: ${live.map((l) => l.text).join(" ")}`)
  return lines.join("\n")
}

function compile(src: string): RegExp | undefined {
  try {
    return new RegExp(src, "m")
  } catch {
    return undefined
  }
}

/**
 * Changed files that match a forbidden glob (`*`, `**`, `?`; a plain path covers a folder). A
 * pattern without a `/` ("bun.lock", "*.lock") matches the file name at any depth.
 */
export function pathViolations(files: string[], globs: string[]): string[] {
  return files.filter((f) => {
    const p = f.replace(/\\/g, "/")
    const name = p.slice(p.lastIndexOf("/") + 1)
    return globs.some((g) => matchGlob(g, p) || (!g.replace(/\/$/, "").includes("/") && matchGlob(g, name)))
  })
}

/** What's wrong with one commit message (`own`: a commit the worker wrote, so commit_require applies). */
export function messageViolations(message: string, r: Rules, own = true): string[] {
  const out: string[] = []
  for (const src of r.commit_forbid) {
    const re = compile(src)
    const m = re?.exec(message)
    if (m) out.push(`matches forbidden /${src}/ ("${(message.split("\n").find((l) => re?.test(l)) ?? m[0]).trim().slice(0, 120)}")`)
  }
  if (own)
    for (const src of r.commit_require) {
      const re = compile(src)
      if (re && !re.test(message)) out.push(`doesn't match required /${src}/`)
    }
  return out
}

export interface Commit {
  sha: string
  message: string
}

/** Merge commits Baton writes ("baton: <agent> — <label>"). */
export function isBatonCommit(message: string): boolean {
  return /^baton: /.test(message)
}

/**
 * The commits the worker created on its branch since `base` (its snapshot of the project), newest
 * first, stopping at Baton's last merge commit (what came before it has landed already).
 */
export async function workerCommits(cwd: string, base: string): Promise<Commit[]> {
  const r = await git(cwd, ["log", "--format=%H%x1f%B%x1e", `${base}..HEAD`], { allowFail: true })
  if (r.code !== 0) return []
  const out: Commit[] = []
  for (const rec of r.stdout.split("\x1e")) {
    const [sha, message = ""] = rec.replace(/^\s+/, "").split("\x1f")
    if (!sha) continue
    if (isBatonCommit(message)) break
    out.push({ sha, message: message.trim() })
  }
  return out
}

/** Every commit / path / size violation of a worktree (empty: all good). */
export async function staticViolations(
  r: Rules,
  ws: { path: string; base?: string; files: { path: string; added: number; removed: number }[] },
  mergeMessage?: string,
): Promise<string[]> {
  const out: string[] = []
  if (r.commit_forbid.length || r.commit_require.length) {
    for (const c of ws.base ? await workerCommits(ws.path, ws.base) : []) {
      const bad = messageViolations(c.message, r)
      if (bad.length) out.push(`commit ${c.sha.slice(0, 8)} "${c.message.split("\n")[0]?.slice(0, 80)}": ${bad.join("; ")}`)
    }
    if (mergeMessage) {
      const bad = messageViolations(mergeMessage, r, false)
      if (bad.length) out.push(`Baton's merge commit message "${mergeMessage}": ${bad.join("; ")}`)
    }
  }
  if (r.forbid_paths.length) {
    const bad = pathViolations(
      ws.files.map((f) => f.path),
      r.forbid_paths,
    )
    if (bad.length) out.push(`forbidden path${bad.length > 1 ? "s" : ""} changed: ${bad.join(", ")} (forbid_paths: ${r.forbid_paths.join(", ")})`)
  }
  if (r.max_diff_lines) {
    const n = ws.files.reduce((s, f) => s + f.added + f.removed, 0)
    if (n > r.max_diff_lines) out.push(`the change has ${n} changed lines (max_diff_lines = ${r.max_diff_lines})`)
  }
  return out
}
