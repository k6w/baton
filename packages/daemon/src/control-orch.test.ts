/** Orchestration features through the control API (what the TUI / web view call). */
import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { startDaemon } from "./daemon.ts"

async function daemon() {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-orch-ctl-"))
  const d = await startDaemon({ projectRoot: root, socketPath: join(root, "s.sock"), overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } } })
  const c = await BatonClient.open(d.socketPath)
  return { d, c, root }
}

test("run.digest summarizes the run since a moment", async () => {
  const { d, c } = await daemon()
  try {
    const since = Date.now() - 1
    const w = await d.runtime.spawn({ adapter: "mock", name: "w", options: { speed: 0 } })
    d.runtime.emit({ type: "workspace.merge", data: { status: "merged", files: ["a.ts"] } }, w.agentId)
    const r = await c.call("run.digest", { since })
    expect(r.digest.merged.map((m) => m.agent)).toEqual(["w"])
    expect(r.digest.spawned.map((m) => m.agent)).toEqual(["w"])
    expect(r.text).toContain("1 merged")
    expect(r.text).toContain("⎇ w merged 1 file")
  } finally {
    c.close()
    await d.stop()
  }
})

test("team.poll asks fresh read-only agents and returns the answers side by side", async () => {
  const { d, c } = await daemon()
  try {
    const r = await c.call("team.poll", { question: "pong", fresh: 2, adapters: ["mock"], timeoutMs: 10_000 })
    expect(r.answers.length).toBe(2)
    expect(r.answers.every((a) => a.adapter === "mock")).toBe(true)
    expect(r.text).toContain("## Poll: pong")
  } finally {
    c.close()
    await d.stop()
  }
})
