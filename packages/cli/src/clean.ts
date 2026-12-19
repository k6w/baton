/**
 * `baton clean`: what Baton keeps on disk (per project and per kind), what would go, then remove it.
 *
 *   baton clean            this project: show, ask, clean
 *   baton clean --dry-run  only show
 *   baton clean --all      every project Baton has worktrees for, and the state dir's leftovers
 *   baton clean --yes      don't ask
 *
 * Nothing unmerged is lost: a worktree with unmerged work is committed to its branch first
 * (`baton wip: …`, resuming the run restores it), and branches with unmerged work stay.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import {
  formatBytes,
  gcProjectFolders,
  type InUse,
  listDaemons,
  projectDiskUse,
  type SweepReport,
  stateDiskUse,
  sweep,
  sweepSummary,
  worktreeRoot,
} from "@batonsh/daemon"
import { EventStore, loadConfig, projectPaths, stateDir } from "@batonsh/kernel"
import { connect, daemonListening, discoverSocket } from "@batonsh/sdk"
import { ask } from "./init.ts"
import { c } from "./style.ts"

export interface CleanFlags {
  dryRun?: boolean
  all?: boolean
  yes?: boolean
}

/** Repositories that have folders under `<state>/worktrees/` (from the worktrees' .git files). */
export function knownProjects(): string[] {
  const root = join(stateDir(), "worktrees")
  const out = new Set<string>()
  for (const proj of safeReaddir(root)) {
    for (const wt of safeReaddir(join(root, proj))) {
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(root, proj, wt, ".git"), "utf8"))
        if (!m) continue
        // <repo>/.git/worktrees/<name> → <repo>
        const repo = dirname(dirname(dirname(resolve(join(root, proj, wt), (m[1] as string).trim()))))
        if (existsSync(join(repo, ".git"))) {
          out.add(repo)
          break
        }
      } catch {}
    }
  }
  return [...out]
}

function safeReaddir(p: string): string[] {
  try {
    return readdirSync(p)
  } catch {
    return []
  }
}

const KIND_LABEL: Record<string, string> = {
  worktrees: "worktrees",
  "state.db": "event log (.baton/state.db)",
  full: "full results (.baton/full)",
  reports: "reports (.baton/reports)",
  screens: "screenshots (.baton/screens)",
  shots: "shots (.baton/shots)",
  attachments: "attachments (.baton/attachments)",
  exports: "exports (.baton/exports)",
  transcripts: "transcripts (.baton/transcripts)",
  logs: "daemon logs (.baton/run)",
}

/** Lines describing what Baton uses on disk for one project (for `baton clean` and `baton doctor`). */
export async function diskLines(root: string): Promise<{ total: number; lines: string[] }> {
  const ws = loadConfig({ projectRoot: root }).config.workspace
  const use = await projectDiskUse(root, worktreeRoot(root, ws))
  const lines = Object.entries(use.kinds)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(
      ([k, n]) =>
        `${formatBytes(n).padStart(9)}  ${KIND_LABEL[k] ?? k}${k === "worktrees" ? c.dim(` · ${use.worktrees.length} folder${use.worktrees.length === 1 ? "" : "s"}`) : ""}`,
    )
  return { total: use.total, lines }
}

async function cleanProject(root: string, f: CleanFlags): Promise<number> {
  const config = loadConfig({ projectRoot: root }).config
  const worktreeDir = worktreeRoot(root, config.workspace)
  console.log(c.bold(`\n${root}`))
  const before = await diskLines(root)
  for (const l of before.lines) console.log(`  ${l}`)
  if (!before.lines.length) console.log(c.dim("  nothing on disk"))
  // a running daemon's agents keep their worktrees, and its event log is its own
  const activeRuns: string[] = []
  let inUse: (() => Promise<InUse>) | undefined
  let cl: Awaited<ReturnType<typeof connect>> | undefined
  let store: EventStore | undefined
  if (daemonListening(discoverSocket(root), root)) {
    cl = await connect({ cwd: root, autostart: false, clientName: "cli" }).catch(() => undefined)
    if (!cl) {
      console.log(c.yellow("  a daemon seems to be running here but doesn't answer: skipped (run `baton stop` first)"))
      return 0
    }
    const client = cl
    activeRuns.push(client.runId)
    inUse = () => client.call("workspaces.inUse", {})
  } else if (existsSync(projectPaths(root).state)) store = new EventStore(projectPaths(root).state)
  const opts = {
    projectRoot: root,
    workspace: config.workspace,
    storage: config.storage,
    worktreeDir,
    activeRuns,
    inUse,
    store,
    keepRuns: activeRuns,
    vacuum: true,
    rewindAll: true,
  }
  try {
    const plan = await sweep({ ...opts, dryRun: true })
    const doomed = printPlan(plan)
    if (!doomed) {
      console.log(c.dim("  nothing to clean"))
      return 0
    }
    if (f.dryRun) return 0
    // what "save" means: tracked files and new files are committed to the agent's branch; ignored ones are not
    if (plan.worktrees.some((i) => i.path && i.action !== "keep"))
      console.log(c.dim("  unmerged work is committed to its branch first; git-ignored files in a worktree (build output, caches, .env copies) are not saved"))
    if (!f.yes && !(process.stdin.isTTY && (await ask("  clean it up?", true)))) {
      if (!process.stdin.isTTY) console.log(c.dim("  pass --yes to clean without asking"))
      return 0
    }
    const done = await sweep(opts)
    for (const it of done.worktrees.filter((i) => i.action === "keep" && /couldn't|in use|failed/.test(i.reason)))
      console.log(`  ${c.red("✗")} ${it.path ?? it.branch}: ${c.dim(it.reason)}`)
    const after = await diskLines(root)
    console.log(`  ${c.green("✓")} ${sweepSummary(done) || "done"} · now ${formatBytes(after.total)} (was ${formatBytes(before.total)})`)
    return before.total - after.total
  } finally {
    cl?.close()
    store?.close()
  }
}

/** Print what a dry-run sweep would do; returns how many things would go. */
function printPlan(r: SweepReport): number {
  let n = 0
  for (const it of r.worktrees) {
    const what = it.path ?? `branch ${it.branch}`
    if (it.action === "keep") {
      console.log(`  ${c.dim(`keep   ${what} — ${it.reason}`)}`)
      continue
    }
    n++
    const verb = it.action === "save" ? c.yellow("save+remove") : c.yellow("remove")
    console.log(`  ${verb} ${what}${it.branch && it.path ? c.dim(` (${it.branch})`) : ""} ${c.dim(`— ${it.reason}`)}`)
  }
  for (const it of r.folders.filter((i) => i.action === "remove")) {
    n++
    console.log(`  ${c.yellow("remove")} ${it.path} ${c.dim(`— ${it.reason}`)}`)
  }
  const art = r.artifacts.filter((i) => i.action === "remove")
  if (art.length) {
    n += art.length
    const bytes = art.reduce((s, a) => s + a.bytes, 0)
    console.log(
      `  ${c.yellow("remove")} ${art.length} old artifact${art.length === 1 ? "" : "s"} ${c.dim(`(${formatBytes(bytes)}: ${[...new Set(art.map((a) => a.kind))].join(", ")})`)}`,
    )
  }
  if (r.runs.length) {
    n += r.runs.length
    console.log(`  ${c.yellow("forget")} the history of ${r.runs.length} old run${r.runs.length === 1 ? "" : "s"} ${c.dim("(storage.run_days)")}`)
  }
  if (r.rewind?.length) {
    n += r.rewind.length
    console.log(`  ${c.yellow("remove")} the /rewind snapshots of ${r.rewind.length} run${r.rewind.length === 1 ? "" : "s"} ${c.dim("(refs/baton/rewind)")}`)
  }
  return n
}

export async function cmdClean(root: string, f: CleanFlags): Promise<void> {
  if (f.dryRun) console.log(c.dim("dry run: nothing is removed"))
  const roots = f.all ? [...new Set([root, ...knownProjects(), ...listDaemons().map((d) => d.root)])].filter((r) => existsSync(r)) : [root]
  let freed = 0
  for (const r of roots) freed += await cleanProject(r, f)
  if (f.all) {
    const strayDays = loadConfig({ projectRoot: root }).config.storage.stray_days
    const plan = await gcProjectFolders({ strayDays, dryRun: true })
    const doomed = plan.filter((i) => i.action === "remove")
    if (doomed.length) {
      console.log(c.bold(`\n${join(stateDir(), "worktrees")}`))
      for (const it of doomed) console.log(`  ${c.yellow("remove")} ${it.path} ${c.dim(`— ${it.reason}`)}`)
      if (!f.dryRun && (f.yes || (process.stdin.isTTY && (await ask("  remove them?", true))))) await gcProjectFolders({ strayDays })
    }
    console.log(c.bold(`\n${stateDir()}`))
    for (const e of (await stateDiskUse()).slice(0, 12)) console.log(`  ${formatBytes(e.bytes).padStart(9)}  ${e.path}`)
  }
  if (freed > 0) console.log(`\n${c.green("✓")} freed ${formatBytes(freed)}`)
  console.log(c.dim("\nSizes count copy-on-write clones in full: the disk space they really take is usually much smaller."))
}
