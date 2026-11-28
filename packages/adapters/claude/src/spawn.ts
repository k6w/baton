/**
 * Custom `spawnClaudeCodeProcess` for the Agent SDK: stopping the CLI stops everything it started.
 *
 * The SDK's built-in spawner kills only the `claude` process itself (on Windows TerminateProcess),
 * so Bash shells, dev servers, test runs and stdio MCP servers it launched outlive the session.
 * This spawner kills the whole tree instead: a process group on POSIX (the CLI is spawned
 * detached so it leads its own group), `taskkill /T /F` on Windows.
 */
import { spawn } from "node:child_process"
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk"
import { IS_WINDOWS, killProcessTree } from "@batonsh/protocol"

export type TreeKill = (pid: number | undefined, signal: NodeJS.Signals, proc: { exitCode: number | null; signalCode?: string | null }) => void

export interface TreeSpawnerOptions {
  /** CLI stderr, decoded (the SDK only reads stderr for its own spawner). */
  stderr?: (chunk: string) => void
  /** Overridable for tests. */
  killTree?: TreeKill
}

export function treeSpawner(opts: TreeSpawnerOptions = {}): (options: SpawnOptions) => SpawnedProcess {
  const killTree = opts.killTree ?? killProcessTree
  return (options) => {
    const child = spawn(options.command, options.args, {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      env: options.env as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      // own process group on POSIX so the tree can be signalled; on Windows `detached` would open
      // a console instead, and taskkill /T walks the tree anyway
      detached: !IS_WINDOWS,
      // no `signal`: Node would kill only the CLI itself
    })
    // taskkill is synchronous and slow; never run it twice for the same child
    let treeKilled = false
    const stopTree = (signal: NodeJS.Signals = "SIGTERM") => {
      if (treeKilled) return
      treeKilled = true
      killTree(child.pid, signal, child)
    }
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => opts.stderr?.(chunk))
    child.stderr.on("error", () => {})
    // The SDK aborts this signal only after its graceful stdin-EOF window has passed.
    const onAbort = () => stopTree()
    if (options.signal.aborted) onAbort()
    else options.signal.addEventListener("abort", onAbort, { once: true })
    child.once("exit", () => {
      options.signal.removeEventListener("abort", onAbort)
      // POSIX: the group outlives its leader; reap what the CLI left running. (On Windows the
      // tree is keyed by the dead parent's pid, so there is nothing left to address.)
      if (!IS_WINDOWS && !treeKilled && child.pid) {
        treeKilled = true
        try {
          process.kill(-child.pid, "SIGTERM")
        } catch {}
      }
    })
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      get killed() {
        return child.killed || treeKilled
      },
      get exitCode() {
        return child.exitCode
      },
      get signalCode() {
        return child.signalCode
      },
      kill(signal) {
        stopTree(signal)
        return true
      },
      on: child.on.bind(child) as SpawnedProcess["on"],
      once: child.once.bind(child) as SpawnedProcess["once"],
      off: child.off.bind(child) as SpawnedProcess["off"],
    }
  }
}
