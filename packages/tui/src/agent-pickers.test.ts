import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startDaemon } from "@batonsh/daemon"
import { SETTINGS } from "@batonsh/kernel"
import { BatonClient } from "@batonsh/sdk"
import { agentOptions, detectedAgents } from "./agents.ts"
import { completions } from "./completion.ts"

test("agent pickers and /spawn list what the daemon detects as installed, never mock", async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-pickers-"))
  const d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: { orchestrator: { agent: "mock" }, bus: { heartbeat_s: 0 } },
  })
  const client = await BatonClient.open(d.socketPath)
  try {
    const live = await client.live()
    const config = (await client.call("config.get", {})).config as never
    for (let i = 0; i < 400 && detectedAgents(client).length === 0; i++) await Bun.sleep(25)
    const truth = (await client.call("agents.detect", undefined)).adapters
    const installed = truth.filter((a) => a.installed && a.id !== "mock").map((a) => a.id)
    expect(detectedAgents(client).length).toBe(truth.length)
    expect(agentOptions(detectedAgents(client), "").map((o) => o.id)).toEqual(installed)
    const spawn = completions("/spawn ", live.state, config, client).filter((c) => c.detail?.startsWith("adapter"))
    // the list is capped, so check membership: nothing offered is missing from the machine
    expect(spawn.length).toBeGreaterThan(0)
    for (const c of spawn) expect(installed).toContain(c.label)
    expect(spawn.map((c) => c.label)).not.toContain("mock")
    await live.stop()
  } finally {
    client.close()
    await d.stop()
  }
}, 30000)

test("settings: every agent picker is an adapter picker; the reviewer allows auto and has a model setting", () => {
  const by = (k: string) => SETTINGS.find((s) => s.key === k)!
  expect(by("defaults.worker").type).toEqual({ kind: "adapter" })
  expect(by("orchestrator.agent").type).toEqual({ kind: "adapter" })
  expect(by("workspace.reviewer").type).toEqual({ kind: "adapter", auto: true })
  expect(by("workspace.reviewer_model").type).toMatchObject({ kind: "model", adapterKey: "workspace.reviewer" })
})
