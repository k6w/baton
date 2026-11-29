/**
 * Take the wheel (/takeover): Baton parks the worker (`agent.takeover`), then its own CLI
 * resumes the session in the worker's worktree, shown in a PTY inside Baton. ctrl+] (or quitting
 * the CLI) hands it back (`agent.handback`). With ui.takeover = "attach" the CLI gets the real
 * terminal instead (Baton's screen is suspended meanwhile). See takeover.ts.
 */
import { type BoxRenderable, EmbeddedTerminalRenderable } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js"
import { useUi } from "../context.ts"
import type { Suspendable } from "../editor.ts"
import { isHandback, paneSize, TAKEOVER_ADAPTERS, type TakeoverCommand, takeoverCommand, takeoverMode } from "../takeover.ts"
import { segs } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"

/** A running PTY child (Bun's `terminal` spawn option). */
export interface PtyProcess {
  write(data: string | Uint8Array): void
  resize(cols: number, rows: number): void
  /** Ask it to quit (SIGTERM); `force`: kill it outright. */
  kill(force?: boolean): void
  /** Release the PTY (after it exited). */
  close?(): void
  exited: Promise<number>
}

/** How long hand-back waits for the CLI to finish writing its session after asking it to quit. */
export const CLI_EXIT_WAIT_MS = 5000

export type PtySpawner = (cmd: TakeoverCommand, size: { cols: number; rows: number }, onData: (d: Uint8Array) => void) => PtyProcess

export const spawnPty: PtySpawner = (cmd, size, onData) => {
  const p = Bun.spawn(cmd.argv, {
    cwd: cmd.cwd,
    windowsHide: true,
    env: { ...process.env, TERM: process.env.TERM ?? "xterm-256color" },
    terminal: { cols: size.cols, rows: size.rows, data: (_t: unknown, d: Uint8Array) => onData(d) },
  } as never) as unknown as {
    terminal?: { write(d: string | Uint8Array): number; resize(c: number, r: number): void; close(): void }
    kill(signal?: string): void
    exited: Promise<number>
  }
  return {
    write: (d) => void p.terminal?.write(d),
    resize: (c, r) => p.terminal?.resize(c, r),
    kill: (force) => {
      try {
        p.kill(force ? "SIGKILL" : "SIGTERM")
      } catch {}
    },
    close: () => {
      try {
        p.terminal?.close()
      } catch {}
    },
    exited: p.exited,
  }
}

/** Attach mode: the CLI on the real terminal. */
export type AttachRunner = (cmd: TakeoverCommand) => Promise<number>
const attachInherit: AttachRunner = async (cmd) => {
  const p = Bun.spawn(cmd.argv, { cwd: cmd.cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" })
  return await p.exited
}

export interface TakeOverProps {
  agentId: string
  onClose: () => void
  /** Tests: a fake PTY / attach runner. */
  spawn?: PtySpawner
  attach?: AttachRunner
  /** Attach mode: what gets suspended around the CLI (default the renderer). */
  screen?: Suspendable
  mode?: "embedded" | "attach"
  /** How long hand-back waits for the CLI to exit (default CLI_EXIT_WAIT_MS). */
  exitWaitMs?: number
}

/** Resolves true when `p` exits within `ms`, false on timeout. */
async function exitedWithin(p: PtyProcess, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((r) => {
    timer = setTimeout(() => r(false), ms)
  })
  const ok = await Promise.race([
    p.exited.then(
      () => true as const,
      () => true as const,
    ),
    timeout,
  ])
  clearTimeout(timer)
  return ok
}

export function TakeOverView(props: TakeOverProps) {
  const ui = useUi()
  const renderer = useRenderer()
  const dims = useTerminalDimensions()
  const [phase, setPhase] = createSignal<"parking" | "driving" | "handing" | "error">("parking")
  const [message, setMessage] = createSignal("")
  const [title, setTitle] = createSignal("")
  let host: BoxRenderable | undefined
  let term: EmbeddedTerminalRenderable | undefined
  let proc: PtyProcess | undefined
  let parked = false
  let done = false
  let exited = false

  const handBack = async () => {
    if (done) return
    done = true
    setPhase("handing")
    const p = proc
    proc = undefined
    // the CLI may still be writing the session: ask it to quit and wait before Baton resumes it
    if (p && !exited) {
      p.kill()
      const wait = props.exitWaitMs ?? CLI_EXIT_WAIT_MS
      if (!(await exitedWithin(p, wait))) {
        p.kill(true)
        await exitedWithin(p, 1000)
      }
    }
    p?.close?.()
    if (parked) await ui.client?.call("agent.handback", { agentId: props.agentId }).catch(() => {})
    if (term) {
      term.destroyRecursively()
      term = undefined
    }
    props.onClose()
  }

  const fail = async (text: string) => {
    setMessage(text)
    setPhase("error")
    if (parked) {
      await ui.client?.call("agent.handback", { agentId: props.agentId }).catch(() => {})
      parked = false
    }
  }

  onMount(async () => {
    const client = ui.client
    if (!client) return void fail("not connected to the daemon")
    // check before parking: parking interrupts its turn, pointless if no CLI can take the session
    const view = ui.run.agents.get(props.agentId)
    if (view && !TAKEOVER_ADAPTERS.includes(view.adapter)) {
      const pre = takeoverCommand({ adapter: view.adapter, name: view.name, sessionId: view.sessionId, cwd: view.cwd })
      if ("error" in pre) return void fail(pre.error)
    }
    let info: { name: string; adapter: string; sessionId: string; cwd: string }
    try {
      info = await client.call("agent.takeover", { agentId: props.agentId })
      parked = true
    } catch (e) {
      return void fail(e instanceof Error ? e.message : String(e))
    }
    const binary = (ui.config.agents as Record<string, { command?: string } | undefined>)[info.adapter]?.command
    const cmd = takeoverCommand(info, { binary })
    if ("error" in cmd) return void fail(cmd.error)
    setTitle(`${info.name} · ${cmd.argv.join(" ")} · ${cmd.cwd}`)
    const mode = props.mode ?? takeoverMode(ui.config.ui)
    if (mode === "attach") {
      setPhase("driving")
      const screen = props.screen ?? renderer
      try {
        await screen.suspend()
      } catch (e) {
        return void fail(`could not hand the terminal over: ${e instanceof Error ? e.message : String(e)}`)
      }
      let error: string | undefined
      try {
        await (props.attach ?? attachInherit)(cmd)
      } catch (e) {
        error = `could not run ${cmd.argv[0]}: ${e instanceof Error ? e.message : String(e)}`
      } finally {
        await screen.resume()
      }
      return void (error ? fail(error) : handBack())
    }
    const size = paneSize(dims().width, dims().height)
    term = new EmbeddedTerminalRenderable(renderer, {
      cols: size.cols,
      rows: size.rows,
      onData: (data, source) => {
        if (source !== "input") return proc?.write(data)
        if (isHandback(data)) return void handBack()
        proc?.write(data)
      },
    })
    host?.add(term)
    term.focus()
    try {
      proc = (props.spawn ?? spawnPty)(cmd, size, (d) => term?.write(d))
    } catch (e) {
      return void fail(`could not run ${cmd.argv[0]}: ${e instanceof Error ? e.message : String(e)}`)
    }
    setPhase("driving")
    void proc.exited.then(() => {
      exited = true
      return handBack()
    })
  })

  // follow terminal resizes
  createEffect(() => {
    const size = paneSize(dims().width, dims().height)
    if (!term || phase() !== "driving") return
    term.width = size.cols
    term.height = size.rows
    proc?.resize(size.cols, size.rows)
  })

  onCleanup(() => {
    if (!done) void handBack()
  })

  useKeyboard((k) => {
    // ctrl+] also arrives here when the terminal's own encoding doesn't produce 0x1d
    if (k.ctrl && (k.name === "]" || k.sequence === "\x1d")) return void handBack()
    if (phase() === "error" && (k.name === "escape" || k.name === "return" || k.name === "enter" || k.name === "q")) props.onClose()
  })

  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width={dims().width}
      height={dims().height}
      zIndex={200}
      flexDirection="column"
      backgroundColor={ui.theme().background}
    >
      <box height={1} flexDirection="row" paddingLeft={1}>
        <Txt
          wrapMode="none"
          value={segs(
            { text: "taking the wheel ", fg: ui.theme().background, bg: ui.theme().warning, bold: true },
            { text: ` ${title() || "parking the worker…"}`, fg: ui.theme().textMuted },
          )}
        />
      </box>
      <Show when={phase() === "error"}>
        <box flexDirection="column" paddingLeft={2} paddingTop={1}>
          <Txt value={segs({ text: `Can't take over: ${message()}`, fg: ui.theme().error })} />
          <Txt value={segs({ text: "esc close", fg: ui.theme().textSubtle })} />
        </box>
      </Show>
      <box
        ref={(b: BoxRenderable) => {
          host = b
        }}
        flexGrow={1}
        paddingLeft={1}
      />
      <box height={1} paddingLeft={1}>
        <Txt
          wrapMode="none"
          value={segs({
            text: phase() === "handing" ? "handing back to Baton…" : "ctrl+] hand back to Baton (or quit the CLI) · Baton resumes the same session",
            fg: ui.theme().textSubtle,
          })}
        />
      </box>
    </box>
  )
}
