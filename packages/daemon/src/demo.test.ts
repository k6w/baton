import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BatonEvent } from "@batonsh/protocol"
import { BatonClient } from "@batonsh/sdk"
import { startDaemon } from "./daemon.ts"

async function run(showcase: boolean, task: string) {
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-demo-test-"))
  const d = await startDaemon({ projectRoot: root, ephemeral: true, socketPath: join(root, "s.sock"), demo: { workers: 2, speed: 0.02, showcase } })
  const events: BatonEvent[] = []
  const unsubscribe = d.runtime.store.subscribe((e) => {
    events.push(e)
    // one demo worker asks before each command or edit: allow them, as you would
    if (e.type === "permission.requested" && e.agentId) void d.runtime.resolvePermission(e.agentId, e.data.requestId, "allow_once")
  })
  const client = await BatonClient.open(d.socketPath, "test")
  const off = () => {
    unsubscribe()
    client.close()
  }
  return { d, events, off, submit: () => client.submit(task) }
}

async function until(pred: () => boolean, ms = 20_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(20)
  }
}

test("showcase demo: only the first worker asks; finished work is reviewed and merged", async () => {
  const { d, events, off, submit } = await run(true, "fix the login redirect, ask me")
  try {
    await submit()
    await until(() => events.some((e) => e.type === "question.requested"))
    const q = events.find((e) => e.type === "question.requested")!
    await d.runtime.answerQuestion(q.agentId as string, q.data.requestId, { "Which approach should I take for the theme tokens?": "CSS variables" })
    const workers = () => [...d.runtime.agents.values()].filter((a) => a.info.parentId)
    await until(() => workers().length === 2 && workers().every((a) => events.some((e) => e.type === "turn.completed" && e.agentId === a.info.agentId)))
    // the merge queue settles a few (scaled) seconds after the last worker finishes
    await Bun.sleep(600)
    expect(events.filter((e) => e.type === "question.requested")).toHaveLength(1)
    const merged = events.filter((e) => e.type === "workspace.merge" && e.data.status === "merged")
    const changed = new Set(events.filter((e) => e.type === "workspace.changed" && e.data.files.length).map((e) => e.agentId))
    expect(merged.map((e) => e.agentId).sort()).toEqual([...changed].sort())
    expect(events.filter((e) => e.type === "review.verdict").length).toBe(merged.length)
  } finally {
    off()
    await d.stop()
  }
}, 60_000)

test("without showcase the demo stays as it was: no worktrees, reviews or merges", async () => {
  const { d, events, off, submit } = await run(false, "fix the typo")
  try {
    await submit()
    const workers = () => [...d.runtime.agents.values()].filter((a) => a.info.parentId)
    await until(() => workers().length === 2 && workers().every((a) => events.some((e) => e.type === "turn.completed" && e.agentId === a.info.agentId)))
    await Bun.sleep(300)
    expect(events.some((e) => e.type === "workspace.merge" || e.type === "review.requested")).toBe(false)
    expect(events.some((e) => e.type === "workspace.created" && e.data.mode === "worktree")).toBe(false)
  } finally {
    off()
    await d.stop()
  }
}, 60_000)
