/**
 * `baton update --local`: build Baton from a source checkout and install it (swap.ts), and the
 * restart that every update ends with: running daemons stop for the update (busy agents finish
 * their turn first), and the new binary starts them again with the run resumed.
 */

import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { BatonClient, connect, daemonListening, discoverSocket, waitForDaemonGone } from "@batonsh/sdk"
import { sessionDaemonArgv } from "./daemon-command.ts"

/** A Baton monorepo checkout: the build script, the CLI entry and the monorepo package.json. */
export function isBatonRepo(dir: string): boolean {
  if (!existsSync(join(dir, "scripts", "build.ts")) || !existsSync(join(dir, "packages", "cli", "src", "main.ts"))) return false
  try {
    return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string }).name === "batonsh-monorepo"
  } catch {
    return false
  }
}

/** The git repo containing `cwd` (its top level), if any. */
function gitTop(cwd: string): string | undefined {
  try {
    const p = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { cwd, windowsHide: true, stdout: "pipe", stderr: "ignore" })
    const top = p.stdout.toString().trim()
    return p.exitCode === 0 && top ? resolve(top) : undefined
  } catch {
    return undefined
  }
}

/** Where to build from: --source, the Baton repo we're in, or the configured `update.source`. */
export function findSource(o: { source?: string; cwd?: string; configured?: string; gitTop?: (cwd: string) => string | undefined }): string {
  const check = (dir: string, how: string) => {
    if (!isBatonRepo(dir)) throw new Error(`${dir} (${how}) is not a Baton source checkout (no scripts/build.ts / packages/cli)`)
    return dir
  }
  if (o.source) return check(resolve(o.source), "--source")
  const top = (o.gitTop ?? gitTop)(o.cwd ?? process.cwd())
  if (top && isBatonRepo(top)) return top
  if (o.configured) return check(resolve(o.configured.replace(/^~(?=$|[\\/])/, homedir())), "update.source")
  throw new Error("no Baton source to build: run this inside a Baton checkout, pass --source <dir>, or set update.source (baton config)")
}

/** `bun install` + `bun scripts/build.ts` in the checkout; returns the binary it built. */
export async function buildFromSource(dir: string, log: (s: string) => void = console.log): Promise<string> {
  // a compiled baton is not bun: it needs one on PATH (from source, this process is bun)
  const bun = Bun.which("bun") ?? (/bun(\.exe)?$/i.test(process.execPath) ? process.execPath : undefined)
  if (!bun) throw new Error("building Baton needs bun on PATH (https://bun.sh)")
  for (const args of [["install"], ["scripts/build.ts"]]) {
    log(`$ bun ${args.join(" ")}   (in ${dir})`)
    const p = Bun.spawn([bun, ...args], { cwd: dir, stdin: "ignore", stdout: "inherit", stderr: "inherit", windowsHide: true })
    const code = await p.exited
    if (code !== 0) throw new Error(`bun ${args.join(" ")} failed (exit ${code}) — nothing was installed`)
  }
  const out = ["baton.exe", "baton"].map((f) => join(dir, "dist", f)).find((f) => existsSync(f))
  if (!out) throw new Error(`the build did not produce ${join(dir, "dist", "baton")}`)
  return out
}

export interface RestartOptions {
  /** Project roots whose daemons restart (ones without a running daemon are skipped). */
  roots: string[]
  /** The version now installed. */
  version: string
  /** How long busy agents get to finish their turn (ms). */
  drainMs?: number
  /** Interrupt busy agents right away (they resume with their sessions). */
  interrupt?: boolean
  /** Start the new daemon for a root (default: the installed binary, `daemon --root`). */
  start: (root: string) => Promise<void>
  log?: (s: string) => void
}

export interface RestartResult {
  root: string
  runId?: string
  /** Agents that were mid-turn when the update came. */
  busy: string[]
  restarted: boolean
  error?: string
}

/**
 * Restart the daemons on the new version, keeping their runs: each one is asked to stop for the
 * update (it remembers its run), and once it is gone the new one starts and resumes the run.
 * Clients are told to reconnect (the TUI does on its own).
 */
export async function restartDaemons(o: RestartOptions): Promise<RestartResult[]> {
  const log = o.log ?? console.log
  const drainMs = o.drainMs ?? 120_000
  const out: RestartResult[] = []
  for (const root of o.roots) {
    const sock = discoverSocket(root)
    if (!daemonListening(sock, root)) continue
    const cl = await BatonClient.open(sock, "cli").catch(() => undefined)
    if (!cl) continue
    const r: RestartResult = { root, busy: [], restarted: false }
    out.push(r)
    try {
      const res = await cl.shutdownForUpdate(o.version, { drainMs, ...(o.interrupt ? { interrupt: true } : {}) })
      r.runId = res.runId
      r.busy = res.busy ?? []
      if (r.busy.length)
        log(
          o.interrupt
            ? `${root}: interrupting ${r.busy.join(", ")} (they resume with their sessions)`
            : `${root}: waiting up to ${Math.round(drainMs / 1000)}s for ${r.busy.join(", ")} to finish their turn (--now interrupts them)`,
        )
    } catch (e) {
      r.error = `could not ask the daemon to restart: ${e instanceof Error ? e.message : e}`
      continue
    } finally {
      cl.close()
    }
    if (!(await waitForDaemonGone(root, drainMs + 60_000))) {
      r.error = "the old daemon is still shutting down — `baton` starts the new one (and resumes the run) once it is gone"
      continue
    }
    try {
      await o.start(root)
      r.restarted = true
    } catch (e) {
      r.error = `the new daemon did not start: ${e instanceof Error ? e.message : e} — run \`baton --continue\` there`
    }
  }
  return out
}

/**
 * The daemon `baton update` brings back is session-bound: the TUI that reconnects to it owns the
 * team, and closing its window must stop it (a daemon no client has attached to yet never stops itself).
 */
export const installedDaemonCommand = (exe: string, root: string) => sessionDaemonArgv([exe], root)

/** Start the installed binary's daemon for a project (it resumes the run it finds a marker for). */
export async function startInstalledDaemon(exe: string, root: string): Promise<void> {
  const cl = await connect({ cwd: root, daemonCommand: (r) => installedDaemonCommand(exe, r), clientName: "cli", startTimeoutMs: 30_000 })
  cl.close()
}
