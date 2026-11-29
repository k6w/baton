/**
 * Conflict radar: a file tree of everything the team touched or claimed, each file marked with
 * the agents that edited / claimed it. Red where worktrees collide: predicted merge conflicts
 * (`workspace.conflict` from `conflict_check`), or two agents' unmerged edits to the same file.
 */
import type { WorkspaceView } from "@batonsh/kernel"

export type Heat =
  /** One agent edits or claims it. */
  | "owned"
  /** Claimed by several, or edited by one and claimed by another: a collision waiting to happen. */
  | "contended"
  /** Edited in two worktrees, or a predicted merge conflict. */
  | "overlap"

export interface RadarFile {
  path: string
  editors: string[]
  claimers: string[]
  /** Agents whose predicted merge (or lease) conflicts name this file. */
  conflicts: string[]
  heat: Heat
  added: number
  removed: number
}

export interface RadarNode {
  /** Path from the root ("src", "src/api", "src/api/login.ts"). */
  path: string
  name: string
  depth: number
  dir: boolean
  heat: Heat
  /** Every agent under this node. */
  agents: string[]
  file?: RadarFile
}

const HEAT_RANK: Record<Heat, number> = { owned: 0, contended: 1, overlap: 2 }
const worse = (a: Heat, b: Heat): Heat => (HEAT_RANK[a] >= HEAT_RANK[b] ? a : b)

/** `*` (one segment), `**` (any depth), `?`; a plain path also matches what is under it. */
export function globMatch(glob: string, path: string): boolean {
  const g = glob.replace(/^\.\//, "")
  const p = path.replace(/^\.\//, "")
  if (!/[*?]/.test(g)) return p === g || p.startsWith(`${g.replace(/\/$/, "")}/`)
  return new Bun.Glob(g).match(p)
}

const uniq = (xs: string[]) => [...new Set(xs)].sort()

/** Per-file collision data from the run's workspaces (agentId → view). */
export function radarFiles(workspaces: ReadonlyMap<string, WorkspaceView>, opts: { skipMerged?: boolean } = {}): RadarFile[] {
  const files = new Map<string, RadarFile>()
  const file = (path: string) => {
    let f = files.get(path)
    if (!f) {
      f = { path, editors: [], claimers: [], conflicts: [], heat: "owned", added: 0, removed: 0 }
      files.set(path, f)
    }
    return f
  }
  for (const [agentId, ws] of workspaces) {
    // a merged worktree's changes are on the base already: they can't collide any more
    if (opts.skipMerged !== false && ws.merge?.status === "merged" && !ws.files.length) continue
    for (const ch of ws.files) {
      const f = file(ch.path)
      f.editors.push(agentId)
      f.added += ch.added
      f.removed += ch.removed
    }
    for (const c of ws.conflicts)
      for (const p of c.files) {
        const f = file(p)
        f.conflicts.push(agentId, c.with)
      }
  }
  // claims: matched against every file we know of; a glob that matches nothing stays as itself
  for (const [agentId, ws] of workspaces)
    for (const l of ws.leases)
      for (const g of l.globs) {
        let hit = false
        for (const f of files.values())
          if (globMatch(g, f.path)) {
            f.claimers.push(agentId)
            hit = true
          }
        if (!hit) file(g).claimers.push(agentId)
      }
  for (const f of files.values()) {
    f.editors = uniq(f.editors)
    f.claimers = uniq(f.claimers)
    f.conflicts = uniq(f.conflicts)
    const everyone = uniq([...f.editors, ...f.claimers])
    f.heat = f.conflicts.length || f.editors.length > 1 ? "overlap" : everyone.length > 1 ? "contended" : "owned"
  }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path))
}

/** The tree, flattened in display order (dirs before files). `collapsed`: dir paths to fold. */
export function radarTree(files: readonly RadarFile[], collapsed: ReadonlySet<string> = new Set()): RadarNode[] {
  interface Dir {
    name: string
    path: string
    dirs: Map<string, Dir>
    files: RadarFile[]
  }
  const root: Dir = { name: "", path: "", dirs: new Map(), files: [] }
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean)
    let d = root
    for (const part of parts.slice(0, -1)) {
      const path = d.path ? `${d.path}/${part}` : part
      let next = d.dirs.get(part)
      if (!next) {
        next = { name: part, path, dirs: new Map(), files: [] }
        d.dirs.set(part, next)
      }
      d = next
    }
    d.files.push(f)
  }
  const summary = (d: Dir): { heat: Heat; agents: string[] } => {
    let heat: Heat = "owned"
    const agents: string[] = []
    for (const f of d.files) {
      heat = worse(heat, f.heat)
      agents.push(...f.editors, ...f.claimers)
    }
    for (const sub of d.dirs.values()) {
      const s = summary(sub)
      heat = worse(heat, s.heat)
      agents.push(...s.agents)
    }
    return { heat, agents: uniq(agents) }
  }
  const out: RadarNode[] = []
  const walk = (d: Dir, depth: number) => {
    for (const sub of [...d.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      // single-child chains read better joined ("src/api")
      let node = sub
      let name = sub.name
      while (node.files.length === 0 && node.dirs.size === 1 && !collapsed.has(node.path)) {
        node = [...node.dirs.values()][0]!
        name = `${name}/${node.name}`
      }
      const s = summary(node)
      out.push({ path: node.path, name, depth, dir: true, heat: s.heat, agents: s.agents })
      if (!collapsed.has(node.path)) walk(node, depth + 1)
    }
    for (const f of [...d.files].sort((a, b) => a.path.localeCompare(b.path)))
      out.push({
        path: f.path,
        name: f.path.split("/").at(-1) ?? f.path,
        depth,
        dir: false,
        heat: f.heat,
        agents: uniq([...f.editors, ...f.claimers]),
        file: f,
      })
  }
  walk(root, 0)
  return out
}

/** Counts for the header: files touched, contended, overlapping. */
export function radarSummary(files: readonly RadarFile[]): { files: number; contended: number; overlap: number } {
  return {
    files: files.length,
    contended: files.filter((f) => f.heat === "contended").length,
    overlap: files.filter((f) => f.heat === "overlap").length,
  }
}

/** The agents an action on `node` concerns: everyone on the file (or under the dir). */
export function radarTargets(node: RadarNode | undefined): string[] {
  return node ? node.agents : []
}
