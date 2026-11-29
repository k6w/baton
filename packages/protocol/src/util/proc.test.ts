import { describe, expect, test } from "bun:test"
import { collect, TreeKiller } from "./proc.ts"

type Call = { pid: number; resolve: (code: number | null) => void; aborted: boolean }

function fake() {
  const calls: Call[] = []
  const swept: number[][] = []
  const run = (pid: number) => {
    let resolve!: (code: number | null) => void
    const exited = new Promise<number | null>((r) => {
      resolve = r
    })
    const call: Call = { pid, resolve, aborted: false }
    calls.push(call)
    return {
      exited,
      abort: () => {
        call.aborted = true
        resolve(null)
      },
    }
  }
  return { calls, swept, run, runSync: (pids: number[]) => swept.push(pids) }
}

describe("TreeKiller", () => {
  test("returns at once and shares one kill per pid", async () => {
    const f = fake()
    const k = new TreeKiller({ run: f.run, runSync: f.runSync, retryMs: 50, giveUpMs: 150 })
    const a = k.kill(42)
    const b = k.kill(42)
    expect(a).toBe(b)
    expect(f.calls.length).toBe(1)
    expect(k.owned()).toEqual([42])
    f.calls[0]!.resolve(0)
    await a
    expect(k.owned()).toEqual([])
    expect(f.calls.length).toBe(1)
  })

  test("a failed attempt is retried after retryMs", async () => {
    const f = fake()
    const k = new TreeKiller({ run: f.run, runSync: f.runSync, retryMs: 40, giveUpMs: 200 })
    const t0 = Date.now()
    const done = k.kill(7)
    f.calls[0]!.resolve(1)
    await Bun.sleep(10)
    expect(f.calls.length).toBe(1)
    await Bun.sleep(60)
    expect(f.calls.length).toBe(2)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(35)
    f.calls[1]!.resolve(0)
    await done
  })

  test("no retry once the process has exited: its pid may be someone else's by then", async () => {
    const f = fake()
    const k = new TreeKiller({ run: f.run, runSync: f.runSync, retryMs: 30, giveUpMs: 200 })
    const proc: { exitCode: number | null } = { exitCode: null }
    const done = k.kill(7, proc)
    f.calls[0]!.resolve(1)
    proc.exitCode = 1
    await done
    expect(f.calls.length).toBe(1)
    // hung first attempt, then the process exits: abandoned, not retried
    const hung = { exitCode: null as number | null }
    const d2 = k.kill(8, hung)
    setTimeout(() => {
      hung.exitCode = 0
    }, 10)
    await d2
    expect(f.calls.filter((c) => c.pid === 8).length).toBe(1)
    expect(f.calls.at(-1)!.aborted).toBe(true)
  })

  test("sweep skips pids whose process already exited", () => {
    const f = fake()
    const k = new TreeKiller({ run: f.run, runSync: f.runSync, retryMs: 1000, giveUpMs: 2000 })
    void k.kill(1, { exitCode: 0 })
    void k.kill(2, { exitCode: null })
    void k.kill(3)
    k.sweep()
    expect(f.swept).toEqual([[2, 3]])
    for (const c of f.calls) c.resolve(0)
  })

  test("a hung attempt is retried, then abandoned at giveUpMs", async () => {
    const f = fake()
    const k = new TreeKiller({ run: f.run, runSync: f.runSync, retryMs: 30, giveUpMs: 90 })
    const t0 = Date.now()
    await k.kill(9)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(85)
    expect(f.calls.length).toBe(2)
    expect(f.calls.every((c) => c.aborted)).toBe(true)
    expect(k.owned()).toEqual([])
  })

  test("not found (128) counts as done", async () => {
    const f = fake()
    const k = new TreeKiller({ run: f.run, runSync: f.runSync, retryMs: 30, giveUpMs: 90 })
    const done = k.kill(3)
    f.calls[0]!.resolve(128)
    await done
    expect(f.calls.length).toBe(1)
  })

  test("sweep kills every pid still in flight, synchronously", () => {
    const f = fake()
    const k = new TreeKiller({ run: f.run, runSync: f.runSync, retryMs: 1000, giveUpMs: 2000 })
    void k.kill(1)
    void k.kill(2)
    k.sweep()
    expect(f.swept).toEqual([[1, 2]])
    expect(k.owned()).toEqual([])
    for (const c of f.calls) c.resolve(0)
  })
})

describe("collect", () => {
  test("keeps only the tail while draining everything", async () => {
    const total = 1_000_000
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= total) return c.close()
        const n = Math.min(4096, total - sent)
        c.enqueue(new Uint8Array(n).fill(sent + n >= total ? 66 : 65))
        sent += n
      },
    })
    const r = collect(stream, 1000)
    await r.done
    expect(sent).toBe(total)
    const text = r.text()
    expect(text.length).toBe(1000)
    expect(text.endsWith("B")).toBe(true)
    expect(r.dropped()).toBe(total - 1000)
  })
})
