/**
 * Output styles at run time: which style each agent answers in, and getting it to the agent.
 * The style's instructions ride in front of the agent's next prompt (once; a change sends the new
 * text, `off` sends a note to go back to normal), so it applies from the next turn without a restart.
 * Defaults come from `orchestrator.style` (the lead) and `defaults.style` (workers); `/style` overrides one agent.
 */
import { findStyle, listStyles, type OutputStyle, styleCollisions } from "@batonsh/kernel"
import type { AgentRuntime, Runtime } from "./runtime.ts"

interface StyleState {
  /** agentId → style name, or null for "off" (beats the config default). */
  override: Map<string, string | null>
  /** agentId → what that session was last told (a style name, or "" for off). Tied to the session: a new one starts untold. */
  told: Map<string, { session: unknown; name: string }>
}

const states = new WeakMap<Runtime, StyleState>()
const stateOf = (rt: Runtime): StyleState => {
  let s = states.get(rt)
  if (!s) {
    s = { override: new Map(), told: new Map() }
    states.set(rt, s)
  }
  return s
}

/** The style an agent should answer in now, if any (a name the config no longer defines counts as none). */
export function styleFor(rt: Runtime, agent: Pick<AgentRuntime["info"], "agentId" | "isOrchestrator">): OutputStyle | undefined {
  const st = stateOf(rt)
  const name = st.override.has(agent.agentId)
    ? st.override.get(agent.agentId)
    : (agent.isOrchestrator ? rt.config.orchestrator.style : rt.config.defaults.style) || undefined
  return name ? findStyle(rt.config.styles, name) : undefined
}

/** The text that tells an agent its style (or that it ended). */
export function styleNote(style: OutputStyle | undefined): string {
  return style
    ? `[baton] Output style "${style.name}" — answer this way from now on, until told otherwise:\n${style.instructions}`
    : "[baton] Output style off — answer in your usual style again."
}

/**
 * Called for every prompt an agent gets: puts the style note in front of it when the agent's session has not
 * been told its current style (the session keeps it from then on). A restarted, resumed or replaced session
 * is a different session object, so it is told again. No style and never told: the text is unchanged.
 * `rollback` undoes the bookkeeping when the prompt could not be delivered, so the note is not lost.
 */
export function prepareStyle(rt: Runtime, agent: AgentRuntime, text: string): { text: string; rollback: () => void } {
  const st = stateOf(rt)
  const id = agent.info.agentId
  const style = styleFor(rt, agent.info)
  const want = style?.name ?? ""
  const prev = st.told.get(id)
  const have = prev && prev.session === agent.session ? prev.name : ""
  if (want === have) return { text, rollback: () => {} }
  const mine = { session: agent.session, name: want }
  st.told.set(id, mine)
  return {
    text: `${styleNote(style)}\n\n---\n\n${text}`,
    rollback: () => {
      if (st.told.get(id) !== mine) return
      if (prev) st.told.set(id, prev)
      else st.told.delete(id)
    },
  }
}

function listing(rt: Runtime): string {
  const st = stateOf(rt)
  const lead = rt.orchestrator()
  const rows = listStyles(rt.config.styles).map((s) => `${s.name.padEnd(13)} ${s.description}${s.source === "config" ? " · yours" : ""}`)
  const current: string[] = []
  const leadStyle = lead ? styleFor(rt, lead.info)?.name : rt.config.orchestrator.style
  current.push(`lead: ${leadStyle ?? "none"}`)
  for (const a of rt.agents.values()) {
    if (a.info.isOrchestrator || a.closing) continue
    const s = styleFor(rt, a.info)?.name
    if (s || st.override.has(a.info.agentId)) current.push(`${a.info.name}: ${s ?? "none"}`)
  }
  if (rt.config.defaults.style) current.push(`workers (default): ${rt.config.defaults.style}`)
  const clash = styleCollisions(rt.config.styles)
    .map((w) => `\n! ${w}`)
    .join("")
  return `${rows.join("\n")}${clash}\nnow → ${current.join(" · ")}\n/style <name> [agent|all] · /style off [agent|all] · add your own: [styles.<name>] instructions = "…" in the config`
}

/** `/style` (no args or `list`): the styles and who uses which. */
export function styleListing(rt: Runtime): string {
  return listing(rt)
}

/**
 * `/style <name> [agent|all]` · `/style off [agent|all]` · `/style list` (also `/style set <name> …`).
 * Without an agent it is the lead. `all` is every agent now and workers started later.
 */
export function runStyleCommand(rt: Runtime, args: string[]): { routedTo: string[]; output: string } {
  let words = args.filter(Boolean)
  const sub = words[0]?.toLowerCase()
  if (!sub || sub === "list" || sub === "ls") return { routedTo: [], output: listing(rt) }
  if (sub === "set") words = words.slice(1)
  const name = (words[0] ?? "").toLowerCase()
  if (!name) return { routedTo: [], output: listing(rt) }
  const off = name === "off" || name === "none"
  const style = off ? undefined : findStyle(rt.config.styles, name)
  if (!off && !style) {
    const names = listStyles(rt.config.styles).map((s) => s.name)
    throw new Error(`no output style "${name}" (${names.join(", ")}) — define one with [styles.${name}] instructions = "…"`)
  }
  const who = (words[1] ?? "").replace(/^@/, "")
  const st = stateOf(rt)
  const set = (a: AgentRuntime) => {
    st.override.set(a.info.agentId, style?.name ?? null)
    return a.info.name
  }
  const label = style ? `"${style.name}"` : "off"
  if (who.toLowerCase() === "all") {
    const live = [...rt.agents.values()].filter((a) => !a.closing)
    const names = live.map(set)
    // workers and a lead that start later follow too
    rt.config.defaults.style = style?.name
    rt.config.orchestrator.style = style?.name
    return {
      routedTo: names,
      output: `output style ${label} for every agent (${names.length ? names.join(", ") : "none running yet"}) · applies from each one's next turn`,
    }
  }
  if (!who || /^(lead|orchestrator)$/i.test(who)) {
    const lead = rt.orchestrator()
    if (!lead) {
      // before the first prompt: it is the lead's setting for when it starts
      rt.config.orchestrator.style = style?.name
      return { routedTo: [], output: `output style ${label} for the lead · applies from its first turn` }
    }
    return { routedTo: [set(lead)], output: `output style ${label} for the lead (${lead.info.name}) · applies from its next turn` }
  }
  const agent = rt.findAgent(who)
  if (!agent) throw new Error(`no agent "${who}" (/style ${name} lead, or an agent's name, or all)`)
  return { routedTo: [set(agent)], output: `output style ${label} for ${agent.info.name} · applies from its next turn` }
}
