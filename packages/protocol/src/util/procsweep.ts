/**
 * Programs an agent left running: what is still alive once its process tree has been ended.
 * Found three ways — the agent's Windows Job Object (detached programs stay members), the
 * BATON_AGENT_ID marker every agent process inherits (readable on Linux), and a sweep for
 * processes working inside the agent's own worktree (cwd, or paths on their command line) —
 * plus the TCP ports they listen on (dev servers). Parsers are pure (fixtures in tests); the
 * readers make one OS call each.
 */
import { readdirSync, readFileSync, readlinkSync } from "node:fs"
import { type ProcRow, parseProcStat, procName } from "./proctree.ts"

/** A process-table row with what the sweep needs (each field only where the OS gives it). */
export interface ProcDetail extends ProcRow {
  /** Start time, ms since the epoch. */
  started?: number
  /** Working directory (Linux, macOS). */
  cwd?: string
  /** Full command line. */
  cmd?: string
  /** Executable path. */
  exe?: string
  /** The BATON_AGENT_ID it inherited (Linux). */
  agentId?: string
}

/** One program left running. */
export interface Leftover {
  pid: number
  name: string
  rss: number
  started?: number
  /** TCP ports it listens on. */
  ports?: number[]
  /** How it was found. */
  via: "job" | "env" | "cwd" | "cmdline" | "child"
}

/** Normalised for comparison: forward slashes, no trailing slash, lower case on Windows. */
export function normPath(p: string, win = process.platform === "win32"): string {
  let s = p.replace(/\\/g, "/").replace(/\/+$/, "")
  if (win) s = s.toLowerCase()
  return s
}

/** Is `p` the directory `dir` or inside it? */
export function underDir(p: string | undefined, dir: string, win = process.platform === "win32"): boolean {
  if (!p) return false
  const a = normPath(p, win)
  const d = normPath(dir, win)
  return a === d || a.startsWith(`${d}/`)
}

/** Does a command line mention a path inside `dir`? */
export function mentionsDir(cmd: string | undefined, dir: string, win = process.platform === "win32"): boolean {
  if (!cmd) return false
  const c = win ? cmd.replace(/\\/g, "/").toLowerCase() : cmd
  const d = normPath(dir, win)
  let i = c.indexOf(d)
  while (i >= 0) {
    const next = c[i + d.length]
    // the directory itself, or something in it — not a sibling like <dir>-old
    if (next === undefined || next === "/" || next === '"' || next === "'" || next === " " || next === "\t") return true
    i = c.indexOf(d, i + 1)
  }
  return false
}

export interface FindLeftoversInput {
  rows: ProcDetail[]
  agentId: string
  /** Live members of the agent's job (Windows). */
  jobPids?: number[]
  /** The agent's own worktree (never the project root: the user works there too). */
  worktree?: string
  /** When the agent's session started: a sweep never picks up anything older. */
  since?: number
  /** Never listed: Baton itself, its daemon and clients, other agents' processes, ones already handled. */
  exclude?: Set<number>
  /** pid → ports it listens on. */
  ports?: Map<number, number[]>
  win?: boolean
}

/**
 * What the agent left running. Job members and marked processes are the agent's for sure; a
 * worktree match also has to be younger than the session. Children of a leftover come along.
 */
export function findLeftovers(o: FindLeftoversInput): Leftover[] {
  const win = o.win ?? process.platform === "win32"
  const exclude = o.exclude ?? new Set<number>()
  const job = new Set(o.jobPids ?? [])
  const found = new Map<number, Leftover["via"]>()
  const slack = 2_000
  for (const r of o.rows) {
    if (exclude.has(r.pid)) continue
    if (job.has(r.pid)) found.set(r.pid, "job")
    else if (r.agentId && r.agentId === o.agentId) found.set(r.pid, "env")
    else if (o.worktree && (o.since === undefined || r.started === undefined || r.started >= o.since - slack)) {
      if (underDir(r.cwd, o.worktree, win)) found.set(r.pid, "cwd")
      else if (underDir(r.exe, o.worktree, win) || mentionsDir(r.cmd, o.worktree, win)) found.set(r.pid, "cmdline")
    }
  }
  // what they started (a dev server's workers): unless it is someone else's
  const children = new Map<number, ProcDetail[]>()
  for (const r of o.rows) {
    if (r.ppid === r.pid) continue
    const list = children.get(r.ppid)
    if (list) list.push(r)
    else children.set(r.ppid, [r])
  }
  const stack = [...found.keys()]
  while (stack.length) {
    const pid = stack.pop() as number
    const parent = o.rows.find((r) => r.pid === pid)
    for (const c of children.get(pid) ?? []) {
      if (found.has(c.pid) || exclude.has(c.pid)) continue
      // pid reuse: a "child" older than its parent isn't one
      if (parent?.started !== undefined && c.started !== undefined && c.started < parent.started) continue
      found.set(c.pid, "child")
      stack.push(c.pid)
    }
  }
  const out: Leftover[] = []
  for (const r of o.rows) {
    const via = found.get(r.pid)
    // a console host ends with the program it serves: not a decision of its own
    if (!via || (win && /^conhost$/i.test(r.name))) continue
    const ports = o.ports?.get(r.pid)
    out.push({ pid: r.pid, name: r.name, rss: r.rss, ...(r.started !== undefined ? { started: r.started } : {}), ...(ports?.length ? { ports } : {}), via })
  }
  return out.sort((a, b) => b.rss - a.rss || a.pid - b.pid)
}

/** The pids that must never be listed: this process and every ancestor (the daemon, the TUI, the terminal…). */
export function ancestry(rows: ProcRow[], pid = process.pid): Set<number> {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const out = new Set<number>([pid])
  let cur = byPid.get(pid)
  while (cur && !out.has(cur.ppid) && cur.ppid > 0) {
    out.add(cur.ppid)
    cur = byPid.get(cur.ppid)
  }
  return out
}

// ───────────────────────────── parsers ─────────────────────────────

/**
 * Windows rows from {@link WINDOWS_DETAIL_SCRIPT}: `pid␉ppid␉ws␉startedMs␉name␉exe␉cmdline`
 * (tabs and newlines inside the command line were replaced by spaces).
 */
export function parseWindowsDetail(text: string): ProcDetail[] {
  const rows: ProcDetail[] = []
  for (const line of text.split(/\r?\n/)) {
    const f = line.split("\t")
    if (f.length < 5) continue
    const pid = Number(f[0])
    const ppid = Number(f[1])
    const rss = Number(f[2])
    const started = Number(f[3])
    if (!(pid > 0) || !Number.isFinite(ppid) || !Number.isFinite(rss)) continue
    const exe = f[5]?.trim()
    const cmd = f.slice(6).join(" ").trim()
    rows.push({
      pid,
      ppid,
      rss,
      name: procName(f[4] ?? ""),
      ...(started > 0 ? { started } : {}),
      ...(exe ? { exe } : {}),
      ...(cmd ? { cmd } : {}),
    })
  }
  return rows
}

/** `netstat -ano` → pid → listening TCP ports. */
export function parseNetstat(text: string): Map<number, number[]> {
  const out = new Map<number, number[]>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line)
    if (m) add(out, Number(m[3]), Number(m[2]))
  }
  return out
}

/** `ss -ltnpH` → pid → listening ports. */
export function parseSs(text: string): Map<number, number[]> {
  const out = new Map<number, number[]>()
  for (const line of text.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/)
    const local = f[3]
    if (!local) continue
    const port = Number(local.slice(local.lastIndexOf(":") + 1))
    if (!(port > 0)) continue
    for (const m of line.matchAll(/pid=(\d+)/g)) add(out, Number(m[1]), port)
  }
  return out
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpn` → pid → listening ports. */
export function parseLsofListen(text: string): Map<number, number[]> {
  const out = new Map<number, number[]>()
  let pid = 0
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("p")) pid = Number(line.slice(1))
    else if (line.startsWith("n") && pid > 0) {
      const port = Number(line.slice(line.lastIndexOf(":") + 1))
      if (port > 0) add(out, pid, port)
    }
  }
  return out
}

/** `lsof -d cwd -Fpn` → pid → cwd. */
export function parseLsofCwd(text: string): Map<number, string> {
  const out = new Map<number, string>()
  let pid = 0
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("p")) pid = Number(line.slice(1))
    else if (line.startsWith("n") && pid > 0) out.set(pid, line.slice(1))
  }
  return out
}

/** `ps -axww -o pid=,ppid=,rss=,lstart=,comm=` (lstart: "Sun Nov 29 10:00:00 2026"). */
export function parsePsDetail(text: string): ProcDetail[] {
  const rows: ProcDetail[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    const started = Date.parse(m[4] as string)
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rss: Number(m[3]) * 1024,
      name: procName(m[5] as string),
      exe: m[5] as string,
      ...(Number.isFinite(started) ? { started } : {}),
    })
  }
  return rows
}

/** `ps -axww -o pid=,command=` → pid → command line. */
export function parsePsCommands(text: string): Map<number, string> {
  const out = new Map<number, string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (m) out.set(Number(m[1]), (m[2] as string).trim())
  }
  return out
}

function add(map: Map<number, number[]>, pid: number, port: number) {
  if (!(pid > 0)) return
  const list = map.get(pid)
  if (!list) map.set(pid, [port])
  else if (!list.includes(port)) list.push(port)
}

// ───────────────────────────── readers ─────────────────────────────

/** Every process with start time, executable and command line, in one PowerShell call. */
export const WINDOWS_DETAIL_SCRIPT =
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,Name,CreationDate,ExecutablePath,CommandLine | ForEach-Object { " +
  "$s = 0; if ($_.CreationDate) { $s = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }; " +
  '$c = "$($_.CommandLine)" -replace "[`t`r`n]", " "; ' +
  '"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.WorkingSetSize)`t$s`t$($_.Name)`t$($_.ExecutablePath)`t$c" }'

/**
 * The same without executable path and command line: those make CIM open every process, the
 * slow part. Enough when nothing is matched against a worktree.
 */
export const WINDOWS_DETAIL_SCRIPT_LITE =
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,Name,CreationDate | ForEach-Object { " +
  "$s = 0; if ($_.CreationDate) { $s = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }; " +
  '"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.WorkingSetSize)`t$s`t$($_.Name)" }'

/** Runs a command and returns its stdout ("" when it fails). Tests pass a fake. */
export type CommandRunner = (cmd: string[], timeoutMs?: number) => Promise<string>

/** Spawns asynchronously (never blocks the event loop); killed after `timeoutMs`. */
export const runCommand: CommandRunner = async (cmd, timeoutMs = 15_000) => {
  try {
    const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", stdin: "ignore", windowsHide: true })
    const timer = setTimeout(() => p.kill(), timeoutMs)
    const text = await new Response(p.stdout).text()
    await p.exited
    clearTimeout(timer)
    return text
  } catch {
    return ""
  }
}

let linuxBoot: { btimeMs: number; hz: number } | undefined

function readLinux(paths: boolean): ProcDetail[] {
  if (!linuxBoot) {
    let btime = 0
    try {
      btime = Number(/^btime\s+(\d+)/m.exec(readFileSync("/proc/stat", "utf8"))?.[1] ?? 0)
    } catch {}
    linuxBoot = { btimeMs: btime * 1000, hz: 100 }
  }
  const boot = linuxBoot
  const rows: ProcDetail[] = []
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue
    try {
      const stat = readFileSync(`/proc/${d}/stat`, "utf8")
      const r: ProcDetail | undefined = parseProcStat(stat)
      if (!r) continue
      // field 22 (starttime) in clock ticks since boot
      const f = stat
        .slice(stat.lastIndexOf(")") + 1)
        .trim()
        .split(/\s+/)
      const ticks = Number(f[19])
      if (boot.btimeMs && Number.isFinite(ticks)) r.started = boot.btimeMs + (ticks / boot.hz) * 1000
      if (paths) {
        try {
          r.cwd = readlinkSync(`/proc/${d}/cwd`)
        } catch {}
        try {
          r.cmd = readFileSync(`/proc/${d}/cmdline`, "utf8").split("\0").join(" ").trim()
        } catch {}
      }
      try {
        const env = readFileSync(`/proc/${d}/environ`, "utf8")
        const m = /(?:^|\0)BATON_AGENT_ID=([^\0]*)/.exec(env)
        if (m) r.agentId = m[1]
      } catch {}
      rows.push(r)
    } catch {}
  }
  return rows
}

export interface ReadDetailsOptions {
  /**
   * Also each process's cwd, executable path and command line (default true): only matching
   * against a worktree needs them, and they are the costly part (Windows: CIM opens every process;
   * macOS: a second `ps` and an `lsof` over every process).
   */
  paths?: boolean
  run?: CommandRunner
}

/** This machine's processes with the details the sweep uses (empty when they can't be read). */
export async function readProcessDetails(platform: NodeJS.Platform = process.platform, opts: ReadDetailsOptions = {}): Promise<ProcDetail[]> {
  const paths = opts.paths ?? true
  const run = opts.run ?? runCommand
  if (platform === "linux") return readLinux(paths)
  if (platform === "win32")
    return parseWindowsDetail(
      await run(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", paths ? WINDOWS_DETAIL_SCRIPT : WINDOWS_DETAIL_SCRIPT_LITE]),
    )
  const table = run(["ps", "-axww", "-o", "pid=,ppid=,rss=,lstart=,comm="])
  if (!paths) return parsePsDetail(await table)
  const [commands, cwds] = await Promise.all([run(["ps", "-axww", "-o", "pid=,command="]), run(["lsof", "-w", "-d", "cwd", "-Fpn"])])
  const cmd = parsePsCommands(commands)
  const cwd = parseLsofCwd(cwds)
  return parsePsDetail(await table).map((r) => ({
    ...r,
    ...(cmd.has(r.pid) ? { cmd: cmd.get(r.pid) } : {}),
    ...(cwd.has(r.pid) ? { cwd: cwd.get(r.pid) } : {}),
  }))
}

/** pid → TCP ports it listens on (empty when they can't be read). */
export async function readListeningPorts(platform: NodeJS.Platform = process.platform, run: CommandRunner = runCommand): Promise<Map<number, number[]>> {
  if (platform === "win32") return parseNetstat(await run(["netstat", "-ano", "-p", "TCP"]))
  if (platform === "linux") {
    const text = await run(["ss", "-ltnpH"])
    return parseSs(text)
  }
  return parseLsofListen(await run(["lsof", "-w", "-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]))
}

/**
 * End one program (not its tree: its children are listed — and decided — on their own). POSIX:
 * SIGTERM, then SIGKILL if it is still there after `graceMs`.
 */
export async function endProcess(pid: number, opts: { graceMs?: number; terminate?: (pid: number) => boolean } = {}): Promise<boolean> {
  if (!(pid > 0) || pid === process.pid) return false
  if (process.platform === "win32") {
    if (opts.terminate?.(pid)) return true
    const p = Bun.spawn(["taskkill", "/pid", String(pid), "/F"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true })
    const code = await p.exited
    return code === 0 || code === 128
  }
  try {
    process.kill(pid, "SIGTERM")
  } catch {
    return false
  }
  const end = Date.now() + (opts.graceMs ?? 3000)
  while (Date.now() < end) {
    await Bun.sleep(100)
    try {
      process.kill(pid, 0)
    } catch {
      return true
    }
  }
  try {
    process.kill(pid, "SIGKILL")
  } catch {}
  return true
}
