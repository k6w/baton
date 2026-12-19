/**
 * Custom `spawnClaudeCodeProcess` for the Agent SDK: stopping the CLI stops everything it started.
 *
 * The SDK's built-in spawner kills only the `claude` process itself (on Windows TerminateProcess),
 * so Bash shells, dev servers, test runs and stdio MCP servers it launched outlive the session.
 * This spawner kills the whole tree instead: a process group on POSIX (the CLI is spawned
 * detached so it leads its own group), `taskkill /T /F` on Windows.
 */
import { spawn } from "node:child_process"
import { EventEmitter } from "node:events"
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk"
import { IS_WINDOWS, killProcessTree } from "@batonsh/protocol"

export type TreeKill = (pid: number | undefined, signal: NodeJS.Signals, proc: { exitCode: number | null; signalCode?: string | null }) => void | Promise<void>

export interface TreeSpawnerOptions {
  /** CLI stderr, decoded (the SDK only reads stderr for its own spawner). */
  stderr?: (chunk: string) => void
  /** Overridable for tests. */
  killTree?: TreeKill
  /** Longest to hold back the exit for stderr to drain (default 200 ms). */
  stderrGraceMs?: number
  /** POSIX: how long a SIGTERMed CLI gets before its tree is SIGKILLed (default 5 s). */
  killGraceMs?: number
  /** Overridable for tests: signal semantics (POSIX) rather than taskkill's (Windows). */
  posix?: boolean
  /** The CLI's pid once it started. */
  onSpawn?: (pid: number) => void
  /** The CLI process itself exited (its pid may be reused from now on). */
  onExit?: () => void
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
    // Windows: taskkill /F is final and slow (it runs in the background), so it is never queued
    // twice for the same child. POSIX: each signal goes once, and a SIGTERM the CLI ignores is
    // followed by SIGKILL after a grace (a later explicit SIGKILL goes through at once).
    const posix = opts.posix ?? !IS_WINDOWS
    let treeKilled = false
    const sent = new Set<NodeJS.Signals>()
    let escalation: ReturnType<typeof setTimeout> | undefined
    const gone = () => child.exitCode !== null || child.signalCode !== null
    const stopTree = (signal: NodeJS.Signals = "SIGTERM") => {
      if (posix ? sent.has(signal) || sent.has("SIGKILL") || gone() : treeKilled) return
      treeKilled = true
      sent.add(signal)
      killTree(child.pid, signal, child)
      if (posix && signal !== "SIGKILL" && !escalation) {
        escalation = setTimeout(() => {
          if (!gone()) stopTree("SIGKILL")
        }, opts.killGraceMs ?? 5_000)
        escalation.unref?.()
      }
    }
    if (child.pid) opts.onSpawn?.(child.pid)
    child.once("exit", () => opts.onExit?.())
    child.once("exit", () => clearTimeout(escalation))
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => opts.stderr?.(chunk))
    child.stderr.on("error", () => {})
    // The SDK aborts this signal only after its graceful stdin-EOF window has passed.
    const onAbort = () => stopTree()
    if (options.signal.aborted) onAbort()
    else options.signal.addEventListener("abort", onAbort, { once: true })
    child.once("exit", () => options.signal.removeEventListener("abort", onAbort))
    // POSIX: the group outlives its leader; reap what the CLI left running — but only after the
    // exit is reported (stderr drained or the grace passed), or the reap would kill a descendant
    // before its last stderr text arrives. (On Windows the tree is keyed by the dead parent's pid,
    // so there is nothing left to address.)
    const reapGroup = () => {
      if (!posix || treeKilled || !child.pid) return
      treeKilled = true
      try {
        process.kill(-child.pid, "SIGTERM")
      } catch {}
    }
    // The exit is reported once stderr has closed (or after a short grace), not the moment the
    // process ends: callers read stderr on exit (the "No conversation found" resume fallback), and
    // the last chunk can still be in the pipe when "exit" fires.
    const exits = new EventEmitter()
    exits.on("error", () => {})
    let reported: { code: number | null; signal: NodeJS.Signals | null } | undefined
    let stderrClosed = false
    let onStderrClosed: (() => void) | undefined
    child.stderr.once("close", () => {
      stderrClosed = true
      onStderrClosed?.()
    })
    child.once("exit", (code, signal) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const report = () => {
        if (reported) return
        if (timer) clearTimeout(timer)
        reported = { code, signal }
        reapGroup()
        exits.emit("exit", code, signal)
      }
      if (stderrClosed) return report()
      onStderrClosed = report
      timer = setTimeout(report, opts.stderrGraceMs ?? 200)
    })
    child.on("error", (e) => exits.emit("error", e))
    type Listener = (...args: never[]) => void
    const routed = (event: string) => event === "exit" || event === "error"
    const handle: SpawnedProcess = {
      stdin: child.stdin,
      stdout: child.stdout,
      get killed() {
        return child.killed || treeKilled
      },
      get exitCode() {
        return reported ? reported.code : null
      },
      get signalCode() {
        return reported ? reported.signal : null
      },
      kill(signal) {
        stopTree(signal)
        return true
      },
      on(event: string, listener: Listener) {
        if (routed(event)) exits.on(event, listener as (...a: unknown[]) => void)
        else child.on(event, listener as (...a: unknown[]) => void)
        return handle
      },
      once(event: string, listener: Listener) {
        if (routed(event)) exits.once(event, listener as (...a: unknown[]) => void)
        else child.once(event, listener as (...a: unknown[]) => void)
        return handle
      },
      off(event: string, listener: Listener) {
        if (routed(event)) exits.off(event, listener as (...a: unknown[]) => void)
        else child.off(event, listener as (...a: unknown[]) => void)
        return handle
      },
    } as SpawnedProcess
    return handle
  }
}
