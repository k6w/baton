/**
 * Per-process details for the process view (`/ps`): command line, CPU share, start time of a
 * handful of pids, in one `ps` call (macOS, Linux). Windows has no `ps`: the shared
 * detailed listing (ProcessSampler.details) supplies command and start time there.
 */
import type { CommandRunner } from "./procsweep.ts"

export interface ProcExtra {
  cmd?: string
  /** CPU share since the process started, percent. */
  cpu?: number
  /** Start time, ms since the epoch. */
  started?: number
}

/** `ps -ww -o pid=,pcpu=,lstart=,command=` ("  12  0.5 Sun Nov 29 10:00:00 2026 node x"). */
export function parsePsInfo(text: string): Map<number, ProcExtra> {
  const out = new Map<number, ProcExtra>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+([\d.,]+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    const started = Date.parse(m[3] as string)
    const cpu = Number((m[2] as string).replace(",", "."))
    out.set(Number(m[1]), {
      ...(m[4] ? { cmd: m[4] } : {}),
      ...(Number.isFinite(cpu) ? { cpu } : {}),
      ...(Number.isFinite(started) ? { started } : {}),
    })
  }
  return out
}

/** Details of exactly these pids (empty when `ps` can't be run). */
export async function readPsInfo(pids: number[], run: CommandRunner): Promise<Map<number, ProcExtra>> {
  if (!pids.length) return new Map()
  // lstart prints English day and month names under the default locale; others just lose the start time
  return parsePsInfo(await run(["ps", "-ww", "-p", pids.join(","), "-o", "pid=,pcpu=,lstart=,command="]))
}
