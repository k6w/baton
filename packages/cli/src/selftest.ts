/**
 * `baton selftest [agent…] [--real [--cap <usd>]] [--json] [--yes]`: which agent integrations work.
 * Free by default (no prompt is sent to a paid agent); --real prints the estimate and the cap first.
 */
import {
  AdapterRegistry,
  DEFAULT_COST_CAP_USD,
  formatSelftest,
  realEstimate,
  runSelftest,
  type SelftestReport,
  selftestOverrides,
  selftestTargets,
} from "@batonsh/daemon"
import type { BatonConfig } from "@batonsh/kernel"
import { ask } from "./init.ts"
import { c } from "./style.ts"

export interface SelftestArgs {
  agents: string[]
  real: boolean
  json: boolean
  yes: boolean
  cap?: number
}

export function parseCap(v: unknown): number | undefined {
  if (v === undefined || v === true) return undefined
  const n = Number(String(v).replace(/^\$/, ""))
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--cap wants a dollar amount, e.g. --cap 0.25 (got ${String(v)})`)
  return n
}

export async function cmdSelftest(a: SelftestArgs, config: Pick<BatonConfig, "agents">): Promise<SelftestReport | undefined> {
  const reg = new AdapterRegistry()
  await reg.loadBuiltins()
  const agents = a.agents.length ? a.agents : await selftestTargets(reg)
  const cap = a.cap ?? DEFAULT_COST_CAP_USD
  if (a.real) {
    // never spend without saying how much first
    const line = realEstimate(agents.length, cap)
    if (a.json) console.error(line)
    else console.log(c.yellow(line))
    if (!a.json && !a.yes && process.stdin.isTTY && !(await ask("  Go ahead?", false))) return undefined
  }
  if (!a.json) console.log(c.dim(`checking ${agents.join(", ") || "no agents"}${a.real ? "" : " (no tokens spent)"}…`))
  const report = await runSelftest(reg, {
    agents,
    real: a.real,
    costCapUsd: cap,
    overrides: selftestOverrides(config),
    onProgress: a.json || !process.stdout.isTTY ? undefined : (l) => process.stdout.write(c.dim(`  ${l}\r`)),
  })
  if (a.json) console.log(JSON.stringify(report, null, 2))
  else {
    if (process.stdout.isTTY) process.stdout.write("\x1b[2K")
    console.log(formatSelftest(report, { ok: c.green, warn: c.yellow, fail: c.red, skip: c.dim, bold: c.bold, dim: c.dim }))
  }
  if (report.broken.length) process.exitCode = 1
  return report
}
