/** What the web app's spawn dialog and history page read and do: the catalog of agents, spawning, past runs. */
import { listRunSummaries, resumeRun, setRunMeta } from "./history.ts"
import { startNewChat, unmergedAgents } from "./newchat.ts"
import type { Runtime } from "./runtime.ts"
import { logoFor } from "./web-assets.ts"

/** Plumbing adapters nobody picks by name (mock is the demo's). */
const HIDDEN = new Set(["mock", "mock-acp", "exec", "acp", "a2a"])

export interface CatalogAdapter {
  id: string
  name: string
  logo: string
  installed: boolean
  models: { id: string; name: string }[]
  efforts?: string[]
  /** One of your `[agents.x]` profiles rather than an adapter. */
  profile?: true
}

export async function catalog(rt: Runtime): Promise<{ adapters: CatalogAdapter[]; roles: { id: string; name: string; description: string }[] }> {
  const detected = await rt.registry.detectAll()
  const adapters: CatalogAdapter[] = []
  for (const d of detected) {
    if (HIDDEN.has(d.id)) continue
    // one at a time: listing models starts the agent's CLI
    const m = d.installed ? await rt.registry.modelInfo(d.id).catch(() => undefined) : undefined
    const efforts = rt.registry.get(d.id)?.capabilities().efforts
    adapters.push({
      id: d.id,
      name: d.displayName,
      logo: logoFor(d.id),
      installed: d.installed,
      models: (m?.models ?? []).map((id) => ({ id, name: m?.details.find((x) => x.id === id)?.displayName ?? id })),
      ...(efforts?.length ? { efforts } : {}),
    })
  }
  for (const [id, p] of Object.entries(rt.config.agents)) {
    if (adapters.some((a) => a.id === id)) continue
    const base = adapters.find((a) => a.id === p.adapter)
    adapters.push({ ...(base ?? { logo: logoFor(p.adapter), installed: true, models: [] }), id, name: id, profile: true })
  }
  adapters.sort((a, b) => Number(b.installed) - Number(a.installed))
  const roles = [...rt.roles().values()].map((r) => ({ id: r.name, name: r.name, description: r.description }))
  return { adapters, roles }
}

export interface SpawnRequest {
  adapter?: string
  role?: string
  model?: string
  effort?: string
  count: number
  task?: string
  label?: string
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined)

export function spawnRequest(body: Record<string, unknown>): SpawnRequest {
  return {
    adapter: str(body.adapter),
    role: str(body.role)?.toLowerCase(),
    model: str(body.model),
    effort: str(body.effort),
    count: Math.min(16, Math.max(1, Math.floor(Number(body.count) || 1))),
    task: str(body.task),
    label: str(body.label),
  }
}

/** Why this spawn is refused without full control: the same line /spawn draws (roles and your profiles only). */
export function spawnRefusal(rt: Runtime, s: SpawnRequest): string | undefined {
  const allowed = rt.config.remote.commands
  const no = (what: string, add: string) =>
    `${what} isn't allowed from this device. To allow it, add "${add}" to [remote] commands in your config (~/.config/baton/config.toml).`
  if (!allowed.includes("spawn")) return no("/spawn", "spawn")
  if (s.adapter && !rt.config.agents[s.adapter] && !allowed.includes("spawn:any"))
    return no(`Spawning ${s.adapter} (an adapter, not one of your profiles)`, "spawn:any")
  if (s.model && !allowed.includes("model")) return no("Choosing a model", "model")
  if (s.effort && !allowed.includes("effort")) return no("Choosing an effort level", "effort")
  return undefined
}

export async function spawnFromWeb(rt: Runtime, s: SpawnRequest, who?: string) {
  if (s.adapter && !rt.config.agents[s.adapter] && !rt.registry.get(s.adapter)) throw new Error(`unknown adapter "${s.adapter}"`)
  if (s.role && !rt.roles().has(s.role)) throw new Error(`unknown role "${s.role}"`)
  const agents: { agentId: string; name: string }[] = []
  try {
    for (let i = 0; i < s.count; i++) {
      const a = await rt.spawn({
        adapter: s.adapter ?? "",
        ...(s.role ? { role: s.role } : {}),
        ...(s.model ? { model: s.model } : {}),
        ...(s.effort ? { effort: s.effort } : {}),
        label: s.label ?? s.role,
      })
      agents.push({ agentId: a.agentId, name: a.name })
      if (s.task) await rt.userInput(a.agentId, s.task, { who })
    }
  } catch (e) {
    if (!agents.length) throw e
    // some did start (the agent limit, low memory): say which, so nobody spawns them twice
    const why = e instanceof Error ? e.message : String(e)
    return { ok: false, error: `started ${agents.map((a) => a.name).join(", ")}, then: ${why}`, agents }
  }
  return { ok: true, agents }
}

/** Past runs, pinned first. `q` searches titles, names and agent names of the latest 500 (and pinned) runs. */
export function webRuns(rt: Runtime, limit: number, q: string) {
  const want = q.trim().toLowerCase()
  const max = Math.min(500, Math.max(1, Math.floor(limit) || 30))
  const all = listRunSummaries(rt, want ? 500 : max)
  const hits = want ? all.filter((r) => [r.name, r.title, ...(r.agentNames ?? [])].some((s) => s?.toLowerCase().includes(want))) : all
  return {
    runs: hits.slice(0, max).map((r) => ({
      runId: r.runId,
      title: r.title,
      ...(r.name ? { name: r.name } : {}),
      startedAt: r.startedAt,
      agents: r.agents,
      added: r.added,
      removed: r.removed,
      current: !!r.current,
      ...(r.pinned ? { pinned: true } : {}),
      ...(r.unfinished ? { unfinished: true } : {}),
    })),
  }
}

/** Switching runs under agents that are mid-turn asks first: the page resends with `force`. */
function working(rt: Runtime) {
  const busy = [...rt.agents.values()].filter((a) => a.busy && !a.closing).map((a) => a.info.name)
  return busy.length ? { ok: false, needsForce: true, error: `${busy.join(", ")} ${busy.length === 1 ? "is" : "are"} still working.` } : undefined
}

export async function resumeFromWeb(rt: Runtime, runId: string, force: boolean) {
  if (runId === rt.runId) return { ok: true, agents: [] }
  const ask = force ? undefined : working(rt)
  if (ask) return ask
  return { ok: true, agents: await resumeRun(rt, runId, { force }) }
}

export async function newFromWeb(rt: Runtime, force: boolean) {
  const ask = force ? undefined : working(rt)
  if (ask) return ask
  const unmerged = unmergedAgents(rt)
  const output = await startNewChat(rt, force)
  // unmerged work stopped it: say so, so the page can offer force
  if (!force && unmerged.length && output.includes("/new force")) return { ok: false, error: output, needsForce: true }
  return { ok: true, output }
}

export const renameRun = (rt: Runtime, runId: string, name: string) => {
  setRunMeta(rt, runId, { name })
  return { ok: true }
}
export const pinRun = (rt: Runtime, runId: string, pinned: boolean) => {
  setRunMeta(rt, runId, { pinned })
  return { ok: true }
}
