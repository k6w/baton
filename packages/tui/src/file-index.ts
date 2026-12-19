/**
 * The project's files for `@path` mentions: `git ls-files` (tracked + untracked, minus ignored),
 * or a bounded directory walk outside a git repo. Cached per root and refreshed in the
 * background at most every 10 s, so completion never waits on git after the first call.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"
import { type FuzzyMatch, fuzzyFilter } from "./fuzzy.ts"

export const MAX_FILES = 100_000
export const REFRESH_MS = 10_000

export interface FileEntry {
  /** Forward slashes; directories end in `/`. */
  path: string
  dir: boolean
}

export type Lister = (root: string) => string[] | Promise<string[]>

const SKIP_DIRS = new Set([".git", "node_modules", ".baton", "dist", "build", "target", ".next", ".venv", "__pycache__"])

/** `git ls-files`, or undefined when root isn't a git work tree. */
export function gitFiles(root: string): string[] | undefined {
  try {
    const r = Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
      cwd: root,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    })
    if (r.exitCode !== 0) return undefined
    return r.stdout.toString().split("\0").filter(Boolean).slice(0, MAX_FILES)
  } catch {
    return undefined
  }
}

/** A breadth-first walk that skips build output and dependency dirs. */
export function walkFiles(root: string, max = 5000): string[] {
  const out: string[] = []
  const queue = [""]
  while (queue.length && out.length < max) {
    const rel = queue.shift()!
    let ents: import("node:fs").Dirent[]
    try {
      ents = readdirSync(join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of ents) {
      const p = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) queue.push(p)
      } else if (out.length < max) out.push(p)
    }
  }
  return out
}

const defaultLister: Lister = (root) => gitFiles(root) ?? walkFiles(root)

/** Files plus every directory that contains one. */
export function toEntries(files: string[]): FileEntry[] {
  const dirs = new Set<string>()
  const out: FileEntry[] = []
  for (const raw of files) {
    const f = raw.replace(/\\/g, "/")
    out.push({ path: f, dir: false })
    for (let i = f.indexOf("/"); i > 0; i = f.indexOf("/", i + 1)) dirs.add(f.slice(0, i + 1))
  }
  for (const d of dirs) out.push({ path: d, dir: true })
  return out
}

export class FileIndex {
  private entries: FileEntry[] | undefined
  private at = 0
  private refreshing = false

  constructor(
    readonly root: string,
    private readonly lister: Lister = defaultLister,
    private readonly now: () => number = Date.now,
  ) {}

  /** The cached entries (loaded synchronously the first time when the lister allows it). */
  list(): FileEntry[] {
    if (!this.entries) {
      const r = this.lister(this.root)
      if (Array.isArray(r)) {
        this.entries = toEntries(r)
        this.at = this.now()
      } else {
        this.entries = []
        this.at = 0
        this.track(r)
      }
    } else if (this.now() - this.at > REFRESH_MS) this.refresh()
    return this.entries
  }

  /** Re-list in the background (the current list stays until the new one is ready). */
  refresh(): void {
    if (this.refreshing) return
    this.at = this.now()
    queueMicrotask(() => {
      try {
        this.track(Promise.resolve(this.lister(this.root)))
      } catch {}
    })
  }

  private track(p: Promise<string[]>) {
    this.refreshing = true
    p.then(
      (files) => {
        this.entries = toEntries(files)
        this.at = this.now()
      },
      () => {},
    ).finally(() => {
      this.refreshing = false
    })
  }

  /**
   * Entries for `@query`. `src/` alone lists that directory's children (directories first);
   * anything else is a fuzzy match over the whole path.
   */
  search(query: string, limit = 12): { entry: FileEntry; match: FuzzyMatch }[] {
    const all = this.list()
    const q = query.replace(/\\/g, "/")
    if (q === "" || q.endsWith("/")) {
      const kids = all.filter((e) => e.path.startsWith(q) && e.path !== q && !e.path.slice(q.length).replace(/\/$/, "").includes("/"))
      if (kids.length || q === "") {
        kids.sort((a, b) => Number(b.dir) - Number(a.dir) || a.path.localeCompare(b.path))
        return kids.slice(0, limit).map((entry) => ({ entry, match: { score: 0, positions: [] } }))
      }
    }
    return fuzzyFilter(all, q, (e) => e.path)
      .slice(0, limit)
      .map(({ item, match }) => ({ entry: item, match }))
  }

  /** "4.2 KB" for a file in this index (undefined when it can't be read). */
  sizeOf(path: string): number | undefined {
    try {
      return statSync(join(this.root, path)).size
    } catch {
      return undefined
    }
  }
}

const indexes = new Map<string, FileIndex>()

/** The shared index for a project root. */
export function fileIndexFor(root: string): FileIndex {
  let ix = indexes.get(root)
  if (!ix) {
    ix = new FileIndex(root)
    indexes.set(root, ix)
  }
  return ix
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export const EXPAND_MAX_BYTES = 16 * 1024
/** All inlined files together stay under this. */
export const EXPAND_TOTAL_BYTES = 64 * 1024

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/**
 * `ui.mentions_expand`: append the content of each mentioned file (small text files only)
 * so the agent doesn't need a tool call to read it. Bigger or binary files stay a path, and so
 * does anything that resolves outside the repo (a symlink to ~/.aws/credentials in a cloned repo).
 */
export function expandMentions(text: string, root: string, files: string[], maxBytes = EXPAND_MAX_BYTES, totalBytes = EXPAND_TOTAL_BYTES): string {
  const blocks: string[] = []
  let used = 0
  let realRoot: string
  try {
    realRoot = realpathSync(root)
  } catch {
    return text
  }
  for (const f of files) {
    try {
      const real = realpathSync(join(root, f))
      const rel = relative(realRoot, real)
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue
      const st = statSync(real)
      if (!st.isFile() || st.size > maxBytes || used + st.size > totalBytes) continue
      const body = readFileSync(real, "utf8")
      if (body.includes("\0")) continue
      used += st.size
      blocks.push(`<file path="${attr(f)}">\n${body.replace(/\n$/, "")}\n</file>`)
    } catch {}
  }
  return blocks.length ? `${text}\n\n${blocks.join("\n\n")}` : text
}
