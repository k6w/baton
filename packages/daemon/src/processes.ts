/**
 * `/ps`: what each agent has running. Built on the memory view's sample (the same cached process
 * table and cadence: asking never starts a faster loop), then enriched for just the pids listed:
 * command line, CPU share, start time (one `ps -p` on macOS / Linux, the shared detailed listing
 * on Windows) and listening ports (cached for a while). The agent's own CLI and Baton's processes
 * (this daemon and everything above it) are never listed, so nothing listed is one Baton needs.
 */
import type { AgentProcesses, ProcessesSnapshot, ProcessInfo } from "@batonsh/protocol"
import { ancestry, type CommandRunner, type ProcExtra, readListeningPorts, readPsInfo, runCommand } from "@batonsh/protocol"
import type { Runtime } from "./runtime.ts"

/** Listening ports are re-read at most this often. */
export const PORTS_TTL_MS = 15_000

const portCache = new WeakMap<Runtime, { at: number; ports: Map<number, number[]> }>()

export interface ProcessesDeps {
  platform?: NodeJS.Platform
  run?: CommandRunner
  now?: () => number
  ports?: () => Promise<Map<number, number[]>>
}

export async function listProcesses(rt: Runtime, p: { agent?: string; watch?: boolean }, deps: ProcessesDeps = {}): Promise<ProcessesSnapshot> {
  const platform = deps.platform ?? process.platform
  const now = deps.now ?? Date.now
  // the memory sampler decides when the table is re-read (every 10 s while watched)
  await rt.resources.snapshot(!!p.watch)
  const view = rt.resources.treeView()
  const wanted = p.agent?.replace(/^@/, "").toLowerCase()
  const agents = view.agents.filter((a) => !wanted || a.name.toLowerCase() === wanted || a.agentId.toLowerCase() === wanted)
  if (wanted && !agents.length) throw new Error(`no agent "${p.agent}"`)
  // never Baton's: this process and everything above it
  const baton = ancestry(view.rows)
  const keep = agents.map((a) => ({ a, procs: a.procs.filter((r) => !a.roots.includes(r.pid) && !baton.has(r.pid)) }))
  const pids = keep.flatMap((k) => k.procs.map((r) => r.pid))
  let extra = new Map<number, ProcExtra>()
  let ports = new Map<number, number[]>()
  if (pids.length) {
    const run = deps.run ?? runCommand
    ;[extra, ports] = await Promise.all([
      (async () => {
        try {
          if (platform === "win32") {
            const rows = await rt.procs.details({ paths: true, maxAgeMs: 10_000 })
            return new Map(rows.filter((r) => pids.includes(r.pid)).map((r) => [r.pid, { cmd: r.cmd, started: r.started }] as [number, ProcExtra]))
          }
          return await readPsInfo(pids, run)
        } catch {
          return new Map<number, ProcExtra>()
        }
      })(),
      cachedPorts(rt, platform, run, now, deps.ports),
    ])
  }
  const out: AgentProcesses[] = keep.map(({ a, procs }) => ({
    agentId: a.agentId,
    name: a.name,
    status: a.status,
    cliRss: view.rows.filter((r) => a.roots.includes(r.pid)).reduce((s, r) => s + r.rss, 0),
    procs: procs.map((r): ProcessInfo => {
      const x = extra.get(r.pid)
      const listen = ports.get(r.pid)
      return {
        pid: r.pid,
        ppid: r.ppid,
        name: r.name,
        rss: r.rss,
        ...(x?.cmd ? { cmd: x.cmd } : {}),
        ...(x?.cpu !== undefined ? { cpu: x.cpu } : {}),
        ...(x?.started ? { started: x.started } : {}),
        ...(listen?.length ? { ports: [...listen].sort((m, n) => m - n) } : {}),
      }
    }),
  }))
  return { at: view.at, agents: out, ...(view.error ? { error: view.error } : {}) }
}

async function cachedPorts(
  rt: Runtime,
  platform: NodeJS.Platform,
  run: CommandRunner,
  now: () => number,
  read?: () => Promise<Map<number, number[]>>,
): Promise<Map<number, number[]>> {
  const hit = portCache.get(rt)
  if (hit && now() - hit.at < PORTS_TTL_MS) return hit.ports
  let ports = new Map<number, number[]>()
  try {
    ports = await (read ? read() : readListeningPorts(platform, run))
  } catch {}
  portCache.set(rt, { at: now(), ports })
  return ports
}
