import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Runtime } from "./runtime.ts"
import { drainAgents, listDaemons, registerDaemon, resumeMarkerPath, takeResumeMarker, unregisterDaemon, writeResumeMarker } from "./update-restart.ts"

const savedState = process.env.BATON_STATE_DIR
process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
afterAll(() => {
  if (savedState === undefined) delete process.env.BATON_STATE_DIR
  else process.env.BATON_STATE_DIR = savedState
})

test("resume marker: taken once, stale ones ignored", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-proj-"))
  expect(takeResumeMarker(root)).toBeUndefined()
  writeResumeMarker(root, { runId: "r1", version: "9.9.9" })
  expect(takeResumeMarker(root)).toMatchObject({ runId: "r1", version: "9.9.9" })
  expect(existsSync(resumeMarkerPath(root))).toBe(false)
  expect(takeResumeMarker(root)).toBeUndefined()
  // an update whose restart never came (an hour ago) doesn't resume anything later
  writeResumeMarker(root, { runId: "r2", version: "9.9.9" })
  expect(takeResumeMarker(root, Date.now() + 60 * 60 * 1000)).toBeUndefined()
  expect(existsSync(resumeMarkerPath(root))).toBe(false)
  writeFileSync(resumeMarkerPath(root), "{not json")
  expect(takeResumeMarker(root)).toBeUndefined()
})

/** A runtime with agents that finish their turn after `turnMs`, or when interrupted. */
function fakeRuntime(turns: Record<string, number>) {
  const interrupted: string[] = []
  const agents = new Map(
    Object.entries(turns).map(([name, ms]) => {
      const a = { busy: true, closing: false, info: { agentId: name, name } }
      if (ms >= 0) setTimeout(() => (a.busy = false), ms)
      return [name, a]
    }),
  )
  const rt = {
    agents,
    async interrupt(id: string) {
      interrupted.push(id)
      const a = agents.get(id)
      if (a) a.busy = false
    },
  }
  return { rt: rt as unknown as Runtime, interrupted }
}

test("drain: waits for busy agents to finish their turn", async () => {
  const { rt, interrupted } = fakeRuntime({ alpha: 50, beta: 120 })
  const t = Date.now()
  expect(await drainAgents(rt, { drainMs: 5000 })).toEqual(["alpha", "beta"])
  expect(Date.now() - t).toBeGreaterThanOrEqual(100)
  expect(interrupted).toEqual([])
})

test("drain: one that doesn't finish in time is interrupted (it resumes with its session)", async () => {
  const { rt, interrupted } = fakeRuntime({ alpha: 20, stuck: -1 })
  await drainAgents(rt, { drainMs: 300 })
  expect(interrupted).toEqual(["stuck"])
})

test("drain --now: interrupts right away", async () => {
  const { rt, interrupted } = fakeRuntime({ alpha: 10_000, beta: 10_000 })
  const t = Date.now()
  await drainAgents(rt, { drainMs: 10_000, interrupt: true })
  expect(Date.now() - t).toBeLessThan(2000)
  expect(interrupted.sort()).toEqual(["alpha", "beta"])
})

test("daemon registry: running ones listed, dead ones cleaned up", () => {
  const a = mkdtempSync(join(tmpdir(), "baton-proj-"))
  const b = mkdtempSync(join(tmpdir(), "baton-proj-"))
  registerDaemon({ root: a, pid: process.pid, version: "1.0.0", startedAt: 1 })
  // a pid that can't be running
  registerDaemon({ root: b, pid: 2 ** 22 + 12345, version: "1.0.0", startedAt: 1 })
  expect(listDaemons().map((d) => d.root)).toEqual([a])
  // only the daemon that registered removes the entry
  unregisterDaemon(a, 1)
  expect(listDaemons()).toHaveLength(1)
  unregisterDaemon(a)
  expect(listDaemons()).toEqual([])
})
