import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { argvProblem, unshim } from "./winargs.ts"

export const IS_WINDOWS = process.platform === "win32"

/**
 * The address to listen on / connect to for a control socket path. Windows has named pipes
 * instead of socket files: any other path maps to a pipe derived from it, the same on both ends.
 */
export function ipcPath(socketPath: string): string {
  if (!IS_WINDOWS || socketPath.startsWith("\\\\.\\pipe\\")) return socketPath
  const h = new Bun.CryptoHasher("sha1").update(socketPath.toLowerCase()).digest("hex").slice(0, 16)
  return `\\\\.\\pipe\\baton-${h}`
}

/** Extra locations agent CLIs commonly install to, beyond PATH. */
export function extraBinDirs(): string[] {
  const h = homedir()
  if (IS_WINDOWS) {
    const appData = process.env.APPDATA ?? join(h, "AppData", "Roaming")
    const local = process.env.LOCALAPPDATA ?? join(h, "AppData", "Local")
    return [
      join(appData, "npm"),
      join(h, ".bun", "bin"),
      join(h, ".local", "bin"),
      join(h, ".cargo", "bin"),
      join(h, "go", "bin"),
      join(h, "scoop", "shims"),
      join(local, "Programs"),
      join(local, "Microsoft", "WinGet", "Links"),
      join(h, ".opencode", "bin"),
      join(h, ".claude", "local"),
      // Antigravity CLI's own installer
      join(local, "agy", "bin"),
    ]
  }
  const dirs = [
    join(h, ".local/bin"),
    join(h, ".bun/bin"),
    join(h, ".cargo/bin"),
    join(h, "go/bin"),
    join(h, ".npm-global/bin"),
    join(h, ".opencode/bin"),
    join(h, ".claude/local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]
  const nvm = join(h, ".nvm/versions/node")
  try {
    for (const v of readdirSync(nvm).sort().reverse()) dirs.push(join(nvm, v, "bin"))
  } catch {}
  return dirs
}

/** Find an executable on PATH or in common install dirs. Never resolves shell aliases. */
export function which(bin: string): string | undefined {
  if (bin.includes("/") || (IS_WINDOWS && bin.includes("\\"))) return existsSync(bin) ? bin : undefined
  const found = Bun.which(bin)
  if (found) return found
  const path = [...(process.env.PATH ?? "").split(delimiter), ...extraBinDirs()].join(delimiter)
  return Bun.which(bin, { PATH: path }) ?? undefined
}

/** PATH augmented with the extra dirs — pass to spawned agents so their own child tools resolve. */
export function augmentedPath(): string {
  const parts = (process.env.PATH ?? "").split(delimiter)
  for (const d of extraBinDirs()) if (!parts.includes(d)) parts.push(d)
  return parts.join(delimiter)
}

type ExitState = { exitCode: number | null; signalCode?: string | null }

const hasExited = (proc?: ExitState) => !!proc && (proc.exitCode !== null || (proc.signalCode ?? null) !== null)

export interface TreeKillerOptions {
  /** End `pid` and its tree; resolves to the exit code (null if it was abandoned). */
  run?: (pid: number) => { exited: Promise<number | null>; abort: () => void }
  /** Last-resort synchronous kill of every pid still owned (used on process exit). */
  runSync?: (pids: number[]) => void
  /** Delay before a second attempt when the first did not succeed (default 5 s). */
  retryMs?: number
  /** Give up on a pid after this long (default 15 s). */
  giveUpMs?: number
}

/** taskkill exit codes that mean "gone": success, or no such process. */
const TASKKILL_DONE = new Set([0, 128])

function spawnTaskkill(pid: number): { exited: Promise<number | null>; abort: () => void } {
  try {
    const p = Bun.spawn(["taskkill", "/pid", String(pid), "/T", "/F"], { windowsHide: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    return {
      exited: p.exited.catch(() => null),
      abort: () => {
        try {
          p.kill()
        } catch {}
      },
    }
  } catch {
    return { exited: Promise.resolve(null), abort: () => {} }
  }
}

function taskkillSync(pids: number[]): void {
  if (!pids.length) return
  try {
    Bun.spawnSync(["taskkill", ...pids.flatMap((p) => ["/pid", String(p)]), "/T", "/F"], { windowsHide: true, stdout: "ignore", stderr: "ignore" })
  } catch {}
}

/**
 * Non-blocking Windows tree kill: one in-flight kill per pid (callers asking twice, e.g. SIGTERM
 * then SIGKILL, share it), a second attempt after `retryMs` if the first failed or hung, and a
 * give-up after `giveUpMs`. Pids not yet confirmed gone are swept synchronously at exit.
 */
export class TreeKiller {
  private readonly pending = new Map<number, Promise<void>>()
  /** The process each pid belonged to, when known: once it has exited the pid may be someone else's. */
  private readonly procs = new Map<number, ExitState>()
  private readonly run: NonNullable<TreeKillerOptions["run"]>
  private readonly runSync: NonNullable<TreeKillerOptions["runSync"]>
  private readonly retryMs: number
  private readonly giveUpMs: number

  constructor(opts: TreeKillerOptions = {}) {
    this.run = opts.run ?? spawnTaskkill
    this.runSync = opts.runSync ?? taskkillSync
    this.retryMs = opts.retryMs ?? 5_000
    this.giveUpMs = opts.giveUpMs ?? 15_000
  }

  /** Pids with a kill still in flight. */
  owned(): number[] {
    return [...this.pending.keys()]
  }

  /** `proc`: the process's live exit state — no retry or sweep once it has exited (pid reuse). */
  kill(pid: number, proc?: ExitState): Promise<void> {
    const existing = this.pending.get(pid)
    if (existing) return existing
    if (proc) this.procs.set(pid, proc)
    const done = this.attempt(pid).finally(() => {
      this.pending.delete(pid)
      this.procs.delete(pid)
    })
    this.pending.set(pid, done)
    return done
  }

  private async attempt(pid: number): Promise<void> {
    const started = Date.now()
    const timers: ReturnType<typeof setTimeout>[] = []
    const wait = (ms: number) =>
      new Promise<"timeout">((r) => {
        const t = setTimeout(() => r("timeout"), Math.max(0, ms))
        timers.push(t)
      })
    try {
      const first = this.run(pid)
      const r1 = await Promise.race([first.exited, wait(this.retryMs)])
      if (r1 !== "timeout" && r1 !== null && TASKKILL_DONE.has(r1)) return
      const firstHung = r1 === "timeout"
      // failed: retry once retryMs after the start; hung: retry now, alongside it
      if (!firstHung) await wait(this.retryMs - (Date.now() - started))
      // it's gone after all: the pid may already belong to an unrelated process
      if (hasExited(this.procs.get(pid))) {
        if (firstHung) first.abort()
        return
      }
      const second = this.run(pid)
      const never = new Promise<never>(() => {})
      const firstOk = firstHung ? first.exited.then((c) => (c !== null && TASKKILL_DONE.has(c) ? c : never)) : never
      const r2 = await Promise.race([second.exited, firstOk, wait(this.giveUpMs - (Date.now() - started))])
      if (r2 === "timeout") {
        first.abort()
        second.abort()
      } else if (firstHung) first.abort()
    } finally {
      for (const t of timers) clearTimeout(t)
    }
  }

  /** Synchronous last resort: end every pid still owned. */
  sweep(): void {
    const pids = this.owned().filter((p) => !hasExited(this.procs.get(p)))
    this.pending.clear()
    this.procs.clear()
    this.runSync(pids)
  }
}

const treeKiller = new TreeKiller()
let sweepInstalled = false

/**
 * Signal a child's whole process group (spawned with `detached: true`), falling back to the pid
 * itself — but not once `proc` reports it has exited (the pid may already belong to someone else).
 * On Windows this runs taskkill in the background (never blocking the event loop); the promise
 * settles when the kill succeeded or was given up on.
 */
export function killProcessTree(pid: number | undefined, signal: NodeJS.Signals | number = "SIGTERM", proc?: ExitState): Promise<void> {
  if (!pid) return Promise.resolve()
  if (IS_WINDOWS) {
    // no process groups or signals: taskkill ends the process and everything it started
    if (hasExited(proc)) return Promise.resolve()
    if (!sweepInstalled) {
      sweepInstalled = true
      process.once("exit", () => treeKiller.sweep())
    }
    return treeKiller.kill(pid, proc)
  }
  try {
    process.kill(-pid, signal)
    return Promise.resolve()
  } catch {}
  if (hasExited(proc)) return Promise.resolve()
  try {
    process.kill(pid, signal)
  } catch {}
  return Promise.resolve()
}

/**
 * argv (and spawn options) to start a command. On Windows the command is resolved on PATH first
 * (PATHEXT: codex → codex.cmd); Bun runs .cmd / .bat shims itself, with correct quoting.
 * Elsewhere argv is returned unchanged.
 */
export function spawnable(argv: string[]): { cmd: string[]; opts: { windowsVerbatimArguments?: boolean; windowsHide: true } } {
  // windowsHide: the daemon has no console, so without it every child would flash a console window
  if (!IS_WINDOWS || !argv[0]) return { cmd: argv, opts: { windowsHide: true } }
  const bin = /[\\/]/.test(argv[0]) ? argv[0] : (which(argv[0]) ?? argv[0])
  const args = argv.slice(1)
  // an npm shim: run what it points at — an .exe always, a node script when cmd.exe would cut the args
  const direct = unshim(bin, argvProblem(bin, args, true) === "newline", { node: () => which("node") })
  return { cmd: [...(direct ?? [bin]), ...args], opts: { windowsHide: true } }
}

/**
 * argv to run a shell command line: sh elsewhere; on Windows Git Bash (it ships with Git for
 * Windows; System32\\bash.exe is WSL's launcher, not a shell for this filesystem) or PowerShell.
 */
export function shellCommand(command: string): string[] {
  if (!IS_WINDOWS) return ["sh", "-c", command]
  const bash = which("bash")
  if (bash && !/system32/i.test(bash)) return [bash, "-lc", command]
  return ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]
}

/**
 * Drain a stream into memory, keeping at most the last `maxBytes` (the rest is still read, so the
 * child never blocks on a full pipe); `cancel()` stops waiting (e.g. a grandchild still holds the pipe).
 */
export function collect(
  stream: ReadableStream<Uint8Array>,
  maxBytes = Number.POSITIVE_INFINITY,
): { done: Promise<void>; cancel: () => void; text: () => string; dropped: () => number } {
  const chunks: Uint8Array[] = []
  let held = 0
  let dropped = 0
  const reader = stream.getReader()
  const done = (async () => {
    try {
      for (;;) {
        const r = await reader.read()
        if (r.done) break
        chunks.push(r.value)
        held += r.value.length
        // whole chunks first, then the front of the oldest one left
        while (held > maxBytes && chunks.length) {
          const first = chunks[0] as Uint8Array
          const over = held - maxBytes
          if (first.length <= over) {
            chunks.shift()
            held -= first.length
            dropped += first.length
          } else {
            chunks[0] = first.subarray(over)
            held -= over
            dropped += over
          }
        }
      }
    } catch {}
  })()
  return {
    done,
    cancel: () => {
      reader.cancel().catch(() => {})
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
    dropped: () => dropped,
  }
}

/**
 * Run a command and capture its output. The child gets its own process group, which is SIGKILLed on
 * timeout; once the child exits we wait only briefly for its pipes (a backgrounded grandchild may
 * keep them open forever) before returning what we have.
 */
export async function runCapture(
  cmd: string[],
  opts: {
    timeoutMs?: number
    cwd?: string
    env?: Record<string, string | undefined>
    pipeGraceMs?: number
    /** Keep only the last this many bytes of each stream (`dropped`: how many were let go). */
    maxBytes?: number
    /** Aborting ends the command's whole process tree (`aborted` in the result). */
    signal?: AbortSignal
    /** The child's pid once it started (e.g. to put it in a Windows job). */
    onSpawn?: (pid: number) => void
    /**
     * POSIX: once the command exits, end what is left of its process group (a test runner whose
     * shell was killed must not run on as an orphan).
     */
    reap?: boolean
    /** Written to the command's stdin (then closed); default: no stdin. */
    input?: string
  } = {},
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted?: boolean; dropped?: number }> {
  const run = spawnable(cmd)
  const proc = Bun.spawn(run.cmd, {
    ...run.opts,
    cwd: opts.cwd,
    env: { ...process.env, PATH: augmentedPath(), ...opts.env },
    stdout: "pipe",
    stderr: "pipe",
    stdin: opts.input === undefined ? "ignore" : Buffer.from(opts.input),
    detached: !IS_WINDOWS,
  })
  opts.onSpawn?.(proc.pid)
  const out = collect(proc.stdout, opts.maxBytes)
  const err = collect(proc.stderr, opts.maxBytes)
  let timedOut = false
  let aborted = false
  const timer = setTimeout(() => {
    timedOut = true
    void killProcessTree(proc.pid, "SIGKILL")
  }, opts.timeoutMs ?? 10_000)
  const onAbort = () => {
    aborted = true
    void killProcessTree(proc.pid, "SIGKILL")
  }
  if (opts.signal?.aborted) onAbort()
  else opts.signal?.addEventListener("abort", onAbort, { once: true })
  const code = await proc.exited
  clearTimeout(timer)
  opts.signal?.removeEventListener("abort", onAbort)
  // the group outlives its leader while members remain, so its id isn't reused meanwhile
  if (opts.reap && !IS_WINDOWS)
    try {
      process.kill(-proc.pid, "SIGKILL")
    } catch {}
  const pipes = Promise.all([out.done, err.done])
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  const drained = await Promise.race([
    pipes.then(() => true),
    new Promise<boolean>((r) => {
      graceTimer = setTimeout(() => r(false), timedOut ? 200 : (opts.pipeGraceMs ?? 1000))
    }),
  ])
  clearTimeout(graceTimer)
  if (!drained) {
    out.cancel()
    err.cancel()
  }
  const dropped = out.dropped() + err.dropped()
  return { code, stdout: out.text(), stderr: err.text(), timedOut, ...(aborted ? { aborted } : {}), ...(dropped ? { dropped } : {}) }
}

export function parseVersion(s: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:[-+.][\w.]+)?)/.exec(s)?.[1]
}

/** Split a byte stream into lines (handles partial chunks). */
export async function* readLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buf = ""
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true })
    let nl = buf.indexOf("\n")
    while (nl >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "")
      buf = buf.slice(nl + 1)
      if (line.length) yield line
      nl = buf.indexOf("\n")
    }
  }
  buf += decoder.decode()
  if (buf.trim().length) yield buf
}
