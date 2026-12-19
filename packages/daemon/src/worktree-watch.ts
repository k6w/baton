/**
 * Has anything in a worktree changed since its last snapshot? A recursive file watcher answers
 * without running git: most refreshes follow a tool call that read files or ran a command, and
 * a snapshot of an unchanged worktree is ~6 git processes for nothing (each one costly on Windows).
 * Unsure means changed: before the watcher has seen a snapshot, and whenever it can't watch.
 */
import { type FSWatcher, watch } from "node:fs"
import { CACHE_DIRS } from "./git.ts"

// .git: git's own writes (objects, index, refs — snapshots themselves write there when the watched
// folder is a repository's top, as for the lead) are never part of a snapshot
const SKIP = new Set([...CACHE_DIRS, ".DS_Store", ".git"])

/** Tool caches, Finder droppings and git's own folder: never part of a snapshot, so their churn isn't a change. */
function ignored(file: string): boolean {
  for (const part of file.split(/[\\/]/)) if (SKIP.has(part)) return true
  return false
}

export class ChangeWatcher {
  private w?: FSWatcher
  private changed = true
  private broken = false

  constructor(readonly path: string) {
    try {
      this.w = watch(path, { recursive: true }, (_event, file) => {
        if (file && ignored(String(file))) return
        this.changed = true
      })
      this.w.on("error", () => this.fail())
      this.w.unref?.()
    } catch {
      this.fail()
    }
  }

  private fail() {
    this.broken = true
    try {
      this.w?.close()
    } catch {}
    this.w = undefined
  }

  /** Whether anything may have changed since the last call (then starts over: call it right before reading the tree). */
  take(): boolean {
    if (this.broken) return true
    const c = this.changed
    this.changed = false
    return c
  }

  /** The snapshot didn't complete: the next one must not be skipped. */
  touch(): void {
    this.changed = true
  }

  close(): void {
    this.fail()
  }
}
