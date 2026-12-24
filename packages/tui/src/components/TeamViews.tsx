/**
 * The team views mounted by App: timeline, conversations, conflict radar, take the wheel and the
 * "while you were away" card (with its trigger: coming back to the terminal, or out of focus
 * mode, after ui.digest_after_s).
 */

import type { RunDigest } from "@batonsh/protocol"
import { createEffect, createSignal, Match, on, Switch } from "solid-js"
import { useUi } from "../context.ts"
import { AwayTracker, type DigestJump, digestAfterS, loadDigest, shouldShowDigest } from "../digest.ts"
import type { UiState } from "../state.ts"
import { ConversationView } from "./Conversation.tsx"
import { DictationSetup } from "./Dictation.tsx"
import { DigestCard } from "./Digest.tsx"
import { LearnedView } from "./Learned.tsx"
import { MemoryView } from "./Memory.tsx"
import { PermissionsView } from "./Permissions.tsx"
import { PlanDocOverlay } from "./PlanDoc.tsx"
import { RadarView } from "./Radar.tsx"
import { TakeOverView } from "./TakeOver.tsx"
import { TimelineView } from "./Timeline.tsx"

interface ViewArgs {
  talkAgent: () => string | undefined
  setTalkAgent: (v: string | undefined) => void
  takeoverAgent: () => string | undefined
  setTakeoverAgent: (v: string | undefined) => void
  digest: () => RunDigest | undefined
  setDigest: (v: RunDigest | undefined) => void
}

const ARGS = new WeakMap<UiState, ViewArgs>()

function argsOf(ui: UiState): ViewArgs {
  let a = ARGS.get(ui)
  if (!a) {
    const [talkAgent, setTalkAgent] = createSignal<string | undefined>()
    const [takeoverAgent, setTakeoverAgent] = createSignal<string | undefined>()
    const [digest, setDigest] = createSignal<RunDigest | undefined>()
    a = {
      talkAgent,
      setTalkAgent: (v) => setTalkAgent(v),
      takeoverAgent,
      setTakeoverAgent: (v) => setTakeoverAgent(v),
      digest,
      setDigest: (v) => setDigest(() => v),
    }
    ARGS.set(ui, a)
  }
  return a
}

/** Open the conversations, on `agent`'s thread when given. */
export function openTalk(ui: UiState, agent?: string) {
  argsOf(ui).setTalkAgent(agent)
  ui.setOverlay("talk")
}

/** Take the wheel of `agentId` (a worker). */
export function openTakeover(ui: UiState, agentId: string) {
  if (ui.replay || !ui.client) return ui.toast("a replay can't take over an agent: open the live run", "warn")
  argsOf(ui).setTakeoverAgent(agentId)
  ui.setOverlay("takeover")
}

/** Show the digest since `since` now (also /away). */
export async function openDigest(ui: UiState, since: number, opts: { quietIfEmpty?: boolean } = {}) {
  const d = await loadDigest(since, {
    call: ui.client ? (m, p) => ui.client!.call(m, p) : undefined,
    events: () => ui.replay?.events.slice(0, ui.replay.index) ?? [],
  })
  if (!d || (opts.quietIfEmpty && d.empty)) return
  argsOf(ui).setDigest(d)
  ui.setOverlay("digest")
}

export function TeamViews(props: { onJump: (j: DigestJump) => void }) {
  const ui = useUi()
  const args = argsOf(ui)
  const close = () => ui.setOverlay(null)

  // away: terminal unfocused, or focus mode; back: show what happened if it was long enough
  const away = new AwayTracker()
  createEffect(
    on([ui.termFocused, ui.focusUntil], ([focused, focusMode]) => {
      if (ui.replay) return
      if (!focused || focusMode !== undefined) return away.blur(Date.now())
      const afterS = digestAfterS(ui.config.ui)
      const since = away.focus(Date.now(), afterS)
      if (since === undefined) return
      void loadDigest(since, { call: ui.client ? (m, p) => ui.client!.call(m, p) : undefined }).then((d) => {
        if (!d || !shouldShowDigest(Date.now() - since, afterS, d) || ui.overlay() !== null) return
        args.setDigest(d)
        ui.setOverlay("digest")
      })
    }),
  )

  return (
    <Switch>
      <Match when={ui.overlay() === "timeline"}>
        <TimelineView
          events={ui.replay?.events}
          onClose={close}
          onOpen={(seq) => {
            close()
            const r = ui.replay
            if (r) {
              const i = r.events.findIndex((e) => e.seq === seq)
              if (i >= 0) r.seek(i + 1)
            } else if (ui.run.runId) ui.requestReplay(ui.run.runId, seq)
          }}
        />
      </Match>
      <Match when={ui.overlay() === "talk"}>
        <ConversationView onClose={close} agent={args.talkAgent()} />
      </Match>
      <Match when={ui.overlay() === "radar"}>
        <RadarView onClose={close} />
      </Match>
      <Match when={ui.overlay() === "mem"}>
        <MemoryView onClose={close} />
      </Match>
      <Match when={ui.overlay() === "learned"}>
        <LearnedView onClose={close} />
      </Match>
      <Match when={ui.overlay() === "dictation"}>
        <DictationSetup onClose={close} />
      </Match>
      <Match when={ui.overlay() === "permissions"}>
        <PermissionsView onClose={close} />
      </Match>
      <Match when={ui.overlay() === "planmd"}>
        <PlanDocOverlay onClose={close} />
      </Match>
      <Match when={ui.overlay() === "takeover" && args.takeoverAgent()}>
        <TakeOverView agentId={args.takeoverAgent()!} onClose={close} />
      </Match>
      <Match when={ui.overlay() === "digest" && args.digest()}>
        <DigestCard digest={args.digest()!} onClose={close} onJump={props.onJump} />
      </Match>
    </Switch>
  )
}
