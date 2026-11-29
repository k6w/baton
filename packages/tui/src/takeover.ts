/**
 * Take the wheel: hand a worker's live session to the user in its own CLI (in the worker's
 * worktree), then give it back to Baton. Baton parks the worker first (`agent.takeover`: its
 * session is closed and nothing wakes it), so the CLI is the only thing driving the session;
 * `agent.handback` lets Baton resume it, picking up whatever the user did.
 *
 * Two ways to show the CLI:
 * - embedded (default): a PTY (Bun's `terminal` spawn option, ConPTY on Windows) rendered in an
 *   EmbeddedTerminalRenderable inside Baton; ctrl+] hands back.
 * - attach: Baton's renderer is suspended and the CLI gets the real terminal (as the external
 *   editor does); quitting the CLI hands back.
 */

export interface TakeoverTarget {
  adapter: string
  /** Native session id (`agent.session`). */
  sessionId?: string
  cwd: string
  name: string
}

export interface TakeoverCommand {
  argv: string[]
  cwd: string
}

/**
 * CLI that resumes a session, per adapter (flags checked against claude 2.1, codex 0.172, opencode 1.18 --help).
 * `claude --resume <id>` keeps the session id (only --fork-session makes a new one), so hand-back resumes what the user did.
 */
const RESUME: Record<string, (id: string) => string[]> = {
  claude: (id) => ["claude", "--resume", id],
  codex: (id) => ["codex", "resume", id],
  opencode: (id) => ["opencode", "--session", id],
}

/** Adapters whose sessions some CLI can resume. */
export const TAKEOVER_ADAPTERS = Object.keys(RESUME)

/** The command that opens `t`'s session in its own CLI, or why it can't be done. */
export function takeoverCommand(t: TakeoverTarget, opts: { binary?: string } = {}): TakeoverCommand | { error: string } {
  const make = RESUME[t.adapter]
  if (!make) return { error: `${t.name} runs on ${t.adapter}, which has no CLI to take over (supported: ${TAKEOVER_ADAPTERS.join(", ")})` }
  if (!t.sessionId) return { error: `${t.name} has no session to resume yet (it hasn't started a turn)` }
  const argv = make(t.sessionId)
  if (opts.binary?.trim()) argv[0] = opts.binary.trim()
  return { argv, cwd: t.cwd }
}

/** How the CLI is shown (`ui.takeover`: "embedded" | "attach"; anything else = embedded). */
export function takeoverMode(ui: unknown): "embedded" | "attach" {
  const v = ui && typeof ui === "object" ? (ui as Record<string, unknown>).takeover : undefined
  return v === "attach" ? "attach" : "embedded"
}

/** ctrl+] (GS, 0x1d): the hand-back key inside the embedded terminal. */
export const HANDBACK_BYTE = 0x1d

/** Whether raw input bytes contain the hand-back key. */
export function isHandback(bytes: Uint8Array): boolean {
  return bytes.includes(HANDBACK_BYTE)
}

/** Terminal size for the embedded pane: the screen minus Baton's title and hint rows. */
export function paneSize(width: number, height: number): { cols: number; rows: number } {
  return { cols: Math.max(20, width - 2), rows: Math.max(5, height - 4) }
}
