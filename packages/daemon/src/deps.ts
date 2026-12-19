/**
 * Dependency folders in worktrees, and deleting worktrees safely.
 *
 * A worktree only gets the files git tracks; the project's installed dependencies (node_modules,
 * .venv, vendor, …) are git-ignored and would otherwise be reinstalled by every worker. They are
 * brought in as cheaply as the platform allows:
 * - macOS: one clonefile(2) of the whole folder (APFS copy-on-write: ~0.5 s and a few MB for a
 *   2.6 GB node_modules), else `cp -c -R` (also copy-on-write, but file by file);
 * - Linux: `cp --reflink=always` (btrfs/xfs); never `--reflink=auto`, which silently makes a full
 *   copy on ext4;
 * - else the project's package manager (bun/pnpm hardlink from their global store);
 * - else a link to the project's folder (a junction on Windows: no admin rights needed).
 * Workspaces (monorepos) have dependency folders in every package (bun's isolated installs link
 * packages/x/node_modules/* to ../../../node_modules/.bun/*): those are found and handled too, so
 * the relative links inside resolve within the worktree.
 */
import { existsSync, lstatSync, symlinkSync } from "node:fs"
import { lstat, readdir, readlink, rmdir, unlink } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { runCapture } from "@batonsh/protocol"

type Runner = (argv: string[], cwd: string, timeoutMs: number) => Promise<{ code: number }>

async function run(argv: string[], cwd: string, timeoutMs: number): Promise<{ code: number }> {
  const r = await runCapture(argv, { cwd, timeoutMs })
  return { code: r.timedOut ? -1 : (r.code ?? -1) }
}

// clonefile(2) runs in a worker thread: it is one syscall, but for a big tree it takes ~0.5 s
const CLONE_WORKER = `
import { dlopen, FFIType, ptr } from "bun:ffi"
let lib
self.onmessage = (e) => {
  try {
    lib ??= dlopen("/usr/lib/libSystem.B.dylib", { clonefile: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } })
    const c = (s) => Buffer.from(s + "\\0")
    const a = c(e.data.src), b = c(e.data.dst)
    postMessage(lib.symbols.clonefile(ptr(a), ptr(b), 0))
  } catch {
    postMessage(-1)
  }
}`

/** macOS: copy-on-write clone of a whole directory tree in one syscall. False when unavailable. */
export async function clonefile(src: string, dst: string, timeoutMs = 120_000): Promise<boolean> {
  if (process.platform !== "darwin" || typeof Worker === "undefined") return false
  let url: string | undefined
  let w: Worker | undefined
  try {
    url = URL.createObjectURL(new Blob([CLONE_WORKER], { type: "application/javascript" }))
    const worker = new Worker(url)
    w = worker
    const rc = await new Promise<number>((res) => {
      const t = setTimeout(() => res(-1), timeoutMs)
      worker.onmessage = (e: MessageEvent) => {
        clearTimeout(t)
        res(Number(e.data))
      }
      worker.onerror = () => {
        clearTimeout(t)
        res(-1)
      }
      worker.postMessage({ src, dst })
    })
    return rc === 0
  } catch {
    return false
  } finally {
    w?.terminate()
    if (url) URL.revokeObjectURL(url)
  }
}

/**
 * A real per-worktree copy of a dependency folder (bundlers like Turbopack reject a node_modules
 * symlink that points outside the worktree, and `bun add` in a worker must not touch your
 * checkout): copy-on-write clone first, then (node_modules) the project's package manager;
 * false → the caller links it instead. `rel` is the folder's path inside the worktree directory `cwd`.
 */
export async function cloneDir(
  src: string,
  dst: string,
  o: { cwd: string; rel: string; projectRoot: string; platform?: NodeJS.Platform; runner?: Runner },
): Promise<boolean> {
  if (!lstatSync(src).isDirectory()) return false
  const exec: Runner = (argv, cwd, ms) => (o.runner ?? run)(argv, cwd, ms).catch(() => ({ code: -1 })) // missing binary → just a failure
  const platform = o.platform ?? process.platform
  if (platform === "darwin" && !o.runner && (await clonefile(src, dst))) return true
  await removeTree(dst) // a half-done clone
  // never --reflink=auto: on a filesystem without reflinks (ext4) it is a full copy of every file
  const cp = platform === "darwin" ? ["cp", "-c", "-R", src, dst] : platform === "linux" ? ["cp", "--reflink=always", "-R", src, dst] : undefined
  if (cp && (await exec(cp, o.cwd, 600_000)).code === 0) return true
  await removeTree(dst)
  if (basename(o.rel) !== "node_modules") return false
  const pkgDir = join(o.cwd, dirname(o.rel))
  const install = installCommand(o.projectRoot, pkgDir)
  if (install && (await exec(install, pkgDir, 600_000)).code === 0 && existsSync(dst)) return true
  await removeTree(dst)
  return false
}

/** Install command for the package in `pkgDir`, picked by the lockfile found there or at the project root. */
export function installCommand(projectRoot: string, pkgDir: string): string[] | undefined {
  if (!existsSync(join(pkgDir, "package.json"))) return undefined
  for (const dir of [pkgDir, projectRoot]) {
    const has = (f: string) => existsSync(join(dir, f))
    if (has("bun.lock") || has("bun.lockb")) return ["bun", "install"]
    if (has("pnpm-lock.yaml")) return ["pnpm", "install"]
    if (has("yarn.lock")) return ["yarn", "install"]
    if (has("package-lock.json") || has("npm-shrinkwrap.json")) return ["npm", "install"]
  }
  return undefined
}

/** Directories walked looking for nested dependency folders (a bound for huge repositories). */
const MAX_WALK_DIRS = 4000
const MAX_DEPTH = 6

/**
 * Where the project has the dependency folders named in `link`, relative to `dir`: plain names
 * ("node_modules") at any depth of the worktree's own folders (tracked folders only: the walk goes
 * through the worktree, which holds what git tracks); entries with a slash only at that path.
 */
export async function findDepDirs(projectDir: string, worktreeDir: string, link: string[]): Promise<string[]> {
  const out: string[] = []
  const names = link.filter((l) => !/[\\/]/.test(l))
  for (const l of link.filter((x) => /[\\/]/.test(x))) if (existsSync(join(projectDir, l))) out.push(l)
  if (!names.length) return out
  const skip = new Set([".git", ...names])
  let walked = 0
  const queue: [string, number][] = [["", 0]]
  while (queue.length && walked < MAX_WALK_DIRS) {
    const [rel, depth] = queue.shift() as [string, number]
    walked++
    for (const n of names) {
      const r = rel ? `${rel}/${n}` : n
      if (existsSync(join(projectDir, r))) out.push(r)
    }
    if (depth >= MAX_DEPTH) continue
    const entries = await readdir(join(worktreeDir, rel), { withFileTypes: true }).catch(() => [])
    for (const e of entries) if (e.isDirectory() && !skip.has(e.name)) queue.push([rel ? `${rel}/${e.name}` : e.name, depth + 1])
  }
  return out
}

/**
 * Bring the project's dependency folders into a new worktree (see the top of this file). `projectDir`
 * and `worktreeDir` are the project's folder and the agent's folder in the worktree. Returns the
 * paths (relative to `worktreeDir`) that were linked or cloned in: never part of the agent's work.
 */
export async function provisionDeps(
  projectDir: string,
  worktreeDir: string,
  cfg: { link: string[]; clone: string[] },
  o: { platform?: NodeJS.Platform; runner?: Runner } = {},
): Promise<string[]> {
  const platform = o.platform ?? process.platform
  const done: string[] = []
  for (const rel of await findDepDirs(projectDir, worktreeDir, cfg.link)) {
    const src = join(projectDir, rel)
    const target = join(worktreeDir, rel)
    if (existsSync(target) || !existsSync(dirname(target))) continue
    const cloned = cfg.clone.includes(rel) || cfg.clone.includes(basename(rel))
    if (cloned && (await cloneDir(src, target, { cwd: worktreeDir, rel, projectRoot: projectDir, platform, runner: o.runner }))) {
      done.push(rel)
      continue
    }
    try {
      const dir = lstatSync(src).isDirectory()
      // windows: a junction needs no admin rights (a directory symlink does)
      symlinkSync(src, target, dir ? (platform === "win32" ? "junction" : "dir") : "file")
      done.push(rel)
    } catch {}
  }
  return done
}

export interface RemoveResult {
  ok: boolean
  /** Paths that could not be deleted (locked by a running process, permissions). */
  failed: string[]
}

const RETRY_CODES = new Set(["EBUSY", "EPERM", "ENOTEMPTY", "EACCES", "EMFILE"])

/**
 * Delete a directory tree without ever following a link: symlinks and junctions are removed
 * themselves, never what they point to (a worktree's node_modules may be a link to your project's).
 * Files a process still holds (Windows) are retried a few times, then reported; never hangs.
 */
export async function removeTree(path: string, o: { retries?: number; delayMs?: number } = {}): Promise<RemoveResult> {
  const failed: string[] = []
  const retries = o.retries ?? 3
  const delay = o.delayMs ?? 150
  const attempt = async (fn: () => Promise<unknown>, p: string): Promise<boolean> => {
    for (let i = 0; ; i++) {
      try {
        await fn()
        return true
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? ""
        if (code === "ENOENT") return true
        if (i >= retries || !RETRY_CODES.has(code)) {
          failed.push(p)
          return false
        }
        await Bun.sleep(delay * (i + 1))
      }
    }
  }
  const unlinkLink = (p: string) =>
    attempt(async () => {
      // a junction / directory symlink on Windows is removed with rmdir (it is never descended into)
      try {
        await unlink(p)
      } catch (e) {
        if (process.platform === "win32") await rmdir(p)
        else throw e
      }
    }, p)
  const walk = async (p: string): Promise<void> => {
    let st: Awaited<ReturnType<typeof lstat>>
    try {
      st = await lstat(p)
    } catch {
      return
    }
    if (st.isSymbolicLink()) return void (await unlinkLink(p))
    // belt and braces on Windows: a junction that doesn't report as a link still has a link target
    if (
      process.platform === "win32" &&
      st.isDirectory() &&
      (await readlink(p).then(
        () => true,
        () => false,
      ))
    )
      return void (await unlinkLink(p))
    if (!st.isDirectory()) return void (await attempt(() => unlink(p), p))
    const entries = await readdir(p).catch(() => [] as string[])
    // a bounded fan-out: enough to keep the disk busy without thousands of open handles
    for (let i = 0; i < entries.length; i += 64) await Promise.all(entries.slice(i, i + 64).map((e) => walk(join(p, e))))
    await attempt(() => rmdir(p), p)
  }
  await walk(path)
  return { ok: failed.length === 0 && !existsSync(path), failed }
}
