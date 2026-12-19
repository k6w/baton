import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { maskShown, streamerMode } from "./streamer.ts"

test("streamer mode: this project's ui.json, then yours, then config; a change to the file is seen", () => {
  const mine = mkdtempSync(join(tmpdir(), "baton-ui-"))
  const root = mkdtempSync(join(tmpdir(), "baton-proj-"))
  expect(streamerMode(root, undefined, mine)).toBe(false)
  expect(streamerMode(root, true, mine)).toBe(true)
  writeFileSync(join(mine, "ui.json"), JSON.stringify({ streamer: true }))
  expect(streamerMode(root, false, mine)).toBe(true)
  // toggled off: the same file, rewritten (a later mtime)
  writeFileSync(join(mine, "ui.json"), JSON.stringify({ streamer: false }))
  utimesSync(join(mine, "ui.json"), new Date(), new Date(Date.now() + 5000))
  expect(streamerMode(root, true, mine)).toBe(false)
  mkdirSync(join(root, ".baton"))
  writeFileSync(join(root, ".baton", "ui.json"), JSON.stringify({ streamer: true }))
  expect(streamerMode(root, false, mine)).toBe(true)
  // a broken or unrelated file falls through
  writeFileSync(join(root, ".baton", "ui.json"), "{ nope")
  expect(streamerMode(root, false, mine)).toBe(false)
})

test("what the web view is sent: displayed strings masked, identifiers the page posts back kept", () => {
  const v = maskShown({
    agents: [{ id: "a1", name: "w", status: "working", task: "mail bob@corp-mail.io the key sk-ant-abcdefghijklmnopqrstuvwx" }],
    attention: [{ kind: "approval", requestId: "req_bob@corp-mail.io", agentId: "a1", text: "call 10.1.2.3" }],
    n: 3,
    ok: true,
  })
  expect(v.agents[0]!.id).toBe("a1")
  expect(v.agents[0]!.status).toBe("working")
  expect(v.agents[0]!.task).not.toContain("bob@corp-mail.io")
  expect(v.agents[0]!.task).not.toContain("sk-ant-abc")
  expect(v.attention[0]!.requestId).toBe("req_bob@corp-mail.io")
  expect(v.attention[0]!.text).not.toContain("10.1.2.3")
  expect(v.n).toBe(3)
  expect(v.ok).toBe(true)
})
