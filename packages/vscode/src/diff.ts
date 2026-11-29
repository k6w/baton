/**
 * Diff support: virtual-document URIs for a file's base version, rebuilding that base from the
 * daemon's patch (reverse-applying it onto the worker's file), and per-hunk revert choices.
 */
import { join } from "node:path"
import { type PatchFile, type PatchHunk, splitPatch } from "../../protocol/src/util/diff.ts"
import type { Control } from "./client.ts"

export const BASE_SCHEME = "baton-base"
export const TRANSCRIPT_SCHEME = "baton-transcript"

/** URI parts (scheme / path / query) for the base version of `file` in `agentId`'s worktree. */
export function baseUri(agentId: string, file: string): { scheme: string; path: string; query: string } {
  const clean = file.replace(/\\/g, "/").replace(/^\/+/, "")
  return { scheme: BASE_SCHEME, path: `/${clean}`, query: `agent=${encodeURIComponent(agentId)}` }
}

/** Back from a base URI's path / query to the agent and file. */
export function parseBaseUri(path: string, query: string): { agentId: string; file: string } | undefined {
  const m = /(?:^|&)agent=([^&]*)/.exec(query)
  if (!m?.[1]) return undefined
  const file = path.replace(/^\/+/, "")
  if (!file) return undefined
  return { agentId: decodeURIComponent(m[1]), file }
}

/** The worker's copy of `file` on disk. */
export function worktreeFile(worktree: string, file: string): string {
  return join(worktree, ...file.split("/"))
}

export function filePatch(patch: string, file: string): PatchFile | undefined {
  const files = splitPatch(patch)
  return files.find((f) => f.path === file) ?? files.find((f) => f.path?.endsWith(`/${file}`)) ?? (files.length === 1 ? files[0] : undefined)
}

const side = (h: PatchHunk, keep: "-" | "+") => h.raw.filter((l) => l[0] === " " || l[0] === keep).map((l) => l.slice(1))

/**
 * The file before the patch, rebuilt from its current text. A hunk whose new side isn't found
 * where it should be is looked for nearby (the file may have moved on a little since the diff);
 * undefined when it can't be placed at all.
 */
export function reverseApply(current: string, file: PatchFile): string | undefined {
  const lines = current === "" ? [] : current.split("\n")
  const out: string[] = []
  let pos = 0
  for (const h of file.hunks) {
    const newSide = side(h, "+")
    const oldSide = side(h, "-")
    const want = newSide.length === 0 ? h.newStart : h.newStart - 1
    const at = locate(lines, newSide, Math.max(pos, want), pos)
    if (at === undefined) return undefined
    out.push(...lines.slice(pos, at), ...oldSide)
    pos = at + newSide.length
  }
  out.push(...lines.slice(pos))
  return out.join("\n")
}

const norm = (s: string) => s.replace(/\r$/, "")

function locate(lines: string[], block: string[], want: number, min: number): number | undefined {
  const fits = (at: number) => at >= min && at + block.length <= lines.length && block.every((b, i) => norm(lines[at + i]!) === norm(b))
  if (block.length === 0) return Math.min(Math.max(want, min), lines.length)
  for (let d = 0; d <= 200; d++) {
    if (fits(want + d)) return want + d
    if (d && fits(want - d)) return want - d
  }
  return undefined
}

/** The base version of `file`: from the daemon's patch and the worker's current copy. */
export async function baseContent(ctl: Control, agentId: string, file: string, current: string): Promise<string> {
  const { patch } = await ctl.call("workspace.diff", { agentId, paths: [file] })
  const f = filePatch(patch, file)
  if (!f?.hunks.length) return current
  if (f.header.some((l) => l.startsWith("new file mode") || l === "--- /dev/null")) return ""
  const base = reverseApply(current, f)
  if (base !== undefined) return base
  return `// Baton could not rebuild the base of ${file} (the file changed since the last snapshot). The patch:\n\n${patch}`
}

export interface HunkChoice {
  hunkIndex: number
  label: string
  detail: string
  /** The hunk's lines as shown: the daemon refuses the revert if its diff moved on since. */
  expect: string[]
}

export function hunkChoices(patch: string, file: string): HunkChoice[] {
  const f = filePatch(patch, file)
  if (!f) return []
  return f.hunks.map((h, i) => {
    const added = h.lines.filter((l) => l[0] === "+").length
    const removed = h.lines.filter((l) => l[0] === "-").length
    const changed = h.lines.filter((l) => l[0] === "+" || l[0] === "-").slice(0, 3)
    return { hunkIndex: i, label: `Hunk ${i + 1}: ${h.header}`, detail: `+${added} −${removed}  ${changed.join("  ⏎  ")}`.slice(0, 300), expect: h.lines }
  })
}

/** Revert one hunk of a worker's change (the daemon reverse-applies it in the worktree). */
export function revertHunk(ctl: Control, agentId: string, file: string, choice: HunkChoice) {
  return ctl.call("workspace.revertHunk", { agentId, file, hunkIndex: choice.hunkIndex, expect: choice.expect })
}
