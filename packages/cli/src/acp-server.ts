/**
 * `baton acp` — Baton as an Agent Client Protocol agent on stdio, so an ACP editor (Zed, …) can add
 * Baton as an agent and drive the whole team (see docs/acp-server.md). The protocol logic lives in
 * packages/adapters/acp/src/server; this file opens the project's daemon and stops what the session
 * started when the editor goes away.
 *
 * stdout carries the protocol only: every log goes to stderr.
 */
import { resolve } from "node:path"
import { findProjectRoot, gitInfo } from "@batonsh/kernel"
import { connect, daemonListening, discoverSocket, stopDaemon } from "@batonsh/sdk"
import { BatonAcpServer, ndJsonStream, type OpenedProject } from "../../adapters/acp/src/server/index.ts"
import { sessionDaemonArgv } from "./daemon-command.ts"
import { initProject, isInitialized } from "./init.ts"

export interface AcpCommandOptions {
  /** `--root`: the project (default: the folder the editor started us in). */
  root?: string
  /** `--init`: set Baton up in a folder that is not a git repository yet. */
  init?: boolean
  /** How to run this Baton (`[bun, main.ts]` from source, `[baton]` compiled). */
  self: string[]
}

const log = (msg: string) => {
  try {
    process.stderr.write(`${msg}\n`)
  } catch {}
}

/** Open (or start) the Baton daemon for the project around `cwd`. */
export async function openProject(cwd: string, opts: Pick<AcpCommandOptions, "init" | "self">): Promise<OpenedProject> {
  const root = resolve(findProjectRoot(cwd))
  if (!isInitialized(root)) {
    // an editor may open any folder: never set Baton up in a random one
    if (!opts.init && !gitInfo(root).isRepo)
      throw new Error(`${root} is not a Baton project or a git repository: run \`baton init\` there, or start \`baton acp --init\``)
    await initProject({ root, yes: true, gitInit: false, quiet: true })
  }
  const started = !daemonListening(discoverSocket(root), root)
  // a daemon started for this session stops with it, even if this process dies without a goodbye
  const client = await connect({ cwd: root, daemonCommand: (r) => sessionDaemonArgv(opts.self, r), clientName: "acp" })
  return { client, started }
}

export async function runAcpCommand(opts: AcpCommandOptions): Promise<number> {
  // nothing but protocol may reach stdout
  console.log = console.error
  console.info = console.error
  const server = new BatonAcpServer({
    open: (cwd) => openProject(cwd, opts),
    defaultRoot: opts.root ? resolve(opts.root) : undefined,
    log,
  })
  const stdout = new WritableStream<Uint8Array>({
    write: (chunk) =>
      new Promise<void>((done, fail) => {
        process.stdout.write(chunk, (err) => (err ? fail(err) : done()))
      }),
  })
  const conn = server.connect(ndJsonStream(stdout, Bun.stdin.stream()))
  let stopping: Promise<void> | undefined
  const stop = () =>
    (stopping ??= (async () => {
      // closing Baton stops everything this session started: a daemon we started goes with all its
      // agents; in a daemon someone else runs (their TUI) only the work our prompts started is interrupted
      await server.close().catch(() => {})
      for (const p of await server.opened()) {
        if (p.started) {
          log("baton acp: stopping the team…")
          const r = await stopDaemon(p.root, p.client)
          if (r.forced)
            log(
              r.stopped
                ? "baton acp: the daemon did not stop in time: it and everything it started were killed"
                : "baton acp: the daemon could not be stopped: run `baton stop`",
            )
        }
        p.client.close()
      }
    })())
  process.once("SIGTERM", () => void stop().then(() => process.exit(0)))
  process.once("SIGINT", () => void stop().then(() => process.exit(0)))
  process.once("SIGHUP", () => void stop().then(() => process.exit(0)))
  await conn.closed
  await stop()
  return 0
}

/** `baton acp [--root <project>] [--init]` */
export async function cmdAcp(flags: Record<string, string | boolean | undefined>, self: string[]): Promise<never> {
  const code = await runAcpCommand({ root: typeof flags.root === "string" ? flags.root : undefined, init: !!flags.init, self })
  process.exit(code)
}
