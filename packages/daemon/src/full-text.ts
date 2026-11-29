/**
 * Full texts of what the bus clips. Results and long messages travel clipped (bus.max_body, and
 * MCP clients cut long tool results too), so Baton keeps the whole text under
 * .baton/full/<runId>/: every worker result (results/<id>.txt, id = "<agent>-<n>") and every
 * message that was cut (messages/<messageId>.txt). read_result / read_message hand them back in
 * parts small enough that no client truncates them.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { projectPaths } from "@batonsh/kernel"

/** Characters per part handed back by read_result / read_message. */
export const PART_CHARS = 20_000

type Kind = "results" | "messages"

export function fullDir(projectRoot: string, runId: string, kind: Kind): string {
  return join(projectPaths(projectRoot).dir, "full", runId.replace(/[^\w.-]/g, "_"), kind)
}

const safeId = (id: string) => (/^[\w.-]+$/.test(id) ? id : undefined)

/** An agent name as it appears in a result id. */
export const agentSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "agent"

/** Store `text` as the agent's next result; returns its id ("<agent>-<n>"). */
export function saveResult(projectRoot: string, runId: string, agentName: string, text: string): string {
  const dir = fullDir(projectRoot, runId, "results")
  mkdirSync(dir, { recursive: true })
  const base = agentSlug(agentName)
  const n = resultIds(projectRoot, runId, agentName).length + 1
  let id = `${base}-${n}`
  for (let k = n + 1; existsSync(join(dir, `${id}.txt`)); k++) id = `${base}-${k}`
  writeFileSync(join(dir, `${id}.txt`), text)
  return id
}

/** The stored result ids of one agent, oldest first. */
export function resultIds(projectRoot: string, runId: string, agentName: string): string[] {
  const dir = fullDir(projectRoot, runId, "results")
  if (!existsSync(dir)) return []
  const re = new RegExp(`^${agentSlug(agentName).replace(/[.]/g, "\\.")}-(\\d+)\\.txt$`)
  return readdirSync(dir)
    .map((f) => re.exec(f))
    .filter((m): m is RegExpExecArray => !!m)
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((m) => m[0].slice(0, -4))
}

export function readStoredResult(projectRoot: string, runId: string, id: string): string | undefined {
  const s = safeId(id)
  const p = s && join(fullDir(projectRoot, runId, "results"), `${s}.txt`)
  return p && existsSync(p) ? readFileSync(p, "utf8") : undefined
}

export function saveMessage(projectRoot: string, runId: string, messageId: string, text: string): void {
  const s = safeId(messageId)
  if (!s) return
  const dir = fullDir(projectRoot, runId, "messages")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${s}.txt`), text)
}

export function readStoredMessage(projectRoot: string, runId: string, messageId: string): string | undefined {
  const s = safeId(messageId)
  const p = s && join(fullDir(projectRoot, runId, "messages"), `${s}.txt`)
  return p && existsSync(p) ? readFileSync(p, "utf8") : undefined
}

/** `text` cut to at most `max` characters, its head and tail kept around a marker that says how much is gone and (`how`) how to read it. */
export function clipWithPointer(text: string, max: number, how?: string): { text: string; omitted: number } {
  if (text.length <= max) return { text, omitted: 0 }
  const marker = (n: number) => `\n… ${n.toLocaleString("en-US")} chars omitted${how ? ` — ${how}` : ""} …\n`
  // the marker's own length depends on the count: size it for the worst case
  const keep = Math.max(0, max - marker(text.length).length)
  const first = Math.ceil(keep / 2)
  const last = keep - first
  const omitted = text.length - keep
  return { text: `${text.slice(0, first)}${marker(omitted)}${last ? text.slice(-last) : ""}`, omitted }
}

/**
 * Part `part` (1-based) of `text` in PART_CHARS pieces, behind a one-line header
 * ("[… part N of M …]\n"): the pieces after their header line concatenate to `text` exactly.
 */
export function textPart(text: string, part: number, call: (next: number) => string, size = PART_CHARS): string {
  const total = Math.max(1, Math.ceil(text.length / size))
  const n = Math.min(Math.max(1, Math.floor(part)), total)
  const start = (n - 1) * size
  const end = Math.min(text.length, start + size)
  const next = n < total ? ` — next: ${call(n + 1)}` : " — that's the end"
  const head = `[part ${n} of ${total} · chars ${start.toLocaleString("en-US")}–${end.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")}${next}]`
  return `${head}\n${text.slice(start, end)}`
}
