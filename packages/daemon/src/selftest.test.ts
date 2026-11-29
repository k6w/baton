import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { noticeFor } from "@batonsh/kernel"
import type { AgentAdapter, AgentEvent, AgentSession, BatonEvent } from "@batonsh/protocol"
import { handleInput, runSelftestInBackground } from "./input.ts"
import { AdapterRegistry } from "./registry.ts"
import type { Runtime } from "./runtime.ts"
import { costOf, formatSelftest, realEstimate, runSelftest } from "./selftest.ts"
import { harness } from "./testing.ts"

const caps = { steer: false, interrupt: true, resume: false, fork: false, diff: true, usage: true, cost: false, permissions: true, mcp: false, models: [] }

/** A fake agent: `turn` decides what a prompt does; `startFails` makes start() throw. */
function fake(
  id: string,
  o: { version?: string; family?: string; turn?: "never" | "ok"; startFails?: string; exits?: boolean },
): AgentAdapter & { prompts: number } {
  const a = {
    id,
    displayName: id,
    family: o.family ?? "mock",
    binaries: [],
    prompts: 0,
    async detect() {
      return { installed: true, version: o.version ?? "1.0.0", auth: "ok" as const, protocols: ["fake"] }
    },
    capabilities: () => caps,
    async start(_cfg, ctx): Promise<AgentSession> {
      if (o.startFails) throw new Error(o.startFails)
      const emit = (e: AgentEvent) => ctx.emit(e)
      queueMicrotask(() => emit({ type: "agent.status", data: { status: "ready" } }))
      if (o.exits) setTimeout(() => emit({ type: "agent.exited", data: { code: 1, reason: "unknown flag --output-format" } }), 5)
      return {
        prompt: async () => {
          a.prompts++
          emit({ type: "agent.status", data: { status: "busy" } })
          emit({ type: "turn.started", data: { turnId: "t1" } })
          // "never": the turn starts and then nothing more happens
          if (o.turn === "never") return
          emit({ type: "tool.call", data: { toolCallId: "c1", kind: "edit", name: "Write", title: "Write(hello.txt)" } })
          emit({ type: "tool.update", data: { toolCallId: "c1", status: "completed", content: [{ type: "diff", path: "hello.txt", newText: "hi\n" }] } })
          emit({ type: "usage.updated", data: { input: 10, output: 2, costUsd: 0.001 } })
          emit({ type: "turn.completed", data: { turnId: "t1" } })
          emit({ type: "agent.status", data: { status: "ready" } })
        },
        interrupt: async () => {},
        respondPermission: async () => {},
        resumeId: () => undefined,
        close: async () => {},
      }
    },
  } satisfies AgentAdapter & { prompts: number }
  return a
}

function registry(...adapters: AgentAdapter[]) {
  const r = new AdapterRegistry()
  for (const a of adapters) r.register(a)
  return r
}

const stateFile = () => join(mkdtempSync(join(tmpdir(), "baton-selftest-")), "selftest.json")
const fast = { turnTimeoutMs: 1500, startTimeoutMs: 2000, graceMs: 50 }

describe("selftest", () => {
  test("the mock agent passes the whole contract for free", async () => {
    const r = await runSelftest(registry(), { agents: ["mock"], stateFile: false, ...fast, turnTimeoutMs: 20_000 })
    const row = r.rows[0]!
    expect(row.detect.state).toBe("ok")
    expect(row.contract).toEqual({ state: "ok", detail: "a full turn (simulated, free)" })
    expect(row.real.state).toBe("skip")
    expect(r.broken).toEqual([])
  })

  test("an agent that never completes a turn is reported broken, with the reason", async () => {
    const r = await runSelftest(registry(fake("stuck", { turn: "never" })), { agents: ["stuck"], stateFile: false, ...fast })
    const row = r.rows[0]!
    expect(row.contract.state).toBe("fail")
    expect(row.contract.detail).toContain("the turn never completed within 2s")
    expect(row.contract.detail).toContain("turn.started")
    expect(r.broken).toEqual(["stuck"])
    expect(formatSelftest(r)).toContain("broken: stuck")
  })

  test("without --real a paid agent only gets the free handshake: no prompt is sent", async () => {
    const paid = fake("paid", { family: "paid", turn: "ok" })
    const r = await runSelftest(registry(paid), { agents: ["paid"], stateFile: false, ...fast })
    expect(paid.prompts).toBe(0)
    expect(r.rows[0]!.contract).toEqual({ state: "ok", detail: "session starts (no prompt sent)" })
    expect(r.rows[0]!.real).toEqual({ state: "skip", detail: "needs --real" })
  })

  test("a session that won't start, or exits right away, fails the contract", async () => {
    const r = await runSelftest(
      registry(
        fake("nostart", { family: "paid", startFails: "claude failed to start: unknown option\nstack…" }),
        fake("dies", { family: "paid", exits: true }),
      ),
      { agents: ["nostart", "dies", "nope"], stateFile: false, ...fast },
    )
    const [nostart, dies, nope] = r.rows
    expect(nostart!.contract).toEqual({ state: "fail", detail: "claude failed to start: unknown option" })
    expect(dies!.contract.detail).toBe("exited right after starting: unknown flag --output-format")
    expect(nope!.detect.state).toBe("fail")
    expect(r.broken).toEqual(["nostart", "dies", "nope"])
  })

  test("--real checks the file and the diff (a fake agent that writes nothing fails)", async () => {
    const r = await runSelftest(registry(fake("paid", { family: "paid", turn: "ok" })), { agents: ["paid"], real: true, stateFile: false, ...fast })
    const row = r.rows[0]!
    expect(row.contract.state).toBe("ok")
    expect(row.real).toEqual({ state: "fail", detail: "hello.txt wasn't created" })
    expect(row.costUsd).toBe(0.001)
  })

  test("remembers the last good version and says what it broke since", async () => {
    const file = stateFile()
    await runSelftest(registry(fake("cli", { version: "2.0.0", turn: "ok" })), { agents: ["cli"], stateFile: file, ...fast })
    expect(JSON.parse(readFileSync(file, "utf8")).agents.cli.lastGood.version).toBe("2.0.0")
    const r = await runSelftest(registry(fake("cli", { version: "2.1.0", turn: "never" })), { agents: ["cli"], stateFile: file, ...fast })
    expect(r.rows[0]!.brokeSince).toBe("2.0.0")
    expect(r.rows[0]!.notes[0]).toBe("broke since 2.0.0 (now 2.1.0)")
    expect(formatSelftest(r)).toContain("broken: cli (since 2.0.0)")
    // the failure doesn't overwrite the last good version
    expect(JSON.parse(readFileSync(file, "utf8")).agents.cli.lastGood.version).toBe("2.0.0")
  })

  test("costs add up from cumulative and delta usage; the estimate names the cap", () => {
    const u = (costUsd: number, mode: "cumulative" | "delta"): AgentEvent => ({ type: "usage.updated", data: { costUsd, mode } })
    expect(costOf([u(0.1, "cumulative"), u(0.2, "cumulative")])).toBe(0.2)
    expect(costOf([u(0.1, "delta"), u(0.2, "delta")])).toBeCloseTo(0.3)
    expect(costOf([])).toBeUndefined()
    expect(realEstimate(2, 0.5)).toContain("capped at $0.50 per agent")
  })
})

describe("/selftest", () => {
  const notes = (rt: Runtime) => {
    const out: BatonEvent<"orch.note">[] = []
    rt.store.subscribe((e) => {
      if (e.type === "orch.note") out.push(e as BatonEvent<"orch.note">)
    })
    return out
  }
  const until = async (cond: () => boolean, ms = 20_000) => {
    const end = Date.now() + ms
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
  }

  test("runs in the background and posts the table as a note", async () => {
    process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-selftest-state-"))
    const { rt } = harness()
    try {
      const seen = notes(rt)
      const r = await handleInput(rt, "/selftest mock")
      expect(r.output).toBe("checking mock in the background (no tokens spent): the table arrives as a note")
      // a second one while it runs doesn't start another
      expect((await handleInput(rt, "/selftest mock")).output).toContain("already running")
      await until(() => seen.length > 0)
      expect(seen[0]!.data.level).toBe("info")
      expect(seen[0]!.data.text).toStartWith("selftest: nothing broken\nagent")
      expect(noticeFor(seen[0]!, rt.state)).toBeUndefined()
    } finally {
      await rt.close()
      delete process.env.BATON_STATE_DIR
    }
  })

  test("a broken agent makes it an error note, which notifies", async () => {
    const { rt } = harness()
    try {
      rt.registry.register(fake("stuck", { turn: "never" }))
      const seen = notes(rt)
      await runSelftestInBackground(rt, { agents: ["stuck"], stateFile: false, ...fast })
      expect(seen[0]!.data.level).toBe("error")
      expect(seen[0]!.data.text).toStartWith("selftest: stuck broke\n")
      expect(noticeFor(seen[0]!, rt.state)).toEqual({ kind: "error", title: "Baton — needs a look", body: "selftest: stuck broke" })
    } finally {
      await rt.close()
    }
  })
})
