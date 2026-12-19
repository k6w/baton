import { describe, expect, test } from "bun:test"
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentAdapter, DetectResult } from "@batonsh/protocol"
import { AdapterRegistry } from "./registry.ts"

/** An adapter whose detect() the test scripts; `calls` counts the probes (each one = CLI spawns). */
function fake(id: string, run: () => Promise<DetectResult>) {
  const f = { calls: 0 }
  const adapter: AgentAdapter = {
    id,
    displayName: id,
    family: "exec",
    binaries: [id],
    detect: async () => {
      f.calls++
      return run()
    },
    capabilities: () => ({
      steer: false,
      interrupt: false,
      resume: false,
      fork: false,
      diff: false,
      usage: false,
      cost: false,
      permissions: false,
      mcp: false,
      models: [],
    }),
    start: async () => {
      throw new Error("not here")
    },
  }
  return { adapter, f }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "baton-reg-"))
  const bin = join(dir, "cli")
  writeFileSync(bin, "#!/bin/sh\n")
  const cachePath = join(dir, "state", "detect-cache.json")
  const make = (o: { timeout?: number; retryMs?: number } = {}) =>
    new AdapterRegistry({ cachePath, detectTimeoutMs: o.timeout ?? 1000, retryMs: o.retryMs ?? 60_000, resolveBinary: () => bin })
  return { bin, make }
}

const ok: DetectResult = { installed: true, version: "1.2.3", auth: "ok", protocols: ["acp"] }

describe("agent detection", () => {
  test("a probe that times out keeps an installed agent listed (version and sign-in unknown)", async () => {
    const { bin, make } = setup()
    const reg = make({ timeout: 50 })
    const { adapter } = fake("slowcli", () => new Promise(() => {}))
    reg.register(adapter)
    const d = await reg.detect("slowcli")
    expect(d?.installed).toBe(true)
    expect(d?.path).toBe(bin)
    expect(d?.auth).toBe("unknown")
    expect(await reg.unusable("slowcli")).toBeUndefined()
  })

  test("a probe that times out after a good one keeps the good answer", async () => {
    const { make } = setup()
    const reg = make({ timeout: 50 })
    let hang = false
    const { adapter } = fake("cli", () => (hang ? new Promise(() => {}) : Promise.resolve(ok)))
    reg.register(adapter)
    expect((await reg.detect("cli"))?.version).toBe("1.2.3")
    hang = true
    const again = await reg.detect("cli", true)
    expect(again?.version).toBe("1.2.3")
    expect(again?.auth).toBe("ok")
  })

  test("a new daemon reuses the cached result: no probe, no spawn", async () => {
    const { make } = setup()
    const first = make()
    const a = fake("cli", () => Promise.resolve(ok))
    first.register(a.adapter)
    await first.detect("cli")
    expect(a.f.calls).toBe(1)
    const second = make()
    const b = fake("cli", () => Promise.resolve({ ...ok, version: "9.9.9" }))
    second.register(b.adapter)
    expect((await second.detect("cli"))?.version).toBe("1.2.3")
    expect(b.f.calls).toBe(0)
  })

  test("a changed binary (updated) is probed again", async () => {
    const { bin, make } = setup()
    const first = make()
    first.register(fake("cli", () => Promise.resolve(ok)).adapter)
    await first.detect("cli")
    appendFileSync(bin, "# a new version\n")
    const second = make()
    const b = fake("cli", () => Promise.resolve({ ...ok, version: "2.0.0" }))
    second.register(b.adapter)
    expect((await second.detect("cli"))?.version).toBe("2.0.0")
    expect(b.f.calls).toBe(1)
  })

  test("forget() (after a login or an auth failure) drops the cached answer too", async () => {
    const { make } = setup()
    const first = make()
    first.register(fake("cli", () => Promise.resolve({ ...ok, auth: "missing" })).adapter)
    await first.detect("cli")
    first.forget("cli")
    const second = make()
    const b = fake("cli", () => Promise.resolve(ok))
    second.register(b.adapter)
    expect((await second.detect("cli"))?.auth).toBe("ok")
    expect(b.f.calls).toBe(1)
  })

  test("concurrent detects share one probe", async () => {
    const { make } = setup()
    const reg = make()
    const a = fake("cli", async () => {
      await Bun.sleep(30)
      return ok
    })
    reg.register(a.adapter)
    await Promise.all([reg.detect("cli", true), reg.detect("cli", true), reg.detectAll(true)])
    expect(a.f.calls).toBe(1)
  })

  test("after a probe that timed out, one retry runs in the background and its answer replaces the unknown one", async () => {
    const { make } = setup()
    const reg = make({ timeout: 50, retryMs: 30 })
    let hang = true
    const a = fake("cli", () => (hang ? new Promise(() => {}) : Promise.resolve(ok)))
    reg.register(a.adapter)
    expect((await reg.detect("cli"))?.auth).toBe("unknown")
    hang = false
    await Bun.sleep(150)
    expect((await reg.detect("cli"))?.version).toBe("1.2.3")
    expect(a.f.calls).toBe(2)
  })

  test("daemons sharing the cache file don't overwrite each other's entries", async () => {
    const { make } = setup()
    const one = make()
    const two = make()
    one.register(fake("a1", () => Promise.resolve(ok)).adapter)
    two.register(
      fake("a2", async () => {
        await Bun.sleep(50)
        return ok
      }).adapter,
    )
    // two reads the (still empty) file and starts probing; one writes meanwhile; then two writes
    const slow = two.detect("a2")
    await one.detect("a1")
    await slow
    const third = make()
    const c1 = fake("a1", () => Promise.resolve({ ...ok, version: "x" }))
    const c2 = fake("a2", () => Promise.resolve({ ...ok, version: "x" }))
    third.register(c1.adapter)
    third.register(c2.adapter)
    await third.detect("a1")
    await third.detect("a2")
    expect(c1.f.calls + c2.f.calls).toBe(0)
  })
})
