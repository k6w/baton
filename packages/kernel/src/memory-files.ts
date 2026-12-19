/**
 * The instruction files agents read in a project (`/memory`): AGENTS.md (Codex, OpenCode, Cursor, Copilot, …),
 * CLAUDE.md (Claude Code), GEMINI.md (Gemini CLI), plus each CLI's user-level file. Baton keeps the project's
 * canonical one in AGENTS.md: `/memory add` appends there, `/memory edit` opens it.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"

export interface MemoryFile {
  path: string
  /** "project" or "user" (a file in your home folder that applies to every project). */
  scope: "project" | "user"
  /** Who reads it. */
  readers: string
  exists: boolean
  bytes: number
  lines: number
  /** CLAUDE.md that pulls in AGENTS.md with an `@AGENTS.md` import. */
  importsAgents?: boolean
}

/** The project's canonical instruction file. */
export const agentsMdPath = (root: string): string => join(root, "AGENTS.md")

function candidates(root: string, home: string, env: NodeJS.ProcessEnv): Pick<MemoryFile, "path" | "scope" | "readers">[] {
  const codex = env.CODEX_HOME || join(home, ".codex")
  const xdg = env.XDG_CONFIG_HOME || join(home, ".config")
  return [
    { path: join(root, "AGENTS.md"), scope: "project", readers: "Codex, OpenCode, Cursor, Copilot, Goose, … (and Baton's lead)" },
    { path: join(root, "CLAUDE.md"), scope: "project", readers: "Claude Code" },
    { path: join(root, "CLAUDE.local.md"), scope: "project", readers: "Claude Code (your private notes)" },
    { path: join(root, "GEMINI.md"), scope: "project", readers: "Gemini CLI" },
    { path: join(home, ".claude", "CLAUDE.md"), scope: "user", readers: "Claude Code, every project" },
    { path: join(codex, "AGENTS.md"), scope: "user", readers: "Codex, every project" },
    { path: join(xdg, "opencode", "AGENTS.md"), scope: "user", readers: "OpenCode, every project" },
    { path: join(home, ".gemini", "GEMINI.md"), scope: "user", readers: "Gemini CLI, every project" },
  ]
}

/** Every instruction file Baton knows about, existing or not (project ones first). */
export function listMemoryFiles(root: string, opts: { home?: string; env?: NodeJS.ProcessEnv } = {}): MemoryFile[] {
  return candidates(root, opts.home ?? homedir(), opts.env ?? process.env).map((c) => {
    let bytes = 0
    let lines = 0
    let importsAgents: boolean | undefined
    const exists = existsSync(c.path) && statSync(c.path).isFile()
    if (exists) {
      try {
        const text = readFileSync(c.path, "utf8")
        bytes = Buffer.byteLength(text)
        lines = text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0
        if (basename(c.path) === "CLAUDE.md" && c.scope === "project") importsAgents = /^@AGENTS\.md\s*$/m.test(text)
      } catch {}
    }
    return { ...c, exists, bytes, lines, ...(importsAgents === undefined ? {} : { importsAgents }) }
  })
}

export function readMemoryFile(path: string): string {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return ""
  }
}

/** The starting text of a new AGENTS.md. */
export const newAgentsMd = (root: string): string => `# ${basename(root)}\n\nGuidance for AI coding agents working in this repository.\n\n`

/** Collapse a note to one line: a pasted block must not become several bullets or a heading. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

/**
 * Append `- <text>` to the project's AGENTS.md, creating it. `added: false` when the same line is already there.
 * `created`: the file was new; `hint`: something the user should know (CLAUDE.md that doesn't import AGENTS.md).
 */
export function appendMemory(root: string, text: string): { path: string; added: boolean; created: boolean; line: string; hint?: string } {
  const note = oneLine(text)
  if (!note) throw new Error("usage: /memory add <text> — one line for AGENTS.md")
  const path = agentsMdPath(root)
  const line = `- ${note.replace(/^[-*]\s+/, "")}`
  const created = !existsSync(path)
  let body = created ? newAgentsMd(root) : readFileSync(path, "utf8")
  if (!created && body.split("\n").some((l) => l.trim() === line)) return { path, added: false, created: false, line }
  if (body && !body.endsWith("\n")) body += "\n"
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${body}${line}\n`)
  const claude = join(root, "CLAUDE.md")
  const hint =
    existsSync(claude) && !/^@AGENTS\.md\s*$/m.test(readMemoryFile(claude))
      ? "CLAUDE.md doesn't import AGENTS.md, so Claude Code won't see this line: add `@AGENTS.md` to it"
      : undefined
  return { path, added: true, created, line, ...(hint ? { hint } : {}) }
}

/** What `/memory edit` opens: AGENTS.md's text (a starting template when it doesn't exist yet). */
export function memoryForEdit(root: string): { path: string; text: string; exists: boolean } {
  const path = agentsMdPath(root)
  const exists = existsSync(path)
  return { path, exists, text: exists ? readFileSync(path, "utf8") : newAgentsMd(root) }
}

/** Save an edited AGENTS.md (a single trailing newline). Returns false when nothing changed. */
export function saveMemory(root: string, text: string, before?: string): boolean {
  const path = agentsMdPath(root)
  const next = `${text.replace(/\r\n/g, "\n").replace(/\n+$/, "")}\n`
  if (before !== undefined && next === `${before.replace(/\n+$/, "")}\n`) return false
  writeFileSync(path, next)
  return true
}
