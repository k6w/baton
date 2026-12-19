import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { projectPaths } from "@batonsh/kernel"
import { BatonClient, discoverSocket, stopDaemon } from "@batonsh/sdk"

/**
 * Closing Baton stops everything, whichever way it ends. These run the real CLI and a real daemon
 * process (mock agents) and look at whether the daemon process is still alive afterwards.
 */
const MAIN = join(import.meta.dir, "main.ts")
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function until(pred: () => boolean | Promise<boolean>, ms = 15_000, what = "condition") {
  const end = Date.now() + ms
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await Bun.sleep(50)
  }
}

const procs: Bun.Subprocess[] = []
const pids: number[] = []
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "baton-exit-"))
  mkdirSync(join(root, ".baton"), { recursive: true })
  writeFileSync(join(root, ".baton", "config.toml"), '[orchestrator]\nagent = "mock"\n[bus]\nheartbeat_s = 0\n')
  return root
}
const env = () => ({ ...process.env, BATON_CONFIG_DIR: mkdtempSync(join(tmpdir(), "baton-cfg-")), BATON_NO_OPEN: "1", BATON_DAEMON: "" })
const lockPid = (root: string) => {
  try {
    return Number(readFileSync(join(projectPaths(root).run, "daemon.lock"), "utf8").split(":")[0]) || 0
  } catch {
    return 0
  }
}
function cli(root: string, args: string[], extra: Record<string, string> = {}) {
  const p = Bun.spawn([process.execPath, MAIN, ...args], { cwd: root, env: { ...env(), ...extra }, stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  procs.push(p)
  return p
}
/** Read a process's stdout until `re` matches. */
async function waitFor(p: Bun.Subprocess<"ignore", "pipe", "pipe">, re: RegExp): Promise<string> {
  let text = ""
  const dec = new TextDecoder()
  const reader = p.stdout.getReader()
  const end = Date.now() + 25_000
  let pending: ReturnType<typeof reader.read> | undefined
  while (Date.now() < end && !re.test(text)) {
    pending ??= reader.read() // one read at a time: a read that lost a race would swallow the next chunk
    const r = await Promise.race([pending, Bun.sleep(300).then(() => undefined)])
    if (!r) continue
    pending = undefined
    if (r.done) break
    text += dec.decode(r.value)
  }
  if (!re.test(text)) throw new Error(`never saw ${re} in: ${text}`)
  return text
}

afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL")
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {}
  }
})

async function startSessionDaemon(root: string) {
  const p = Bun.spawn([process.execPath, MAIN, "daemon", "--root", root, "--session"], { cwd: root, env: env(), stdio: ["ignore", "ignore", "ignore"] })
  procs.push(p)
  await until(() => lockPid(root) > 0 && existsSocket(root), 20_000, "the daemon")
  const pid = lockPid(root)
  pids.push(pid)
  return pid
}
const existsSocket = (root: string) => require("node:fs").existsSync(discoverSocket(root))

describe("a daemon started for a session", () => {
  test("is gone shortly after its TUI vanished (killed, closed window)", async () => {
    const root = project()
    const pid = await startSessionDaemon(root)
    const tui = await BatonClient.open(discoverSocket(root), "tui")
    tui.close() // the connection just ends, no goodbye
    await until(() => !alive(pid), 12_000, "the daemon to stop itself")
  }, 40_000)

  test("stopDaemon (ctrl+c twice, /quit) returns only once the daemon process is gone", async () => {
    const root = project()
    const pid = await startSessionDaemon(root)
    const tui = await BatonClient.open(discoverSocket(root), "tui")
    const res = await stopDaemon(root, tui, { forceAfterMs: 20_000 })
    expect(res).toEqual({ stopped: true, forced: false })
    expect(alive(pid)).toBe(false)
  }, 40_000)

  test("/detach: the daemon survives its TUI", async () => {
    const root = project()
    const pid = await startSessionDaemon(root)
    const tui = await BatonClient.open(discoverSocket(root), "tui")
    await tui.detach()
    tui.close()
    await Bun.sleep(5000)
    expect(alive(pid)).toBe(true)
  }, 40_000)
})

describe("baton web (no TUI)", () => {
  test("serves the web view, and ctrl+c stops the daemon", async () => {
    const root = project()
    const web = cli(root, ["web", "--no-open", "--root", root])
    const out = await waitFor(web, /http:\/\/127\.0\.0\.1:\d+\/#p=/)
    const url = out.match(/http:\/\/127\.0\.0\.1:\d+\//)![0]
    const pid = lockPid(root)
    pids.push(pid)
    expect(pid).toBeGreaterThan(0)
    expect((await fetch(url)).status).toBe(200) // the web page itself
    web.kill("SIGINT")
    await web.exited
    await until(() => !alive(pid), 15_000, "the daemon to stop")
  }, 60_000)

  // Windows has no SIGHUP (kill throws ENOSYS)
  test.skipIf(process.platform === "win32")(
    "closing the terminal (SIGHUP) stops everything",
    async () => {
      const root = project()
      const web = cli(root, ["--web", "--root", root])
      await waitFor(web, /#p=/)
      const pid = lockPid(root)
      pids.push(pid)
      web.kill("SIGHUP")
      await web.exited
      await until(() => !alive(pid), 15_000, "the daemon to stop")
    },
    60_000,
  )

  test("the web process being killed outright still ends the daemon (after a short grace)", async () => {
    const root = project()
    const web = cli(root, ["web", "--no-open", "--root", root])
    await waitFor(web, /#p=/)
    const pid = lockPid(root)
    pids.push(pid)
    web.kill("SIGKILL")
    await until(() => !alive(pid), 15_000, "the daemon to stop itself")
  }, 60_000)

  test("a TUI attached later from another terminal is not stopped by ctrl+c", async () => {
    const root = project()
    const web = cli(root, ["web", "--no-open", "--root", root])
    await waitFor(web, /#p=/)
    const pid = lockPid(root)
    pids.push(pid)
    const tui = await BatonClient.open(discoverSocket(root), "tui", "someone")
    web.kill("SIGINT")
    await web.exited
    await Bun.sleep(5000)
    expect(alive(pid)).toBe(true) // detached: it is the TUI's team now
    tui.close()
  }, 60_000)

  test("a daemon someone else left running is not stopped by ctrl+c", async () => {
    const root = project()
    const headless = Bun.spawn([process.execPath, MAIN, "daemon", "--root", root], { cwd: root, env: env(), stdio: ["ignore", "ignore", "ignore"] })
    procs.push(headless)
    await until(() => lockPid(root) > 0 && existsSocket(root), 20_000, "the daemon")
    const pid = lockPid(root)
    pids.push(pid)
    const web = cli(root, ["web", "--no-open", "--root", root])
    await waitFor(web, /#p=/)
    web.kill("SIGINT")
    await web.exited
    await Bun.sleep(5000)
    expect(alive(pid)).toBe(true)
  }, 60_000)
})
