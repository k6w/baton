/**
 * Custom slash commands at run time (files are loaded by the kernel's custom-commands.ts): `/name args` sends
 * the file's prompt to the lead, or to the agent its `agent:` names.
 */
import { BUILTIN_COMMAND_NAMES, type CustomCommand, expandCommand, loadCustomCommands, styleCollisions } from "@batonsh/kernel"
import type { InputResult } from "./input.ts"
import type { Runtime } from "./runtime.ts"

export { BUILTIN_COMMAND_NAMES }

const warned = new WeakSet<Runtime>()

export function customCommands(rt: Runtime) {
  return loadCustomCommands(rt.projectRoot, { reserved: BUILTIN_COMMAND_NAMES })
}

/** Tell the user once per session about files that can't be used (shadowing a built-in, held back, unreadable). */
export function warnCustomCommands(rt: Runtime): void {
  if (warned.has(rt)) return
  warned.add(rt)
  for (const w of styleCollisions(rt.config.styles)) rt.emit({ type: "log", data: { level: "warn", message: `output styles: ${w}` } })
  for (const w of customCommands(rt).warnings) rt.emit({ type: "log", data: { level: "warn", message: `custom commands: ${w}` } })
}

/** `/commands`: what is available and where it came from, plus the warnings. */
export function commandsListing(rt: Runtime): string {
  const { commands, warnings } = customCommands(rt)
  const rows = commands.map(
    (c) =>
      `/${c.name.padEnd(18)} ${c.description || firstLine(c.body)}${c.agent ? ` · to ${c.agent}` : ""} · ${c.source === "claude" ? ".claude/commands" : c.source}`,
  )
  const head = rows.length
    ? rows.join("\n")
    : "no custom commands: put Markdown files in .baton/commands/ (this project) or ~/.config/baton/commands/ (yours); .claude/commands/ is read too"
  return `${head}${warnings.length ? `\n${warnings.map((w) => `! ${w}`).join("\n")}` : ""}`
}

function firstLine(text: string): string {
  const l = text.split("\n").find((x) => x.trim()) ?? ""
  return l.length > 70 ? `${l.slice(0, 69)}…` : l
}

/** Run `/name rest` when it is a custom command; undefined when there is none by that name. */
export async function runCustomCommand(rt: Runtime, name: string, rest: string, opts: { who?: string } = {}): Promise<InputResult | undefined> {
  const cmd: CustomCommand | undefined = customCommands(rt).commands.find((c) => c.name === name)
  if (!cmd) return undefined
  const prompt = expandCommand(cmd, rest)
  if (!cmd.agent) {
    const lead = await rt.ensureOrchestrator()
    const id = await rt.userInput(lead.info.agentId, prompt, { who: opts.who })
    return { routedTo: [lead.info.name], inputIds: [id], command: name, output: `/${name} → ${lead.info.name}` }
  }
  const targets = rt.resolveRecipients(cmd.agent)
  if (!targets.length) throw new Error(`/${name} is for "${cmd.agent}", but no such agent is running (${cmd.path})`)
  const inputIds: string[] = []
  for (const t of targets) inputIds.push(await rt.userInput(t.info.agentId, prompt, { who: opts.who }))
  return { routedTo: targets.map((t) => t.info.name), inputIds, command: name, output: `/${name} → ${targets.map((t) => t.info.name).join(", ")}` }
}
