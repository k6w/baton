import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonClient } from "@batonsh/sdk"
import { type Daemon, startDaemon } from "./daemon.ts"
import { git } from "./git.ts"

setDefaultTimeout(30_000)

let d: Daemon
let client: BatonClient

beforeAll(async () => {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const root = mkdtempSync(join(tmpdir(), "baton-revmodel-"))
  await git(root, ["init", "-q", "-b", "main"])
  writeFileSync(join(root, "a.ts"), "export const a = 1\n")
  await git(root, ["add", "-A"])
  await git(root, ["commit", "-q", "-m", "init"])
  d = await startDaemon({
    projectRoot: root,
    ephemeral: true,
    socketPath: join(root, "s.sock"),
    overrides: {
      orchestrator: { agent: "mock" },
      bus: { heartbeat_s: 0 },
      workspace: { reviewer: "mock", reviewer_model: "mock-smart" },
    },
  })
  client = await BatonClient.open(d.socketPath)
})

afterAll(async () => {
  client?.close()
  await d?.stop()
})

test("a review by the configured reviewer agent uses workspace.reviewer_model", async () => {
  const w = await client.spawn({ adapter: "mock", name: "author", options: { speed: 0 } })
  const { reviewer } = await d.runtime.collab.requestReview(w.agentId, {})
  expect(d.runtime.findAgent(reviewer)!.info.model).toBe("mock-smart")
})

test("naming the configured reviewer agent explicitly still uses its configured model", async () => {
  const w = await client.spawn({ adapter: "mock", name: "author2", options: { speed: 0 } })
  const { reviewer } = await d.runtime.collab.requestReview(w.agentId, { reviewer: "mock" })
  expect(d.runtime.findAgent(reviewer)!.info.model).toBe("mock-smart")
})
