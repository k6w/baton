import { describe, expect, test } from "bun:test"
import { armHardStop } from "./stop-guard.ts"

describe("hard stop", () => {
  test("fires once the time has passed", async () => {
    let fired = 0
    armHardStop({ ms: 100, tickMs: 10, held: () => false, onFire: () => fired++ })
    // a loaded machine delays timers: wait for it (bounded), then make sure it fired once only
    for (let i = 0; i < 500 && !fired; i++) await Bun.sleep(10)
    await Bun.sleep(50)
    expect(fired).toBe(1)
  })

  test("counts the time that really passed, not ticks (late ticks under load don't stretch the stop)", async () => {
    let fired = 0
    let clock = 0
    const cancel = armHardStop({ ms: 1000, tickMs: 10, held: () => false, onFire: () => fired++, now: () => clock })
    clock = 1200 // one late tick covers more than the whole limit
    for (let i = 0; i < 500 && !fired; i++) await Bun.sleep(10)
    expect(fired).toBe(1)
    cancel()
  })

  test("time spent saving work does not count", async () => {
    let fired = 0
    let held = true
    const cancel = armHardStop({ ms: 100, tickMs: 10, held: () => held, onFire: () => fired++ })
    await Bun.sleep(300)
    expect(fired).toBe(0) // far past the limit, but still saving
    held = false
    for (let i = 0; i < 500 && !fired; i++) await Bun.sleep(10)
    expect(fired).toBe(1)
    cancel()
  })

  test("a stop that finishes cancels it", async () => {
    let fired = 0
    const cancel = armHardStop({ ms: 100, tickMs: 10, held: () => false, onFire: () => fired++ })
    cancel()
    await Bun.sleep(250)
    expect(fired).toBe(0)
  })
})
