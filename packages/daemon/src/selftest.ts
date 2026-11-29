/**
 * `baton selftest` / `/selftest`: which agent integrations still work (after a CLI update, say).
 * Per agent:
 *   detect    installed, version, signed in
 *   contract  a session starts in a temp git repo (no prompt: costs nothing). Simulated agents (the
 *             mock family) also run a whole turn for free, checked against the event contract.
 *             With --real, the real task's events are checked against it instead.
 *   real      --real only: a small real task ("create hello.txt …") that must leave the file and a diff,
 *             under a cost cap and a timeout.
 * The last version that passed is remembered per agent (stateDir()/selftest.json), so a failure
 * says "broke since <version>".
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { checkEventContract, type Harness, startHarness, tempWorkspace } from "@batonsh/adapter-testkit"
import { type BatonConfig, stateDir } from "@batonsh/kernel"
import type { AgentAdapter, AgentEvent, DetectResult, SessionConfig } from "@batonsh/protocol"
import type { AdapterRegistry } from "./registry.ts"

export type CheckState = "ok" | "warn" | "fail" | "skip"
export interface Check {
  state: CheckState
  detail?: string
}

export interface SelftestRow {
  agent: string
  displayName: string
  version?: string
  detect: Check
  contract: Check
  real: Check
  notes: string[]
  /** The last version every check passed on (before this run). */
  lastGood?: string
  /** Set when this run failed and an earlier version passed: the version it broke after. */
  brokeSince?: string
  costUsd?: number
  durationMs: number
}

export interface SelftestReport {
  at: number
  real: boolean
  rows: SelftestRow[]
  /** Agents with a failed check. */
  broken: string[]
}

export interface SelftestOptions {
  /** Agents to test (adapter ids); default: every installed agent (as `baton agents` lists them). */
  agents?: string[]
  /** Run the real task (spends tokens). Off by default. */
  real?: boolean
  /** Per agent, the most a --real run may spend (USD) before it is interrupted. */
  costCapUsd?: number
  /** Per-agent session settings (command, args, env, options) from the config. */
  overrides?: Record<string, Override>
  startTimeoutMs?: number
  turnTimeoutMs?: number
  /** How long a started session must stay up for the handshake to count. */
  graceMs?: number
  /** Where the last good versions are kept (default stateDir()/selftest.json); `false`: nowhere. */
  stateFile?: string | false
  /** Agents that run a turn for free (default: the mock family, whose agents are simulated). */
  freeTurn?: (a: AgentAdapter) => boolean
  onProgress?: (line: string) => void
}

export type Override = Partial<Pick<SessionConfig, "command" | "args" | "env" | "options" | "model">>

/** Adapters left out unless named: the generic ones only run what the config points them at. */
const NEEDS_CONFIG = new Set(["mock", "acp", "a2a", "exec"])

export const DEFAULT_COST_CAP_USD = 0.25
/** A rough per-agent cost of the real task on a typical small model (it's two tool calls). */
export const REAL_ESTIMATE_USD: [number, number] = [0.01, 0.08]

export const REAL_TASK =
  'Create a file named hello.txt in the current directory containing exactly the text "hi" (use your file editing tool, not the shell), then run one shell command that lists the files in the directory. Then stop.'
const FREE_TASK = "Make a small edit and run one command (selftest)."

/** Session settings for an agent from `[agents.<id>]` entries that use the adapter of the same name. */
export function selftestOverrides(config: Pick<BatonConfig, "agents">): Record<string, Override> {
  const out: Record<string, Override> = {}
  for (const [name, a] of Object.entries(config.agents ?? {})) {
    if (name !== a.adapter) continue
    out[name] = {
      ...(a.command ? { command: a.command } : {}),
      ...(a.args ? { args: a.args } : {}),
      ...(a.env ? { env: a.env } : {}),
      ...(a.options ? { options: a.options } : {}),
      ...(a.model ? { model: a.model } : {}),
    }
  }
  return out
}

export function selftestStateFile(): string {
  return join(stateDir(), "selftest.json")
}

type Memory = { agents: Record<string, { lastGood?: { version: string; at: number }; last?: { version: string; at: number; ok: boolean } }> }

function readMemory(file: string | false): Memory {
  if (!file || !existsSync(file)) return { agents: {} }
  try {
    const m = JSON.parse(readFileSync(file, "utf8")) as Memory
    return m && typeof m.agents === "object" ? m : { agents: {} }
  } catch {
    return { agents: {} }
  }
}

function writeMemory(file: string | false, m: Memory) {
  if (!file) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`)
  } catch {}
}

/** The agents a selftest covers by default: installed ones, minus the generic adapters that need config. */
export async function selftestTargets(reg: AdapterRegistry): Promise<string[]> {
  const all = await reg.detectAll(true)
  return all.filter((a) => a.installed && !NEEDS_CONFIG.has(a.id)).map((a) => a.id)
}

/** What a --real run will cost at most, for printing before it starts. */
export function realEstimate(agents: number, capUsd = DEFAULT_COST_CAP_USD): string {
  const [lo, hi] = REAL_ESTIMATE_USD
  return `--real runs a small real task on ${agents} agent${agents === 1 ? "" : "s"}: about $${(lo * agents).toFixed(2)}–$${(hi * agents).toFixed(2)} in total, capped at $${capUsd.toFixed(2)} per agent (agents on a subscription spend from its quota instead)`
}

export async function runSelftest(reg: AdapterRegistry, o: SelftestOptions = {}): Promise<SelftestReport> {
  const ids = o.agents?.length ? o.agents : await selftestTargets(reg)
  const stateFile = o.stateFile === undefined ? selftestStateFile() : o.stateFile
  const memory = readMemory(stateFile)
  const rows: SelftestRow[] = []
  for (const id of ids) {
    o.onProgress?.(`${id}…`)
    const row = await testOne(reg, id, o)
    memory.agents[id] ??= {}
    const mem = memory.agents[id]
    const failed = [row.detect, row.contract, row.real].some((c) => c.state === "fail")
    // passing = nothing failed and the session really started (a skipped contract proves nothing)
    const passed = !failed && row.contract.state !== "skip"
    if (mem.lastGood) row.lastGood = mem.lastGood.version
    if (failed && mem.lastGood) {
      if (mem.lastGood.version !== (row.version ?? "?")) {
        row.brokeSince = mem.lastGood.version
        row.notes.unshift(`broke since ${mem.lastGood.version} (now ${row.version ?? "?"})`)
      } else row.notes.unshift(`passed on this same version before (${new Date(mem.lastGood.at).toLocaleDateString()}): not a CLI update`)
    }
    if (row.version && (passed || failed)) mem.last = { version: row.version, at: Date.now(), ok: passed }
    if (passed && row.version) mem.lastGood = { version: row.version, at: Date.now() }
    rows.push(row)
  }
  writeMemory(stateFile, memory)
  return {
    at: Date.now(),
    real: !!o.real,
    rows,
    broken: rows.filter((r) => [r.detect, r.contract, r.real].some((c) => c.state === "fail")).map((r) => r.agent),
  }
}

async function testOne(reg: AdapterRegistry, id: string, o: SelftestOptions): Promise<SelftestRow> {
  const started = Date.now()
  const adapter = reg.get(id)
  const skip = (detail: string): Check => ({ state: "skip", detail })
  const row: SelftestRow = {
    agent: id,
    displayName: adapter?.displayName ?? id,
    detect: { state: "ok" },
    contract: skip("not run"),
    real: skip(o.real ? "not run" : "needs --real"),
    notes: [],
    durationMs: 0,
  }
  const done = () => ({ ...row, durationMs: Date.now() - started })
  if (!adapter) {
    row.detect = { state: "fail", detail: `unknown agent "${id}" (baton agents lists them)` }
    return done()
  }
  const ov = o.overrides?.[id] ?? {}
  let d: DetectResult
  try {
    d = await withTimeout(adapter.detect(ov.command ? { command: ov.command } : undefined), 15_000, "detect timed out after 15s")
  } catch (e) {
    row.detect = { state: "fail", detail: `detect failed: ${message(e)}` }
    return done()
  }
  row.version = d.version
  if (!d.installed) {
    row.detect = { state: "fail", detail: `not installed${d.authHint ? ` — ${d.authHint}` : ""}` }
    return done()
  }
  if (d.auth === "missing") row.detect = { state: "warn", detail: `not signed in${d.authHint ? ` — ${d.authHint}` : ""}` }
  else row.detect = { state: "ok", detail: d.auth === "ok" ? `signed in${d.authMethod ? ` · ${d.authMethod}` : ""}` : "auth unknown" }

  const free = (o.freeTurn ?? ((a: AgentAdapter) => a.family === "mock"))(adapter)
  const caps = adapter.capabilities(d)
  if (free) {
    const r = await runTurn(adapter, id, ov, { prompt: FREE_TASK, timeoutMs: o.turnTimeoutMs, startTimeoutMs: o.startTimeoutMs, free: true })
    row.contract = r.error
      ? { state: "fail", detail: r.error }
      : contractCheck(r.events, { tool: true, edit: caps.diff, usage: caps.usage }, "a full turn (simulated, free)")
    row.real = skip("simulated agent: nothing real to do")
    return done()
  }
  if (!o.real || d.auth === "missing") {
    row.contract = await handshake(adapter, id, ov, o)
    // a CLI that isn't signed in may well refuse to start: that's the login, not a broken integration
    if (row.contract.state === "fail" && d.auth === "missing") row.contract = skip(`not signed in (${row.contract.detail})`)
    if (o.real) row.real = skip("not signed in: nothing to spend")
    return done()
  }
  const cap = o.costCapUsd ?? DEFAULT_COST_CAP_USD
  const r = await runTurn(adapter, id, ov, {
    prompt: REAL_TASK,
    timeoutMs: o.turnTimeoutMs ?? 240_000,
    startTimeoutMs: o.startTimeoutMs,
    capUsd: cap,
    checkFile: true,
  })
  row.costUsd = r.costUsd
  if (r.costUsd === undefined) row.notes.push("cost not reported: the timeout is the cap")
  if (r.error && !r.events.length) {
    row.contract = { state: "fail", detail: r.error }
    row.real = skip("no session")
    return done()
  }
  row.contract = r.error ? { state: "fail", detail: r.error } : contractCheck(r.events, { tool: true, edit: caps.diff, usage: caps.usage }, "a real turn")
  const problems: string[] = []
  if (r.error) problems.push(r.error)
  if (!r.file) problems.push("hello.txt wasn't created")
  else if (r.file.trim() !== "hi") problems.push(`hello.txt contains ${JSON.stringify(r.file.slice(0, 40))}, not "hi"`)
  const diffs = r.events.filter((e) => e.type === "tool.update" && e.data.content?.some((c) => c.type === "diff"))
  if (!diffs.length) {
    if (caps.diff) problems.push("no diff for the edit")
    else row.notes.push("this adapter reports no diffs")
  }
  row.real = problems.length ? { state: "fail", detail: problems.join("; ") } : { state: "ok", detail: "file created, diff shown" }
  return done()
}

function contractCheck(events: AgentEvent[], want: Parameters<typeof checkEventContract>[1], what: string): Check {
  const r = checkEventContract(events, want)
  if (r.failures.length) return { state: "fail", detail: r.failures.join("; ") }
  if (r.warnings.length) return { state: "warn", detail: r.warnings.join("; ") }
  return { state: "ok", detail: what }
}

function sessionConfig(id: string, ov: Override, cwd: string, free?: boolean) {
  return {
    cwd,
    name: `selftest-${id}`,
    approval: "auto-edit" as const,
    ...ov,
    // simulated agents run at full speed, with a fixed edit + command
    ...(free ? { options: { speed: 0, steps: ["edit", "exec"], ...(ov.options ?? {}) } } : {}),
  }
}

/** Start a session, see that it stays up, close it. No prompt is sent: nothing is spent. */
async function handshake(adapter: AgentAdapter, id: string, ov: Override, o: SelftestOptions): Promise<Check> {
  const cwd = tempWorkspace({ "README.md": "# baton selftest\n" })
  let h: Harness | undefined
  try {
    h = await startWithin(adapter, sessionConfig(id, ov, cwd), o.startTimeoutMs)
    await new Promise((r) => setTimeout(r, o.graceMs ?? 1500))
    const exited = h.events.find((e) => e.type === "agent.exited")
    if (exited?.type === "agent.exited") return { state: "fail", detail: `exited right after starting${exited.data.reason ? `: ${exited.data.reason}` : ""}` }
    const err = h.events.find((e) => (e.type === "error" && e.data.fatal) || (e.type === "agent.status" && e.data.status === "error"))
    if (err)
      return {
        state: "fail",
        detail: `error right after starting: ${err.type === "error" ? err.data.message : ((err.data as { detail?: string }).detail ?? "status error")}`,
      }
    return { state: "ok", detail: "session starts (no prompt sent)" }
  } catch (e) {
    return { state: "fail", detail: firstLine(message(e)) }
  } finally {
    await closeQuietly(h)
    rmQuietly(cwd)
  }
}

async function runTurn(
  adapter: AgentAdapter,
  id: string,
  ov: Override,
  t: { prompt: string; timeoutMs?: number; startTimeoutMs?: number; capUsd?: number; checkFile?: boolean; free?: boolean },
): Promise<{ events: AgentEvent[]; error?: string; costUsd?: number; file?: string }> {
  const cwd = tempWorkspace({ "README.md": "# baton selftest\n" })
  let h: Harness | undefined
  const out: { events: AgentEvent[]; error?: string; costUsd?: number; file?: string } = { events: [] }
  try {
    h = await startWithin(adapter, sessionConfig(id, ov, cwd, t.free), t.startTimeoutMs)
    out.events = h.events
    const timeoutMs = t.timeoutMs ?? 120_000
    let capHit = false
    const turn = h.waitTurn(timeoutMs)
    const cap = t.capUsd
    const watch =
      cap === undefined
        ? undefined
        : setInterval(() => {
            const c = costOf(h!.events)
            if (c !== undefined && c > cap && !capHit) {
              capHit = true
              void h!.session.interrupt().catch(() => {})
            }
          }, 250)
    try {
      await h.session.prompt({ text: t.prompt })
      await turn
    } catch (e) {
      const m = message(e)
      out.error = /timeout waiting for turn/.test(m)
        ? `the turn never completed within ${Math.round(timeoutMs / 1000)}s (events: ${summarize(h.events)})`
        : firstLine(m)
      void h.session.interrupt().catch(() => {})
    } finally {
      if (watch) clearInterval(watch)
    }
    if (capHit) out.error = `stopped at the cost cap ($${cap?.toFixed(2)})`
    out.costUsd = costOf(h.events)
    if (t.checkFile && existsSync(join(cwd, "hello.txt"))) out.file = readFileSync(join(cwd, "hello.txt"), "utf8")
  } catch (e) {
    out.error = firstLine(message(e))
  } finally {
    await closeQuietly(h)
    rmQuietly(cwd)
  }
  return out
}

/** Start a session, giving up after `ms`; one that comes up later is closed, never left running. */
async function startWithin(adapter: AgentAdapter, cfg: ReturnType<typeof sessionConfig>, ms = 60_000): Promise<Harness> {
  const p = startHarness(adapter, cfg)
  try {
    return await withTimeout(p, ms, `the session didn't start within ${Math.round(ms / 1000)}s`)
  } catch (e) {
    void p.then((h) => closeQuietly(h)).catch(() => {})
    throw e
  }
}

/** Spend so far, from usage events (cumulative totals or deltas). */
export function costOf(events: readonly AgentEvent[]): number | undefined {
  let total: number | undefined
  for (const e of events) {
    if (e.type !== "usage.updated" || e.data.costUsd === undefined) continue
    total = e.data.mode === "delta" ? (total ?? 0) + e.data.costUsd : e.data.costUsd
  }
  return total
}

function summarize(events: readonly AgentEvent[]): string {
  const types = events.map((e) => e.type)
  return types.length ? [...new Set(types)].join(", ") : "none"
}

async function closeQuietly(h: Harness | undefined) {
  if (!h) return
  await withTimeout(h.close(), 10_000, "close timed out").catch(() => {})
}

function rmQuietly(dir: string) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {}
}

function withTimeout<T>(p: Promise<T>, ms: number, why: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(why)), ms)))]).finally(() => clearTimeout(t))
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const firstLine = (s: string) => s.split("\n")[0]!.slice(0, 300)

// ───────────────────────────── output ─────────────────────────────

const MARK: Record<CheckState, string> = { ok: "ok", warn: "warn", fail: "FAIL", skip: "–" }

/** The report as a plain-text table: agent · version · detect · contract · real · notes. */
export function formatSelftest(r: SelftestReport, paint: Partial<Record<CheckState | "bold" | "dim", (s: string) => string>> = {}): string {
  const p = (k: CheckState | "bold" | "dim", s: string) => paint[k]?.(s) ?? s
  const head = ["agent", "version", "detect", "contract", "real", "notes"]
  const body = r.rows.map((row) => {
    const notes = [
      ...row.notes,
      ...[row.detect, row.contract, row.real].filter((c) => c.state === "fail" || c.state === "warn").map((c) => c.detail ?? ""),
      // why a contract wasn't checked (the real column's reason is the footer's)
      ...(row.contract.state === "skip" && row.detect.state !== "fail" ? [`contract: ${row.contract.detail}`] : []),
      ...(row.costUsd !== undefined ? [`$${row.costUsd.toFixed(3)}`] : []),
    ].filter(Boolean)
    return { row, cells: [row.agent, row.version ?? "?", MARK[row.detect.state], MARK[row.contract.state], MARK[row.real.state], notes.join(" · ")] }
  })
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b.cells[i]!.length)))
  const pad = (s: string, i: number) => (i === head.length - 1 ? s : s.padEnd(w[i]!))
  const lines = [p("bold", head.map(pad).join("  ").trimEnd())]
  for (const { row, cells } of body) {
    const states = [undefined, undefined, row.detect.state, row.contract.state, row.real.state, undefined] as (CheckState | undefined)[]
    lines.push(
      cells
        .map((c, i) => {
          const s = pad(c, i)
          const st = states[i]
          if (st) return p(st, s)
          if (i === 5 && row.brokeSince) return p("fail", s)
          return s
        })
        .join("  ")
        .trimEnd(),
    )
  }
  if (!r.rows.length) lines.push(p("dim", "no agents installed (baton agents lists them)"))
  const broken = r.rows.filter((x) => r.broken.includes(x.agent))
  lines.push(
    broken.length
      ? p("fail", `broken: ${broken.map((b) => `${b.agent}${b.brokeSince ? ` (since ${b.brokeSince})` : ""}`).join(", ")}`)
      : p("ok", `nothing broken (${r.rows.length} agent${r.rows.length === 1 ? "" : "s"}${r.real ? "" : "; no tokens spent — --real runs a small real task"})`),
  )
  return lines.join("\n")
}
