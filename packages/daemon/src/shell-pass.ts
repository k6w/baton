/**
 * `$ command`: shell passthrough. Typed at the start of the main input (dollar + space), it runs the command
 * in the project root and shows the output to the user only — it never goes to an agent. Same machinery
 * as `!!command` (runUserShell); this module holds what is specific to `$`: parsing, who may use it,
 * and the registry of running commands so ctrl+c (`!shell`) can stop them.
 */
import type { Runtime } from "./runtime.ts"

/** The command of a `$ command` line: undefined when the line isn't one, "" for a bare `$`. */
export function parseShellPass(text: string): string | undefined {
  const m = /^\$(?:\s+([\s\S]*))?$/.exec(text.trim())
  return m ? (m[1] ?? "").trim() : undefined
}

/**
 * Why `$ command` is refused, if it is. At the terminal (`opts.shell`) it always runs; in the web view only
 * when `[remote] commands` lists "shell"; agents' connections (MCP) and scripts never get a shell.
 */
export function shellPassRefusal(rt: Runtime, opts: { shell?: boolean; origin?: "remote" }): string | undefined {
  if (opts.shell) return undefined
  if (opts.origin === "remote") {
    if (rt.config.remote.commands.includes("shell")) return undefined
    return `$ commands aren't allowed from a phone. To allow them, add "shell" to [remote] commands in your config (~/.config/baton/config.toml).`
  }
  return "$ commands only run from Baton in your terminal"
}

const running = new WeakMap<Runtime, Set<AbortController>>()

/** Register a running `$` command; call `done()` when it ends. Aborting `signal` stops its process tree. */
export function trackShell(rt: Runtime): { signal: AbortSignal; done: () => void } {
  const ctl = new AbortController()
  const set = running.get(rt) ?? new Set<AbortController>()
  running.set(rt, set)
  set.add(ctl)
  return { signal: ctl.signal, done: () => set.delete(ctl) }
}

/** Stop every running `$` / `!!` command (ctrl+c, `!shell`). Returns how many were running. */
export function cancelShells(rt: Runtime): number {
  const set = running.get(rt)
  if (!set) return 0
  const n = set.size
  for (const c of set) c.abort()
  return n
}
