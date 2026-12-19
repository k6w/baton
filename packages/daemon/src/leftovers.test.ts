/**
 * Programs agents leave running, with the mock adapter: after a stop, one inbox item (End all /
 * Keep all / Choose / remember), nothing ended while undecided, rules and resources.leftovers
 * applied without asking, kept ones listed in the memory view, user processes never listed.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mockAdapter } from "@batonsh/adapter-mock"
import { attentionItems, BatonConfig, loadConfig } from "@batonsh/kernel"
import type { AgentAdapter, ProcDetail } from "@batonsh/protocol"
import { type JobLike, type LeftoverDeps, programKey } from "./leftovers.ts"
import { Runtime } from "./runtime.ts"

const MB = 1024 ** 2
const CLI = 4000
const runtimes: Runtime[] = []
afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.close()
})

async function until(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(5)
  }
}

/** A process table: Baton itself, the user's own programs, and what the agent left behind. */
function table(start: number, worktree: string, projectRoot: string): ProcDetail[] {
  return [
    { pid: 1, ppid: 0, rss: MB, name: "init" },
    // Baton (this test process) and its parent: never listed even if they were in the job
    { pid: process.pid, ppid: 77, rss: 100 * MB, name: "bun", started: start - 60_000 },
    { pid: 77, ppid: 1, rss: 10 * MB, name: "terminal", started: start - 120_000 },
    // the user's own programs: in the project root, or older than the agent's session
    { pid: 500, ppid: 1, rss: 300 * MB, name: "code", cwd: projectRoot, cmd: `code ${projectRoot}`, started: start - 3_600_000 },
    { pid: 501, ppid: 1, rss: 90 * MB, name: "node", cwd: projectRoot, started: start + 5_000, cmd: "node server.js" },
    { pid: 502, ppid: 1, rss: 50 * MB, name: "vim", cwd: worktree, started: start - 600_000 },
    // left behind: Blender (job member), a dev server in the worktree and its worker
    { pid: 600, ppid: 1, rss: 1200 * MB, name: "blender", started: start + 10_000 },
    { pid: 700, ppid: 1, rss: 150 * MB, name: "node", cwd: worktree, cmd: "node vite", started: start + 20_000 },
    { pid: 701, ppid: 700, rss: 40 * MB, name: "esbuild", started: start + 21_000 },
  ]
}

function setup(over: Record<string, unknown> = {}, deps: Partial<LeftoverDeps> = {}) {
  const ended: number[] = []
  const rules: { program: string; action: string }[] = []
  const assigned: number[] = []
  let alive = new Set<number>()
  let rows: ProcDetail[] = []
  const job: JobLike = {
    assign: (pid) => {
      assigned.push(pid)
      return true
    },
    // the job lists Blender (detached from the tree) — and, wrongly, Baton itself: must be excluded
    pids: () => [600, process.pid].filter((p) => alive.has(p)),
    close: () => {},
  }
  const pidful: AgentAdapter = {
    ...mockAdapter,
    id: "pidful",
    async start(cfg, ctx) {
      const s = await mockAdapter.start(cfg, ctx)
      return Object.assign(s, { pids: () => [CLI] })
    },
  }
  const projectRoot = mkdtempSync(join(tmpdir(), "baton-leftovers-"))
  const worktree = join(projectRoot, ".baton", "worktrees", "w")
  const config = BatonConfig.parse({
    bus: { heartbeat_s: 0 },
    workspace: { isolation: "shared" },
    agents: { pidful: { adapter: "pidful", options: { speed: 0 } } },
    ...over,
  })
  const leftovers: Partial<LeftoverDeps> = {
    readDetails: async () => rows.filter((r) => alive.has(r.pid)),
    readPorts: async () => new Map([[700, [5173]]]),
    end: async (pid) => {
      ended.push(pid)
      alive.delete(pid)
      return true
    },
    createJob: () => job,
    saveRule: (program, action) => rules.push({ program, action }),
    settleMs: 0,
    ...deps,
  }
  // `undefined` in deps: use the runtime's own
  for (const [k, v] of Object.entries(leftovers)) if (v === undefined) delete leftovers[k as keyof LeftoverDeps]
  const rt = new Runtime({ projectRoot, config, readProcessTable: async () => rows, leftovers })
  rt.registry.register(pidful)
  runtimes.push(rt)
  const start = Date.now()
  rows = table(start, worktree, projectRoot)
  alive = new Set(rows.map((r) => r.pid))
  /** Pretend the agent works in its own worktree (the sweep only looks there). */
  const asWorktree = (agentId: string, name: string) =>
    rt.collab.workspaces.byAgent.set(agentId, { agentId, agentName: name, mode: "worktree", path: worktree } as never)
  return { rt, ended, rules, assigned, alive: () => alive, worktree, asWorktree }
}

const leftoverItems = (rt: Runtime) => attentionItems(rt.state).filter((i) => i.kind === "leftovers")

async function stoppedWorker(s: ReturnType<typeof setup>) {
  const w = await s.rt.spawn({ adapter: "pidful", name: "codex-1", approval: "yolo", options: { speed: 0 } })
  s.asWorktree(w.agentId, "codex-1")
  await until(() => s.assigned.includes(CLI))
  await s.rt.kill(w.agentId)
  return w
}

describe("leftovers after an agent stops", () => {
  test("one inbox item lists every program left behind; user processes and Baton never appear; nothing is ended", async () => {
    const s = setup()
    const w = await stoppedWorker(s)
    // the CLI went into the agent's job as soon as its pid was known
    expect(s.assigned).toContain(CLI)
    await until(() => leftoverItems(s.rt).length === 1)
    const [item] = leftoverItems(s.rt)
    expect(item?.title).toBe("codex-1 left 3 programs running")
    expect(item?.agentId).toBe(w.agentId)
    const batch = s.rt.state.leftovers.get(item?.batchId as string)
    expect(batch?.procs.map((p) => p.pid).sort()).toEqual([600, 700, 701])
    // name, memory, age, port
    expect(item?.detail).toContain("blender 1.2 GB")
    expect(item?.detail).toContain(":5173")
    expect(batch?.procs.find((p) => p.pid === 700)?.ports).toEqual([5173])
    expect(s.ended).toEqual([])
    // waiting ones show in the memory view too
    const snap = await s.rt.resources.snapshot()
    expect(snap.leftovers?.map((l) => [l.pid, !!l.pending]).sort()).toEqual([
      [600, true],
      [700, true],
      [701, true],
    ])
  })

  test("End all ends each program and clears the item", async () => {
    const s = setup()
    await stoppedWorker(s)
    await until(() => leftoverItems(s.rt).length === 1)
    const id = leftoverItems(s.rt)[0]?.batchId as string
    const r = await s.rt.leftovers.resolve(id, [600, 700, 701])
    expect(r.ended.sort()).toEqual([600, 700, 701])
    expect(s.ended.sort()).toEqual([600, 700, 701])
    expect(leftoverItems(s.rt)).toHaveLength(0)
    await expect(s.rt.leftovers.resolve(id, [])).rejects.toThrow(/already decided/)
  })

  test("Keep all leaves them running; they are listed in /mem and can be ended there", async () => {
    const s = setup()
    await stoppedWorker(s)
    await until(() => leftoverItems(s.rt).length === 1)
    const id = leftoverItems(s.rt)[0]?.batchId as string
    const r = await s.rt.leftovers.resolve(id, [])
    expect(r.kept.sort()).toEqual([600, 700, 701])
    expect(s.ended).toEqual([])
    expect(leftoverItems(s.rt)).toHaveLength(0)
    const snap = await s.rt.resources.snapshot()
    expect(snap.leftovers?.map((l) => l.pid).sort()).toEqual([600, 700, 701])
    expect(snap.leftovers?.every((l) => !l.pending && l.agent === "codex-1")).toBe(true)
    expect(await s.rt.leftovers.endKept(600)).toEqual({ ok: true, name: "blender" })
    expect(s.ended).toEqual([600])
    await expect(s.rt.leftovers.endKept(500)).rejects.toThrow(/not one an agent left running/)
  })

  test("Choose ends only the picked ones; remember turns each choice into a rule", async () => {
    const s = setup()
    await stoppedWorker(s)
    await until(() => leftoverItems(s.rt).length === 1)
    const id = leftoverItems(s.rt)[0]?.batchId as string
    const r = await s.rt.leftovers.resolve(id, [700, 701], ["Blender", "node"])
    expect(r.ended.sort()).toEqual([700, 701])
    expect(r.kept).toEqual([600])
    expect(s.ended.sort()).toEqual([700, 701])
    expect(s.rules).toEqual([
      { program: "blender", action: "keep" },
      { program: "node", action: "end" },
    ])
  })

  test("a pid that now belongs to another program is not ended", async () => {
    const s = setup()
    await stoppedWorker(s)
    await until(() => leftoverItems(s.rt).length === 1)
    const id = leftoverItems(s.rt)[0]?.batchId as string
    // Blender exited and its pid went to something else
    const reused = s.rt.leftovers as unknown as { deps: LeftoverDeps }
    const read = reused.deps.readDetails
    reused.deps.readDetails = async () => (await read()).map((r) => (r.pid === 600 ? { ...r, name: "explorer" } : r))
    await s.rt.leftovers.resolve(id, [600])
    expect(s.ended).toEqual([])
  })

  test("rules decide without asking; the rest still ask", async () => {
    const s = setup({ resources: { leftover_rules: { blender: "keep", esbuild: "end" } } })
    await stoppedWorker(s)
    await until(() => leftoverItems(s.rt).length === 1)
    expect(s.ended).toEqual([701])
    const id = leftoverItems(s.rt)[0]?.batchId as string
    expect(s.rt.state.leftovers.get(id)?.procs.map((p) => p.pid)).toEqual([700])
    expect(leftoverItems(s.rt)[0]?.title).toBe("codex-1 left a program running")
    const snap = await s.rt.resources.snapshot()
    expect(snap.leftovers?.find((l) => l.pid === 600)?.pending).toBeUndefined()
  })

  test('resources.leftovers = "end" ends them all; "keep" keeps them, no inbox item either way', async () => {
    const a = setup({ resources: { leftovers: "end" } })
    await stoppedWorker(a)
    await until(() => a.ended.length === 3)
    expect(leftoverItems(a.rt)).toHaveLength(0)
    const b = setup({ resources: { leftovers: "keep", leftover_rules: { esbuild: "end" } } })
    await stoppedWorker(b)
    await until(() => b.ended.length === 1)
    await Bun.sleep(20)
    expect(b.ended).toEqual([701])
    expect(leftoverItems(b.rt)).toHaveLength(0)
    expect((await b.rt.resources.snapshot()).leftovers?.map((l) => l.pid).sort()).toEqual([600, 700])
  })

  test("while the agent's own tree is still being ended, its processes are not leftovers", async () => {
    let reads = 0
    const s = setup(
      {},
      {
        readDetails: async () => {
          reads++
          const base = table(Date.now() - 60_000, "/nowhere", "/proj").filter((r) => r.pid === 600)
          // the CLI and its MCP server take two looks to go away
          const dying = [
            { pid: CLI, ppid: 1, rss: 300 * MB, name: "codex" },
            { pid: CLI + 1, ppid: CLI, rss: 80 * MB, name: "node" },
          ]
          return reads <= 2 ? [...base, ...dying] : base
        },
      },
    )
    const w = await s.rt.spawn({ adapter: "pidful", name: "w", approval: "yolo", options: { speed: 0 } })
    await until(() => s.assigned.includes(CLI))
    await s.rt.kill(w.agentId)
    await until(() => leftoverItems(s.rt).length === 1)
    expect(reads).toBe(3)
    expect(s.rt.state.leftovers.get(leftoverItems(s.rt)[0]?.batchId as string)?.procs.map((p) => p.pid)).toEqual([600])
  })

  test("command lines are asked for only to match a worktree; a slow-dying CLI is looked at less and less often", async () => {
    const asked: { paths?: boolean; maxAgeMs?: number; at: number }[] = []
    let dying = true
    const rowsOf = (base: ProcDetail[]) => (dying ? [...base, { pid: CLI, ppid: 1, rss: MB, name: "codex" }] : base)
    const s = setup(
      {},
      {
        settleMs: 40,
        rootWaitMs: 5000,
        readDetails: async (o) => {
          asked.push({ ...o, at: Date.now() })
          return rowsOf(table(Date.now() - 60_000, "/nowhere", "/proj").filter((r) => r.pid === 600))
        },
      },
    )
    const w = await s.rt.spawn({ adapter: "pidful", name: "w", approval: "yolo", options: { speed: 0 } })
    await until(() => s.assigned.includes(CLI))
    await s.rt.kill(w.agentId)
    await until(() => asked.length >= 3, 5000)
    dying = false
    await until(() => leftoverItems(s.rt).length === 1)
    // no worktree: nothing to match command lines against
    expect(asked.every((a) => a.paths === false)).toBe(true)
    // waits double: 250, then 500 ms… (not a look every 250 ms until the CLI is gone). Lower bounds
    // only (load only makes gaps longer), with slack: Bun's timers can fire a few ms early
    const gaps = asked.slice(1, 3).map((a, i) => a.at - asked[i]!.at)
    expect(gaps[0]!).toBeGreaterThanOrEqual(230)
    expect(gaps[1]!).toBeGreaterThanOrEqual(470)

    const t = setup(
      {},
      {
        readDetails: async (o) => {
          asked.push({ ...o, at: 0 })
          return []
        },
      },
    )
    asked.length = 0
    await stoppedWorker(t)
    await until(() => asked.length > 0)
    expect(asked[0]!.paths).toBe(true)
  })

  test("an agent without its own worktree: only its job counts (the project root is the user's)", async () => {
    const s = setup()
    const w = await s.rt.spawn({ adapter: "pidful", name: "w", approval: "yolo", options: { speed: 0 } })
    await until(() => s.assigned.includes(CLI))
    await s.rt.kill(w.agentId)
    await until(() => leftoverItems(s.rt).length === 1)
    const id = leftoverItems(s.rt)[0]?.batchId as string
    expect(s.rt.state.leftovers.get(id)?.procs.map((p) => p.pid)).toEqual([600])
  })

  test("programs that exit on their own clear the item; agents without processes never sweep", async () => {
    const s = setup()
    await stoppedWorker(s)
    await until(() => leftoverItems(s.rt).length === 1)
    for (const p of [600, 700, 701]) s.alive().delete(p)
    s.rt.leftovers.prune([{ pid: 1, ppid: 0, rss: 1, name: "init" }])
    expect(leftoverItems(s.rt)).toHaveLength(0)

    let reads = 0
    const t = setup(
      {},
      {
        readDetails: async () => {
          reads++
          return []
        },
      },
    )
    t.rt.registry.register({ ...mockAdapter, id: "plain" })
    const w = await t.rt.spawn({ adapter: "plain", name: "plain-1", approval: "yolo", options: { speed: 0 } })
    await t.rt.kill(w.agentId)
    await Bun.sleep(20)
    expect(reads).toBe(0)
  })

  test("sleeping counts as stopping: what it left is asked about, the job stays for the wake", async () => {
    const s = setup({ resources: { idle_sleep_s: 0 } })
    const w = await s.rt.spawn({ adapter: "pidful", name: "w", approval: "yolo", options: { speed: 0 } })
    await until(() => s.assigned.includes(CLI))
    await until(() => s.rt.state.agents.get(w.agentId)?.status === "ready")
    // the mock can resume, so it can sleep
    expect(await s.rt.sleepAgent(w.agentId)).toBe(true)
    await until(() => leftoverItems(s.rt).length === 1)
    expect(s.rt.state.leftovers.get(leftoverItems(s.rt)[0]?.batchId as string)?.procs.map((p) => p.pid)).toEqual([600])
  })

  test("Baton exiting: rules still apply, nobody is asked, undecided programs keep running", async () => {
    const s = setup({ resources: { leftover_rules: { esbuild: "end" } } })
    const w = await s.rt.spawn({ adapter: "pidful", name: "codex-1", approval: "yolo", options: { speed: 0 } })
    s.asWorktree(w.agentId, "codex-1")
    await until(() => s.assigned.includes(CLI))
    const events: string[] = []
    s.rt.store.subscribe((e) => events.push(e.type === "orch.note" ? `note:${e.data.text}` : e.type))
    await s.rt.close()
    expect(s.ended).toEqual([701])
    expect(events).not.toContain("leftovers.found")
    expect(events.find((e) => e.includes("Baton exited before anyone decided"))).toContain("blender")
  })
})

describe("remember", () => {
  test("a rule is saved to the user's config (comments kept) and applies right away", async () => {
    const dir = mkdtempSync(join(tmpdir(), "baton-cfg-"))
    const prev = process.env.BATON_CONFIG_DIR
    process.env.BATON_CONFIG_DIR = dir
    try {
      // the runtime's own saver, not the recording one
      const s = setup({}, { saveRule: undefined })
      await stoppedWorker(s)
      await until(() => leftoverItems(s.rt).length === 1)
      await s.rt.leftovers.resolve(leftoverItems(s.rt)[0]?.batchId as string, [], ["blender"])
      const text = readFileSync(join(dir, "config.toml"), "utf8")
      expect(text).toContain("[resources.leftover_rules]")
      expect(text).toContain('blender = "keep"')
      expect(loadConfig({}).config.resources.leftover_rules).toEqual({ blender: "keep" })
      expect(s.rt.config.resources.leftover_rules.blender).toBe("keep")
    } finally {
      if (prev === undefined) delete process.env.BATON_CONFIG_DIR
      else process.env.BATON_CONFIG_DIR = prev
    }
  })

  test("program names: case and .exe don't matter", () => {
    expect(programKey("Blender.EXE")).toBe("blender")
    expect(programKey(" node ")).toBe("node")
  })
})

describe("for real (Windows)", () => {
  test.skipIf(process.platform !== "win32")(
    "a program started with cmd /c start is found through the job, asked about, and ended",
    async () => {
      const { JobObject, endProcess, readListeningPorts, readProcessDetails, terminateProcess } = await import("@batonsh/protocol")
      const { LeftoverManager } = await import("./leftovers.ts")
      const events: { type: string; data: unknown }[] = []
      const m = new LeftoverManager({
        readDetails: () => readProcessDetails(),
        readPorts: () => readListeningPorts(),
        end: (pid) => endProcess(pid, { terminate: terminateProcess }),
        mode: () => "ask",
        rules: () => ({}),
        saveRule: () => {},
        emit: (ev) => void events.push(ev as never),
        livePids: () => [],
        createJob: () => JobObject.create(),
        settleMs: 200,
      })
      const cmd = Bun.spawn(["cmd.exe", "/d", "/c", 'ping -n 2 127.0.0.1 >nul & start "" /b ping -n 60 127.0.0.1'], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
        windowsVerbatimArguments: true,
      })
      m.track("a1", [cmd.pid])
      await cmd.exited
      const found = await m.collect("a1", { name: "codex-1", final: true })
      const ping = found.filter((p) => p.name.toLowerCase() === "ping")
      try {
        expect(ping).toHaveLength(1)
        expect(ping[0]?.via).toBe("job")
        // never Baton (this process) or anything it descends from
        expect(found.some((p) => p.pid === process.pid)).toBe(false)
        const ev = events.find((e) => e.type === "leftovers.found") as { data: { batchId: string; procs: { pid: number }[] } } | undefined
        expect(ev?.data.procs.map((p) => p.pid)).toContain(ping[0]?.pid as number)
        const r = await m.resolve(ev?.data.batchId as string, [ping[0]?.pid as number])
        expect(r.ended).toEqual([ping[0]?.pid as number])
        await Bun.sleep(300)
        expect(() => process.kill(ping[0]?.pid as number, 0)).toThrow()
      } finally {
        for (const p of found) terminateProcess(p.pid)
      }
    },
    60_000,
  )
})
