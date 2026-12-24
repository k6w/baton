/**
 * Keymap: every action is a command id; bindings are data. Users override any binding in
 * config (`[keys] "pane.zoom" = ["z", "enter"]`). The help overlay and the command palette
 * are generated from this registry.
 */

export type KeyContext = "global" | "input" | "grid" | "zoom" | "overlay"

export interface CommandDef {
  id: string
  title: string
  /** Where the binding is active. "global" fires everywhere (only modifier keys while typing). */
  context: KeyContext
  keys: string[]
  /** Hidden from the palette (navigation primitives). */
  hidden?: boolean
}

export const DEFAULT_COMMANDS: CommandDef[] = [
  { id: "app.palette", title: "Command palette", context: "global", keys: ["ctrl+p", "ctrl+k"] },
  { id: "app.help", title: "Keyboard shortcuts", context: "grid", keys: ["?"] },
  { id: "app.help", title: "Keyboard shortcuts", context: "global", keys: ["f1"], hidden: true },
  { id: "app.quit", title: "Quit and stop all agents (press twice)", context: "global", keys: ["ctrl+c"] },
  { id: "app.shutdown", title: "Quit and stop all agents", context: "global", keys: ["ctrl+q"] },
  { id: "inbox.open", title: "Inbox: everything that needs you", context: "global", keys: ["ctrl+a"] },
  { id: "attention.next", title: "Jump to the next thing that needs you", context: "global", keys: ["ctrl+n"] },
  { id: "approvals.allow", title: "Review the oldest approval request", context: "global", keys: ["ctrl+y"] },
  { id: "settings.open", title: "Settings…", context: "global", keys: ["ctrl+s", "f2"] },
  { id: "compare.open", title: "Compare candidates (best-of-N) and pick a winner", context: "global", keys: [] },
  { id: "history.open", title: "History: past runs — resume or export", context: "global", keys: ["ctrl+r"] },
  { id: "costs.open", title: "Costs: spend per agent and vendor, budgets", context: "global", keys: ["ctrl+e"] },
  { id: "guide.open", title: "Guide: short lessons on how Baton works", context: "global", keys: [] },
  { id: "recipes.open", title: "Recipes: proven multi-agent workflows", context: "global", keys: [] },
  { id: "welcome.open", title: "Welcome screen", context: "global", keys: [] },
  { id: "theme.pick", title: "Choose theme…", context: "global", keys: ["ctrl+t"] },
  { id: "changes.open", title: "Changes: review, diff and merge worker branches", context: "global", keys: ["ctrl+d"] },
  { id: "tasks.open", title: "Task plan", context: "global", keys: ["ctrl+g"] },
  { id: "pane.diff", title: "Show focused agent's diff", context: "grid", keys: ["d"] },
  { id: "layout.cycle", title: "Cycle layout (grid / list / focus / swarm / wide)", context: "global", keys: ["ctrl+l"] },
  { id: "layout.preset", title: "Cycle layout preset (default / review / watch / focus / yours)", context: "global", keys: ["alt+p"] },
  { id: "layout.pick", title: "Choose layout preset…", context: "global", keys: [] },
  { id: "focus.next", title: "Focus next pane", context: "global", keys: ["tab"] },
  { id: "focus.prev", title: "Focus previous pane", context: "global", keys: ["shift+tab"] },
  { id: "autonomy.cycle", title: "Autonomy: cycle normal → auto → YOLO → ask (every agent)", context: "input", keys: ["shift+tab"] },
  { id: "autonomy.yolo", title: "Autonomy: toggle YOLO for every agent", context: "global", keys: [] },
  { id: "focus.toggle", title: "Focus mode: hold everything but approvals and errors (25 min)", context: "global", keys: [] },
  { id: "scores.open", title: "Track record: who delivers what in this project", context: "global", keys: [] },
  { id: "web.open", title: "Phone & web: follow and approve from a browser (QR code)", context: "global", keys: [] },
  { id: "style.pick", title: "Choose style (shapes: frames, status bar, background)…", context: "global", keys: [] },
  { id: "toggle.background", title: "Toggle background: theme / terminal", context: "global", keys: [] },
  { id: "focus.input", title: "Focus input", context: "grid", keys: ["escape", "i", "/", "@"] },
  { id: "grid.left", title: "Move left", context: "grid", keys: ["left", "h"], hidden: true },
  { id: "grid.right", title: "Move right", context: "grid", keys: ["right", "l"], hidden: true },
  { id: "grid.up", title: "Move up", context: "grid", keys: ["up", "k"], hidden: true },
  { id: "grid.down", title: "Move down", context: "grid", keys: ["down", "j"], hidden: true },
  { id: "grid.pageDown", title: "Next page of agents", context: "global", keys: ["pagedown"] },
  { id: "grid.pageUp", title: "Previous page of agents", context: "global", keys: ["pageup"] },
  { id: "pane.peek", title: "Peek at focused agent (and reply)", context: "grid", keys: ["space"] },
  { id: "pane.zoom", title: "Zoom focused agent", context: "grid", keys: ["z", "enter", "return"] },
  { id: "pane.message", title: "Message focused agent", context: "grid", keys: ["m"] },
  { id: "pane.copyPath", title: "Copy focused agent's worktree path", context: "grid", keys: ["o"] },
  { id: "pane.interrupt", title: "Interrupt focused agent", context: "grid", keys: ["x"] },
  { id: "pane.kill", title: "Kill focused agent", context: "grid", keys: ["shift+x"] },
  { id: "zoom.close", title: "Close zoom", context: "zoom", keys: ["escape", "q", "z"] },
  { id: "zoom.search", title: "Search this agent's history", context: "zoom", keys: ["/"] },
  { id: "zoom.next", title: "Next search match", context: "zoom", keys: ["n"], hidden: true },
  { id: "zoom.prev", title: "Previous search match", context: "zoom", keys: ["shift+n"], hidden: true },
  { id: "zoom.top", title: "Scroll to top", context: "zoom", keys: ["g", "home"], hidden: true },
  { id: "zoom.bottom", title: "Scroll to bottom", context: "zoom", keys: ["shift+g", "end"], hidden: true },
  { id: "zoom.copy", title: "Copy the agent's last message", context: "zoom", keys: ["y"] },
  { id: "zoom.copyAll", title: "Copy the whole transcript", context: "zoom", keys: ["shift+y"] },
  { id: "zoom.save", title: "Save the transcript to .baton/transcripts", context: "zoom", keys: ["w"] },
  { id: "input.historySearch", title: "Search your message history", context: "input", keys: ["ctrl+r"] },
  { id: "input.editor", title: "Edit the message in your $EDITOR", context: "input", keys: ["ctrl+g"] },
  { id: "input.stash", title: "Stash the draft (again to restore it)", context: "input", keys: ["ctrl+s"] },
  { id: "input.undoClear", title: "Bring back the draft you just cleared", context: "input", keys: ["ctrl+z"] },
  { id: "input.dictate", title: "Dictate: speak, and the text goes into the message box", context: "input", keys: ["alt+v", "f8", "ctrl+f"] },
  // run by the message box itself (ui/MessageInput.tsx), so not in the palette
  { id: "input.pasteImage", title: "Paste the clipboard's image (as an [image] chip)", context: "input", keys: ["ctrl+v"], hidden: true },
  { id: "zoom.toggleTool", title: "Expand / collapse the selected tool call", context: "zoom", keys: ["enter"] },
  { id: "zoom.nextTool", title: "Select the next tool call", context: "zoom", keys: ["]"] },
  { id: "zoom.prevTool", title: "Select the previous tool call", context: "zoom", keys: ["["] },
  { id: "zoom.expandAll", title: "Expand / collapse every tool call", context: "zoom", keys: ["e"] },
  { id: "orch.interrupt", title: "Interrupt orchestrator / everyone", context: "input", keys: ["escape"] },
  { id: "toggle.bus", title: "Toggle bus pane", context: "global", keys: ["ctrl+b"] },
  { id: "view.verbose", title: "Verbose transcripts: thoughts, full tool output (toggle)", context: "global", keys: ["ctrl+o"] },
  { id: "view.todos", title: "Every agent's todo list", context: "global", keys: ["alt+t"] },
  { id: "toggle.thoughts", title: "Toggle agent thoughts", context: "global", keys: [] },
  { id: "toggle.streamer", title: "Streamer mode: mask secrets, emails, IPs and paths on screen (toggle)", context: "global", keys: [] },
  { id: "timeline.open", title: "Team timeline: who did what, when (scrub, open replay there)", context: "global", keys: ["alt+l"] },
  { id: "talk.open", title: "Conversations between agents (reply times, unanswered requests)", context: "global", keys: ["alt+c"] },
  { id: "talk.open", title: "Conversations of the focused agent", context: "grid", keys: ["b"], hidden: true },
  { id: "result.open", title: "Open the newest worker result in full (the focused worker's, if one is focused)", context: "global", keys: ["alt+o"] },
  { id: "radar.open", title: "Conflict radar: who touches which files, where worktrees collide", context: "global", keys: ["alt+r"] },
  { id: "btw.open", title: "Reopen the last /btw side answer", context: "global", keys: ["alt+b"] },
  { id: "plandoc.open", title: "The team's PLAN: the living doc every agent reads (e edits it)", context: "global", keys: ["alt+n"] },
  { id: "mem.open", title: "Memory: RAM per agent and its processes (sleep, end, stop)", context: "global", keys: ["alt+m"] },
  { id: "ps.open", title: "Processes: what each agent has running (end one)", context: "global", keys: [] },
  { id: "zoom.processes", title: "This agent's running processes (end one)", context: "zoom", keys: ["p"] },
  { id: "pane.takeover", title: "Take the wheel: drive the focused worker in its own CLI", context: "grid", keys: ["shift+t"] },
  { id: "digest.open", title: "While you were away: what happened in the last 30 min", context: "global", keys: [] },
  { id: "toggle.icons", title: "Cycle icon style (logo / nerd / unicode / ascii)", context: "global", keys: [] },
  { id: "toggle.border", title: "Cycle border style", context: "global", keys: [] },
  { id: "toggle.look", title: "Toggle native / unified look", context: "global", keys: [] },
  { id: "toggle.density", title: "Toggle compact density", context: "global", keys: [] },
  { id: "toggle.animations", title: "Toggle animations", context: "global", keys: [] },
]

export interface KeyLike {
  name: string
  ctrl?: boolean
  meta?: boolean
  shift?: boolean
  option?: boolean
  sequence?: string
}

// ── the Mac's option key ──

/** Not under `bun test`, whose expectations are the same on every OS (tests of this turn it on with `setMacKeys`). */
let mac = process.platform === "darwin" && process.env.NODE_ENV !== "test"
export function setMacKeys(on: boolean): void {
  mac = on
}

/** Key names in text the user reads: a Mac's keyboard says option where others say alt. */
export function keyText(text: string): string {
  return mac ? text.replace(/\balt\+/g, "option+") : text
}

/**
 * What option+letter types on a Mac (US and most European layouts) unless the terminal is told to send it as a key.
 * option+n is missing: it only starts an accent, so nothing arrives.
 */
const OPTION_TYPES: Record<string, string> = { "√": "v", "◊": "v", "∫": "b", "†": "t", "¬": "l", π: "p", "®": "r", µ: "m", ç: "c", ø: "o" }
/** Typed for real too: ® and µ only count as shortcuts in an empty message box, ç, ø and π (French, Danish, Greek…) never in one. */
const ALSO_TEXT = "®µ"
const LETTERS = "çøπ"

/** `typing`: what is in the message box, or undefined when no text box has the keyboard. */
export function fromOption(k: KeyLike, typing: string | undefined): KeyLike {
  const ch = k.name || k.sequence || ""
  const letter = mac && !k.ctrl ? OPTION_TYPES[ch] : undefined
  if (!letter) return k
  // with alt reported as well, it was certainly the option key
  if (!k.meta && !k.option && typing !== undefined && (LETTERS.includes(ch) || (typing && ALSO_TEXT.includes(ch)))) return k
  return { name: letter, meta: true }
}

/** Canonical key string: "ctrl+shift+p", "?", "escape", "shift+tab". */
export function keyString(k: KeyLike): string {
  let name = (k.name || k.sequence || "").toLowerCase()
  if (name === "return") name = "enter"
  if (name === "esc") name = "escape"
  // printable symbols arrive with their character in sequence
  if (!k.name && k.sequence) name = k.sequence
  const mods: string[] = []
  if (k.ctrl) mods.push("ctrl")
  if (k.meta || k.option) mods.push("alt")
  // shift is implied for symbols like "?" / "@"
  if (k.shift && /^[a-z0-9]$|^(tab|enter|left|right|up|down|pageup|pagedown|home|end|space|backspace|delete)$/.test(name)) mods.push("shift")
  return [...mods, name].join("+")
}

/** Returned by `resolve` when a key starts a chord (leader key): wait for the next key. */
export const CHORD_PENDING = "chord.pending"

/** Canonical binding: lower case, alt for cmd/meta/option, "<leader>" replaced by the leader key. */
export function normalizeBinding(b: string, leader?: string): string {
  return b
    .trim()
    .split(/\s+/)
    .map((part) =>
      part === "<leader>"
        ? (leader ?? part)
        : part
            .toLowerCase()
            .replace(/\bcmd\b|\bmeta\b|\boption\b/g, "alt")
            .replace(/\besc\b/g, "escape")
            .replace(/\breturn\b/g, "enter"),
    )
    .join(" ")
}

export interface KeymapOptions {
  /** Leader key for chords: with leader "ctrl+x", the binding "<leader> m" is ctrl+x then m. Empty = no leader. */
  leader?: string
  /** How long a started chord waits for its second key (ms). */
  chordTimeoutMs?: number
}

export class Keymap {
  private byContext = new Map<KeyContext, Map<string, string>>()
  /** First keys of chords, per context. */
  private prefixes = new Map<KeyContext, Set<string>>()
  readonly commands: CommandDef[]
  readonly leader: string | undefined
  private chordTimeoutMs: number
  private pendingKey: string | undefined
  private pendingAt = 0

  constructor(overrides: Record<string, string | string[]> = {}, opts: KeymapOptions = {}) {
    this.leader = opts.leader?.trim() ? normalizeBinding(opts.leader) : undefined
    this.chordTimeoutMs = opts.chordTimeoutMs ?? 1500
    this.commands = DEFAULT_COMMANDS.map((c) => {
      const o = overrides[c.id]
      return o === undefined ? c : { ...c, keys: Array.isArray(o) ? o : [o] }
    })
    for (const c of this.commands) {
      let m = this.byContext.get(c.context)
      if (!m) {
        m = new Map()
        this.byContext.set(c.context, m)
      }
      for (const k of c.keys) {
        const b = normalizeBinding(k, this.leader)
        // "<leader> m" while no leader is set: unusable, skipped
        if (b.includes("<leader>")) continue
        m.set(b, c.id)
        const parts = b.split(" ")
        if (parts.length > 1) {
          let p = this.prefixes.get(c.context)
          if (!p) {
            p = new Set()
            this.prefixes.set(c.context, p)
          }
          p.add(parts[0]!)
        }
      }
    }
  }

  /** The first key of a chord in progress ("ctrl+x"), or undefined. */
  get pending(): string | undefined {
    if (this.pendingKey && Date.now() - this.pendingAt > this.chordTimeoutMs) this.pendingKey = undefined
    return this.pendingKey
  }

  cancelChord(): void {
    this.pendingKey = undefined
  }

  /**
   * Resolve a key in the given contexts (first match wins). A key that starts a chord returns
   * CHORD_PENDING; the next key completes it, or cancels it when nothing matches.
   */
  resolve(key: KeyLike, contexts: KeyContext[]): string | undefined {
    const ks = keyString(key)
    const first = this.pending
    if (first) {
      this.pendingKey = undefined
      const chord = `${first} ${ks}`
      for (const ctx of contexts) {
        const id = this.byContext.get(ctx)?.get(chord)
        if (id) return id
      }
      return undefined
    }
    for (const ctx of contexts) {
      if (this.prefixes.get(ctx)?.has(ks)) {
        this.pendingKey = ks
        this.pendingAt = Date.now()
        return CHORD_PENDING
      }
      const id = this.byContext.get(ctx)?.get(ks)
      if (id) return id
    }
    return undefined
  }

  /** Whether a key does something (or starts a chord) in these contexts. */
  has(key: KeyLike, contexts: KeyContext[]): boolean {
    const ks = keyString(key)
    return contexts.some((ctx) => this.byContext.get(ctx)?.has(ks) || this.prefixes.get(ctx)?.has(ks))
  }

  keysFor(id: string): string[] {
    return this.commands.find((c) => c.id === id)?.keys ?? []
  }

  /** How a binding reads: "<leader> m" with leader ctrl+x → "ctrl+x m"; on a Mac alt+v → "option+v". */
  display(binding: string): string {
    return keyText(normalizeBinding(binding, this.leader))
  }

  /** Other commands that a key already triggers where `context` is active. */
  usedBy(binding: string, context: KeyContext, exceptId?: string): string[] {
    const b = normalizeBinding(binding, this.leader)
    const ctxs: KeyContext[] = context === "global" ? ["global", "input", "grid", "zoom"] : [context, "global"]
    return [
      ...new Set(
        this.commands
          .filter((c) => c.id !== exceptId && ctxs.includes(c.context) && c.keys.some((k) => normalizeBinding(k, this.leader) === b))
          .map((c) => c.id),
      ),
    ]
  }

  /** Bindings that collide inside the same context (shown in the help overlay). */
  conflicts(): string[] {
    const out: string[] = []
    for (const ctx of new Set(this.commands.map((c) => c.context))) {
      const seen = new Map<string, string>()
      for (const c of this.commands.filter((x) => x.context === ctx)) {
        for (const k of c.keys.map((x) => normalizeBinding(x, this.leader))) {
          const prev = seen.get(k)
          if (prev && prev !== c.id) out.push(`${k} (${ctx}): ${prev} vs ${c.id}`)
          seen.set(k, c.id)
        }
      }
    }
    return out
  }
}
