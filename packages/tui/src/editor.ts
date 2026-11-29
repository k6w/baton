/**
 * ctrl+g while typing: edit the draft in your own editor. The renderer is suspended (the
 * terminal goes back to normal mode), the draft is written to a temp `.md` file, the editor
 * runs in the foreground, and what you saved comes back into the composer.
 * Editor: `ui.editor`, then $VISUAL, then $EDITOR, then `code --wait` / notepad on Windows,
 * nano / vi elsewhere.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Split a command line the way a shell would for simple cases ("quoted args", 'single'). */
export function splitCommand(cmd: string): string[] {
  const out: string[] = []
  let cur = ""
  let quote: string | undefined
  let has = false
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = undefined
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      has = true
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur)
      cur = ""
      has = false
    } else cur += ch
  }
  if (cur || has) out.push(cur)
  return out
}

/** Editors that return at once unless told to wait for the file to close. */
function withWait(argv: string[]): string[] {
  const exe = (argv[0] ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()!
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, "")
  const wait = ["code", "code-insiders", "cursor", "codium", "windsurf", "zed", "subl", "atom"]
  if (wait.includes(exe) && !argv.some((a) => a === "--wait" || a === "-w")) return [...argv, "--wait"]
  return argv
}

export interface EditorEnv {
  configured?: string
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  /** Is this program on PATH? */
  which?: (name: string) => string | null
}

/** The argv to run (the file path is appended), or undefined when no editor can be found. */
export function editorCommand(opts: EditorEnv = {}): string[] | undefined {
  const env = opts.env ?? process.env
  const which = opts.which ?? ((n: string) => Bun.which(n))
  const platform = opts.platform ?? process.platform
  for (const c of [opts.configured, env.VISUAL, env.EDITOR]) {
    const argv = c?.trim() ? splitCommand(c.trim()) : []
    if (argv.length) return withWait(argv)
  }
  if (platform === "win32") return which("code") ? ["code", "--wait"] : ["notepad"]
  for (const e of ["nano", "vim", "vi"]) if (which(e)) return [e]
  return undefined
}

export interface Suspendable {
  suspend(): Promise<void> | void
  resume(): Promise<void> | void
}

export type Spawner = (argv: string[]) => Promise<number>

const defaultSpawn: Spawner = async (argv) => {
  const p = Bun.spawn(argv, { stdin: "inherit", stdout: "inherit", stderr: "inherit" })
  return await p.exited
}

/**
 * Edit `draft` in the editor. Resolves to the new text (trailing newline trimmed), or
 * throws with a readable message (no editor, non-zero exit) — the draft is left as it was.
 */
export async function editInEditor(
  draft: string,
  opts: { renderer?: Suspendable; argv?: string[]; spawn?: Spawner; editor?: EditorEnv; name?: string } = {},
): Promise<string> {
  const argv = opts.argv ?? editorCommand(opts.editor)
  if (!argv?.length) throw new Error("no editor found: set ui.editor or $EDITOR")
  const dir = mkdtempSync(join(tmpdir(), "baton-draft-"))
  const file = join(dir, (opts.name ?? "message.md").replace(/[^\w.-]+/g, "-"))
  writeFileSync(file, draft)
  let suspended = false
  try {
    if (opts.renderer) {
      await opts.renderer.suspend()
      suspended = true
    }
    let code: number
    try {
      code = await (opts.spawn ?? defaultSpawn)([...argv, file])
    } catch (e) {
      throw new Error(`could not run ${argv[0]}: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (code !== 0) throw new Error(`${argv[0]} exited with code ${code}: draft unchanged`)
    return readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "")
  } finally {
    if (suspended) await opts.renderer?.resume()
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}
