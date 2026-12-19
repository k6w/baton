/**
 * The daemon's hard stop: a stop that has not finished in time is forced, so a hung agent can't
 * leave the team running. Work that is legitimately slow (saving WIP commits of big worktrees)
 * holds the clock: time spent under a hold is not counted.
 */
import type { Runtime } from "./runtime.ts"

const holds = new WeakMap<Runtime, Map<symbol, string>>()

/** Something at shutdown is saving work: the hard stop waits for it. Call the result when done. */
export function holdStop(rt: Runtime, reason: string): () => void {
  const key = Symbol(reason)
  const m = holds.get(rt) ?? new Map<symbol, string>()
  holds.set(rt, m)
  m.set(key, reason)
  return () => void m.delete(key)
}

/** What is still being saved. */
export function heldReasons(rt: Runtime): string[] {
  return [...(holds.get(rt)?.values() ?? [])]
}

/**
 * Fire `onFire` once `ms` of un-held time has passed. Returns a cancel function.
 * `held()` is asked every `tickMs`; a tick under a hold does not count.
 */
export function armHardStop(opts: { ms: number; held: () => boolean; onFire: () => void; tickMs?: number }): () => void {
  const tick = opts.tickMs ?? 250
  let counted = 0
  const t = setInterval(() => {
    if (opts.held()) return
    counted += tick
    if (counted >= opts.ms) {
      clearInterval(t)
      opts.onFire()
    }
  }, tick)
  t.unref?.()
  return () => clearInterval(t)
}
