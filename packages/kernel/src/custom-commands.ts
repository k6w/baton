/**
 * Custom slash commands from Markdown files. The file name is the command name:
 *   <project>/.baton/commands/review-pr.md        → /review-pr   (project; needs `baton trust`)
 *   ~/.config/baton/commands/standup.md           → /standup     (yours)
 *   <project>/.claude/commands/**\/*.md            → read-only import of Claude Code's commands (needs `baton trust`)
 * Optional front matter: `description` (shown in completion), `agent` (who gets the prompt; default the lead).
 * The body is the prompt: `$ARGUMENTS` is everything typed after the name, `$1`..`$9` the words (quotes group).
 * A project's files are prompts a repository wrote for your agents, so they are held back until trusted
 * (pinned by content hash, like role acceptance commands). A built-in command is never shadowed.
 */
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join, relative, sep } from "node:path"
import { configDir } from "./config.ts"
import { type TrustEntry, trustEntry, trustedIds } from "./trust.ts"

export type CommandSource = "project" | "user" | "claude"

export interface CustomCommand {
  name: string
  description: string
  /** Who gets the prompt: an agent name or `role:x` (default: the lead). */
  agent?: string
  /** The prompt template. */
  body: string
  source: CommandSource
  /** Absolute path of the file. */
  path: string
}

export interface LoadedCommands {
  commands: CustomCommand[]
  /** Things to tell the user: shadowed by a built-in, project files held back until trusted, unreadable files. */
  warnings: string[]
}

/** Names of the commands built into Baton (daemon and TUI): a custom file with one of these names is ignored. */
export const BUILTIN_COMMAND_NAMES: ReadonlySet<string> = new Set([
  "features",
  "dictate",
  "spawn",
  "roles",
  "skills",
  "learned",
  "notes",
  "team",
  "teams",
  "new",
  "kill",
  "handback",
  "interrupt",
  "issue",
  "pr",
  "train",
  "autonomy",
  "yolo",
  "mode",
  "model",
  "effort",
  "label",
  "rename",
  "agents",
  "merge",
  "undo",
  "sync",
  "review",
  "diff",
  "recipe",
  "recipes",
  "plan",
  "spec",
  "schedule",
  "schedules",
  "selftest",
  "after",
  "btw",
  "ask-all",
  "askall",
  "poll",
  "approve",
  "deny",
  "move",
  "memory",
  "doctor",
  "init",
  "login",
  "compact",
  "clear",
  "hooks",
  "mcp",
  "rewind",
  "revive",
  "permissions",
  "ps",
  "processes",
  "style",
  "styles",
  "commands",
  "theme",
  "background",
  "frame",
  "layout",
  "icons",
  "border",
  "look",
  "bus",
  "thoughts",
  "streamer",
  "zoom",
  "help",
  "settings",
  "compare",
  "history",
  "resume",
  "costs",
  "clean",
  "budget",
  "timeline",
  "talk",
  "result",
  "radar",
  "mem",
  "planmd",
  "takeover",
  "fork",
  "away",
  "guide",
  "welcome",
  "web",
  "share",
  "scores",
  "a2a",
  "vim",
  "focus",
  "quit",
  "detach",
  "shutdown",
  "verbose",
  "todos",
])

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const MAX_FILES = 500
const MAX_BYTES = 64_000

/** Front matter (`---` block of `key: value` lines) and the body after it. */
export function splitFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text)
  if (!m) return { meta: {}, body: text.trim() }
  const meta: Record<string, string> = {}
  for (const line of (m[1] ?? "").split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line)
    if (kv) meta[(kv[1] as string).toLowerCase()] = (kv[2] as string).trim().replace(/^(["'])(.*)\1$/, "$2")
  }
  return { meta, body: (m[2] ?? "").trim() }
}

/** `.md` files under `dir` (recursive when asked), sorted so the first of a duplicate name is stable. */
function mdFiles(dir: string, recursive: boolean): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    let names: string[]
    try {
      names = readdirSync(d).sort()
    } catch {
      return
    }
    for (const n of names) {
      if (out.length >= MAX_FILES) return
      const p = join(d, n)
      let st: ReturnType<typeof statSync>
      try {
        st = statSync(p)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (recursive && !n.startsWith(".")) walk(p)
      } else if (st.isFile() && n.toLowerCase().endsWith(".md") && st.size <= MAX_BYTES) out.push(p)
    }
  }
  walk(dir)
  return out
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16)

function projectEntry(root: string, file: string, text: string): TrustEntry {
  return trustEntry(root, `${relative(root, file).split(sep).join("/")} (custom command)`, hashOf(text))
}

const PROJECT_DIRS: [string, CommandSource, boolean][] = [
  [join(".claude", "commands"), "claude", true],
  [join(".baton", "commands"), "project", false],
]

/** What `baton trust` should list: the project's command files (they are prompts for your agents). */
export function customCommandSurface(projectRoot: string): TrustEntry[] {
  const out: TrustEntry[] = []
  for (const [dir, , recursive] of PROJECT_DIRS)
    for (const f of mdFiles(join(projectRoot, dir), recursive)) {
      try {
        out.push(projectEntry(projectRoot, f, readFileSync(f, "utf8")))
      } catch {}
    }
  return out
}

/**
 * Every custom command available here. Later sources win by name: Claude's import < yours < the project's.
 * `reserved`: built-in command names; a file named like one is dropped with a warning (the built-in wins).
 */
export function loadCustomCommands(projectRoot: string, opts: { reserved?: ReadonlySet<string>; trustAll?: boolean } = {}): LoadedCommands {
  const warnings: string[] = []
  const byName = new Map<string, CustomCommand>()
  const trusted = opts.trustAll ? undefined : trustedIds(projectRoot)
  const heldBack: string[] = []
  const sources: [string, CommandSource, boolean][] = [
    [join(projectRoot, ".claude", "commands"), "claude", true],
    [join(configDir(), "commands"), "user", false],
    [join(projectRoot, ".baton", "commands"), "project", false],
  ]
  for (const [dir, source, recursive] of sources) {
    if (!existsSync(dir)) continue
    const seen = new Set<string>()
    for (const file of mdFiles(dir, recursive)) {
      const name = basename(file).replace(/\.md$/i, "").toLowerCase()
      let text: string
      try {
        text = readFileSync(file, "utf8")
      } catch (e) {
        warnings.push(`${file}: can't read it (${e instanceof Error ? e.message : String(e)})`)
        continue
      }
      if (!NAME.test(name)) {
        warnings.push(`${file}: "${name}" isn't a usable command name (letters, digits, - and _)`)
        continue
      }
      // inside one folder the first file wins (sorted), so nested duplicates don't flip-flop
      if (seen.has(name)) continue
      seen.add(name)
      if (source !== "user" && trusted && !trusted.has(projectEntry(projectRoot, file, text).id)) {
        heldBack.push(`/${name}`)
        continue
      }
      if (opts.reserved?.has(name)) {
        warnings.push(`${file}: /${name} is a built-in command, so the built-in is used and this file is ignored — rename it`)
        continue
      }
      const { meta, body } = splitFrontMatter(text)
      if (!body) continue
      byName.set(name, {
        name,
        description: meta.description ?? "",
        ...(meta.agent ? { agent: meta.agent.replace(/^@/, "") } : {}),
        body,
        source,
        path: file,
      })
    }
  }
  if (heldBack.length)
    warnings.push(
      `${heldBack.length} project command${heldBack.length === 1 ? "" : "s"} held back until you trust them (${heldBack.slice(0, 6).join(", ")}${heldBack.length > 6 ? ", …" : ""}): run \`baton trust\``,
    )
  return { commands: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), warnings }
}

/** The words of an argument string; "double" or 'single' quotes group, a backslash escapes the next character. */
export function splitArgs(text: string): string[] {
  const out: string[] = []
  let cur = ""
  let quote: string | undefined
  let has = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string
    if (ch === "\\" && i + 1 < text.length && (quote === '"' || !quote)) {
      cur += text[++i]
      has = true
    } else if (quote) {
      if (ch === quote) quote = undefined
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      has = true
    } else if (/\s/.test(ch)) {
      if (has) out.push(cur)
      cur = ""
      has = false
    } else {
      cur += ch
      has = true
    }
  }
  if (has) out.push(cur)
  return out
}

/**
 * The prompt for `/name <args>`: `$ARGUMENTS` and `$1`..`$9` filled in (a missing word is empty). A file that
 * uses neither gets the arguments appended, so they are never silently dropped.
 */
export function expandCommand(cmd: Pick<CustomCommand, "body">, args: string): string {
  const rest = args.trim()
  const words = splitArgs(rest)
  const uses = /\$ARGUMENTS|\$[1-9]/.test(cmd.body)
  const text = cmd.body.replace(/\$ARGUMENTS|\$([1-9])/g, (_m, n?: string) => (n ? (words[Number(n) - 1] ?? "") : rest))
  return !uses && rest ? `${text}\n\n${rest}` : text
}
