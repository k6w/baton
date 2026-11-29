/**
 * Windows command lines and npm shims. A `.cmd` / `.bat` file runs through cmd.exe, which ends an
 * argument at the first line break (everything after it is lost); and a whole command line is
 * capped at 32 767 chars. These helpers find the real program behind an npm shim and tell
 * callers when an argument can't travel on the command line, so they can send it another way.
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

/** The most prompt text Baton puts on a Windows command line (the hard limit is ~32k for everything). */
export const WIN_ARGV_PROMPT_MAX = 15_000

export function isBatchFile(path: string): boolean {
  return /\.(cmd|bat)$/i.test(path)
}

/**
 * Why `args` can't be passed to `bin` on the command line (undefined = fine): "newline" — a
 * batch file would cut them at the first line break; "length" — too long for a Windows command line.
 */
export function argvProblem(bin: string, args: string[], windows = process.platform === "win32"): "newline" | "length" | undefined {
  if (!windows) return undefined
  if (isBatchFile(bin) && args.some((a) => /[\r\n]/.test(a))) return "newline"
  if (args.reduce((n, a) => n + a.length, 0) > WIN_ARGV_PROMPT_MAX) return "length"
  return undefined
}

/**
 * The program an npm-style shim runs: `"%dp0%\node_modules\pkg\bin\x.exe" %*` → that exe,
 * `"%~dp0\node_modules\pkg\cli.js" %*` → that script (run with node). Paths are resolved
 * against the shim's directory. Undefined when the shim isn't recognised.
 */
export function parseShimTarget(shimText: string, shimPath: string): { kind: "exe" | "node"; path: string } | undefined {
  const dir = dirname(shimPath)
  let hit: { kind: "exe" | "node"; path: string } | undefined
  for (const m of shimText.matchAll(/"%~?dp0%?[\\/]?([^"%]+?\.(exe|js|cjs|mjs))"/gi)) {
    const rel = (m[1] as string).replace(/^[\\/]+/, "")
    const ext = (m[2] as string).toLowerCase()
    if (/^node\.exe$/i.test(rel)) continue
    hit = { kind: ext === "exe" ? "exe" : "node", path: join(dir, rel) }
  }
  return hit
}

/**
 * argv that runs a shim's target directly (undefined: keep the shim). An `.exe` target is always
 * preferred (one process less, no cmd.exe quoting); a node script only when `needDirect` (its args
 * can't pass through cmd.exe) and a node binary is found.
 */
export function unshim(
  shimPath: string,
  needDirect: boolean,
  io: { read?: (p: string) => string; exists?: (p: string) => boolean; node?: () => string | undefined } = {},
): string[] | undefined {
  if (!isBatchFile(shimPath)) return undefined
  const read = io.read ?? ((p: string) => readFileSync(p, "utf8"))
  const exists = io.exists ?? existsSync
  let text: string
  try {
    text = read(shimPath)
  } catch {
    return undefined
  }
  const t = parseShimTarget(text, shimPath)
  if (!t || !exists(t.path)) return undefined
  if (t.kind === "exe") return [t.path]
  if (!needDirect) return undefined
  const local = join(dirname(shimPath), "node.exe")
  const node = exists(local) ? local : io.node?.()
  return node ? [node, t.path] : undefined
}

/** Last resort for text that has to go on a command line anyway: one line, clipped. */
export function flattenArg(text: string, max = WIN_ARGV_PROMPT_MAX): string {
  const one = text.replace(/\r?\n|\r/g, " ")
  const tail = " …[truncated]"
  return one.length > max ? one.slice(0, max - tail.length) + tail : one
}
