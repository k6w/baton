import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Daemon, resumeMarkerPath, startDaemon } from "@batonsh/daemon"
import { BatonClient } from "@batonsh/sdk"
import { findSource, isBatonRepo, restartDaemons } from "./update-local.ts"

const saved = { cfg: process.env.BATON_CONFIG_DIR, state: process.env.BATON_STATE_DIR, check: process.env.BATON_NO_UPDATE_CHECK }
process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
process.env.BATON_NO_UPDATE_CHECK = "1"
afterAll(() => {
  for (const [k, v] of [
    ["BATON_CONFIG_DIR", saved.cfg],
    ["BATON_STATE_DIR", saved.state],
    ["BATON_NO_UPDATE_CHECK", saved.check],
  ] as const)
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
})

function fakeRepo(name = "batonsh-monorepo") {
  const dir = mkdtempSync(join(tmpdir(), "baton-src-"))
  mkdirSync(join(dir, "scripts"))
  mkdirSync(join(dir, "packages", "cli", "src"), { recursive: true })
  writeFileSync(join(dir, "scripts", "build.ts"), "")
  writeFileSync(join(dir, "packages", "cli", "src", "main.ts"), "")
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name }))
  return dir
}

describe("findSource", () => {
  const repo = fakeRepo()
  const other = mkdtempSync(join(tmpdir(), "baton-other-"))
  test("a Baton checkout is recognized; anything else isn't", () => {
    expect(isBatonRepo(repo)).toBe(true)
    expect(isBatonRepo(other)).toBe(false)
    expect(isBatonRepo(fakeRepo("some-other-app"))).toBe(false)
  })
  test("--source first, then the repo we're in, then update.source", () => {
    expect(findSource({ source: repo, gitTop: () => undefined })).toBe(repo)
    expect(() => findSource({ source: other, gitTop: () => undefined })).toThrow(/not a Baton source checkout/)
    expect(findSource({ cwd: join(repo, "packages"), gitTop: () => repo })).toBe(repo)
    // inside some other repo: the configured checkout
    expect(findSource({ gitTop: () => other, configured: repo })).toBe(repo)
    expect(() => findSource({ gitTop: () => other })).toThrow(/--source/)
  })
})

async function until(pred: () => boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(20)
  }
}

test("restart handshake: the daemon stops for the update, clients are told, the new one resumes the run", async () => {
  const root = mkdtempSync(join(tmpdir(), "baton-upd-proj-"))
  const opts = {
    projectRoot: root,
    socketPath: join(root, "t.sock"),
    overrides: { orchestrator: { enabled: false }, bus: { heartbeat_s: 0 }, workspace: { isolation: "shared" } },
  }
  const d1 = await startDaemon(opts)
  let d2: Daemon | undefined
  try {
    const tui = await BatonClient.open(d1.socketPath, "tui")
    let closed = false
    tui.onClose(() => (closed = true))
    const live = await tui.live()
    const a = await tui.spawn({ adapter: "mock", name: "alpha", options: { speed: 0 }, approval: "auto" })
    await until(() => live.state.agents.get(a.agentId)?.status === "ready")
    const oldRun = d1.runtime.runId

    const results = await restartDaemons({
      roots: [root, mkdtempSync(join(tmpdir(), "baton-no-daemon-"))],
      version: "9.9.9",
      drainMs: 5000,
      start: async (r) => {
        // the marker is there for the new daemon to take
        expect(existsSync(resumeMarkerPath(r))).toBe(true)
        d2 = await startDaemon({ ...opts, projectRoot: r })
      },
      log: () => {},
    })
    // the project without a daemon is skipped
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ root, runId: oldRun, restarted: true, busy: [] })
    // connected clients learn why, and which version takes over
    await until(() => closed)
    expect(tui.closing).toEqual({ reason: "update", version: "9.9.9" })
    await live.stop().catch(() => {})

    // the new daemon resumed the run: alpha is back, the marker is gone, the feed says so once
    expect(d2).toBeDefined()
    const rt = d2!.runtime
    expect(rt.runId).toBe(oldRun) // the same conversation goes on, under its own id
    await until(() => [...rt.agents.values()].some((x) => x.info.name === "alpha"))
    expect(existsSync(resumeMarkerPath(root))).toBe(false)
    await until(() =>
      rt.store.query({ runId: rt.runId, types: ["orch.note"] }).some((e) => String((e.data as { text: string }).text).startsWith("Baton updated to")),
    )
    expect(
      rt.store.query({ runId: rt.runId, types: ["orch.note"] }).filter((e) => String((e.data as { text: string }).text).startsWith("Baton updated")),
    ).toHaveLength(1)
  } finally {
    await d2?.stop()
    await d1.stop()
  }
})
