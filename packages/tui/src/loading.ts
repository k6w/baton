/** The screen is up while the run's past still comes in (`live({ wait: false })`): how far it is, and what counts as news meanwhile. */
import type { BatonEvent } from "@batonsh/protocol"
import type { LiveRun } from "@batonsh/sdk"
import type { UiState } from "./state.ts"

type Ui = Pick<UiState, "setLoading" | "toast" | "bump">

/** `loaded` runs once the past is in, or could not be read (the user is told). */
export function followLoading(ui: Ui, live: Pick<LiveRun, "caughtUp" | "ready">, loaded: () => void) {
  if (live.caughtUp) return
  ui.setLoading(0)
  const done = () => {
    ui.setLoading(undefined)
    loaded()
    ui.bump()
  }
  void live.ready.then(done, (e: unknown) => {
    done()
    ui.toast(`couldn't load the conversation: ${e instanceof Error ? e.message : String(e)}`, "error")
  })
}

/** An event to tell the user about: no toasts or notifications for the past. */
export function isNews(ui: Ui, live: Pick<LiveRun, "caughtUp" | "isPast" | "replayTo">, e: BatonEvent): boolean {
  if (live.caughtUp) return true
  ui.setLoading(Math.min(99, Math.floor((e.seq / Math.max(1, live.replayTo)) * 100)))
  // who watches is compared with who did before, once all is in
  return !live.isPast(e) && e.type !== "run.presence"
}
