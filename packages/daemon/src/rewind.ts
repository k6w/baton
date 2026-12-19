/**
 * Per-turn file checkpoints and `/rewind`. (Not checkpoints.ts: those are an agent's "where I am"
 * notes; these are its *files*.)
 *
 * Before each turn (a prompt delivered to an idle agent) the agent's directory is captured as a git
 * commit object under a private ref, refs/baton/rewind/<run>/<agent>/<turn>:
 * - built by git.ts snapshotTree in a temporary index: the user's index, branches, stash and working
 *   tree are never touched; ignored files, dependency/cache folders and Baton's runtime files
 *   (BATON_RUNTIME) are never part of it;
 * - cheap: a file watcher (worktree-watch.ts) says when nothing changed since the last snapshot, and
 *   then the tree is reused (one commit-tree + update-ref, no hashing). Snapshot commits have no
 *   parent, so pruned turns (`workspace.rewind_keep`) really free their objects.
 *
 * `/rewind <agent> <turn>` writes that snapshot's files back (created-since files go, deleted ones
 * come back) after saving the current state as the undo point (`/rewind <agent> undo`, which swaps
 * the two). Worktree agents only ever touch their own worktree. Agents working in the project
 * itself (the lead, `isolation = shared`) get a confirm step listing every file, and untracked files
 * are only touched when the agent created them (named by its own edit tools since that turn).
 * Only files move: the conversation, HEAD and branches stay as they are.
 *
 * Refs are removed with their run by gc.ts (pruneRewindRefs).
 */
import { existsSync, readdirSync, realpathSync, rmdirSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { CACHE_DIRS, checkoutPaths, commitTree, git, isBatonRuntime, type RawChange, rawChanges, snapshotTree } from "./git.ts"
import type { AgentRuntime, Runtime } from "./runtime.ts"
import { ChangeWatcher } from "./worktree-watch.ts"

export const REWIND_PREFIX = "refs/baton/rewind/"
/** Turns kept per agent when the config doesn't say. */
export const REWIND_KEEP = 50
/** A watcher event can trail the write that caused it by ~20 ms: "unchanged" is re-checked after this. */
const SETTLE_MS = 40
/** A prompt waits at most this long for its snapshot; a later one is dropped (it may hold the turn's first edits). */
const SNAPSHOT_WAIT_MS = 10_000

const safe = (s: string) => s.replace(/[^\w.-]/g, "_")

/** Ref of one turn's snapshot (or the undo point) of one agent in one run. */
export function rewindRef(runId: string, agentId: string, turn: number | "undo"): string {
  return `${REWIND_PREFIX}${safe(runId)}/${safe(agentId)}/${turn}`
}

export interface TurnSnapshot {
  turn: number
  ref: string
  commit: string
  tree: string
  at: number
  /** First line of the prompt that started the turn. */
  prompt: string
  /** The event log's last seq when it was taken (the lead's own edits since are read from there). */
  seq?: number
}

export interface UndoPoint {
  commit: string
  tree: string
  at: number
  /** What it was taken before ("turn 3", "undo"). */
  before: string
  /** Shared mode: the paths that rewind changed (the only ones undo may touch). */
  paths?: string[]
}

export interface RestorePlan {
  /** "turn 3" or "undo". */
  label: string
  targetTree: string
  currentTree: string
  /** What will change (paths relative to the repository top). */
  apply: RawChange[]
  /** Shared mode: changes left alone, and why. */
  left: { path: string; why: string }[]
}

export interface SnapshotResult {
  turn: number
  /** "" until written (see `done`), and when `dropped`. */
  commit: string
  /** Nothing changed since the previous snapshot: its tree was reused. */
  unchanged: boolean
  ms: number
  /** Returned before its commit was written (watcher: unchanged): settles once it is, or was dropped. */
  done?: Promise<SnapshotResult>
  /** No snapshot for this turn after all (a change showed up in the settle window, or git failed). */
  dropped?: boolean
}

export interface RewinderOptions {
  runId: string
  agentId: string
  name: string
  /** The agent's directory (worktree path, or the project for the lead). */
  dir: string
  /** Paths relative to `dir` that are never part of a snapshot (linked/cloned dependency folders). */
  exclude?: string[]
  /** Turns kept (older ones are deleted as new ones come). */
  keep?: number
  /** Works in the project itself: untracked files it didn't create are never touched. */
  shared?: boolean
  /** Watch `dir` to skip unchanged snapshots (default on). */
  watch?: boolean
}

interface Loaded {
  top: string
  /** `dir` relative to `top`, "" or "sub/dir/". */
  prefix: string
}

/** One agent's turn snapshots: take, list, plan and restore. Calls are serialized. */
export class Rewinder {
  private loaded?: Promise<Loaded>
  private turns: number[] = []
  /** Highest turn number handed out (never reused, also after a dropped or discarded turn). */
  private counter = 0
  private last?: { commit: string; tree: string }
  private watcher?: ChangeWatcher
  private chain: Promise<unknown> = Promise.resolve()

  constructor(readonly o: RewinderOptions) {
    if (o.watch !== false) this.watcher = new ChangeWatcher(o.dir)
  }

  get dir(): string {
    return this.o.dir
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn)
    this.chain = p.catch(() => {})
    return p
  }

  private load(): Promise<Loaded> {
    this.loaded ??= (async () => {
      const top = (await git(this.o.dir, ["rev-parse", "--show-toplevel"])).stdout.trim()
      const prefix = (await git(this.o.dir, ["rev-parse", "--show-prefix"])).stdout.trim()
      // a resumed run: carry on after the turns it already has
      const list = await this.readRefs()
      this.turns = list.turns.map((t) => t.turn)
      this.counter = Math.max(this.counter, this.turns.at(-1) ?? 0)
      const newest = list.turns.at(-1)
      if (newest) this.last = { commit: newest.commit, tree: newest.tree }
      return { top, prefix }
    })()
    this.loaded.catch(() => {
      this.loaded = undefined
    })
    return this.loaded
  }

  private refBase(): string {
    return `${REWIND_PREFIX}${safe(this.o.runId)}/${safe(this.o.agentId)}/`
  }

  private async readRefs(): Promise<{ turns: TurnSnapshot[]; undo?: UndoPoint }> {
    const r = await git(this.o.dir, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(tree)%00%(subject)", this.refBase()], { allowFail: true })
    const turns: TurnSnapshot[] = []
    let undo: UndoPoint | undefined
    for (const line of r.stdout.split("\n")) {
      const [ref = "", commit = "", tree = "", subject = ""] = line.split("\0")
      if (!ref) continue
      const name = ref.slice(this.refBase().length)
      const meta = parseSubject(subject)
      if (name === "undo") {
        undo = {
          commit,
          tree,
          at: Number(meta.at) || 0,
          before: String(meta.before ?? ""),
          ...(Array.isArray(meta.paths) ? { paths: meta.paths.map(String) } : {}),
        }
        continue
      }
      const turn = Number(name)
      if (!Number.isInteger(turn) || turn <= 0) continue
      turns.push({
        turn,
        ref,
        commit,
        tree,
        at: Number(meta.at) || 0,
        prompt: String(meta.prompt ?? ""),
        ...(typeof meta.seq === "number" ? { seq: meta.seq } : {}),
      })
    }
    turns.sort((a, b) => a.turn - b.turn)
    return { turns, ...(undo ? { undo } : {}) }
  }

  /**
   * Snapshot the directory before a turn. Throws when git can't (the turn goes ahead without one).
   * When the watcher saw no change, it resolves at once with the previous tree (no git): the commit
   * and ref are written in the background (`done`), after a settle re-check — any watcher event in
   * that window may be a write from before the prompt *or* the turn's own first edit, so that turn
   * gets no snapshot at all rather than a possibly wrong one (and the next one is taken in full).
   */
  snapshot(prompt: string, o: { seq?: number } = {}): Promise<SnapshotResult> {
    let early: ((s: SnapshotResult) => void) | undefined
    const first = new Promise<SnapshotResult>((res) => {
      early = res
    })
    const job = this.serial(() => this.take(prompt, o, (s) => early?.(s)))
    job.then(
      (s) => early?.(s),
      () => {},
    )
    return Promise.race([first, job])
  }

  private async take(prompt: string, o: { seq?: number }, ready: (s: SnapshotResult) => void): Promise<SnapshotResult> {
    const t0 = performance.now()
    await this.load()
    let tree: string | undefined
    let unchanged = false
    if (this.last && this.watcher && !this.watcher.take()) {
      const last = this.last
      const turn = ++this.counter
      this.turns.push(turn) // reserved: a later snapshot numbers after it either way
      let finish!: (s: SnapshotResult) => void
      const done = new Promise<SnapshotResult>((res) => {
        finish = res
      })
      ready({ turn, commit: "", unchanged: true, ms: Math.round(performance.now() - t0), done })
      await Bun.sleep(SETTLE_MS)
      if (this.watcher.take()) {
        this.watcher.touch()
        this.turns = this.turns.filter((t) => t !== turn)
        const s = { turn, commit: "", unchanged: true, dropped: true, ms: Math.round(performance.now() - t0) }
        finish(s)
        return s
      }
      try {
        const s = await this.record(turn, last.tree, prompt, o, true, t0)
        finish(s)
        return s
      } catch (e) {
        this.turns = this.turns.filter((t) => t !== turn)
        finish({ turn, commit: "", unchanged: true, dropped: true, ms: Math.round(performance.now() - t0) })
        throw e
      }
    }
    if (!tree) {
      // from here on, any change counts for the next snapshot (read right before the tree is)
      this.watcher?.take()
      try {
        tree = await snapshotTree(this.o.dir, this.o.exclude ?? [])
      } catch (e) {
        this.watcher?.touch() // not captured: the next one must look again
        throw e
      }
      unchanged = tree === this.last?.tree
    }
    const turn = ++this.counter
    this.turns.push(turn)
    try {
      return await this.record(turn, tree, prompt, o, unchanged, t0)
    } catch (e) {
      this.turns = this.turns.filter((t) => t !== turn)
      throw e
    }
  }

  /** Write turn `turn` (already in `turns`) as a commit + ref, dropping turns beyond `keep`. */
  private async record(turn: number, tree: string, prompt: string, o: { seq?: number }, unchanged: boolean, t0: number): Promise<SnapshotResult> {
    const commit = await commitTree(this.o.dir, tree, [], subjectOf({ agent: this.o.name, turn, at: Date.now(), prompt: firstLine(prompt), seq: o.seq }))
    const keep = Math.max(1, this.o.keep ?? REWIND_KEEP)
    const drop = this.turns.splice(0, Math.max(0, this.turns.length - keep))
    const input = [`create ${this.refBase()}${turn} ${commit}\n`, ...drop.map((t) => `delete ${this.refBase()}${t}\n`)].join("")
    await git(this.o.dir, ["update-ref", "--stdin"], { input })
    this.last = { commit, tree }
    return { turn, commit, unchanged, ms: Math.round(performance.now() - t0) }
  }

  /**
   * Forget turn `turn`'s snapshot (it was taken too late to be a "before" state). The previous
   * tree is no longer trusted either: the next snapshot is taken in full.
   */
  discard(turn: number): Promise<void> {
    return this.serial(async () => {
      await git(this.o.dir, ["update-ref", "-d", `${this.refBase()}${turn}`], { allowFail: true })
      this.turns = this.turns.filter((t) => t !== turn)
      this.last = undefined
      this.watcher?.touch()
    })
  }

  /** Snapshots, oldest first, and the undo point if there is one. */
  list(): Promise<{ turns: TurnSnapshot[]; undo?: UndoPoint }> {
    return this.serial(async () => {
      await this.load()
      return this.readRefs()
    })
  }

  /** Paths (relative to the repository top) that differ between `tree` and `current`, in scope. */
  async changedSince(tree: string, current: string): Promise<string[]> {
    const { prefix } = await this.load()
    if (tree === current) return []
    const r = await git(this.o.dir, ["diff-tree", "-r", "-z", "--name-only", "--no-renames", tree, current])
    return r.stdout.split("\0").filter((p) => p && this.inScope(p, prefix))
  }

  /** The directory's state now, as a tree (not recorded anywhere). */
  async currentTree(): Promise<string> {
    await this.load()
    return snapshotTree(this.o.dir, this.o.exclude ?? [])
  }

  private inScope(path: string, prefix: string): boolean {
    if (prefix && !path.startsWith(prefix)) return false
    const rel = path.slice(prefix.length)
    if (isBatonRuntime(rel)) return false
    for (const e of this.o.exclude ?? []) {
      const x = e.replace(/\\/g, "/").replace(/\/+$/, "")
      if (rel === x || rel.startsWith(`${x}/`)) return false
    }
    for (const part of rel.split("/")) if (CACHE_DIRS.includes(part) || part === ".DS_Store") return false
    return true
  }

  /**
   * What restoring `target` would change. Shared mode: `created` are paths (repository-relative) the
   * agent's own edit tools wrote since that turn; untracked files outside it are left alone.
   */
  plan(target: number | "undo", o: { created?: Set<string> } = {}): Promise<RestorePlan> {
    return this.serial(() => this.planNow(target, o))
  }

  private async planNow(target: number | "undo", o: { created?: Set<string> }): Promise<RestorePlan> {
    const { prefix, top } = await this.load()
    const { turns, undo } = await this.readRefs()
    let targetTree: string
    let label: string
    let only: Set<string> | undefined
    if (target === "undo") {
      if (!undo) throw new Error("nothing to undo: no rewind yet")
      targetTree = undo.tree
      label = "undo"
      // shared: undo touches exactly what the rewind changed
      if (this.o.shared) only = new Set(undo.paths ?? [])
    } else {
      const t = turns.find((x) => x.turn === target)
      if (!t) {
        const have = turns.length ? `turns ${turns[0]?.turn}–${turns.at(-1)?.turn}` : "no turns yet"
        throw new Error(`no snapshot for turn ${target} (${have})`)
      }
      targetTree = t.tree
      label = `turn ${t.turn}`
    }
    const currentTree = await snapshotTree(this.o.dir, this.o.exclude ?? [])
    const all = currentTree === targetTree ? [] : (await rawChanges(this.o.dir, currentTree, targetTree)).filter((c) => this.inScope(c.path, prefix))
    const apply: RawChange[] = []
    const left: RestorePlan["left"] = []
    if (!this.o.shared) apply.push(...all)
    else if (only) {
      for (const c of all)
        if (only.has(c.path)) apply.push(c)
        else left.push({ path: c.path, why: "not changed by that rewind" })
    } else {
      const tracked = await trackedPaths(top)
      for (const c of all) {
        // a file that appeared since that turn is removed only when the agent's own edits created it —
        // tracked or not (the user may have `git add`ed their own new file meanwhile)
        if (c.status === "D") {
          if (o.created?.has(c.path)) apply.push(c)
          else left.push({ path: c.path, why: "created since, not by this agent's edits" })
        } else if (tracked.has(c.path)) apply.push(c)
        else left.push({ path: c.path, why: "untracked: not this agent's to restore" })
      }
    }
    return { label, targetTree, currentTree, apply, left }
  }

  /**
   * Write the plan's files back (after saving the current state as the undo point). `expect`: the
   * plan shown to the user — refused when the files moved meanwhile.
   */
  restore(target: number | "undo", o: { created?: Set<string>; expect?: string } = {}): Promise<RestorePlan> {
    return this.serial(async () => {
      const { top } = await this.load()
      const plan = await this.planNow(target, o)
      if (o.expect !== undefined && o.expect !== planKey(plan))
        throw new Error("the files changed since that list was shown: run the command without confirm again to see the new list")
      const undoCommit = await commitTree(
        this.o.dir,
        plan.currentTree,
        [],
        subjectOf({ agent: this.o.name, undo: true, at: Date.now(), before: plan.label, ...(this.o.shared ? { paths: plan.apply.map((c) => c.path) } : {}) }),
      )
      await git(this.o.dir, ["update-ref", `${this.refBase()}undo`, undoCommit])
      if (plan.apply.length) {
        await checkoutPaths(top, plan.targetTree, plan.apply)
        // folders emptied by removed files go too (never above the agent's directory)
        for (const c of plan.apply) if (c.status === "D") pruneEmptyDirs(join(top, c.path), this.o.dir)
      }
      this.watcher?.touch()
      return plan
    })
  }

  close(): void {
    this.watcher?.close()
  }
}

/** Identifies a plan's content (for "is this still what the user confirmed?"). */
export function planKey(p: RestorePlan): string {
  const h = new Bun.CryptoHasher("sha1")
  h.update(`${p.targetTree}:${p.currentTree}:${p.apply.map((c) => `${c.status}${c.path}`).join("\0")}`)
  return h.digest("hex").slice(0, 8)
}

function subjectOf(meta: Record<string, unknown>): string {
  return `baton rewind ${JSON.stringify(meta)}`
}

function parseSubject(s: string): Record<string, unknown> {
  const i = s.indexOf("{")
  if (i < 0) return {}
  try {
    const v = JSON.parse(s.slice(i))
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim()) ?? ""
  return line.trim().slice(0, 160)
}

/** Paths git tracks in `top` (the index or HEAD), relative to the top. Read-only. */
async function trackedPaths(top: string): Promise<Set<string>> {
  const out = new Set<string>()
  const idx = await git(top, ["ls-files", "-z", "--cached"], { allowFail: true })
  for (const p of idx.stdout.split("\0")) if (p) out.add(p)
  const head = await git(top, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD"], { allowFail: true })
  for (const p of head.stdout.split("\0")) if (p) out.add(p)
  return out
}

function pruneEmptyDirs(file: string, stop: string): void {
  const real = (p: string) => {
    try {
      return realpathSync(p)
    } catch {
      return resolve(p)
    }
  }
  // both through realpath: git reports /private/var/… where the caller may hold /var/… (macOS)
  const limit = real(stop)
  let d = real(dirname(resolve(file)))
  while (d.startsWith(`${limit}/`) || d.startsWith(`${limit}\\`)) {
    try {
      if (readdirSync(d).length) return
      rmdirSync(d)
    } catch {
      return
    }
    d = dirname(d)
  }
}

// ───────────────────────────── clean-up ─────────────────────────────

/**
 * Delete the rewind refs of runs that are over. `dropRuns`: runs pruned right now. `all`: every run
 * but `keepRuns` (`baton clean`, `/clean`). `knownRuns`: the runs the event log still has — a run
 * it no longer has is over. Returns the runs whose refs went (or would go, `dryRun`).
 */
export async function pruneRewindRefs(
  projectRoot: string,
  o: { keepRuns?: string[]; dropRuns?: string[]; all?: boolean; knownRuns?: string[]; dryRun?: boolean },
): Promise<string[]> {
  const r = await git(projectRoot, ["for-each-ref", "--format=%(refname)", REWIND_PREFIX], { allowFail: true })
  if (r.code !== 0) return []
  const byRun = new Map<string, string[]>()
  for (const ref of r.stdout.split("\n").filter(Boolean)) {
    const run = ref.slice(REWIND_PREFIX.length).split("/")[0] as string
    byRun.set(run, [...(byRun.get(run) ?? []), ref])
  }
  const keep = new Set((o.keepRuns ?? []).map(safe))
  const drop = new Set((o.dropRuns ?? []).map(safe))
  const known = o.knownRuns ? new Set(o.knownRuns.map(safe)) : undefined
  const doomed = [...byRun.keys()].filter((run) => !keep.has(run) && (o.all || drop.has(run) || (known && !known.has(run))))
  if (!o.dryRun && doomed.length) {
    const input = doomed.flatMap((run) => (byRun.get(run) ?? []).map((ref) => `delete ${ref}\n`)).join("")
    await git(projectRoot, ["update-ref", "--stdin"], { input })
  }
  return doomed
}

// ───────────────────────────── the daemon side ─────────────────────────────

interface AgentRewinder {
  r: Rewinder
  dir: string
}
const perRuntime = new WeakMap<Runtime, Map<string, AgentRewinder>>()

function enabled(rt: Runtime): boolean {
  return (rt.config.workspace as { rewind?: boolean }).rewind !== false
}

/** The folder an agent works in: its worktree, else its cwd or the project. */
function agentDir(rt: Runtime, a: AgentRuntime) {
  const ws = rt.collab.workspaces.byAgent.get(a.info.agentId)
  const worktree = ws?.mode === "worktree"
  return { dir: worktree ? ws.path : (a.info.cwd ?? rt.projectRoot), ws, worktree }
}

/** `dir` or a folder above it has a `.git` (a synchronous check: no git process, no watcher). */
export function inGitRepo(dir: string): boolean {
  if (process.env.GIT_DIR) return true
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return true
    if (dirname(d) === d) return false
  }
}

/** The agent's Rewinder (made on first use); agents that are gone have theirs closed. */
export function rewinderFor(rt: Runtime, a: AgentRuntime): Rewinder | undefined {
  let m = perRuntime.get(rt)
  if (!m) {
    m = new Map()
    perRuntime.set(rt, m)
  }
  for (const [id, e] of m) {
    const live = rt.agents.get(id)
    if (!live || live.closing) {
      e.r.close()
      m.delete(id)
    }
  }
  const { dir, ws, worktree } = agentDir(rt, a)
  if (!dir || !existsSync(dir)) return undefined
  const cur = m.get(a.info.agentId)
  if (cur && cur.dir === dir) return cur.r
  cur?.r.close()
  const keep = (rt.config.workspace as { rewind_keep?: number }).rewind_keep ?? REWIND_KEEP
  const r = new Rewinder({
    runId: rt.runId,
    agentId: a.info.agentId,
    name: a.info.name,
    dir,
    exclude: worktree ? ws?.exclude : rt.config.workspace.link,
    keep,
    shared: !worktree,
  })
  m.set(a.info.agentId, { r, dir })
  return r
}

/** Repositories found not to be git (no rewind there), by directory. */
const notGit = new Set<string>()

/**
 * Called by Runtime.promptAgent before a prompt goes out: a new turn is starting, snapshot first.
 * A steer (or a queued prompt) into a running turn is not a new turn. Never throws.
 */
export function rewindBeforeTurn(rt: Runtime, a: AgentRuntime, text: string, delivery: string): Promise<void> | undefined {
  if (!enabled(rt) || a.closing) return
  if (a.busy && delivery !== "interrupt") return
  // not a git repository (or no folder): nothing to snapshot, and the prompt goes out without waiting
  const dir = agentDir(rt, a).dir
  if (!dir || notGit.has(dir) || !inGitRepo(dir)) return
  return snapshotBeforeTurn(rt, a, text)
}

async function snapshotBeforeTurn(rt: Runtime, a: AgentRuntime, text: string): Promise<void> {
  const r = rewinderFor(rt, a)
  if (!r || notGit.has(r.dir)) return
  let late = false
  const job = r.snapshot(text, { seq: rt.store.lastSeq() }).then(
    (s) => {
      if (late) {
        // the turn started without it: it may hold the turn's first edits — not a "before" state
        void r.discard(s.turn).catch(() => {})
        return
      }
      const log = (f: SnapshotResult) =>
        rt.emit(
          {
            type: "log",
            data: {
              level: "debug",
              message: `rewind: ${a.info.name} turn ${f.turn} ${f.dropped ? "has no snapshot (files moved as it started)" : `snapshot ${f.unchanged ? "unchanged" : "taken"} in ${s.ms} ms`}`,
            },
          },
          a.info.agentId,
        )
      // unchanged: the prompt didn't wait for git; the commit is written meanwhile
      if (s.done) void s.done.then(log, () => {})
      else log(s)
    },
    (e) => {
      const msg = e instanceof Error ? e.message : String(e)
      if (/not a git repository/i.test(msg)) notGit.add(r.dir)
      else rt.emit({ type: "log", data: { level: "debug", message: `rewind: ${a.info.name}: no snapshot (${msg.split("\n").at(-1)})` } }, a.info.agentId)
    },
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    job,
    new Promise<void>((res) => {
      timer = setTimeout(() => {
        late = true
        res()
      }, SNAPSHOT_WAIT_MS)
    }),
  ])
  clearTimeout(timer)
}

/** Paths (relative to the repository top) the agent's own edit tools wrote since event `seq`. */
function editedSince(rt: Runtime, a: AgentRuntime, seq: number | undefined, top: string): Set<string> {
  const out = new Set<string>()
  const cwd = a.info.cwd ?? rt.projectRoot
  const add = (p: string) => {
    const abs = isAbsolute(p) ? p : resolve(cwd, p)
    const rel = relative(top, abs).replace(/\\/g, "/")
    if (rel && !rel.startsWith("..")) out.add(rel)
  }
  const events = rt.store.query({
    runId: rt.runId,
    agentId: a.info.agentId,
    types: ["tool.call", "tool.update"],
    ...(seq !== undefined ? { fromSeq: seq } : {}),
  })
  for (const ev of events) {
    const d = ev.data as { kind?: string; locations?: { path: string }[]; content?: { type: string; path?: string }[] }
    if (ev.type === "tool.call" && d.kind === "edit") for (const l of d.locations ?? []) add(l.path)
    for (const c of d.content ?? []) if (c.type === "diff" && c.path) add(c.path)
  }
  return out
}

export const REWIND_USAGE =
  "/rewind <agent> — list its turns · /rewind <agent> <turn> [force] — restore its files to before that turn · /rewind <agent> undo — back to before the last rewind · files only, not the conversation (/clear, /fork) · a prompt queued into a busy agent starts its turn with no snapshot"

const CONTEXT_NOTE =
  "Only files were rewound: the agent's conversation still remembers those turns (tell it what you changed; /clear <agent> gives it a fresh context, /fork starts a new agent from an earlier point, /new a fresh lead chat)."

/** `/rewind …` (daemon command). Returns the text shown to the user. */
export async function rewindCommand(rt: Runtime, args: string[]): Promise<string> {
  if (!enabled(rt)) throw new Error("rewind is off (workspace.rewind = false)")
  const [who, what, ...flags] = args
  if (!who) return REWIND_USAGE
  const a = rt.findAgent(who)
  if (!a) throw new Error(`no running agent "${who.replace(/^@/, "")}"`)
  const r = rewinderFor(rt, a)
  if (!r) throw new Error(`${a.info.name} has no folder to rewind`)
  const name = a.info.name
  const shared = r.o.shared === true
  if (!what || what === "list") return listText(a, r)
  const force = flags.includes("force")
  // shared: `confirm <id>` — the id of the list the user saw (refused if the files moved since)
  const ci = flags.indexOf("confirm")
  const confirm = ci >= 0
  const expect = confirm ? flags[ci + 1] : undefined
  const target = what === "undo" ? "undo" : Number(what.replace(/^#/, ""))
  if (target !== "undo" && (!Number.isInteger(target) || target <= 0)) throw new Error(`usage: ${REWIND_USAGE}`)
  const cmd = `/rewind ${name} ${what}`
  let created: Set<string> | undefined
  if (shared && target !== "undo") {
    const turns = (await r.list()).turns
    const t = turns.find((x) => x.turn === target)
    const top = (await git(r.dir, ["rev-parse", "--show-toplevel"])).stdout.trim()
    created = editedSince(rt, a, t?.seq, top)
  }
  if (shared && !confirm) {
    const plan = await r.plan(target, { created })
    if (!plan.apply.length) return `${name}: nothing to restore for ${plan.label}${leftText(plan)}`
    return [
      `${name} works in the project itself: this is what ${cmd} would do (nothing changed yet):`,
      ...changeLines(plan),
      ...(plan.apply.some((c) => c.status !== "D")
        ? [
            `warning: the ~/+ files are written back as they were — your own uncommitted edits to them since then are overwritten too (/rewind ${name} undo brings them back)`,
          ]
        : []),
      ...leftText(plan).split("\n").filter(Boolean),
      `to do it: ${cmd}${a.busy || a.prompting ? " force" : ""} confirm ${planKey(plan)}`,
      CONTEXT_NOTE,
    ].join("\n")
  }
  if (a.busy || a.prompting) {
    if (!force) throw new Error(`${name} is working: wait for its turn to end, or ${cmd} force (interrupts it first)`)
    await rt.interrupt(a.info.agentId)
    for (let i = 0; i < 150 && (a.busy || a.prompting); i++) await Bun.sleep(100)
    if (a.busy) throw new Error(`${name} didn't stop within 15 s: try again`)
  }
  if (shared && !expect) throw new Error(`usage: ${cmd} confirm <id> — run ${cmd} first to see the files and the id`)
  const plan = await r.restore(target, { created, ...(expect ? { expect } : {}) })
  if (rt.collab.workspaces.byAgent.get(a.info.agentId)?.mode === "worktree") await rt.collab.workspaces.refresh(a.info.agentId).catch(() => undefined)
  rt.emit(
    {
      type: "orch.note",
      data: {
        level: "info",
        text: `${name}: files rewound to ${target === "undo" ? "before the last rewind" : `before turn ${target}`} (${plan.apply.length} file${plan.apply.length === 1 ? "" : "s"})`,
      },
    },
    a.info.agentId,
  )
  return [
    plan.apply.length
      ? `${name}: restored ${plan.apply.length} file${plan.apply.length === 1 ? "" : "s"} to ${target === "undo" ? "before the last rewind" : `before turn ${target}`}:`
      : `${name}: files already match ${plan.label}`,
    ...changeLines(plan),
    ...leftText(plan).split("\n").filter(Boolean),
    `undo: /rewind ${name} undo`,
    CONTEXT_NOTE,
  ].join("\n")
}

function changeLines(plan: RestorePlan, max = 30): string[] {
  const out = plan.apply
    .slice(0, max)
    .map(
      (c) =>
        `  ${c.status === "D" ? "- " : c.status === "A" ? "+ " : "~ "}${c.path}${c.status === "D" ? " (created since: removed)" : c.status === "A" ? " (deleted since: back)" : ""}`,
    )
  if (plan.apply.length > max) out.push(`  … and ${plan.apply.length - max} more`)
  return out
}

function leftText(plan: RestorePlan): string {
  if (!plan.left.length) return ""
  const shown = plan.left.slice(0, 10).map((l) => `  · ${l.path} — left alone (${l.why})`)
  if (plan.left.length > 10) shown.push(`  · … and ${plan.left.length - 10} more left alone`)
  return `\n${shown.join("\n")}`
}

async function listText(a: AgentRuntime, r: Rewinder): Promise<string> {
  const { turns, undo } = await r.list()
  const name = a.info.name
  if (!turns.length) return `${name}: no turn snapshots yet (one is taken before each turn)`
  const current = await r.currentTree()
  const lines: string[] = [`${name} — files before each turn (oldest first) · /rewind ${name} <turn> restores them:`]
  // a few at a time: each is a git call
  const counts: number[] = []
  for (let i = 0; i < turns.length; i += 8)
    counts.push(
      ...(await Promise.all(
        turns.slice(i, i + 8).map((t) =>
          r.changedSince(t.tree, current).then(
            (p) => p.length,
            () => -1,
          ),
        ),
      )),
    )
  turns.forEach((t, i) => {
    const n = counts[i] ?? -1
    const since = n < 0 ? "?" : n === 0 ? "same as now" : `${n} file${n === 1 ? "" : "s"} changed since`
    lines.push(`  ${String(t.turn).padStart(3)}  ${when(t.at)}  ${JSON.stringify(t.prompt.slice(0, 60))}  · ${since}`)
  })
  if (undo) lines.push(`  undo point from ${when(undo.at)} (taken before rewinding to ${undo.before}) · /rewind ${name} undo`)
  if (r.o.shared) lines.push(`${name} works in the project itself: you'll see the files and confirm first; untracked files it didn't create are never touched.`)
  return lines.join("\n")
}

function when(ms: number): string {
  if (!ms) return "--:--"
  const d = new Date(ms)
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  return Date.now() - ms > 20 * 3600_000 ? `${d.getMonth() + 1}/${d.getDate()} ${hm}` : hm
}
