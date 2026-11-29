/**
 * The composer's input history, kept across restarts in `stateDir()/history/<project>.jsonl`
 * (or `global.jsonl` with `ui.history_scope = "global"`). Shared by the orchestrator input
 * and the peek reply box. One JSON object per line, `{"t": text, "ts": ms}`; the file is
 * rewritten to the newest `size` entries once it grows past 1.5× that.
 */
import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { stateDir } from "@batonsh/kernel"

export const DEFAULT_HISTORY_SIZE = 1000

export interface HistoryOptions {
  size?: number
  scope?: "project" | "global"
}

export class InputHistory {
  /** Newest first. */
  private items: string[] | undefined
  private lines = 0

  constructor(
    readonly file: string | undefined,
    readonly size = DEFAULT_HISTORY_SIZE,
  ) {}

  private load(): string[] {
    if (this.items) return this.items
    const out: string[] = []
    if (this.file) {
      try {
        const raw = readFileSync(this.file, "utf8").split("\n")
        for (const l of raw) {
          if (!l.trim()) continue
          this.lines++
          try {
            const v = JSON.parse(l) as { t?: unknown }
            if (typeof v.t === "string" && v.t) out.push(v.t)
          } catch {}
        }
      } catch {}
    }
    // file is oldest first; keep the newest occurrence of each entry
    const seen = new Set<string>()
    const items: string[] = []
    for (let i = out.length - 1; i >= 0 && items.length < this.size; i--) {
      const t = out[i]!
      if (seen.has(t)) continue
      seen.add(t)
      items.push(t)
    }
    this.items = items
    return items
  }

  /** Every entry, newest first, without duplicates. */
  entries(): readonly string[] {
    return this.load()
  }

  get length(): number {
    return this.load().length
  }

  at(i: number): string | undefined {
    return this.load()[i]
  }

  add(text: string): void {
    const t = text.trim()
    if (!t) return
    const items = this.load()
    const dup = items.indexOf(t)
    if (dup === 0) return
    if (dup > 0) items.splice(dup, 1)
    items.unshift(t)
    if (items.length > this.size) items.length = this.size
    if (!this.file) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      if (this.lines + 1 > this.size * 1.5) {
        const body = [...items].reverse().map((x) => JSON.stringify({ t: x, ts: Date.now() }))
        writeFileSync(this.file, `${body.join("\n")}\n`)
        this.lines = body.length
      } else {
        appendFileSync(this.file, `${JSON.stringify({ t, ts: Date.now() })}\n`)
        this.lines++
      }
    } catch {}
  }

  /**
   * Reverse incremental search: the newest entry at index ≥ `from` containing `query`
   * (case-insensitive), or undefined. ctrl+r again searches from `index + 1`.
   */
  search(query: string, from = 0): { index: number; text: string } | undefined {
    const items = this.load()
    const q = query.toLowerCase()
    for (let i = Math.max(0, from); i < items.length; i++) {
      const text = items[i]!
      if (!q || text.toLowerCase().includes(q)) return { index: i, text }
    }
    return undefined
  }
}

/** Where a project's history lives (one file per project root, or one shared file). */
export function historyFile(root: string, scope: "project" | "global" = "project"): string {
  const dir = join(stateDir(), "history")
  if (scope === "global" || !root) return join(dir, "global.jsonl")
  const hash = createHash("sha1").update(root.replace(/\\/g, "/").toLowerCase()).digest("hex").slice(0, 12)
  const name =
    basename(root)
      .replace(/[^\w.-]/g, "_")
      .slice(0, 32) || "project"
  return join(dir, `${name}-${hash}.jsonl`)
}

const cache = new Map<string, InputHistory>()

/** The shared history for a project (same instance for the orchestrator input and peek). */
export function historyFor(root: string, opts: HistoryOptions = {}): InputHistory {
  const file = historyFile(root, opts.scope)
  const size = Math.max(1, opts.size ?? DEFAULT_HISTORY_SIZE)
  const key = `${file}|${size}`
  let h = cache.get(key)
  if (!h) {
    h = new InputHistory(file, size)
    cache.set(key, h)
  }
  return h
}

/**
 * ↑/↓ browsing over a history: remembers the draft you were typing when you started, so
 * ↓ past the newest entry gives it back.
 */
export class HistoryCursor {
  index = -1
  private draft = ""
  constructor(private readonly history: () => Pick<InputHistory, "length" | "at">) {}

  /** Older entry, or undefined when there is none. */
  up(current: string): string | undefined {
    const h = this.history()
    if (this.index + 1 >= h.length) return undefined
    if (this.index < 0) this.draft = current
    this.index++
    return h.at(this.index)
  }

  /** Newer entry; past the newest, the saved draft. undefined when not browsing. */
  down(): string | undefined {
    if (this.index < 0) return undefined
    this.index--
    return this.index < 0 ? this.draft : this.history().at(this.index)
  }

  reset(): void {
    this.index = -1
    this.draft = ""
  }
}

/** The composer's settings under `[ui]`, with defaults (read loosely: older configs lack them). */
export interface ComposerConfig {
  historySize: number
  historyScope: "project" | "global"
  editor: string
  pasteCollapseLines: number
  mentionsExpand: boolean
}

export function composerConfig(ui: unknown): ComposerConfig {
  const u = (ui ?? {}) as Record<string, unknown>
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : d)
  return {
    historySize: Math.max(1, num(u.history_size, DEFAULT_HISTORY_SIZE)),
    historyScope: u.history_scope === "global" ? "global" : "project",
    editor: typeof u.editor === "string" ? u.editor : "",
    pasteCollapseLines: num(u.paste_collapse_lines, 10),
    mentionsExpand: u.mentions_expand === true,
  }
}
