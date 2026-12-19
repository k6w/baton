/**
 * Process trees for the memory view: one process table per sample (a single OS call for every
 * agent at once), parsed per OS into rows, then each agent's tree assembled from the pids its
 * session started plus every descendant.
 */
import { readdirSync, readFileSync } from "node:fs"

export interface ProcRow {
  pid: number
  ppid: number
  /** Resident memory in bytes (Windows: working set). */
  rss: number
  /** Executable name without directory or `.exe`. */
  name: string
}

export interface ProcTree {
  /** Sum of `rss` over every process in the tree. */
  rss: number
  /** Every process in the tree, biggest first. */
  procs: ProcRow[]
}

/** `C:\\x\\node.exe` / `/usr/bin/node` → `node`. */
export function procName(raw: string): string {
  const base = raw.trim().split(/[\\/]/).pop() ?? ""
  return base.replace(/\.exe$/i, "")
}

/**
 * Windows rows, one per line: `pid<TAB>ppid<TAB>workingSetBytes<TAB>name` (what
 * {@link WINDOWS_PROC_SCRIPT} prints from Win32_Process).
 */
export function parseWindowsProcs(text: string): ProcRow[] {
  const rows: ProcRow[] = []
  for (const line of text.split(/\r?\n/)) {
    const [pid, ppid, rss, ...name] = line.split("\t")
    const row = { pid: Number(pid), ppid: Number(ppid), rss: Number(rss), name: procName(name.join("\t")) }
    if (row.pid > 0 && Number.isFinite(row.ppid) && Number.isFinite(row.rss)) rows.push(row)
  }
  return rows
}

/** One `/proc/<pid>/stat` line → a row (`rss` there is in pages). */
export function parseProcStat(text: string, pageSize = 4096): ProcRow | undefined {
  const open = text.indexOf("(")
  const close = text.lastIndexOf(")")
  if (open < 0 || close < open) return undefined
  const pid = Number(text.slice(0, open).trim())
  const name = text.slice(open + 1, close)
  // after the name: state(3) ppid(4) … rss(24)
  const f = text
    .slice(close + 1)
    .trim()
    .split(/\s+/)
  const ppid = Number(f[1])
  const rss = Number(f[21])
  if (!(pid > 0) || !Number.isFinite(ppid) || !Number.isFinite(rss)) return undefined
  return { pid, ppid, rss: rss * pageSize, name: procName(name) }
}

/** `ps -axo pid=,ppid=,rss=,comm=` (rss in KiB; comm may be a path with spaces). */
export function parsePs(text: string): ProcRow[] {
  const rows: ProcRow[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]) * 1024, name: procName(m[4] as string) })
  }
  return rows
}

/**
 * Each agent's tree: its root pids plus every descendant. A process belongs to the first agent
 * that reaches it (a pid can't count twice); cycles (pid reuse on Windows) are cut.
 */
export function buildTrees(rows: ProcRow[], roots: Map<string, number[]>): Map<string, ProcTree> {
  const byPid = new Map<number, ProcRow>()
  const children = new Map<number, ProcRow[]>()
  for (const r of rows) byPid.set(r.pid, r)
  for (const r of rows) {
    if (r.ppid === r.pid) continue
    const list = children.get(r.ppid)
    if (list) list.push(r)
    else children.set(r.ppid, [r])
  }
  const taken = new Set<number>()
  const out = new Map<string, ProcTree>()
  for (const [id, pids] of roots) {
    const procs: ProcRow[] = []
    const stack = pids.map((p) => byPid.get(p)).filter((r): r is ProcRow => !!r)
    while (stack.length) {
      const r = stack.pop() as ProcRow
      if (taken.has(r.pid)) continue
      taken.add(r.pid)
      procs.push(r)
      for (const c of children.get(r.pid) ?? []) if (!taken.has(c.pid)) stack.push(c)
    }
    procs.sort((a, b) => b.rss - a.rss || a.pid - b.pid)
    out.set(id, { rss: procs.reduce((s, p) => s + p.rss, 0), procs })
  }
  return out
}

/** Every process in one PowerShell call: CIM's Win32_Process (wmic is gone from recent Windows). */
export const WINDOWS_PROC_SCRIPT =
  'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,Name | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.WorkingSetSize)`t$($_.Name)" }'

/** The process table of this machine right now (one OS call; empty when it can't be read). */
export async function readProcessTable(platform: NodeJS.Platform = process.platform, run?: (cmd: string[]) => Promise<string>): Promise<ProcRow[]> {
  if (platform === "linux") {
    const rows: ProcRow[] = []
    for (const d of readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue
      try {
        const r = parseProcStat(readFileSync(`/proc/${d}/stat`, "utf8"))
        if (r) rows.push(r)
      } catch {}
    }
    return rows
  }
  const cmd =
    platform === "win32"
      ? ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_PROC_SCRIPT]
      : ["ps", "-axo", "pid=,ppid=,rss=,comm="]
  try {
    let text: string
    if (run) text = await run(cmd)
    else {
      const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", stdin: "ignore", windowsHide: true })
      const timer = setTimeout(() => p.kill(), 15_000)
      text = await new Response(p.stdout).text()
      await p.exited
      clearTimeout(timer)
    }
    return platform === "win32" ? parseWindowsProcs(text) : parsePs(text)
  } catch {
    return []
  }
}
