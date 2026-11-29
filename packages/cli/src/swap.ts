/**
 * Swapping the installed `baton` binary without ever leaving the install without a working one.
 *
 *   swapInstall: stage the new binary next to the old one, check it runs, move the current one
 *                to baton(.exe).old (the rollback), move the new one in, check it again —
 *                any failure puts the previous binary back.
 *   rollback:    baton.old ↔ baton, with the same checks (a second rollback goes forward again).
 *
 * Windows locks a running .exe against deletion and overwrite but allows renaming it, so the
 * running binary is always moved aside, never written over. An old .old that is still running
 * (a daemon from two updates ago) is renamed out of the way and deleted later.
 *
 * The install dir is injectable (BATON_INSTALL_DIR, --install-dir) so tests never touch a real
 * install; so are the process runner and the rename (to test failure ordering).
 */
import { chmodSync, copyFileSync, existsSync, readdirSync, renameSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"

export interface RunResult {
  exitCode: number
  stdout: string
  stderr: string
}
/** Runs a binary with arguments (injectable for tests). */
export type Runner = (bin: string, args: string[]) => RunResult

export const realRunner: Runner = (bin, args) => {
  // Windows only runs files ending in .exe: check baton.exe.old through a copy that does
  if (process.platform === "win32" && !/\.exe$/i.test(bin)) {
    const copy = join(dirname(bin), `.baton-check-${process.pid}.exe`)
    copyFileSync(bin, copy)
    try {
      return realRunner(copy, args)
    } finally {
      rmSync(copy, { force: true })
    }
  }
  const p = Bun.spawnSync([bin, ...args], {
    windowsHide: true,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    timeout: 60_000,
    // no daily update check, no daemon: just answer
    env: { ...process.env, BATON_NO_UPDATE_CHECK: "1" },
  })
  return { exitCode: p.exitCode ?? 1, stdout: p.stdout.toString(), stderr: p.stderr.toString() }
}

export interface SwapFs {
  rename(from: string, to: string): void
}
const realFs: SwapFs = { rename: renameSync }

export const exeName = (platform: string = process.platform) => (platform === "win32" ? "baton.exe" : "baton")

/** Is this a compiled baton (scripts/build.ts stamps BATON_TARGET) rather than `bun main.ts`? */
export const isCompiled = () => !!process.env.BATON_TARGET || /\$bunfs|~BUN/.test(Bun.main)

/**
 * Where the installed binary lives: --install-dir, BATON_INSTALL_DIR (the installers' variable),
 * this binary's folder, or — run from source — the `baton` on PATH.
 */
export function installDir(opts: { dir?: string; env?: Record<string, string | undefined> } = {}): string {
  const env = opts.env ?? process.env
  if (opts.dir) return opts.dir
  if (env.BATON_INSTALL_DIR) return env.BATON_INSTALL_DIR
  if (isCompiled()) return dirname(process.execPath)
  const onPath = Bun.which("baton")
  if (onPath && basename(onPath).toLowerCase() === exeName()) return dirname(onPath)
  throw new Error("can't tell where Baton is installed (running from source, no baton binary on PATH): pass --install-dir <dir> or set BATON_INSTALL_DIR")
}

/**
 * Check that a binary runs: `--version` answers a version (the expected one, if given) and
 * `config schema` prints the config schema (the bundle loads). Returns the version.
 */
export function verifyBinary(bin: string, run: Runner = realRunner, expect?: string): string {
  if (!existsSync(bin)) throw new Error(`${bin} does not exist`)
  const v = run(bin, ["--version"])
  const version = v.stdout.trim().split(/\s+/).pop() ?? ""
  if (v.exitCode !== 0 || !/^\d+\.\d+\.\d+/.test(version))
    throw new Error(
      `${bin} did not run: --version ${v.exitCode !== 0 ? `exited with ${v.exitCode}` : `printed "${v.stdout.trim()}"`}${v.stderr.trim() ? ` (${v.stderr.trim().slice(0, 300)})` : ""}`,
    )
  if (expect && version !== expect.replace(/^v/, "")) throw new Error(`${bin} is ${version}, expected ${expect}`)
  const s = run(bin, ["config", "schema"])
  if (s.exitCode !== 0 || !s.stdout.trimStart().startsWith("{"))
    throw new Error(`${bin} --version works but the smoke check (baton config schema) failed${s.stderr.trim() ? `: ${s.stderr.trim().slice(0, 300)}` : ""}`)
  return version
}

/** Remove a file; one that is running (Windows: locked) is renamed aside to be deleted later. */
function retire(path: string, fs: SwapFs) {
  if (!existsSync(path)) return
  try {
    rmSync(path, { force: true })
  } catch {
    fs.rename(path, `${path}.${Date.now().toString(36)}.del`)
  }
}

/** Best effort: delete binaries retired earlier (they can go once their process has exited). */
function sweep(dir: string) {
  try {
    for (const f of readdirSync(dir)) if (f.endsWith(".del") || /^\.baton-(.*\.new(\.exe)?|check-\d+\.exe)$/.test(f)) rmSync(join(dir, f), { force: true })
  } catch {}
}

export interface SwapOptions {
  dir: string
  /** The new binary (it is copied, not moved). */
  fresh: string
  /** The version it must report. */
  expect?: string
  run?: Runner
  fs?: SwapFs
}

export interface SwapResult {
  version: string
  /** Where the previous binary now is (for `baton update --rollback`), if there was one. */
  previous?: string
  dest: string
}

/** Install `fresh` as dir/baton(.exe), keeping the current one as the rollback. */
export function swapInstall(o: SwapOptions): SwapResult {
  const run = o.run ?? realRunner
  const fs = o.fs ?? realFs
  const exe = exeName()
  const dest = join(o.dir, exe)
  const old = `${dest}.old`
  const staged = join(o.dir, `.baton-${process.pid}.new${exe.endsWith(".exe") ? ".exe" : ""}`)
  sweep(o.dir)
  // 1. stage next to the install (same volume: the renames below are atomic) and check it runs
  copyFileSync(o.fresh, staged)
  chmodSync(staged, 0o755)
  let version: string
  try {
    version = verifyBinary(staged, run, o.expect)
  } catch (e) {
    rmSync(staged, { force: true })
    throw e
  }
  // 2. the current binary becomes the rollback; the older rollback is set aside until this worked
  const had = existsSync(dest)
  const prev = `${old}.prev`
  if (had) {
    retire(prev, fs)
    if (existsSync(old)) fs.rename(old, prev)
    try {
      fs.rename(dest, old)
    } catch (e) {
      if (existsSync(prev)) fs.rename(prev, old)
      rmSync(staged, { force: true })
      throw new Error(`could not move ${dest} aside: ${e instanceof Error ? e.message : e} — nothing changed`)
    }
  }
  // 3. the new one goes in; 4. and must run from there — else the previous one comes back
  const restore = () => {
    if (had && existsSync(old)) {
      if (existsSync(dest)) retire(dest, fs)
      fs.rename(old, dest)
      if (existsSync(prev)) fs.rename(prev, old)
    }
  }
  try {
    fs.rename(staged, dest)
  } catch (e) {
    restore()
    rmSync(staged, { force: true })
    throw new Error(`could not move the new binary into ${o.dir}: ${e instanceof Error ? e.message : e} — the previous one is still installed`)
  }
  try {
    verifyBinary(dest, run, version)
  } catch (e) {
    restore()
    throw new Error(`the new binary failed after install (${e instanceof Error ? e.message : e}) — the previous one was put back`)
  }
  retire(prev, fs)
  sweep(o.dir)
  return { version, dest, ...(had ? { previous: old } : {}) }
}

/** Put baton.old back as baton (the current one becomes .old: rolling back twice goes forward). */
export function rollback(o: { dir: string; run?: Runner; fs?: SwapFs }): SwapResult & { from?: string } {
  const run = o.run ?? realRunner
  const fs = o.fs ?? realFs
  const dest = join(o.dir, exeName())
  const old = `${dest}.old`
  if (!existsSync(old)) throw new Error(`no previous version to roll back to (${old} does not exist)`)
  const version = verifyBinary(old, run)
  let from: string | undefined
  try {
    from = existsSync(dest) ? verifyBinary(dest, run) : undefined
  } catch {}
  const aside = `${dest}.rollback`
  retire(aside, fs)
  const had = existsSync(dest)
  if (had) fs.rename(dest, aside)
  try {
    fs.rename(old, dest)
  } catch (e) {
    if (had) fs.rename(aside, dest)
    throw new Error(`rollback failed: ${e instanceof Error ? e.message : e} — nothing changed`)
  }
  try {
    verifyBinary(dest, run, version)
  } catch (e) {
    fs.rename(dest, old)
    if (had) fs.rename(aside, dest)
    throw new Error(`the previous binary failed after rollback (${e instanceof Error ? e.message : e}) — nothing changed`)
  }
  if (had) fs.rename(aside, old)
  return { version, dest, ...(had ? { previous: old } : {}), ...(from ? { from } : {}) }
}
