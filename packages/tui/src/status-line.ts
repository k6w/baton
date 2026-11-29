/**
 * Command-based status line (`ui.status_command`): Baton pipes a JSON snapshot of the run to your
 * command on stdin and shows the first line it prints as the `{custom}` status variable. ANSI
 * colours are kept (SGR only); every other escape or control character is dropped.
 */
import { homedir } from "node:os"
import type { RunState } from "@batonsh/kernel"
import { killProcessTree } from "@batonsh/protocol"
import { ansiToHex } from "@batonsh/themes"
import type { Seg } from "./lines.ts"
import { contextPct } from "./models.ts"

export interface StatusPayload {
  run: { id: string; mode: string; autonomy: string; cost: number; tokens: number; branch?: string; repo: string }
  agents: { name: string; adapter: string; model?: string; status: string; contextPct?: number; cost: number }[]
  attention: number
}

export function statusPayload(run: RunState, attention: number): StatusPayload {
  return {
    run: {
      id: run.runId,
      mode: run.mode,
      autonomy: run.autonomy,
      cost: run.totals.costUsd,
      tokens: run.totals.input + run.totals.output,
      ...(run.branch ? { branch: run.branch } : {}),
      repo: run.projectName,
    },
    agents: [...run.agents.values()].map((a) => ({
      name: a.name,
      adapter: a.adapter,
      ...(a.model ? { model: a.model } : {}),
      status: a.status,
      ...(contextPct(a) !== undefined ? { contextPct: contextPct(a) } : {}),
      cost: a.usage.costUsd ?? 0,
    })),
    attention,
  }
}

const BASIC = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ansiToHex(n))
const BRIGHT = [8, 9, 10, 11, 12, 13, 14, 15].map((n) => ansiToHex(n))

/**
 * One line of command output → styled segments. SGR colours (16, 256, truecolor), bold, dim,
 * italic and underline are kept; other escapes and control characters are removed.
 */
export function parseAnsi(line: string, fallback?: string): Seg[] {
  const out: Seg[] = []
  let cur: Omit<Seg, "text"> = { fg: fallback }
  let text = ""
  const flush = () => {
    if (text) out.push({ text, ...cur })
    text = ""
  }
  let i = 0
  while (i < line.length) {
    const ch = line[i]!
    if (ch === "\x1b") {
      const m = /^\x1b\[([0-9;]*)m/.exec(line.slice(i))
      if (m) {
        flush()
        cur = applySgr(cur, m[1] ?? "", fallback)
        i += m[0].length
        continue
      }
      // CSI / OSC / other escapes: skip them entirely
      const csi = /^\x1b\[[0-9;?]*[ -/]*[@-~]/.exec(line.slice(i))
      const osc = /^\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/.exec(line.slice(i))
      i += csi ? csi[0].length : osc ? osc[0].length : 2
      continue
    }
    const code = ch.charCodeAt(0)
    if (code === 9) text += " "
    else if (code >= 32 && code !== 127 && !(code >= 0x80 && code < 0xa0)) text += ch
    i++
  }
  flush()
  return out
}

function applySgr(cur: Omit<Seg, "text">, params: string, fallback?: string): Omit<Seg, "text"> {
  const next = { ...cur }
  const p = params === "" ? [0] : params.split(";").map((x) => Number(x) || 0)
  for (let i = 0; i < p.length; i++) {
    const n = p[i]!
    if (n === 0) {
      for (const k of Object.keys(next)) delete (next as Record<string, unknown>)[k]
      next.fg = fallback
    } else if (n === 1) next.bold = true
    else if (n === 2) next.dim = true
    else if (n === 3) next.italic = true
    else if (n === 4) next.underline = true
    else if (n === 22) {
      next.bold = false
      next.dim = false
    } else if (n === 23) next.italic = false
    else if (n === 24) next.underline = false
    else if (n >= 30 && n <= 37) next.fg = BASIC[n - 30]
    else if (n >= 90 && n <= 97) next.fg = BRIGHT[n - 90]
    else if (n === 39) next.fg = fallback
    else if (n >= 40 && n <= 47) next.bg = BASIC[n - 40]
    else if (n >= 100 && n <= 107) next.bg = BRIGHT[n - 100]
    else if (n === 49) next.bg = undefined
    else if (n === 38 || n === 48) {
      const key = n === 38 ? "fg" : "bg"
      if (p[i + 1] === 5 && p[i + 2] !== undefined) {
        next[key] = ansiToHex(Math.max(0, Math.min(255, p[i + 2]!)))
        i += 2
      } else if (p[i + 1] === 2 && p[i + 4] !== undefined) {
        next[key] = `#${[p[i + 2]!, p[i + 3]!, p[i + 4]!].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("")}`
        i += 4
      }
    }
  }
  return next
}

/** The first non-empty line of a command's output, capped so a runaway command can't flood the bar. */
export function firstLine(stdout: string): string {
  const line = stdout.split(/\r?\n/).find((l) => l.trim()) ?? ""
  return line.slice(0, 400)
}

export function expandHome(cmd: string): string {
  return cmd.replace(/^~(?=[/\\]|$)/, homedir())
}

/** Run the status command once: JSON on stdin, first stdout line back; undefined on failure / timeout. */
export async function runStatusCommand(command: string, payload: StatusPayload, opts: { timeoutMs?: number; cwd?: string } = {}): Promise<string | undefined> {
  const cmd = expandHome(command.trim())
  if (!cmd) return undefined
  // cmd /s strips the first and last quote of what follows /c: wrapped, `"a b\x.exe" "arg"` survives intact
  const argv = process.platform === "win32" ? ["cmd.exe", "/d", "/s", "/c", `"${cmd}"`] : ["sh", "-c", cmd]
  let proc: ReturnType<typeof Bun.spawn> | undefined
  try {
    proc = Bun.spawn(argv, {
      windowsHide: true,
      // its own process group, so a timeout ends whatever the shell started too
      detached: process.platform !== "win32",
      windowsVerbatimArguments: true,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      cwd: opts.cwd,
      env: { ...process.env, BATON_STATUS: "1" },
    })
    const stdin = proc.stdin as { write(s: string): void; end(): void } | undefined
    stdin?.write(JSON.stringify(payload))
    stdin?.end()
    const timeout = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), opts.timeoutMs ?? 500))
    const read = new Response(proc.stdout as ReadableStream).text()
    const res = await Promise.race([read, timeout])
    if (res === "timeout") {
      // the whole tree: killing just cmd.exe / sh would leave its children running on every tick
      void killProcessTree(proc.pid, "SIGKILL", proc)
      return undefined
    }
    const code = await proc.exited
    return code === 0 ? firstLine(res) : undefined
  } catch {
    if (proc) void killProcessTree(proc.pid, "SIGKILL", proc)
    return undefined
  }
}

/**
 * Keeps `{custom}` fresh: runs the command every `intervalMs` (never two at once), keeps the last
 * good value when a run fails or times out.
 */
export class StatusCommand {
  private timer: ReturnType<typeof setInterval> | undefined
  private busy = false
  value: string | undefined
  constructor(
    private command: string,
    private intervalMs: number,
    private payload: () => StatusPayload,
    private onChange: (v: string | undefined) => void,
    private cwd?: string,
  ) {}
  start(): void {
    void this.tick()
    this.timer = setInterval(() => void this.tick(), Math.max(250, this.intervalMs))
  }
  async tick(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const v = await runStatusCommand(this.command, this.payload(), { cwd: this.cwd })
      if (v !== undefined && v !== this.value) {
        this.value = v
        this.onChange(v)
      }
    } finally {
      this.busy = false
    }
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}

/** Spend rate in $/hour over the last `windowMs` (default 10 min) from (time, cumulative cost) samples. */
export function burnRate(samples: readonly { ts: number; cost: number }[], now: number, windowMs = 10 * 60_000): number | undefined {
  const recent = samples.filter((s) => now - s.ts <= windowMs)
  if (recent.length < 2) return undefined
  const first = recent[0]!
  const last = recent[recent.length - 1]!
  const dt = last.ts - first.ts
  if (dt < 30_000) return undefined
  return Math.max(0, ((last.cost - first.cost) / dt) * 3_600_000)
}

/** "1h 02m" · "12m 05s" · "42s" */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`
  if (m) return `${m}m ${String(s % 60).padStart(2, "0")}s`
  return `${s}s`
}

/** "▰▰▰▱▱" for a percentage. */
export function ctxBar(pct: number, cells = 5): string {
  const filled = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)))
  return "▰".repeat(filled) + "▱".repeat(cells - filled)
}
