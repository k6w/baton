/**
 * What a phone (anything talking to the web view) may do. The HTTP API is a fixed allowlist (read the run
 * and its memory, put an idle agent to sleep, answer approvals and questions, send tasks and messages, interrupt / stop agents, merge with a confirm);
 * slash commands typed there are limited to `[remote] commands`.
 */
import type { Runtime } from "./runtime.ts"

export { REMOTE_COMMANDS } from "@batonsh/kernel"

const refuse = (what: string, add: string) =>
  `${what} isn't allowed from a phone. To allow it, add "${add}" to [remote] commands in your config (~/.config/baton/config.toml).`

/** Why switching to `mode` from the web view is refused, if it is: a stricter mode (normal, ask) always passes. */
export function remoteAutonomyRefusal(rt: Runtime, mode: string): string | undefined {
  const allowed = rt.config.remote.commands
  if (mode === "yolo" && !allowed.includes("yolo")) return refuse("Switching to YOLO", "yolo")
  if (mode === "auto" && !allowed.includes("autonomy:any")) return refuse("Switching to auto", "autonomy:any")
  return undefined
}

/** Why a line typed in the web view is refused, if it is (plain messages, @mentions and !interrupts pass). */
export function remoteInputRefusal(rt: Runtime, text: string): string | undefined {
  const t = text.trim()
  if (!t.startsWith("/")) return undefined
  const [cmdRaw, ...args] = t.slice(1).split(/\s+/)
  const cmd = (cmdRaw ?? "").toLowerCase()
  const allowed = rt.config.remote.commands
  if (cmd === "yolo") return refuse("/yolo", "yolo")
  if (!allowed.includes(cmd)) return refuse(`/${cmd || "?"}`, cmd || "?")
  if (cmd === "autonomy") return args[0] ? remoteAutonomyRefusal(rt, args[0].toLowerCase()) : undefined
  if (cmd === "spawn" && !allowed.includes("spawn:any")) {
    // a raw adapter (claude, codex, …) is the user's call; their own roles and [agents.x] profiles are fine
    const raw = args.find((a) => !rt.config.agents[a] && !!rt.registry.get(a))
    if (raw) return refuse(`/spawn ${raw} (an adapter, not one of your profiles)`, "spawn:any")
  }
  return undefined
}
