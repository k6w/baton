import { describe, expect, test } from "bun:test"
import { armHardStop } from "./stop-guard.ts"

describe("hard stop", () => {
  test("fires once the time has passed", async () => {
    let fired = 0
    armHardStop({ ms: 100, tickMs: 10, held: () => false, onFire: () => fired++ })
    await Bun.sleep(300)
    expect(fired).toBe(1)
  })

  test("time spent saving work does not count", async () => {
    let fired = 0
    let held = true
    const cancel = armHardStop({ ms: 100, tickMs: 10, held: () => held, onFire: () => fired++ })
    await Bun.sleep(300)
    expect(fired).toBe(0) // far past the limit, but still saving
    held = false
    await Bun.sleep(300)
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
