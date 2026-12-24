/**
 * Workspaces: every worker gets its own git worktree (outside the repo), branched from a
 * snapshot of the project *as it is right now* — uncommitted changes included. Changes come
 * back through a serialized merge queue: commit in the worktree → optional verify command →
 * three-way merge (git merge-tree) against a fresh snapshot of the project → the result is
 * applied to the user's working tree as a patch (their index is never touched).
 *
 * While agents work, overlapping edits are checked pairwise with merge-tree so conflicts are
 * reported *before* anyone tries to merge.
 */

import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, rmdirSync, rmSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import type { BatonConfig } from "@batonsh/kernel"
import { stateDir } from "@batonsh/kernel"
import { hunkPatch, runCapture, shellCommand, splitPatch } from "@batonsh/protocol"
import { provisionDeps } from "./deps.ts"
import { branchVerdict, isWip, presentExcludes, retireWorktree } from "./gc.ts"
import {
  addedPaths,
  applyPatch,
  branchExists,
  checkoutPaths,
  commitTree,
  diffHunks,
  diffPatch,
  diffStat,
  diffStatBlobs,
  emptyTree,
  type FileStat,
  git,
  type Hunk,
  headCommit,
  hunkSpan,
  isAncestor,
  isGitRepo,
  mergeBase,
  mergeTree,
  overlayTree,
  type RawChange,
  rawChanges,
  repoPrefix,
  repoPrefixSync,
  resolveRefSync,
  snapshotCommit,
  snapshotTree,
  stagedPaths,
  treeOf,
  userIdentity,
} from "./git.ts"
import { ChangeWatcher } from "./worktree-watch.ts"

export interface Workspace {
  agentId: string
  agentName: string
  mode: "worktree" | "shared"
  /** The agent's working directory: the worktree root plus the project's prefix inside its repo. */
  path: string
  /** Root of the git worktree (== path unless the project is a subdirectory of its repo). */
  root?: string
  branch?: string
  /** Commit the agent's work is measured against (moves forward after each merge/rebase). */
  base?: string
  /** Paths symlinked/copied in from the project — never part of the agent's changes. */
  exclude: string[]
  files: FileStat[]
  merged: boolean
  /** Latest snapshot commit of the worktree (for conflict checks). */
  snapshot?: string
  /** Git tree hash of the latest snapshot (set by refresh). */
  tree?: string
  /** Ports reserved for this worktree. */
  ports?: number[]
}

/** What undoing a merge needs: the project before and after it, the agent's base before it, the commit it landed as. */
export interface UndoRecord {
  before: string
  after: string
  prevBase?: string
  landed?: string
}

/** A landed merge that can still be undone. */
export interface UndoEntry extends UndoRecord {
  agentId: string
  agentName: string
  files: FileStat[]
}

/** Undo pins kept per project (older merges can no longer be undone). */
export const UNDO_KEEP = 20

export interface MergeOutcome {
  status: "merged" | "failed" | "conflict" | "empty"
  commit?: string
  /** Set when merged: what an undo needs (record it so the undo survives a restart). */
  undo?: UndoRecord
  files: FileStat[]
  detail?: string
  conflicts?: string[]
}

type Cfg = BatonConfig["workspace"]

/** What became of a removed agent's worktree. `retry`: something still held the folder. */
export interface Removal {
  kept: boolean
  reason?: string
  retry?: () => Promise<Removal>
}

/** Where two agents' changes overlap (see WorkspaceManager.overlap). */
export interface Overlap {
  lines: number
  files: { path: string; ranges: [number, number][]; lines: number; mine: Hunk[]; theirs: Hunk[] }[]
}

function mergeRanges(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []
  for (const r of sorted) {
    const last = out.at(-1)
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  return out
}

/** Adopted workspaces: their full exclude list (nested dependency folders) is being worked out. */
const excludesReady = new WeakMap<Workspace, Promise<void>>()

/** The base each workspace's current `snapshot` commit was made on (its parent). */
const snapshotBase = new WeakMap<Workspace, string>()
/** The object id of each changed file in the snapshot (conflict checks: did the files both agents changed change?). */
const snapshotBlobs = new WeakMap<Workspace, Map<string, string>>()

export function worktreeRoot(projectRoot: string, cfg: Cfg): string {
  if (cfg.dir) return cfg.dir
  const h = createHash("sha1").update(projectRoot).digest("hex").slice(0, 8)
  return join(stateDir(), "worktrees", `${basename(projectRoot)}-${h}`)
}

export interface MergeOptions {
  onStage?: (s: "verifying") => void
  /** Task label for the commit message ("baton: <agent> — <label>"). */
  label?: string
  /** Called inside the merge queue right after the refresh; a returned string blocks the merge with that detail. */
  gate?: (ws: Workspace) => string | undefined | Promise<string | undefined>
}

/** The commit message a merge lands with. */
export function mergeMessage(agentName: string, label?: string): string {
  return `baton: ${agentName}${label ? ` — ${label}` : ""}`
}

export class WorkspaceManager {
  readonly byAgent = new Map<string, Workspace>()
  private queue: Promise<unknown> = Promise.resolve()
  /** Landed merges, newest last (for undo). */
  private history: UndoEntry[] = []
  private repo: boolean | undefined
  private loc: { prefix: string; top: string } | undefined
  /** Runs workspace.verify (the runtime sends it through its check queue); a plain run by default. */
  verifyRunner: (cmd: string, cwd: string, timeoutMs: number) => Promise<{ code: number; output: string }> = runShell

  constructor(
    readonly projectRoot: string,
    private cfg: Cfg,
    /** The run new branches are named after (it changes with /new and when a past run is resumed). */
    public runId: string,
    private readonly undoKeep = UNDO_KEEP,
  ) {}

  /** Worktree paths and branches this run's agents hold (adopted ones from a resumed run included): gc keeps off them. */
  inUse(): { paths: string[]; branches: string[] } {
    const ws = [...this.byAgent.values()].filter((w) => w.mode === "worktree")
    return {
      paths: ws.flatMap((w) => [w.root ?? w.path, w.path]),
      branches: ws.flatMap((w) => (w.branch ? [w.branch] : [])),
    }
  }

  private allocatePorts(): number[] {
    if (this.cfg.ports <= 0) return []
    const used = new Set([...this.byAgent.values()].flatMap((w) => w.ports ?? []))
    for (let slot = 0; slot < 500; slot++) {
      const block = Array.from({ length: this.cfg.ports }, (_, i) => this.cfg.port_base + slot * 10 + i)
      if (!block.some((p) => used.has(p))) return block
    }
    return []
  }

  /** Environment for an agent working in this workspace (ports, paths). */
  env(agentId: string): Record<string, string> {
    const ws = this.byAgent.get(agentId)
    const out: Record<string, string> = {}
    if (!ws) return out
    ws.ports?.forEach((p, i) => {
      out[`BATON_PORT_${i}`] = String(p)
    })
    if (ws.ports?.length) out.PORT = String(ws.ports[0])
    if (ws.mode === "worktree") out.BATON_WORKTREE = ws.path
    return out
  }

  configure(cfg: Cfg) {
    this.cfg = cfg
  }

  async isRepo(): Promise<boolean> {
    this.repo ??= await isGitRepo(this.projectRoot)
    return this.repo
  }

  /** The project's position inside its repository (it may be a subdirectory, e.g. in a monorepo). */
  private async location(): Promise<{ prefix: string; top: string }> {
    if (!this.loc) {
      const { prefix, cdup } = await repoPrefix(this.projectRoot)
      this.loc = { prefix, top: resolve(this.projectRoot, cdup || ".") }
    }
    return this.loc
  }

  /** Create the agent's workspace. Falls back to a shared workspace outside git repos. */
  async create(agentId: string, agentName: string, isolation: "worktree" | "shared", seedFrom?: string): Promise<Workspace> {
    if (isolation === "shared" || !(await this.isRepo())) {
      const ws: Workspace = { agentId, agentName, mode: "shared", path: this.projectRoot, exclude: [], files: [], merged: false }
      this.byAgent.set(agentId, ws)
      return ws
    }
    const root = worktreeRoot(this.projectRoot, this.cfg)
    mkdirSync(root, { recursive: true })
    const slug = agentName.replace(/[^\w.-]+/g, "-")
    let wtRoot = join(root, slug)
    for (let i = 2; existsSync(wtRoot); i++) wtRoot = join(root, `${slug}-${i}`)
    // the name may be reused (agent killed and respawned, resumed run): pick a free branch too
    const branchStem = `baton/${this.runId.slice(-6)}/${slug}`
    let branch = branchStem
    for (let i = 2; await branchExists(this.projectRoot, branch); i++) branch = `${branchStem}-${i}`
    const exclude = this.cfg.link.filter((l) => existsSync(join(this.projectRoot, l)))
    // the branch starts at the project's real HEAD. The agent still starts from what you see: your
    // uncommitted edits and untracked files are written into the worktree as *uncommitted* changes
    // (never committed onto the branch). `base` is a private snapshot of the project as it is now
    // (committed + uncommitted) — only used to measure the agent's own changes and to merge three-way.
    // a fork (`/fork`) starts from another agent's worktree as it is now: its branch tip, plus its
    // uncommitted work as uncommitted changes; `base` stays the source's, so the fork's own diff
    // (and its merge) is measured against the project exactly as the source's is
    const src = seedFrom ? this.byAgent.get(seedFrom) : undefined
    const seed = src?.mode === "worktree" && src.branch && existsSync(src.path) ? src : undefined
    const head = seed ? await headCommit(seed.path) : await headCommit(this.projectRoot)
    const base = seed?.base ?? (await snapshotCommit(this.projectRoot, `baton base for ${agentName}`, head, exclude))
    const seedSnap = seed ? await snapshotCommit(seed.path, `baton fork of ${seed.agentName}`, head, seed.exclude) : undefined
    // a worktree folder deleted by hand stays registered ("missing but already registered worktree")
    await git(this.projectRoot, ["worktree", "prune"], { allowFail: true })
    if (head)
      await git(this.projectRoot, ["worktree", "add", "-q", "-b", branch, wtRoot, head], { timeoutMs: 600_000 }) // checks out every file
    else await git(this.projectRoot, ["worktree", "add", "-q", "--orphan", "-b", branch, wtRoot])
    if (seed && seedSnap) await checkoutPaths(wtRoot, seedSnap, await rawChanges(seed.path, head ?? (await emptyTree(seed.path)), seedSnap))
    else await checkoutPaths(wtRoot, base, await rawChanges(this.projectRoot, head ?? (await emptyTree(this.projectRoot)), base))
    // the agent works in the project's subdirectory of the worktree (monorepo package etc.)
    const { prefix } = await this.location()
    const path = prefix ? join(wtRoot, prefix.replace(/\/+$/, "")) : wtRoot
    mkdirSync(path, { recursive: true })
    // dependency folders (nested ones in workspaces too): copy-on-write clone, else install, else a link
    for (const l of await provisionDeps(this.projectRoot, path, this.cfg)) if (!exclude.includes(l)) exclude.push(l)
    for (const f of this.cfg.copy) {
      const src = join(this.projectRoot, f)
      if (existsSync(src) && !existsSync(join(path, f))) {
        copyFileSync(src, join(path, f))
        exclude.push(f)
      }
    }
    const ws: Workspace = {
      agentId,
      agentName,
      mode: "worktree",
      path,
      root: wtRoot,
      branch,
      base,
      exclude,
      files: [],
      merged: false,
      ports: this.allocatePorts(),
    }
    this.byAgent.set(agentId, ws)
    await this.pin(ws)
    if (this.cfg.setup) {
      const r = await runShell(this.cfg.setup, path, 600_000).catch((e) => ({ code: -1, output: String(e) }))
      if (r.code !== 0) {
        // don't leak the worktree/branch of a workspace nobody will use
        this.byAgent.delete(agentId)
        await git(this.projectRoot, ["worktree", "remove", "--force", wtRoot], { allowFail: true })
        await git(this.projectRoot, ["branch", "-D", branch], { allowFail: true })
        await git(this.projectRoot, ["update-ref", "-d", pinRef(branch)], { allowFail: true })
        throw new Error(`workspace setup \`${this.cfg.setup}\` failed: ${tail(r.output)}`)
      }
    }
    return ws
  }

  /** Keep the private base snapshot reachable (git gc) while the workspace exists. */
  private async pin(ws: Workspace) {
    if (ws.branch && ws.base) await git(this.projectRoot, ["update-ref", pinRef(ws.branch), ws.base], { allowFail: true })
  }

  /**
   * Re-attach an existing worktree (resume). `base` is the one recorded when the workspace was
   * created; merges, syncs and undos move it since, and the pin ref tracks the current one.
   */
  adopt(agentId: string, agentName: string, path: string, branch?: string, recordedBase?: string): Workspace {
    const base = (branch && resolveRefSync(this.projectRoot, pinRef(branch))) || recordedBase
    const exclude = [...this.cfg.link, ...this.cfg.copy].filter((l) => existsSync(join(path, l)))
    const loc = existsSync(path) ? repoPrefixSync(path) : undefined
    const root = loc?.cdup ? resolve(path, loc.cdup) : path
    const ws: Workspace = { agentId, agentName, mode: "worktree", path, root, branch, base, exclude, files: [], merged: false, ports: this.allocatePorts() }
    this.byAgent.set(agentId, ws)
    // nested dependency folders (workspace packages) are linked/cloned too: find them before the first snapshot
    excludesReady.set(
      ws,
      presentExcludes(path, [...this.cfg.link, ...this.cfg.copy])
        .then((x) => {
          for (const e of x) if (!ws.exclude.includes(e)) ws.exclude.push(e)
        })
        .catch(() => {}),
    )
    return ws
  }

  /** Per agent: whether its worktree changed since the last snapshot (see refresh's `ifChanged`). */
  private watchers = new Map<string, ChangeWatcher>()

  /** Stop watching an agent's worktree (it is being removed). */
  private unwatch(agentId: string): void {
    this.watchers.get(agentId)?.close()
    this.watchers.delete(agentId)
  }

  /** Worktrees being watched (tests). */
  get watching(): string[] {
    return [...this.watchers.keys()]
  }

  private watcherFor(ws: Workspace): ChangeWatcher {
    for (const [id, w] of this.watchers)
      if (this.byAgent.get(id)?.path !== w.path) {
        w.close()
        this.watchers.delete(id)
      }
    let w = this.watchers.get(ws.agentId)
    if (!w) {
      w = new ChangeWatcher(ws.path)
      this.watchers.set(ws.agentId, w)
    }
    return w
  }

  /**
   * Recompute the agent's changes (files, +/-) and refresh its snapshot commit. `exact` skips the
   * stat-data fast path (every file is re-hashed): for snapshots whose content gets merged.
   * `ifChanged`: skip it all when nothing in the worktree changed since the last snapshot (no git
   * call at all) — for the refreshes that follow every tool call; merges, diffs and reviews leave
   * it off and always look.
   */
  async refresh(agentId: string, opts: { exact?: boolean; ifChanged?: boolean } = {}): Promise<Workspace | undefined> {
    const ws = this.byAgent.get(agentId)
    if (ws?.mode !== "worktree" || !ws.base || !existsSync(ws.path)) return ws
    // the dependency links/copies are in place before anything is snapshotted
    await excludesReady.get(ws)
    const watcher = this.watcherFor(ws)
    // reset right before reading: a change from here on counts for the next refresh
    const changed = watcher.take()
    if (opts.ifChanged && !changed && ws.snapshot && snapshotBase.get(ws) === ws.base) return ws
    try {
      const base = ws.base
      const tree = await snapshotTree(ws.path, ws.exclude, { seed: !opts.exact, keep: ws.base })
      // nothing changed since the last refresh (same tree, same base): its stats and commit still hold
      if (ws.snapshot && ws.tree === tree && snapshotBase.get(ws) === base) return ws
      const stat = await diffStatBlobs(ws.path, base, tree)
      ws.files = stat.files
      snapshotBlobs.set(ws, stat.blobs)
      ws.snapshot = await commitTree(ws.path, tree, [base], `baton snapshot ${ws.agentName}`)
      snapshotBase.set(ws, base)
      ws.tree = tree
      if (ws.files.length) ws.merged = false
      return ws
    } catch (e) {
      // not recorded: the next refresh must look again
      watcher.touch()
      throw e
    }
  }

  /** Which of the agent's changed files don't exist in its base (new files). */
  async addedFiles(agentId: string): Promise<Set<string>> {
    const ws = this.byAgent.get(agentId)
    if (ws?.mode !== "worktree" || !ws.base || !ws.tree) return new Set()
    return addedPaths(ws.path, ws.base, ws.tree).catch(() => new Set<string>())
  }

  /** Directory of the nearest package.json at or above `dir` (relative to the project, never the project itself); "" when none. */
  packageRootOf(agentId: string, dir: string): string {
    const ws = this.byAgent.get(agentId)
    if (!ws) return ""
    for (let d = dir; d && d !== "."; d = dirname(d)) if (existsSync(join(ws.path, d, "package.json"))) return d
    return ""
  }

  /**
   * Conflict checks already made, per ordered pair: a pair is predicted again only when what it
   * depends on changed (see pairKey). A failed check isn't kept.
   */
  private predictions = new Map<string, { key: string; result: { with: string; files: string[] } | undefined }>()
  private overlaps = new Map<string, { key: string; result: Overlap }>()

  /**
   * What a pair's conflict check depends on. Same base: only the files both changed can conflict,
   * so their contents on each side are enough — an edit elsewhere doesn't redo the check. Different
   * bases: their whole snapshots (the other side's change is replayed onto mine first).
   */
  private pairKey(me: Workspace, other: Workspace, overlap: string[]): string | undefined {
    if (me.base !== other.base) return `${me.base}|${other.base}|${me.snapshot}|${other.snapshot}`
    const a = snapshotBlobs.get(me)
    const b = snapshotBlobs.get(other)
    if (!a || !b) return undefined
    return `${me.base}|${[...overlap]
      .sort()
      .map((p) => `${p}:${a.get(p) ?? "?"}:${b.get(p) ?? "?"}`)
      .join("|")}`
  }

  /** Cache entries of agents that are gone. */
  private prunePairs(): void {
    for (const map of [this.predictions, this.overlaps])
      for (const k of map.keys()) {
        const [a, b] = k.split("\0")
        if (!this.byAgent.has(a as string) || !this.byAgent.has(b as string)) map.delete(k)
      }
  }

  /** Conflicts between this agent's changes and every other worktree's (predicted with merge-tree). */
  async conflictsFor(agentId: string): Promise<{ with: string; files: string[] }[]> {
    const me = this.byAgent.get(agentId)
    if (!me?.snapshot || !me.base || !me.files.length) return []
    this.prunePairs()
    const mine = new Set(me.files.map((f) => f.path))
    const out: { with: string; files: string[] }[] = []
    for (const other of this.byAgent.values()) {
      if (other.agentId === agentId || other.mode !== "worktree" || !other.snapshot || other.merged) continue
      // only pairs whose changed files intersect can conflict
      const overlap = other.files.map((f) => f.path).filter((p) => mine.has(p))
      if (!overlap.length) continue
      const pair = `${agentId}\0${other.agentId}`
      const key = this.pairKey(me, other, overlap)
      const known = key !== undefined ? this.predictions.get(pair) : undefined
      if (known && known.key === key) {
        if (known.result) out.push(known.result)
        continue
      }
      const r = await this.predict(me, other).catch(() => undefined)
      const result = r && !r.clean ? { with: other.agentId, files: r.conflicts.length ? r.conflicts : overlap } : undefined
      if (r && key !== undefined) this.predictions.set(pair, { key, result })
      if (result) out.push(result)
    }
    return out
  }

  /**
   * Would the two agents' *own* changes (each relative to its own base) collide? The other agent's
   * change is first replayed onto my base, so a change that is already in one base (an earlier
   * merge, your uncommitted edits) never counts as "both changed this".
   */
  private async predict(me: Workspace, other: Workspace) {
    const { base, theirs } = await this.sides(me, other)
    return mergeTree(this.projectRoot, base, me.snapshot as string, theirs)
  }

  /** The common base and the other agent's change as seen from it (see predict). */
  private async sides(me: Workspace, other: Workspace): Promise<{ base: string; theirs: string }> {
    const mine = me.base as string
    let theirs = other.snapshot as string
    let base = mine
    if (other.base && other.base !== mine && (await treeOf(this.projectRoot, mine)) !== (await treeOf(this.projectRoot, other.base))) {
      const moved = await mergeTree(this.projectRoot, other.base, mine, other.snapshot as string)
      if (moved.clean && moved.tree) theirs = await commitTree(this.projectRoot, moved.tree, [mine], "baton conflict check")
      else base = await this.pairBase(me, other) // the bases themselves disagree: fall back to a common ancestor
    }
    return { base, theirs }
  }

  /**
   * Where two agents' changes to the given (conflicting) files overlap: per file, the base line
   * ranges both touched and each side's hunks there. `lines`: overlapping base lines in total.
   */
  async overlap(agentId: string, otherId: string, files: string[]): Promise<Overlap> {
    const me = this.byAgent.get(agentId)
    const other = this.byAgent.get(otherId)
    const out: Overlap = { lines: 0, files: [] }
    if (!me?.snapshot || !me.base || !other?.snapshot) return out
    const pair = `${agentId}\0${otherId}`
    const pk = this.pairKey(me, other, files)
    const key = pk === undefined ? undefined : `${pk}#${[...files].sort().join("\0")}`
    const known = this.overlaps.get(pair)
    if (key !== undefined && known?.key === key) return known.result
    const result = await this.computeOverlap(me, other, files)
    if (key !== undefined) this.overlaps.set(pair, { key, result })
    return result
  }

  private async computeOverlap(me: Workspace, other: Workspace, files: string[]): Promise<Overlap> {
    const out: Overlap = { lines: 0, files: [] }
    if (!me.snapshot) return out
    const { base, theirs } = await this.sides(me, other)
    for (const path of files) {
      const [a, b] = await Promise.all([diffHunks(this.projectRoot, base, me.snapshot, path), diffHunks(this.projectRoot, base, theirs, path)])
      const ranges: [number, number][] = []
      const mine = new Set<Hunk>()
      const their = new Set<Hunk>()
      for (const x of a)
        for (const y of b) {
          const [xs, xe] = hunkSpan(x)
          const [ys, ye] = hunkSpan(y)
          const s = Math.max(xs, ys)
          const e = Math.min(xe, ye)
          if (s > e) continue
          ranges.push([s, e])
          mine.add(x)
          their.add(y)
        }
      if (!ranges.length) continue
      const merged = mergeRanges(ranges)
      const lines = merged.reduce((n, [s, e]) => n + e - s + 1, 0)
      out.lines += lines
      out.files.push({ path, ranges: merged, lines, mine: [...mine], theirs: [...their] })
    }
    return out
  }

  /**
   * Merge base for predicting conflicts between two worktrees that may have branched from
   * different project snapshots (or moved forward after merges).
   */
  private async pairBase(me: Workspace, other: Workspace): Promise<string> {
    const mine = me.base as string
    if (!other.base || other.base === mine || (await treeOf(this.projectRoot, mine)) === (await treeOf(this.projectRoot, other.base))) return mine
    // one base contains the other: the older one is the common ancestor
    if (await isAncestor(this.projectRoot, mine, other.base)) return mine
    if (await isAncestor(this.projectRoot, other.base, mine)) return other.base
    return (await mergeBase(this.projectRoot, me.snapshot as string, other.snapshot as string)) ?? mine
  }

  async patch(agentId: string, paths: string[] = []): Promise<string> {
    const ws = await this.refresh(agentId)
    if (!ws?.base || !ws.snapshot) return ""
    return diffPatch(ws.path, ws.base, ws.snapshot, paths, true)
  }

  /**
   * Reject one hunk of the agent's changes: reverse-apply it in the agent's worktree (working
   * tree only). `expect` is the hunk body the user was shown; when the diff has moved on since,
   * nothing is touched and an error says so.
   */
  async revertHunk(agentId: string, file: string, hunkIndex: number, expect?: string[]): Promise<{ file: string; removed: number; added: number }> {
    const ws = await this.refresh(agentId, { exact: true })
    if (ws?.mode !== "worktree" || !ws.base || !ws.snapshot) throw new Error("no workspace for that agent")
    const rel = await diffPatch(ws.path, ws.base, ws.snapshot, [file], true)
    const shown = splitPatch(rel).find((f) => f.path === file)
    if (!shown) throw new Error(`no changes to ${file}`)
    const hunk = shown.hunks[hunkIndex]
    if (!hunk) throw new Error(`no hunk ${hunkIndex + 1} in ${file}`)
    if (expect && expect.join("\n") !== hunk.lines.join("\n")) throw new Error("the diff changed since you opened it — reopen it and try again")
    // the applicable patch has paths relative to the repository top: apply it there
    const top = splitPatch(await diffPatch(ws.path, ws.base, ws.snapshot, [file]))[0]
    const one = top && hunkPatch(top, hunkIndex)
    if (!one) throw new Error(`no hunk ${hunkIndex + 1} in ${file}`)
    const r = await git(ws.root ?? ws.path, ["apply", "-R", "--whitespace=nowarn", "-"], { input: one, allowFail: true })
    if (r.code !== 0) throw new Error(`could not revert the hunk: ${r.stderr.trim() || r.stdout.trim()}`)
    await this.refresh(agentId)
    return {
      file,
      removed: hunk.lines.filter((l) => l[0] === "+").length,
      added: hunk.lines.filter((l) => l[0] === "-").length,
    }
  }

  /** Queue a merge of the agent's changes into the project working tree. */
  merge(agentId: string, opts: MergeOptions = {}): Promise<MergeOutcome> {
    const run = async (): Promise<MergeOutcome> => {
      const ws = await this.refresh(agentId, { exact: true })
      if (!ws) return { status: "failed", files: [], detail: "no workspace" }
      if (ws.mode !== "worktree" || !ws.base || !ws.snapshot || !ws.tree)
        return { status: "failed", files: [], detail: "agent works directly in the project (shared workspace) — nothing to merge" }
      if (ws.files.length === 0) return { status: "empty", files: [] }
      const blocked = await opts.gate?.(ws)
      if (blocked) return { status: "failed", files: ws.files, detail: blocked }
      // exactly this tree is what gets verified and merged
      const tree = ws.tree
      if (this.cfg.verify) {
        opts.onStage?.("verifying")
        const r = await this.verifyRunner(this.cfg.verify, ws.path, 900_000)
        if (r.code !== 0) return { status: "failed", files: ws.files, detail: `verify \`${this.cfg.verify}\` failed:\n${tail(r.output)}` }
        const after = await snapshotTree(ws.path, ws.exclude, { seed: false, keep: ws.base })
        if (after !== tree) return { status: "failed", files: ws.files, detail: "workspace changed during verify (agent still editing?); retry the merge" }
      }
      const wtRoot = ws.root ?? ws.path
      const { top } = await this.location()
      const message = mergeMessage(ws.agentName, opts.label)
      // the agent's full tree (its base included) — what gets merged three-way into the project
      const work = await commitTree(ws.path, tree, [ws.base], `baton snapshot ${ws.agentName}`)
      // the branch gets only the files the agent changed (the uncommitted files it started with stay off
      // it — though a file both you and the agent edited is committed with your uncommitted lines in it)
      const mine = await rawChanges(ws.path, ws.base, work)
      const branchHead = await headCommit(ws.path)
      const commit = await commitTree(ws.path, await overlayTree(ws.path, branchHead, mine), branchHead ? [branchHead] : [], message)
      if (ws.branch) await git(ws.path, ["update-ref", `refs/heads/${ws.branch}`, commit])
      // move the worktree's HEAD *and index* to the new commit; the working tree is untouched
      await git(wtRoot, ["reset", "-q", commit])
      // merge against the project *as it is now*
      const userHead = await headCommit(this.projectRoot)
      const current = await snapshotCommit(this.projectRoot, "baton merge target", userHead, this.cfg.link)
      const merged = await mergeTree(this.projectRoot, ws.base, current, work)
      if (!merged.clean || !merged.tree)
        return { status: "conflict", files: ws.files, conflicts: merged.conflicts, detail: `conflicts in ${merged.conflicts.join(", ")}` }
      const landing = await rawChanges(this.projectRoot, current, merged.tree)
      // commit only when the user has no uncommitted (or staged) edits in the files being landed
      // — otherwise their own work would be swept into Baton's commit
      let commitIt = this.cfg.merge === "commit" && !!userHead
      if (commitIt) {
        const dirty = new Set([...(await rawChanges(this.projectRoot, userHead as string, current)).map((c) => c.path), ...(await stagedPaths(top))])
        commitIt = !landing.some((c) => dirty.has(c.path))
      }
      // patch paths are relative to the repository top level, so apply it there
      const patch = await diffPatch(this.projectRoot, current, merged.tree)
      const check = await applyPatch(top, patch, true)
      if (check.code !== 0) return { status: "failed", files: ws.files, detail: `project changed while merging; retry (${check.stderr.trim()})` }
      const applied = await applyPatch(top, patch)
      if (applied.code !== 0) return { status: "failed", files: ws.files, detail: applied.stderr.trim() }
      let landed: string | undefined
      let note: string | undefined
      if (commitIt && landing.length) {
        try {
          landed = await this.commitOnUserBranch(top, userHead as string, landing, message)
        } catch (e) {
          note = `left uncommitted: couldn't commit (${e instanceof Error ? e.message.trim().split("\n").at(-1) : e})`
        }
        // HEAD moved: a failure syncing the index must not lose track of the commit (undo needs it)
        if (landed)
          await this.resetIndex(
            top,
            landing.map((c) => c.path),
          ).catch(() => {
            note = "committed; run `git reset -q` to refresh your index"
          })
      }
      const files = ws.files
      // the merge time (ms) rides in the subject: pruning orders merges by it (commit dates have 1 s resolution)
      const afterCommit = await commitTree(this.projectRoot, merged.tree, [current], `baton merged ${ws.agentName} at ${Date.now()}`)
      const undo: UndoRecord = { before: current, after: afterCommit, prevBase: ws.base, ...(landed ? { landed } : {}) }
      this.history.push({ agentId, agentName: ws.agentName, files, ...undo })
      await this.pinUndo(undo)
      ws.base = work
      await this.pin(ws)
      ws.files = []
      ws.snapshot = undefined
      ws.tree = undefined
      ws.merged = true
      return {
        status: "merged",
        commit: landed ?? commit,
        files,
        undo,
        ...(note
          ? { detail: note }
          : this.cfg.merge === "commit" && !landed
            ? { detail: "left uncommitted: you have uncommitted edits in the same files" }
            : {}),
      }
    }
    const p = this.queue.then(run, run)
    this.queue = p.catch(() => {})
    return p.catch((e) => ({ status: "failed" as const, files: [], detail: e instanceof Error ? e.message : String(e) }))
  }

  /**
   * Commit HEAD + exactly `changes` (already written to the working tree) on the user's current
   * branch. Other uncommitted work stays uncommitted.
   */
  private async commitOnUserBranch(top: string, head: string, changes: RawChange[], message: string): Promise<string> {
    const tree = await overlayTree(top, head, changes)
    const c = await commitTree(top, tree, [head], message, await userIdentity(top))
    // compare-and-swap: never clobber a commit the user made meanwhile
    await git(top, ["update-ref", "-m", message, "HEAD", c, head])
    return c
  }

  /** Make the user's index match HEAD for these paths (repo-top-relative). */
  private async resetIndex(top: string, paths: string[]) {
    if (!paths.length) return
    await git(top, ["reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], {
      input: `${paths.join("\0")}\0`,
      env: { GIT_LITERAL_PATHSPECS: "1" },
    })
  }

  /**
   * Undo the most recent merge (optionally: the most recent of one agent). Three-way, so edits
   * made after the merge are kept. The agent's changes become unmerged again in its worktree.
   */
  undoMerge(agentId?: string): Promise<{ ok: boolean; agentId?: string; agentName?: string; files: string[]; detail?: string; after?: string }> {
    const run = async () => {
      const idx = agentId ? this.history.map((h) => h.agentId).lastIndexOf(agentId) : this.history.length - 1
      const h = this.history[idx]
      if (!h) return { ok: false, files: [], detail: "nothing to undo" }
      const now = await snapshotCommit(this.projectRoot, "baton undo source", undefined, this.cfg.link)
      const r = await mergeTree(this.projectRoot, h.after, now, h.before)
      if (!r.clean || !r.tree)
        return {
          ok: false,
          agentName: h.agentName,
          files: r.conflicts,
          detail: `files changed since the merge conflict with the undo: ${r.conflicts.join(", ")}`,
        }
      const top = (await this.location()).top
      const applied = await applyPatch(top, await diffPatch(this.projectRoot, now, r.tree))
      if (applied.code !== 0) return { ok: false, agentName: h.agentName, files: [], detail: applied.stderr.trim() }
      this.history.splice(idx, 1)
      await this.unpinUndo(h.after)
      // the merge landed as a commit that is still the branch tip: take it back off the branch
      if (h.landed && (await headCommit(this.projectRoot)) === h.landed) {
        const parent = (await git(top, ["rev-parse", `${h.landed}^`])).stdout.trim()
        const paths = (await rawChanges(top, parent, h.landed)).map((c) => c.path)
        await git(top, ["update-ref", "-m", "baton undo", "HEAD", parent, h.landed])
        await this.resetIndex(top, paths)
      }
      const ws = this.byAgent.get(h.agentId)
      if (ws && h.prevBase) {
        ws.base = h.prevBase
        ws.merged = false
        await this.pin(ws)
      }
      return {
        ok: true,
        agentId: h.agentId,
        agentName: h.agentName,
        files: h.files.map((f) => f.path),
        after: h.after,
        // the worker was stopped (and its worktree cleaned up) after the merge: the project is back, there is no worktree to hand the change back to
        ...(ws ? {} : { detail: `${h.agentName} is no longer running, so its changes are gone from the project and not kept in a worktree` }),
      }
    }
    const p = this.queue.then(run, run)
    this.queue = p.catch(() => {})
    return p
  }

  /** The merges that can be undone, oldest first. */
  undoable(): readonly UndoEntry[] {
    return this.history
  }

  /**
   * Put merges recorded by an earlier daemon back on the undo list (resume), oldest first, before
   * any made since. Entries whose commits git no longer has are dropped.
   */
  async restoreUndo(entries: UndoEntry[]): Promise<number> {
    const known = new Set(this.history.map((h) => h.after))
    const ok: UndoEntry[] = []
    for (const e of entries) {
      if (known.has(e.after) || !e.before) continue
      const need = [e.before, e.after, e.prevBase, e.landed].filter((c): c is string => !!c)
      const have = await Promise.all(need.map((c) => git(this.projectRoot, ["cat-file", "-e", `${c}^{commit}`], { allowFail: true })))
      if (have.some((r) => r.code !== 0)) continue
      known.add(e.after)
      ok.push(e)
      await this.pinUndo(e, false)
    }
    this.history = [...ok, ...this.history]
    await this.pruneUndo()
    return ok.length
  }

  /** Keep an undo's commits reachable (git gc) under refs/baton/undo/<after>/*. */
  private async pinUndo(u: UndoRecord, prune = true) {
    const base = undoRef(u.after)
    const refs: [string, string | undefined][] = [
      ["before", u.before],
      ["after", u.after],
      ["prevbase", u.prevBase],
      ["landed", u.landed],
    ]
    const input = refs
      .filter((r): r is [string, string] => !!r[1])
      .map(([k, c]) => `update ${base}/${k} ${c}\n`)
      .join("")
    await git(this.projectRoot, ["update-ref", "--stdin"], { input, allowFail: true })
    if (prune) await this.pruneUndo()
  }

  private async unpinUndo(after: string) {
    const refs = await this.undoRefs()
    const mine = refs.filter((r) => r.startsWith(`${undoRef(after)}/`))
    if (mine.length) await git(this.projectRoot, ["update-ref", "--stdin"], { input: mine.map((r) => `delete ${r}\n`).join(""), allowFail: true })
  }

  private async undoRefs(): Promise<string[]> {
    const r = await git(this.projectRoot, ["for-each-ref", "--format=%(refname)", "refs/baton/undo/"], { allowFail: true })
    return r.stdout.split("\n").filter(Boolean)
  }

  /** Pinned merges (their `after` commits), oldest merge first: by the time in the subject, else the commit date. */
  private async pinnedMerges(): Promise<string[]> {
    const r = await git(this.projectRoot, ["for-each-ref", "--format=%(refname) %(committerdate:unix) %(subject)", "refs/baton/undo/"], { allowFail: true })
    const at = new Map<string, number>()
    for (const line of r.stdout.split("\n")) {
      const [ref = "", date = "", ...subject] = line.split(" ")
      if (!ref.endsWith("/after")) continue
      const ms = /\bat (\d{10,})$/.exec(subject.join(" "))?.[1]
      at.set(ref.split("/")[3] as string, ms ? Number(ms) : Number(date) * 1000)
    }
    return [...at.entries()].sort((a, b) => a[1] - b[1]).map(([a]) => a)
  }

  /** Drop pins (and undo entries) beyond the newest `undoKeep` merges. */
  private async pruneUndo() {
    if (this.history.length > this.undoKeep) this.history = this.history.slice(-this.undoKeep)
    const keep = new Set(this.history.map((h) => h.after))
    // pins of merges this daemon doesn't know about (another run's): keep the newest by merge time
    const refs = await this.undoRefs()
    const afters = await this.pinnedMerges()
    const others = afters.filter((a) => !keep.has(a))
    const room = Math.max(0, this.undoKeep - keep.size)
    const drop = new Set(others.slice(0, Math.max(0, others.length - room)))
    // pins whose `after` is missing (half-written) go too
    for (const r of refs) {
      const a = r.split("/")[3] as string
      if (!afters.includes(a) && !keep.has(a)) drop.add(a)
    }
    const del = refs.filter((r) => drop.has(r.split("/")[3] as string))
    if (del.length) await git(this.projectRoot, ["update-ref", "--stdin"], { input: del.map((r) => `delete ${r}\n`).join(""), allowFail: true })
  }

  /** Bring the project's current state into the agent's worktree (to resolve conflicts there). */
  async sync(agentId: string): Promise<{ clean: boolean; conflicts: string[] }> {
    const ws = await this.refresh(agentId)
    if (ws?.mode !== "worktree" || !ws.base || !ws.snapshot) return { clean: true, conflicts: [] }
    const current = await snapshotCommit(this.projectRoot, "baton sync source", undefined, this.cfg.link)
    const r = await mergeTree(this.projectRoot, ws.base, ws.snapshot, current)
    if (!r.tree) return { clean: false, conflicts: r.conflicts }
    // write the merged tree (conflict markers included) into the worktree, new base = current project
    const patch = await diffPatch(ws.path, ws.snapshot, r.tree)
    const applied = await applyPatch(ws.root ?? ws.path, patch)
    if (applied.code !== 0) throw new Error(`sync failed: ${applied.stderr.trim()}`)
    ws.base = current
    await this.pin(ws)
    await this.refresh(agentId)
    return { clean: r.clean, conflicts: r.conflicts }
  }

  /** Throw a scratch worktree away whatever it holds (spec-first's staging worktree). */
  async discard(agentId: string): Promise<void> {
    const ws = this.byAgent.get(agentId)
    this.byAgent.delete(agentId)
    this.unwatch(agentId)
    if (ws?.mode !== "worktree") return
    const wtRoot = ws.root ?? ws.path
    await git(this.projectRoot, ["worktree", "remove", "--force", wtRoot], { allowFail: true })
    if (existsSync(wtRoot)) rmSync(wtRoot, { recursive: true, force: true })
    await git(this.projectRoot, ["worktree", "prune"], { allowFail: true })
    if (ws.branch) {
      await git(this.projectRoot, ["branch", "-D", ws.branch], { allowFail: true })
      await git(this.projectRoot, ["update-ref", "-d", pinRef(ws.branch)], { allowFail: true })
    }
  }

  /** Remove the agent's worktree according to `workspace.cleanup`. */
  async remove(agentId: string): Promise<Removal> {
    const ws = this.byAgent.get(agentId)
    this.byAgent.delete(agentId)
    // before the folder goes: an open watch handle can keep it from being deleted (Windows)
    this.unwatch(agentId)
    if (ws?.mode !== "worktree") return { kept: false }
    let hasChanges = false
    if (this.cfg.cleanup === "never") return { kept: true, reason: "cleanup = never" }
    try {
      if (existsSync(ws.path) && ws.base) {
        await excludesReady.get(ws)
        const tree = await snapshotTree(ws.path, ws.exclude, { seed: false, keep: ws.base }) // deciding whether work may be thrown away
        hasChanges = (await diffStat(ws.path, ws.base, tree)).length > 0
      }
    } catch (e) {
      // can't tell whether there's unmerged work: never throw it away
      const msg = e instanceof Error ? e.message : String(e)
      // git's own complaint is the last line; the command before it is long and says nothing
      const why = msg.trim().split("\n").filter(Boolean).at(-1) ?? msg
      return { kept: true, reason: `couldn't check ${ws.path} for unmerged work, so it was kept (branch ${ws.branch}): ${why}` }
    }
    // the folder is gone already (deleted by hand): nothing to check it with, so the branch decides
    return this.retire(ws, hasChanges, !existsSync(ws.root ?? ws.path))
  }

  /** Delete the folder (and the branch, when nothing on it is unmerged). `saved`: what an earlier try committed. */
  private async retire(ws: Workspace, hasChanges: boolean, missing: boolean, saved?: string): Promise<Removal> {
    // the folder goes either way; unmerged work is first committed to the branch (resume restores it)
    const wtRoot = ws.root ?? ws.path
    // a later try: the folder went meanwhile and another agent works at that path now
    if ([...this.byAgent.values()].some((w) => w.mode === "worktree" && (w.root ?? w.path) === wtRoot)) return { kept: false }
    const r = await retireWorktree(this.projectRoot, wtRoot, { dir: ws.path, exclude: ws.exclude, name: ws.agentName })
    r.saved ??= saved
    if (!r.removed)
      return { kept: true, reason: `${ws.agentName}'s worktree ${wtRoot}: ${r.reason}`, retry: () => this.retire(ws, hasChanges, missing, r.saved) }
    // what was saved is exactly what the branch holds now: it stays unless it is nothing but the base
    // (the uncommitted files the agent started with); judged on the saved commit, so a late write is never lost
    if (r.saved && !hasChanges && ws.base) hasChanges = await savedWorkStays(this.projectRoot, ws.base, r.saved)
    if (hasChanges || (r.saved && !ws.base))
      return { kept: false, reason: `unmerged work saved on branch ${ws.branch} (worktree folder deleted; resuming the run restores it)` }
    // the folder was gone already, or the branch tip is work saved by an earlier attempt: the branch decides
    if (ws.branch && (missing || (!r.saved && (await isWip(this.projectRoot, `refs/heads/${ws.branch}`))))) {
      const v = await branchVerdict(this.projectRoot, ws.branch, ws.base)
      if (!v.merged) return { kept: false, reason: `branch ${ws.branch} kept: ${v.reason}` }
    }
    if (ws.branch) {
      await git(this.projectRoot, ["branch", "-D", ws.branch], { allowFail: true })
      await git(this.projectRoot, ["update-ref", "-d", pinRef(ws.branch)], { allowFail: true })
    }
    try {
      rmdirSync(dirname(wtRoot)) // only succeeds when no other worktrees remain
    } catch {}
    return { kept: false }
  }
}

/**
 * After a worktree was saved (`baton wip:` commit `saved`): must its branch stay? Yes unless the
 * saved tree is exactly the agent's base (only the uncommitted files it started with). Judged on
 * the commit itself, so work written after any earlier check is never deleted; unknown → stays.
 */
export async function savedWorkStays(cwd: string, base: string, saved: string): Promise<boolean> {
  const own = await diffStat(cwd, base, saved).catch(() => undefined)
  return own === undefined || own.length > 0
}

export function runShell(cmd: string, cwd: string, timeoutMs: number): Promise<{ code: number; output: string }> {
  return run(shellCommand(cmd), cwd, timeoutMs)
}

function tail(s: string, lines = 30): string {
  return s.trim().split("\n").slice(-lines).join("\n")
}

/** Private refs keeping one merge's undo commits alive. */
function undoRef(after: string): string {
  return `refs/baton/undo/${after}`
}

/** Private ref holding a workspace's base snapshot (bookkeeping only; never a branch's parent). */
function pinRef(branch: string): string {
  return `refs/baton/bases/${branch}`
}

/**
 * Run a command (setup, verify, installs). On timeout the whole process tree is killed, and a
 * backgrounded grandchild still holding the output pipes can't keep us waiting (the merge queue
 * is serial: one hung verify would block every merge).
 */
async function run(argv: string[], cwd: string, timeoutMs: number): Promise<{ code: number; output: string }> {
  const r = await runCapture(argv, { cwd, timeoutMs })
  const note = r.timedOut ? `\n(timed out after ${Math.round(timeoutMs / 1000)}s)` : ""
  return { code: r.timedOut ? -1 : (r.code ?? -1), output: `${r.stdout}${r.stderr}${note}` }
}

export { cloneDir, installCommand } from "./deps.ts"
