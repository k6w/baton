import { expect, test } from "bun:test"
import { availableMemory, parseMeminfo, parseVmStat } from "./memory.ts"

test("MemAvailable from /proc/meminfo", () => {
  const text = "MemTotal:       16303128 kB\nMemFree:          512000 kB\nMemAvailable:    8000000 kB\n"
  expect(parseMeminfo(text)).toBe(8000000 * 1024)
  expect(parseMeminfo("MemTotal: 1 kB\n")).toBeUndefined()
})

test("reclaimable pages from vm_stat", () => {
  const text = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                3000.
Pages active:                            200000.
Pages inactive:                          100000.
Pages speculative:                         2000.
Pages throttled:                              0.
Pages wired down:                         90000.
Pages purgeable:                           5000.
`
  expect(parseVmStat(text)).toBe((3000 + 100000 + 2000 + 5000) * 16384)
  expect(parseVmStat("no header")).toBeUndefined()
})

test("availableMemory returns a positive number", () => {
  expect(availableMemory()).toBeGreaterThan(0)
})
