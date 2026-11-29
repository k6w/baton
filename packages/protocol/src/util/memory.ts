/**
 * Memory the OS can hand to a new process right now. `os.freemem()` is that on Windows, but on
 * Linux and macOS it leaves out reclaimable page cache, so a healthy machine can look "out of
 * memory" (a macOS CI runner reported 0.6 GB free with gigabytes reclaimable).
 */
import { readFileSync } from "node:fs"
import { freemem } from "node:os"

/** `MemAvailable` from /proc/meminfo, in bytes. */
export function parseMeminfo(text: string): number | undefined {
  const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(text)
  return m ? Number(m[1]) * 1024 : undefined
}

/** Free + inactive + speculative + purgeable pages from `vm_stat`, in bytes. */
export function parseVmStat(text: string): number | undefined {
  const size = /page size of (\d+) bytes/.exec(text)
  if (!size) return undefined
  const pages = (name: string) => {
    const m = new RegExp(`^Pages ${name}:\\s+(\\d+)`, "m").exec(text)
    return m ? Number(m[1]) : 0
  }
  const total = pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")
  return total > 0 ? total * Number(size[1]) : undefined
}

let cached: { at: number; bytes: number } | undefined

/** Available memory in bytes; falls back to `os.freemem()`. Cached for 2 s. */
export function availableMemory(): number {
  const now = Date.now()
  if (cached && now - cached.at < 2000) return cached.bytes
  let bytes: number | undefined
  try {
    if (process.platform === "linux") bytes = parseMeminfo(readFileSync("/proc/meminfo", "utf8"))
    else if (process.platform === "darwin") {
      const r = Bun.spawnSync(["vm_stat"], { stdout: "pipe", stderr: "ignore", windowsHide: true })
      if (r.exitCode === 0) bytes = parseVmStat(r.stdout.toString())
    }
  } catch {}
  const value = Math.max(bytes ?? 0, freemem())
  cached = { at: now, bytes: value }
  return value
}
