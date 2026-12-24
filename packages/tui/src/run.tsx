/** Entry point: mount the TUI against a connected Baton client. */

import { join } from "node:path"
import { type BatonConfig, configDir, noticeFor, projectBatonDir, shouldNotify, WorkerNotifier } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import type { BatonClient, LiveRun } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import { createCliRenderer, type Selection } from "@opentui/core"
import { render } from "@opentui/solid"
import { App } from "./App.tsx"
import { onBtwEvent } from "./btw-state.ts"
import { copyText } from "./clipboard.ts"
import { UiContext } from "./context.ts"
import { followLoading, isNews } from "./loading.ts"
import { Replay, replayState } from "./replay.ts"
import { playSound } from "./sound.ts"
import { createUiState, notableEvent } from "./state.ts"
import { maskText } from "./ui/mask.ts"

export interface RunTuiOptions {
  client: BatonClient
  config: BatonConfig
  /** Live mode: follow the daemon's current run. */
  live?: LiveRun
  /** Replay mode: play back a past run's events (read-only, no daemon actions). */
  replay?: { events: BatonEvent[]; title: string /** Open paused just after this event (the timeline's enter). */; atSeq?: number }
  /** Open with this overlay showing (`baton --resume` opens the run history). */
  overlay?: "history"
  /** Shown once as a toast when the screen comes up (e.g. "Baton updated to 0.5.0", "moved to ~/app"). */
  notice?: string
}

export interface RunTuiResult {
  shutdown: boolean
  /** The user asked to replay this run (from history); the caller shows it, then comes back. */
  replay?: string
  /** …at this event. */
  replayAt?: number
  /** The daemon restarted for an update to this version: reconnect (on the new binary). */
  updated?: string
  /** The session moved to this folder (/move): the caller reconnects there. */
  moved?: string
}

export async function runTui(opts: RunTuiOptions): Promise<RunTuiResult> {
  const replay = opts.replay ? new Replay(opts.replay.events, replayState(opts.replay.events), opts.replay.title) : undefined
  const state = replay ? replay.state : opts.live!.state
  const dirs = { global: join(configDir(), "themes"), project: join(projectBatonDir(state.projectRoot || process.cwd()), "themes") }
  const ui = createUiState({
    // a replay never talks to the daemon: every action is a no-op
    client: replay ? undefined : opts.client,
    run: state,
    config: opts.config,
    theme: loadTheme(opts.config.ui.theme, { appearance: opts.config.ui.appearance, dirs }),
    replay,
  })
  // prefs may override the configured theme
  if (ui.prefs.theme !== opts.config.ui.theme && ui.prefs.theme !== "system") ui.setTheme(loadTheme(ui.prefs.theme, { appearance: ui.prefs.appearance, dirs }))

  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    targetFps: opts.config.ui.fps,
    useMouse: opts.config.ui.mouse,
    autoFocus: false,
    backgroundColor: ui.theme().background,
  })

  let resolveExit!: (v: RunTuiResult) => void
  const exited = new Promise<RunTuiResult>((r) => {
    resolveExit = r
  })
  let exiting = false
  const exit = (o: RunTuiResult) => {
    if (exiting) return
    exiting = true
    replay?.dispose()
    ui.dispose()
    renderer.destroy()
    resolveExit(o)
  }
  // The window closed, the terminal went away, the process was asked to end. The renderer's own
  // handlers only restore the terminal and leave the process running (with its daemon connection
  // open), so end the session here: closing Baton stops the team unless it runs in the background.
  const hangup = () => {
    if (exiting) return
    // a replay has nothing to stop: leave the process (its daemon notices the lost session itself)
    if (replay) {
      exit({ shutdown: false })
      process.exit(0)
    }
    exit({ shutdown: !opts.config.daemon.background })
  }
  const signals: NodeJS.Signals[] = ["SIGHUP", "SIGTERM", "SIGBREAK" as NodeJS.Signals]
  for (const sig of signals) process.on(sig, hangup)
  renderer.on("destroy", hangup)
  ui.requestReplay = (runId, atSeq) => exit({ shutdown: false, replay: runId, ...(atSeq !== undefined ? { replayAt: atSeq } : {}) })
  // forks go to the live daemon, replay or not
  ui.forkRun = (p) => opts.client.call("run.fork", p)

  // select text with the mouse: it's copied when the button is released
  renderer.on("selection", (sel: Selection | null) => {
    const text = sel?.getSelectedText() ?? ""
    if (!text.trim()) return
    const via = copyText(renderer, text)
    ui.toast(via.startsWith("nothing") ? `couldn't copy: ${via}` : `copied ${text.length} character${text.length === 1 ? "" : "s"}`)
  })

  let watching = new Set(state.viewers.map((v) => v.name).filter((n) => n !== ui.me))
  const readOnly = (vs: { name: string; readOnly?: boolean }[], n: string) => vs.some((v) => v.name === n && v.readOnly)
  const off = opts.live ? opts.live.onEvent((e: BatonEvent) => onLiveEvent(e)) : () => {}
  const workers = new WorkerNotifier(ui.config.ui.notify)
  // attached before the run's past is in: show how far it is, then draw it all at once
  const live = opts.live
  if (live)
    followLoading(ui, live, () => {
      watching = new Set(state.viewers.map((v) => v.name).filter((n) => n !== ui.me))
    })
  function onLiveEvent(e: BatonEvent) {
    if (live && !isNews(ui, live, e)) return
    // `/btw` side answers: their own panel, opened when a question is asked (never an agent's feed)
    if (onBtwEvent(ui, e)) return
    ui.bump()
    // shared runs: say when someone starts or stops watching
    if (e.type === "run.presence") {
      const now = new Set(e.data.viewers.map((v) => v.name).filter((n) => n !== ui.me))
      for (const n of now) if (!watching.has(n)) ui.toast(`◎ ${n} is watching this run${readOnly(e.data.viewers, n) ? " (read-only link)" : ""}`)
      for (const n of watching) if (!now.has(n)) ui.toast(`${n} left`)
      watching = now
    }
    const focusMode = ui.focusUntil() !== undefined
    const n = notableEvent(e, state, ui.me)
    // focus mode: only errors break through as toasts; the rest is counted for the summary
    if (n && focusMode && n.level !== "error") ui.holdForFocus()
    else if (n) ui.toast(n.text, n.level)
    workers.mode = ui.config.ui.notify
    // per-worker notices (one per state change) cover workers' approvals and questions
    const notice = workers.observe(e, state) ?? (workers.covers(e, state) ? undefined : noticeFor(e, state))
    if (notice) {
      const how = shouldNotify(notice, ui.config.notify, ui.termFocused(), focusMode)
      if (focusMode && !how.desktop && !how.sound && notice.kind !== "approval") ui.holdForFocus()
      // streamer mode: a desktop notification is on screen too
      if (how.desktop) renderer.triggerNotification(maskText(notice.body), maskText(notice.title))
      if (how.sound) playSound(notice.kind, ui.config.notify)
      else if (how.bell) process.stdout.write("\x07")
    }
  }
  const offClose = replay
    ? () => {}
    : opts.client.onClose((reason) => {
        // /move (or baton move): the session goes on in another folder — the caller follows it
        const moved = opts.client.closing?.reason === "move" ? opts.client.closing.root : undefined
        if (moved) {
          ui.toast(`moving to ${moved}…`)
          setTimeout(() => exit({ shutdown: false, moved }), 300)
          return
        }
        // `baton update` restarts the daemon on the new version: the caller reconnects
        if (opts.client.closing?.reason === "update") {
          ui.toast(`Baton is restarting on ${opts.client.closing.version ?? "a new version"}…`)
          setTimeout(() => exit({ shutdown: false, updated: opts.client.closing?.version ?? "" }), 300)
          return
        }
        ui.toast(`daemon connection lost: ${reason}`, "error")
        setTimeout(() => exit({ shutdown: false }), 1500)
      })

  await render(
    () => (
      <UiContext.Provider value={ui}>
        <App onExit={exit} />
      </UiContext.Provider>
    ),
    renderer,
  )
  if (opts.overlay && !replay) ui.setOverlay(opts.overlay)
  if (opts.notice) ui.toast(opts.notice)
  // replays start playing right away, from the first event
  if (replay) {
    const at = opts.replay?.atSeq !== undefined ? replay.events.findIndex((e) => e.seq >= opts.replay!.atSeq!) : -1
    if (at >= 0) replay.seek(at + 1)
    else {
      replay.seek(1)
      replay.toggle()
    }
  }
  const result = await exited
  for (const sig of signals) process.off(sig, hangup)
  off()
  offClose()
  return result
}
