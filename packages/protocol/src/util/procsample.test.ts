import { describe, expect, test } from "bun:test"
import { ProcessSampler } from "./procsample.ts"
import { WINDOWS_DETAIL_SCRIPT, WINDOWS_DETAIL_SCRIPT_LITE } from "./procsweep.ts"
import { WINDOWS_PROC_SCRIPT } from "./proctree.ts"

/** A fake OS: answers each command with canned output, records what ran. */
function fakeOs(answers: (cmd: string[]) => string) {
  const ran: string[][] = []
  let release: (() => void) | undefined
  const gate = { hold: false }
  const run = async (cmd: string[]) => {
    ran.push(cmd)
    if (gate.hold) await new Promise<void>((r) => (release = r))
    return answers(cmd)
  }
  return { ran, run, gate, release: () => release?.() }
}

const winOut = (cmd: string[]) => {
  const script = cmd.at(-1)
  if (script === WINDOWS_PROC_SCRIPT) return "4\t0\t1000\tSystem\r\n500\t4\t2000\tnode.exe\r\n"
  if (script === WINDOWS_DETAIL_SCRIPT_LITE) return "4\t0\t1000\t0\tSystem\r\n500\t4\t2000\t1700000000000\tnode.exe\r\n"
  if (script === WINDOWS_DETAIL_SCRIPT) return "4\t0\t1000\t0\tSystem\t\t\r\n500\t4\t2000\t1700000000000\tnode.exe\tC:\\node.exe\tnode C:\\wt\\server.js\r\n"
  return ""
}

describe("ProcessSampler (Windows command path, faked: not run on Windows)", () => {
  test("asks for command lines only when the caller needs them", async () => {
    const os = fakeOs(winOut)
    const s = new ProcessSampler({ platform: "win32", run: os.run, now: () => 0 })
    const lite = await s.details({ paths: false })
    expect(os.ran.map((c) => c.at(-1))).toEqual([WINDOWS_DETAIL_SCRIPT_LITE])
    expect(os.ran[0]!.slice(0, 5)).toEqual(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command"])
    expect(lite.find((r) => r.pid === 500)).toMatchObject({ name: "node", started: 1700000000000 })
    expect(lite[1]).not.toHaveProperty("cmd")
    const full = await s.details({ paths: true })
    expect(os.ran.map((c) => c.at(-1))).toEqual([WINDOWS_DETAIL_SCRIPT_LITE, WINDOWS_DETAIL_SCRIPT])
    expect(full.find((r) => r.pid === 500)).toMatchObject({ cmd: "node C:\\wt\\server.js", exe: "C:\\node.exe" })
  })

  test("callers within the cache window share one listing; a full one serves the cheaper kinds", async () => {
    let now = 0
    const os = fakeOs(winOut)
    const s = new ProcessSampler({ platform: "win32", run: os.run, now: () => now, ttlMs: 3000 })
    await s.details({ paths: true })
    now = 2000
    await s.details({ paths: false })
    const table = await s.processTable()
    expect(table.map((r) => r.pid)).toEqual([4, 500])
    expect(s.reads).toBe(1)
    // older than the caller allows: read again
    await s.details({ paths: false, maxAgeMs: 500 })
    expect(s.reads).toBe(2)
    now = 6000
    await s.processTable()
    expect(os.ran.at(-1)?.at(-1)).toBe(WINDOWS_PROC_SCRIPT)
    expect(s.reads).toBe(3)
  })

  test("calls while a listing is being read wait for it instead of starting another", async () => {
    const os = fakeOs(winOut)
    os.gate.hold = true
    const s = new ProcessSampler({ platform: "win32", run: os.run, now: () => 0 })
    const all = Promise.all([s.details(), s.details({ paths: false }), s.processTable(), s.details()])
    await Bun.sleep(1)
    os.release()
    const [a, b, c, d] = await all
    expect(os.ran.length).toBe(1)
    expect(a).toBe(b)
    expect(a).toBe(d)
    expect(c.length).toBe(2)
  })

  test("a failed (empty) listing isn't cached", async () => {
    let out = ""
    const os = fakeOs(() => out)
    const s = new ProcessSampler({ platform: "win32", run: os.run, now: () => 0 })
    expect(await s.processTable()).toEqual([])
    out = "4\t0\t1000\tSystem\r\n"
    expect((await s.processTable()).length).toBe(1)
    expect(s.reads).toBe(2)
  })
})

describe("ProcessSampler (macOS commands, faked)", () => {
  const macOut = (cmd: string[]) => {
    const what = cmd.join(" ")
    if (what.includes("lstart")) return "  500     1  2048 Sun Nov 29 10:00:00 2026 /usr/bin/node\n"
    if (what.includes("command=")) return "  500 node /wt/server.js\n"
    if (cmd[0] === "lsof") return "p500\nn/wt\n"
    if (what.includes("comm=")) return "  500     1  2048 /usr/bin/node\n"
    return ""
  }

  test("without paths: one ps, no second ps and no lsof over every process", async () => {
    const os = fakeOs(macOut)
    const s = new ProcessSampler({ platform: "darwin", run: os.run, now: () => 0 })
    const rows = await s.details({ paths: false })
    expect(os.ran.map((c) => c[0])).toEqual(["ps"])
    expect(rows[0]).toMatchObject({ pid: 500, name: "node" })
    expect(rows[0]).not.toHaveProperty("cwd")
  })

  test("with paths: command lines and cwds; the memory view reuses that listing", async () => {
    const os = fakeOs(macOut)
    const s = new ProcessSampler({ platform: "darwin", run: os.run, now: () => 0 })
    const rows = await s.details({ paths: true })
    expect(os.ran.map((c) => c[0]).sort()).toEqual(["lsof", "ps", "ps"])
    expect(rows[0]).toMatchObject({ pid: 500, cmd: "node /wt/server.js", cwd: "/wt" })
    expect((await s.processTable()).map((r) => r.pid)).toEqual([500])
    expect(os.ran.length).toBe(3)
  })
})
