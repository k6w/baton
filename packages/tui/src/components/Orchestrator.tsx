/**
 * The orchestrator pane: the lead agent's thread interleaved with agent↔agent bus traffic,
 * an approvals banner, the spinner line and the main input (with @mention / @file / slash-command
 * completion, saved history with ctrl+r search, paste chips, stash, esc-esc clear with undo,
 * the external editor, vim mode, and `!!` shell / `#` note input modes).
 */
import { existsSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"

import { CARROT } from "@batonsh/icons"
import type { FeedItem } from "@batonsh/kernel"
import { collapseEchoes, displayStatus, formatCost } from "@batonsh/kernel"
import type { BusMessageView } from "@batonsh/protocol"
import { mix } from "@batonsh/themes"
import { type KeyEvent, resolveImageRenderProtocol, type ScrollBoxRenderable, type TextareaRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { agentLook, whoFn } from "../agent-style.ts"
import { currentAutonomy } from "../autonomy.ts"
import { type Completion, completions, fileMentions, quoteLeadingFiles } from "../completion.ts"
import { useUi } from "../context.ts"
import { dictationStore } from "../dictation/store.ts"
import { editInEditor } from "../editor.ts"
import { expandMentions } from "../file-index.ts"
import { highlightRuns } from "../fuzzy.ts"
import { composerConfig, HistoryCursor, historyFor } from "../input-history.ts"
import { keyText } from "../keymap.ts"
import { clip, FeedRenderer, type Line, type Seg, statusLine, width as sw } from "../lines.ts"
import { createScrollback } from "../older.ts"
import { busyTargets, directMessages, lastQueued, pendingSends, type SendView, sentLines } from "../outbox.ts"
import { PasteStore } from "../paste.ts"
import type { UiState } from "../state.ts"
import { indexAt, offsetAt } from "../ui/atomic-chips.ts"
import { Frame, innerSize } from "../ui/Frame.tsx"
import { carrotMark, type PictureSpot, watermark } from "../ui/logo.ts"
import { keyChar, MessageInput, setMessage } from "../ui/MessageInput.tsx"
import { ScrollLines } from "../ui/ScrollLines.tsx"
import { segs, toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { type VimState, vimGlyph, vimKey } from "../vim.ts"
import { foldWaits, hasLiveWait, liveWaitLast } from "../waits.ts"
import { emptyPaneLines, tipAt } from "./Learn.tsx"

/** What the draft's first characters make it (the prompt glyph and colour follow). */
export type InputMode = "message" | "shell" | "note" | "interrupt"

/** `$ command`: dollar + space (or a bare `$`) at the start runs a shell command, never goes to an agent. */
export const isShellPass = (text: string): boolean => /^\$(\s|$)/.test(text.trimStart())

export function inputMode(text: string): InputMode {
  const t = text.trimStart()
  if (t.startsWith("!!") || isShellPass(t)) return "shell"
  if (t.startsWith("!")) return "interrupt"
  if (t.startsWith("#")) return "note"
  return "message"
}

/** `#text` is a team note: the daemon's `/notes add`. */
export function noteCommand(text: string): string | undefined {
  const t = text.trim()
  if (!t.startsWith("#")) return undefined
  const body = t.slice(1).trim()
  return body ? `/notes add ${body}` : undefined
}

/** A bus message as a feed item, one per message: an unchanged one keeps its drawn lines. */
const busItems = new WeakMap<BusMessageView, FeedItem>()
function busItem(m: BusMessageView): FeedItem {
  let it = busItems.get(m)
  if (!it) {
    it = { kind: "bus", id: `b_${m.messageId}`, from: m.from, to: m.to, body: m.body, direction: "in", ts: m.ts }
    busItems.set(m, it)
  }
  return it
}

/** How long the second esc has to clear the draft. */
export const ESC_CLEAR_MS = 1000

interface HistorySearch {
  query: string
  /** Index of the shown match in the history (-1: none yet). */
  index: number
  /** The draft before the search (esc puts it back). */
  original: string
  miss?: boolean
}

export interface OrchestratorProps {
  width: number
  height: number
  focused: boolean
  /** Selected like an agent card (tab / ↑ from the grid): z zooms, d diff, space peek; esc goes back to typing. */
  selected?: boolean
  /** `plain`: the message starts with pasted content: never a command. */
  onSubmit: (text: string, opts?: { plain?: boolean }) => void
  /** Swarm layout: a single prompt row instead of a full pane. */
  slim?: boolean
  /** A click on the pane (not its input): select it like an agent card; a double click zooms. */
  onPaneClick?: () => void
  /** A click on the input: back to typing. */
  onInputClick?: () => void
}

/** Shown beside the input while the message's target is working. */
const DELIVERY_HINT = keyText(" ⏎ auto · alt+⏎ steer")

/** The draft outlives this pane (a layout change mounts a new one), so its pastes do too. */
const pastes = new WeakMap<UiState, PasteStore>()
function pastesOf(ui: UiState, root: string): PasteStore {
  let s = pastes.get(ui)
  if (!s) {
    s = new PasteStore(root)
    pastes.set(ui, s)
  }
  return s
}

export function Orchestrator(props: OrchestratorProps) {
  const ui = useUi()
  const renderer = useRenderer()
  const [selected, setSelected] = createSignal(0)
  const cfg = () => composerConfig(ui.config.ui)
  const root = () => ui.run.projectRoot || process.cwd()
  const history = () => historyFor(root(), { size: cfg().historySize, scope: cfg().historyScope })
  const cursor = new HistoryCursor(history)
  const paste = () => pastesOf(ui, root())
  const [search, setSearch] = createSignal<HistorySearch>()
  const [stash, setStash] = createSignal<string>()
  const [undo, setUndo] = createSignal<string>()
  const [escHint, setEscHint] = createSignal(false)
  /** The queued message ↑ / ctrl+x act on while the queue list is open (alt+↑ / alt+↓), newest = last. */
  const [queueSel, setQueueSel] = createSignal<number>()
  const [vim, setVim] = createSignal<VimState>({ mode: "insert" })
  const vimOn = () => !!ui.prefs.vim
  // the status bar ({vim}) and the hint bar follow the composer's modes
  createEffect(() => ui.setVimMode(vimOn() ? vim().mode : undefined))
  createEffect(() => ui.setInputMode(search() ? "history" : undefined))
  onCleanup(() => {
    ui.setVimMode(undefined)
    ui.setInputMode(undefined)
  })
  const dictation = dictationStore(ui)
  dictation.box = {
    read: () => (inputRef ? { text: inputRef.plainText, cursor: indexAt(inputRef) } : { text: ui.input(), cursor: ui.input().length }),
    write: (text, cursor) => {
      setDraft(text)
      if (inputRef) inputRef.cursorOffset = offsetAt(inputRef, cursor)
    },
  }
  onCleanup(() => dictation.dispose())
  let escAt = 0
  let escTimer: ReturnType<typeof setTimeout> | undefined
  let inputRef: TextareaRenderable | undefined
  let scroll: ScrollBoxRenderable | undefined
  const [inputRows, setInputRows] = createSignal(1)

  // only "changes" when the lead's own events change (not on every worker event)
  const orchVer = createMemo(() => {
    ui.version()
    const id = ui.run.orchestratorId
    return `${id}|${id ? (ui.run.agentVersions.get(id) ?? 0) : 0}`
  })
  /** What this conversation is about (run.title). */
  const runTitle = createMemo(() => {
    ui.version()
    return ui.run.title
  })
  const orch = createMemo(() => {
    orchVer()
    const id = ui.run.orchestratorId
    const a = id ? ui.run.agents.get(id) : undefined
    return a && a.status !== "exited" ? { ...a } : undefined
  })

  // approvals and plan status change on workers' events too: track them (not just the lead's version)
  const pending = createMemo(
    () => {
      ui.version()
      const q = [...ui.run.questions.values()][0]
      const first = q ? `${ui.run.agents.get(q.agentId)?.name ?? "agent"}: ${q.questions[0]?.question ?? ""}` : ""
      const offers = [...ui.run.learnOffers.values()]
      const learn = offers.length ? { count: offers.length, text: offers[offers.length - 1]!.text } : undefined
      return { approvals: ui.run.approvals.size, questions: ui.run.questions.size, first, plan: ui.run.plan?.status, tasks: ui.run.tasks.size, learn }
    },
    undefined,
    {
      equals: (a, b) =>
        !!a &&
        !!b &&
        a.approvals === b.approvals &&
        a.questions === b.questions &&
        a.first === b.first &&
        a.plan === b.plan &&
        a.tasks === b.tasks &&
        a.learn?.count === b.learn?.count &&
        a.learn?.text === b.learn?.text,
    },
  )

  const workers = createMemo(
    () => {
      ui.version()
      return ui.run.workers().map((w) => ({ ...w }))
    },
    [],
    {
      equals: (a, b) => a.length === b.length && a.every((x, i) => x.agentId === b[i]?.agentId && x.status === b[i]?.status && x.toolCalls === b[i]?.toolCalls),
    },
  )

  const headerRight = (): Seg[] => {
    const t = ui.theme()
    const ws = workers()
    const out: Seg[] = []
    if (ui.run.tasks.size) {
      const tasks = [...ui.run.tasks.values()]
      out.push({ text: `▤ ${tasks.filter((x) => x.state === "completed").length}/${tasks.length}`, fg: t.accent }, { text: " · ", fg: t.textMuted })
    }
    if (ws.length) {
      const done = ws.filter((w) => w.status === "ready" && w.toolCalls > 0).length
      out.push({ text: `✓ ${done}/${ws.length}`, fg: t.success }, { text: " · ", fg: t.textMuted })
    }
    const cost = ui.run.totals.costUsd
    if (cost > 0) out.push({ text: formatCost(cost), fg: t.textMuted })
    // model and ctx are already shown in the status bar
    return out
  }

  const autonomy = () => currentAutonomy(ui)
  const yolo = () => autonomy() === "yolo"

  onCleanup(() => {
    ui.orchScroll.current = undefined
  })

  const inner = () => innerSize(props.width, props.height, ui.prefs.border, 1, ui.prefs.frame)
  const typingRing = () => {
    const t = ui.theme()
    return t.focus.startsWith("#") && t.border.startsWith("#") ? mix(t.focus, t.border, 0.45) : t.focus
  }

  const suggestions = createMemo<Completion[]>(() => {
    ui.version()
    if (!props.focused || search()) return []
    return completions(ui.input(), ui.run, ui.config, ui.client)
  })

  /** Lead thread + agent↔agent chatter + what I said to other agents directly, ordered by time. */
  const threadKey = createMemo(() => {
    ui.version()
    const id = ui.run.orchestratorId
    return `${id}|${id ? (ui.run.agentVersions.get(id) ?? 0) : 0}|${ui.run.busVersion}|${ui.run.inputVersion}`
  })
  const back = createScrollback(ui, () => ui.run.orchestratorId)
  const thread = createMemo(() => {
    threadKey()
    const id = ui.run.orchestratorId
    const items: FeedItem[] = id
      ? [...foldWaits(collapseEchoes(back.feed()), ui.prefs.verbose === true, ui.run.agents.get(id)?.status === "busy"), ...directMessages(ui.run)]
      : [...directMessages(ui.run)]
    items.push(...ui.shellRuns())
    for (const m of [...back.olderBus(), ...ui.run.bus]) {
      if (m.kind === "heartbeat" || m.kind === "progress") continue
      if (m.from === id || m.to === id) continue // already in the lead's own feed
      items.push(busItem(m))
    }
    items.sort((a, b) => a.ts - b.ts)
    return liveWaitLast(items)
  })

  /**
   * Messages the agents haven't received yet (daemon state: the same in every client, kept across
   * reconnects). Delivered ones are plain user lines in the thread, where the agent got them.
   */
  const sent = createMemo<SendView[]>(() => {
    threadKey()
    return pendingSends(ui.run)
  })

  const queuedList = () => sent().filter((v) => v.cancellable)
  /** The queued message ↑ / ctrl+x act on: the one picked in the open list, else the newest. */
  const targetQueued = (): SendView | undefined => {
    const q = queuedList()
    const i = queueSel()
    return i !== undefined ? q[Math.min(i, q.length - 1)] : lastQueued(sent())
  }

  /** ↑ on an empty input: take the newest queued message back to edit it (it leaves the queue). */
  const editQueued = (): boolean => {
    const v = targetQueued()
    setQueueSel(undefined)
    if (!v || !ui.client) return false
    void ui.client.cancelInput(v.input.inputId).then(
      () => applyCompletion({ replace: v.input.text, label: "", detail: "" }),
      (e: unknown) => ui.toast(e instanceof Error ? e.message : String(e), "warn"),
    )
    return true
  }

  /** ctrl+x: withdraw the newest queued message. */
  const cancelQueued = (): boolean => {
    const v = targetQueued()
    setQueueSel(undefined)
    if (!v || !ui.client) return false
    void ui.client.cancelInput(v.input.inputId).then(
      () => ui.toast(`cancelled: ${clip(v.input.text.split("\n")[0]!, 40)}`),
      (e: unknown) => ui.toast(e instanceof Error ? e.message : String(e), "warn"),
    )
    return true
  }

  // per-item line cache: a streamed chunk re-renders only the item it changed
  const feedRenderer = new FeedRenderer()
  // ui.logo_image: only as a real picture (Kitty / Sixel), never the engine's block art. It reports no event
  // for the pixel size Sixel needs (and forgets it on resize): ask while an empty chat could show the carrot.
  const pictureProtocol = () => {
    const p = resolveImageRenderProtocol("auto", renderer.capabilities, !!renderer.resolution)
    return p === "blocks" || process.env.BATON_NO_IMAGES === "1" ? undefined : p
  }
  const [picture, setPicture] = createSignal<"kitty" | "sixel">()
  createEffect(() => {
    if (!ui.config.ui.logo_image || thread().length > 0 || sent().length > 0) return
    setPicture(pictureProtocol())
    const timer = setInterval(() => setPicture(pictureProtocol()), 250)
    onCleanup(() => clearInterval(timer))
  })
  // where body() left room for the carrot (empty chat only)
  let spot: PictureSpot | undefined
  const body = createMemo(() => {
    spot = undefined
    const t = ui.theme()
    const { width } = inner()
    const o = orch()
    const look = o ? agentLook(ui, o).look : "claude"
    const lines: Line[] = []
    const ctx = {
      theme: t,
      width,
      look,
      showThoughts: ui.prefs.show_thoughts,
      markdown: ui.prefs.markdown,
      maxDiffLines: 4,
      maxOutputLines: 2,
      who: whoFn(ui),
      me: ui.me,
      rawWaits: ui.prefs.verbose === true,
      // the live wait row counts seconds; nothing else in the feed needs the clock
      now: hasLiveWait(thread()) ? ui.now() : undefined,
    }
    // delivered messages are part of the thread; pending ones sit below it until the agent has them
    // bus lines and DMs show agent names: a rename or spawn must re-render them
    let who = ""
    for (const a of ui.run.agents.values()) who += `${a.agentId}=${a.name}:${agentLook(ui, a).color},`
    const ctxKey = `${t.name}|${t.background}|${width}|${look}|${ctx.showThoughts}|${ctx.markdown}|${ui.prefs.syntax}|${ui.me ?? ""}|${who}`
    const shown = back.recent(thread())
    for (const l of back.topLine(ui)) lines.push(l)
    for (const l of feedRenderer.render(shown, ctx, ctxKey).lines) lines.push(l)
    const mine = sent()
    const last = lastQueued(mine)
    for (const v of mine) lines.push(...sentLines(v, width, t, { last: v === last, me: ui.me }))
    // empty lead pane: what to do, plus a rotating tip (TIPS in Learn.tsx)
    const loading = ui.loading()
    if (loading !== undefined) lines.push({ segs: [{ text: `loading the conversation… ${loading}%`, fg: t.textMuted }] })
    else if (thread().length === 0 && mine.length === 0) {
      lines.push(...emptyPaneLines(ui, width, tipAt(ui.tipStart, ui.now())))
      // and the wordmark, faint, in the room left under them (gone with the first message)
      const free = bodyRows() - lines.length
      const mark = ui.config.ui.logo_image && picture() && ui.prefs.icons !== "ascii" ? carrotMark(t, width, free) : undefined
      if (mark) spot = { ...mark.spot, top: lines.length + mark.spot.top }
      lines.push(...(mark?.lines ?? watermark(t, width, free)))
    }
    return lines
  })
  const carrot = createMemo(
    () => {
      body()
      return spot
    },
    undefined,
    { equals: (a, b) => a?.top === b?.top && a?.left === b?.left && a?.width === b?.width },
  )

  function bodyRows() {
    return Math.max(1, inner().height - inputRows() - Math.min(6, suggestions().length) - status().length)
  }

  function status(): Line[] {
    const o = orch()
    const t = ui.theme()
    const frames = ui.spinnerFrames()
    const out: Line[] = []
    const wrong = ui.wrongProject()
    if (wrong) {
      // "Baton is running in ~ — wrong project? [m] move to app · [i] ignore" (keys work with an empty draft)
      const rel = wrong.guess ? relative(wrong.root, wrong.guess) : ""
      const guess = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : wrong.guess
      const keys = guess ? ` [m] move to ${guess} · [i] ignore` : " /move <folder> · [i] ignore"
      const ask = " — wrong project?"
      const room = Math.max(8, inner().width - sw(keys) - sw(ask) - 24)
      const root = wrong.root.length > room ? `…${wrong.root.slice(-(room - 1))}` : wrong.root
      out.push({
        segs: [
          { text: "⚠ ", fg: t.warning, bold: true },
          { text: `Baton is running in ${root}${ask}`, fg: t.warning, bold: true },
          { text: keys, fg: t.textMuted },
        ],
      })
    }
    const p = pending()
    if (p.plan === "proposed") {
      out.push({
        segs: [
          { text: "◆ ", fg: t.warning, bold: true },
          { text: `plan proposed: ${p.tasks} tasks`, fg: t.warning, bold: true },
          { text: " — ctrl+g to review · /plan approve · /plan reject <why>", fg: t.textMuted },
        ],
      })
    }
    if (p.questions) {
      const keys = " — ctrl+a to answer"
      const what = p.questions > 1 ? `${p.questions} questions for you` : "question for you"
      out.push({
        segs: [
          { text: "? ", fg: t.accent, bold: true },
          { text: what, fg: t.accent, bold: true },
          { text: ` · ${clip(p.first, Math.max(8, inner().width - what.length - keys.length - 6))}`, fg: t.text },
          { text: keys, fg: t.textMuted },
        ],
      })
    }
    if (p.approvals) {
      out.push({
        segs: [
          { text: "▲ ", fg: t.warning, bold: true },
          { text: `${p.approvals} approval${p.approvals > 1 ? "s" : ""} pending`, fg: t.warning, bold: true },
          { text: " — ctrl+a to review, ctrl+y to allow the oldest", fg: t.textMuted },
        ],
      })
    }
    if (p.learn) {
      // a correction Baton can learn from: answered in the inbox (single keys here would eat what you type)
      const keys = " — ctrl+a: [n] note · [s] skill · [r] rule · [e] edit · [x] dismiss"
      const what = `Turn this into a rule?${p.learn.count > 1 ? ` (${p.learn.count})` : ""}`
      out.push({
        segs: [
          { text: "✎ ", fg: t.info, bold: true },
          { text: what, fg: t.info, bold: true },
          { text: ` ${clip(p.learn.text, Math.max(8, inner().width - sw(what) - sw(keys) - 4))}`, fg: t.text },
          { text: keys, fg: t.textMuted },
        ],
      })
    }
    const queued = sent().filter((v) => v.marker === "queued")
    const open = queueSel()
    if (queued.length && open !== undefined) {
      // the list: alt+↑/↓ pick, ↑ edit, ctrl+x cancel, esc close
      const pick = Math.min(open, queued.length - 1)
      out.push({
        segs: [
          { text: "◌ ", fg: t.warning, bold: true },
          { text: `${queued.length} queued`, fg: t.warning, bold: true },
          { text: keyText(" · alt+↑/↓ pick · ↑ edit · ctrl+x cancel · esc close"), fg: t.textSubtle },
        ],
      })
      queued.slice(-5).forEach((v, k, shown) => {
        const i = queued.length - shown.length + k
        const active = i === pick
        const to = v.to ? `→ @${v.to} ` : ""
        out.push({
          segs: [
            { text: active ? "  › " : "    ", fg: t.primary },
            { text: `${i + 1}. `, fg: active ? t.text : t.textSubtle },
            ...(to ? [{ text: to, fg: t.accent }] : []),
            { text: clip(v.input.text.split("\n")[0]!, Math.max(8, inner().width - 10 - sw(to))), fg: active ? t.text : t.textMuted, bold: active },
          ],
          bg: active ? t.selection : undefined,
        })
      })
    } else if (queued.length) {
      const keys = ` · ↑ edit · ctrl+x cancel${queued.length > 1 ? keyText(" · alt+↑ list") : ""}`
      out.push({
        segs: [
          { text: "◌ ", fg: t.warning, bold: true },
          { text: `${queued.length} queued`, fg: t.warning, bold: true },
          { text: ` — next: ${clip(queued[0]!.input.text.split("\n")[0]!, Math.max(8, inner().width - 24 - keys.length))}`, fg: t.textMuted },
          { text: keys, fg: t.textSubtle },
        ],
      })
    }
    const s = search()
    if (s) {
      const label = s.miss ? "(failed reverse-i-search)" : "(reverse-i-search)"
      const match = s.index >= 0 ? (history().at(s.index) ?? "") : ""
      out.push({
        segs: [
          { text: `${label} `, fg: s.miss ? t.warning : t.accent, bold: true },
          { text: `'${s.query}'`, fg: t.text, bold: true },
          { text: ": ", fg: t.textMuted },
          { text: clip(match.split("\n")[0]!, Math.max(8, inner().width - sw(label) - sw(s.query) - 44)), fg: t.textMuted },
          { text: "  ctrl+r older · enter send · → edit · esc cancel", fg: t.textSubtle },
        ],
      })
    }
    const speech = dictation.line()
    if (speech) out.push({ segs: speech })
    if (escHint())
      out.push({
        segs: [
          { text: "esc again to clear", fg: t.textMuted },
          { text: " · ctrl+z brings it back", fg: t.textSubtle },
        ],
      })
    else if (undo() !== undefined && !ui.input())
      out.push({
        segs: [
          { text: "↶ draft cleared", fg: t.textMuted },
          { text: " · ctrl+z to restore", fg: t.textSubtle },
        ],
      })
    if (stash() !== undefined)
      out.push({
        segs: [
          { text: "◇ stashed draft", fg: t.accent },
          { text: ` · ${clip(stash()!.split("\n")[0]!, Math.max(8, inner().width - 44))}`, fg: t.textMuted },
          { text: " · ctrl+s to restore", fg: t.textSubtle },
        ],
      })
    if (o && o.status !== "ready") {
      const busyWorkers = workers().filter((w) => w.status === "busy").length
      out.push(
        statusLine(o, {
          theme: t,
          look: "claude",
          frame: frames[ui.frame() % frames.length] ?? "·",
          verbs: ui.verbs,
          now: ui.now(),
          orchestrator: true,
          subagents: busyWorkers,
          shown: displayStatus(ui.run, o.agentId),
        }),
      )
    }
    return out
  }

  /** Put `value` in the box (cursor at the end) and keep the shared input signal in sync. */
  const setDraft = (value: string) => {
    ui.setInput(value)
    setMessage(inputRef, value)
  }
  const applyCompletion = (c: Completion) => setDraft(c.replace)

  // programmatic input changes (prefill from m / palette "Message: …") → the input element
  createEffect(() => {
    const v = ui.input()
    setMessage(inputRef, v)
  })

  /** Clear the draft, keeping it for ctrl+z. */
  const clearDraft = () => {
    const text = ui.input()
    if (text.trim()) setUndo(text)
    cursor.reset()
    setDraft("")
  }

  // ── ctrl+r: reverse incremental search through the saved history ──
  const showMatch = (s: HistorySearch) => {
    setSearch(s)
    setDraft(s.index >= 0 ? (history().at(s.index) ?? s.original) : s.original)
  }
  const searchFor = (query: string, from: number, base: HistorySearch) => {
    const r = history().search(query, from)
    if (r) showMatch({ ...base, query, index: r.index, miss: false })
    else setSearch({ ...base, query, miss: true })
  }
  const historySearch = (): boolean => {
    const s = search()
    if (!s) {
      if (!history().length) return false
      const first = { query: "", index: -1, original: ui.input() }
      searchFor("", 0, first)
      return true
    }
    searchFor(s.query, s.index + 1, s)
    return true
  }
  const endSearch = (accept: boolean) => {
    const s = search()
    if (!s) return
    setSearch(undefined)
    if (!accept) setDraft(s.original)
  }
  /** Keys while the search row is open: type to narrow, backspace, enter sends, → edits, esc cancels. */
  const searchKey = (key: KeyEvent): boolean => {
    const s = search()
    if (!s) return false
    key.preventDefault()
    const ch = keyChar(key)
    if (key.name === "return" || key.name === "kpenter") {
      endSearch(true)
      submit(ui.input())
    } else if (key.name === "right" || key.name === "tab" || key.name === "end") endSearch(true)
    else if (key.name === "backspace") searchFor(s.query.slice(0, -1), 0, s)
    else if (ch.length === 1) searchFor(s.query + ch, Math.max(0, s.index), s)
    else if (key.name === "left" || key.name === "up" || key.name === "down") endSearch(true)
    return true
  }

  // ── ctrl+s stash · ctrl+z undo a clear ──
  const stashDraft = (): boolean => {
    const cur = ui.input()
    const st = stash()
    if (!cur.trim() && st === undefined) return false // nothing to do: ctrl+s keeps its global meaning
    setStash(cur.trim() ? cur : undefined)
    setDraft(st ?? "")
    if (cur.trim()) ui.toast(st === undefined ? "draft stashed · ctrl+s to restore" : "drafts swapped")
    return true
  }
  const undoClear = (): boolean => {
    const u = undo()
    if (u === undefined) return false
    const cur = ui.input()
    setUndo(cur.trim() ? cur : undefined)
    setDraft(u)
    return true
  }

  // ── ctrl+g: the draft in $EDITOR ──
  let editing = false
  const openEditor = async () => {
    if (editing) return
    editing = true
    try {
      const out = await editInEditor(ui.input(), { renderer, editor: { configured: cfg().editor } })
      setDraft(out)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "warn")
    } finally {
      editing = false
    }
  }

  // ── esc: close what's open, leave vim insert mode, then esc twice to clear ──
  const onEscape = (): boolean => {
    if (dictation.cancel()) return true
    if (search()) {
      endSearch(false)
      return true
    }
    if (queueSel() !== undefined) {
      setQueueSel(undefined)
      return true
    }
    if (vimOn() && vim().mode === "insert") {
      const r = vimKey(vim(), ui.input(), inputRef ? indexAt(inputRef) : ui.input().length, "escape")
      setVim(r.state)
      if (inputRef) inputRef.cursorOffset = offsetAt(inputRef, r.cursor)
      return true
    }
    if (!ui.input().trim()) return false
    clearTimeout(escTimer)
    if (Date.now() - escAt <= ESC_CLEAR_MS) {
      escAt = 0
      setEscHint(false)
      clearDraft()
      return true
    }
    escAt = Date.now()
    setEscHint(true)
    escTimer = setTimeout(() => setEscHint(false), ESC_CLEAR_MS)
    return true
  }

  const composer = (id: string): boolean => {
    switch (id) {
      case "input.historySearch":
        return historySearch()
      case "input.editor":
        // with an empty draft ctrl+g keeps its global job (the task plan: "plan proposed — ctrl+g to review")
        if (!ui.input()) return false
        void openEditor()
        return true
      case "input.stash":
        return stashDraft()
      case "input.undoClear":
        return undoClear()
      case "input.dictate":
        void dictation.toggle()
        return true
      case "input.escape":
        return onEscape()
    }
    return false
  }
  ui.setComposerAction(composer)
  onCleanup(() => {
    clearTimeout(escTimer)
    if (ui.composerAction() === composer) ui.setComposerAction(undefined)
  })

  /** `/vim [on|off]`: handled here (it is the composer's own setting). */
  const vimCommand = (text: string): boolean => {
    const m = /^\/vim(?:\s+(on|off))?\s*$/.exec(text)
    if (!m) return false
    const on = m[1] ? m[1] === "on" : !vimOn()
    ui.setPrefs("vim", on)
    ui.persistPrefs()
    setVim({ mode: "insert" })
    ui.toast(on ? "vim mode: esc for normal mode, i to insert" : "vim mode off")
    return true
  }

  /** Agents the line being typed would reach that are working now: alt+enter steers into their turn. */
  const busyTo = createMemo(() => {
    ui.version()
    return busyTargets(ui.input(), ui.run)
  })

  /** `steer`: alt+enter — into the target's running turn now (plain enter: auto, steer when the adapter can). */
  const submit = (value: string, delivery?: "steer") => {
    if (dictation.before(() => submit(inputRef?.plainText ?? ui.input(), delivery))) return
    const raw = value.trim()
    if (!raw) return
    const store = paste()
    // decided on what was typed: a message that starts with a paste chip is a plain message
    const plain = store.startsWithChip(raw)
    const expanded = store.expand(raw)
    history().add(expanded)
    cursor.reset()
    setSearch(undefined)
    setQueueSel(undefined)
    setUndo(undefined)
    setDraft("")
    // a stashed draft still needs its pastes
    store.prune(stash() ?? "")
    if (vimOn()) setVim({ mode: "insert" })
    if (vimCommand(raw)) return
    let text = plain ? expanded : (noteCommand(expanded) ?? expanded)
    if (plain || (!text.startsWith("/") && !text.startsWith("!") && !isShellPass(text))) {
      const files = fileMentions(text, ui.run).filter((f) => existsSync(join(root(), f)))
      if (files.length) {
        if (cfg().mentionsExpand) text = expandMentions(text, root(), files)
        text = quoteLeadingFiles(text, files)
      }
    }
    if (delivery && ui.client && (plain || (text[0] !== "/" && text[0] !== "!" && !isShellPass(text)))) {
      void ui.client.submit(text, delivery, { plain }).then(
        (r) => {
          if (r.output) ui.report(text.trim(), r.output)
        },
        (e: unknown) => ui.toast(e instanceof Error ? e.message : String(e), "error"),
      )
    } else props.onSubmit(text, plain ? { plain } : undefined)
    // a stashed draft comes back once the quick message is out
    const st = stash()
    if (st !== undefined) {
      setStash(undefined)
      setDraft(st)
    }
  }

  const browse = (dir: "up" | "down"): boolean => {
    const v = dir === "up" ? cursor.up(ui.input()) : cursor.down()
    if (v === undefined) return false
    setDraft(v)
    return true
  }

  /** The wrong-project banner's keys: m moves to the guess, i ignores this folder — only with an empty draft. */
  const wrongProjectKey = (key: KeyEvent): boolean => {
    const w = ui.wrongProject()
    // the box's own text: the shared input signal can lag behind fast typing
    if (!w || (inputRef?.plainText ?? ui.input()) !== "" || ui.input() !== "" || key.ctrl || key.meta || key.option || (vimOn() && vim().mode === "normal"))
      return false
    const ch = keyChar(key)
    if (ch === "i") props.onSubmit("/move ignore")
    else if (ch === "m" && w.guess) props.onSubmit(`/move ${w.guess}`)
    else return false
    key.preventDefault()
    return true
  }

  // keys that the input itself doesn't handle: completion, history, the queue list
  const onKey = (key: KeyEvent) => {
    if (searchKey(key)) return
    if (wrongProjectKey(key)) return
    if (escHint() && key.name !== "escape") {
      escAt = 0
      setEscHint(false)
    }
    const sug = suggestions()
    if (sug.length) {
      if (key.name === "tab") {
        applyCompletion(sug[Math.min(selected(), sug.length - 1)]!)
        setSelected(0)
        key.preventDefault()
        return
      }
      if (key.name === "down") {
        setSelected((s) => (s + 1) % sug.length)
        key.preventDefault()
        return
      }
      if (key.name === "up") {
        setSelected((s) => (s - 1 + sug.length) % sug.length)
        key.preventDefault()
        return
      }
    }
    // alt+↑ / alt+↓: open the queue list and pick a queued message
    if ((key.name === "up" || key.name === "down") && (key.meta || key.option)) {
      const n = queuedList().length
      if (n > 1 || (n === 1 && queueSel() === undefined)) {
        const cur = queueSel() ?? n
        setQueueSel(Math.max(0, Math.min(n - 1, cur + (key.name === "up" ? -1 : 1))))
        key.preventDefault()
        return
      }
    }
    if (key.name === "x" && key.ctrl && cancelQueued()) {
      key.preventDefault()
      return
    }
    // ↑ in an empty input edits the newest queued message before it falls back to history
    if (key.name === "up" && !key.meta && cursor.index < 0 && (!ui.input().trim() || queueSel() !== undefined) && editQueued()) {
      key.preventDefault()
      return
    }
    if (vimOn() && vim().mode === "normal") return // j/k browse history there (onVimHistory)
    // multi-line text: up/down move the cursor between rows; history only from the first/last row
    const cur = inputRef?.visualCursor
    const rowsTotal = inputRef?.virtualLineCount ?? 1
    const atTop = !cur || cur.visualRow <= 0
    const atBottom = !cur || cur.visualRow >= rowsTotal - 1
    if (key.name === "up" && !key.meta && atTop && browse("up")) key.preventDefault()
    else if (key.name === "down" && !key.meta && atBottom && browse("down")) key.preventDefault()
  }

  const mode = () => inputMode(ui.input())
  const prompt = () => {
    const t = ui.theme()
    const m = mode()
    const dim = !props.focused
    if (m === "shell") return segs({ text: "! ", fg: dim ? t.textMuted : t.warning, bold: true })
    if (m === "note") return segs({ text: "# ", fg: dim ? t.textMuted : t.accent, bold: true })
    if (m === "interrupt") return segs({ text: "! ", fg: dim ? t.textMuted : t.error, bold: true })
    if (vimOn()) return segs({ text: vimGlyph(vim()), fg: dim ? t.textMuted : vim().mode === "normal" ? t.accent : t.primary, bold: true })
    return segs({ text: "❯ ", fg: dim ? t.textMuted : t.primary, bold: true })
  }
  const promptW = () => (vimOn() && mode() === "message" ? 3 : 2)

  const placeholder = () => {
    if (ui.replay) return "replay — read only · space play/pause · esc back"
    if (vimOn() && vim().mode === "normal") return "normal mode · i insert · esc esc clear"
    return orch()
      ? keyText("message the orchestrator · @agent @file · /command · $ shell · # note · shift+enter newline · alt+enter steer")
      : "what should we build? · @agent · /spawn codex 3 · $ shell · # note"
  }

  const deliveryHint = () => {
    const t = ui.theme()
    return segs({ text: " ⏎ auto", fg: t.textMuted }, { text: " · ", fg: t.textSubtle }, { text: keyText("alt+⏎ steer"), fg: t.accent })
  }

  const inputEl = () => (
    // biome-ignore lint/a11y/noStaticElementInteractions: terminal UI, not DOM — a click on the input means "type here"
    <box
      height={inputRows()}
      flexDirection="row"
      onMouseDown={(e: { stopPropagation: () => void }) => {
        // the input is where you type: a click there never selects the pane
        e.stopPropagation()
        props.onInputClick?.()
      }}
    >
      <Txt value={prompt()} width={promptW()} />
      <MessageInput
        ref={(r) => {
          inputRef = r
        }}
        cols={Math.max(1, props.width - (props.slim ? promptW() : promptW() + 4) - (busyTo().length > 0 && props.width >= 40 ? DELIVERY_HINT.length + 1 : 0))}
        onRows={setInputRows}
        focused={props.focused && ui.overlay() === null && !ui.overlayClosing() && !ui.replay}
        placeholder={placeholder()}
        onInput={(v) => {
          ui.setInput(v)
          setSelected(0)
        }}
        onSubmit={(v) => submit(v)}
        onSubmitAlt={(v) => submit(v, "steer")}
        onKeyDown={onKey}
        paste={paste()}
        collapseLines={cfg().pasteCollapseLines}
        root={root()}
        vim={vimOn() ? vim() : undefined}
        onVim={setVim}
        onVimHistory={(dir) => browse(dir)}
      />
      <Show when={busyTo().length > 0 && props.width >= 40}>
        <Txt value={deliveryHint()} width={DELIVERY_HINT.length + 1} />
      </Show>
    </box>
  )

  // One padded text block (not a <For> of rows): reactive StyledText children re-rendered in
  // place would otherwise accumulate, and the window scrolls with the selection.
  const SUGGEST_ROWS = 6
  const suggestionLines = (): Line[] => {
    const sug = suggestions()
    const t = ui.theme()
    const sel = Math.min(selected(), sug.length - 1)
    const start = Math.max(0, Math.min(sel - SUGGEST_ROWS + 1, sug.length - SUGGEST_ROWS))
    const w = inner().width
    return sug.slice(start, start + SUGGEST_ROWS).map((s, k) => {
      const active = start + k === sel
      const bg = active ? t.selection : undefined
      const more = k === SUGGEST_ROWS - 1 && start + SUGGEST_ROWS < sug.length ? ` +${sug.length - start - SUGGEST_ROWS}` : ""
      // the characters the query matched are bold in the accent colour
      const label: Seg[] = highlightRuns(s.label, s.hits ?? []).map((r) => ({
        text: r.text,
        fg: r.hit ? t.accent : active ? t.text : t.textMuted,
        bold: active || r.hit,
        bg,
      }))
      return {
        segs: [
          { text: active ? "› " : "  ", fg: t.primary, bg },
          ...label,
          { text: `  ${clip(s.detail, Math.max(0, w - sw(s.label) - 6 - more.length))}`, fg: t.textSubtle, bg },
          { text: more, fg: t.textSubtle },
        ],
        bg,
      }
    })
  }

  const suggestionBox = () => (
    <Show when={suggestions().length > 0}>
      <Txt height={Math.min(SUGGEST_ROWS, suggestions().length)} wrapMode="none" value={toStyled(suggestionLines(), inner().width)} />
    </Show>
  )

  // swarm layout: `› <current task> ─────────── 76%` above the input, like a progress header
  const swarmHeader = () => {
    const t = ui.theme()
    // this layout has no status rows: dictation takes the header while it runs
    const speech = dictation.line()
    if (speech) return toStyled([{ segs: speech }], props.width)
    const id = ui.run.orchestratorId
    const lastPrompt = id ? [...ui.run.feed(id).items].reverse().find((i) => i.kind === "user" && !i.text.startsWith("[baton]")) : undefined
    const ws = workers()
    const pct = ws.length ? Math.round((ws.reduce((n, w) => n + (w.progress ?? (w.status === "ready" && w.toolCalls > 0 ? 1 : 0)), 0) / ws.length) * 100) : 0
    const task = lastPrompt && lastPrompt.kind === "user" ? lastPrompt.text.split("\n")[0]! : "no task yet"
    const right = `${pct}%`
    const barW = Math.max(6, Math.min(24, Math.floor(props.width / 6)))
    const filled = Math.round((pct / 100) * barW)
    const head = clip(task, Math.max(10, props.width - barW - right.length - 8))
    const gap = Math.max(1, props.width - 2 - sw(head) - barW - right.length - 3)
    return toStyled(
      [
        {
          segs: [
            { text: "❯ ", fg: t.primary, bold: true },
            { text: head, fg: t.text, bold: true },
            { text: " ".repeat(gap) },
            { text: "━".repeat(filled), fg: t.accent },
            { text: "─".repeat(barW - filled), fg: t.borderSubtle },
            { text: `  ${right}`, fg: t.textMuted },
          ],
        },
      ],
      props.width,
    )
  }

  const slim = () => (
    <box height={1 + inputRows() + Math.min(6, suggestions().length)} width={props.width} flexDirection="column" backgroundColor={ui.theme().background}>
      <Txt height={1} value={swarmHeader()} />
      {suggestionBox()}
      {inputEl()}
    </box>
  )

  // reactive: switching to/from the swarm layout at runtime swaps the pane
  return (
    <Show when={!props.slim} fallback={slim()}>
      <Frame
        width={props.width}
        height={props.height}
        border={ui.prefs.border}
        // selected like a card: the full focus ring; typing: a softer one, so the lead doesn't shout all day
        borderColor={props.selected ? ui.theme().focus : yolo() ? ui.theme().error : props.focused ? typingRing() : ui.theme().border}
        focused={props.focused || !!props.selected}
        accent={yolo() ? ui.theme().error : ui.theme().primary}
        icon={{ text: orch() ? agentLook(ui, orch()!).glyph : "✱", fg: ui.theme().primary, bold: true }}
        logo={orch() ? agentLook(ui, orch()!).logo : undefined}
        title={[
          { text: "orchestrator", fg: ui.theme().text, bold: true },
          // what this conversation is about (run.title)
          ...(runTitle() && props.width > 40 ? [{ text: `  ${clip(runTitle(), Math.max(10, props.width - 44))}`, fg: ui.theme().textMuted }] : []),
          ...(props.selected ? [{ text: "  selected · z zoom · esc to type", fg: ui.theme().textMuted }] : []),
          // vim mode: which mode the message box is in
          ...(vimOn() && !props.slim
            ? [
                {
                  text: `  ${vim().mode === "normal" ? "NORMAL" : "INSERT"}`,
                  fg: vim().mode === "normal" ? ui.theme().accent : ui.theme().textMuted,
                  bold: vim().mode === "normal",
                },
              ]
            : []),
        ]}
        right={headerRight()}
        onMouseDown={props.onPaneClick}
      >
        <ScrollLines
          ref={(r) => {
            scroll = r
            ui.orchScroll.current = (dir) => scroll?.scrollBy(dir * Math.max(1, bodyRows() - 1))
          }}
          height={bodyRows()}
          fixed
          lines={body()}
          width={inner().width - 1}
          onNearTop={back.more}
          onFollow={back.following}
        />
        <Show when={carrot()}>
          {(at: () => PictureSpot) => (
            <box position="absolute" top={at().top} left={at().left} width={at().width} height={at().height}>
              <image source={CARROT} width={at().width} height={at().height} fit="fit" protocol={picture()} />
            </box>
          )}
        </Show>
        <Show when={status().length > 0}>
          <Txt height={status().length} wrapMode="none" value={toStyled(status(), inner().width)} />
        </Show>
        {suggestionBox()}
        {inputEl()}
      </Frame>
    </Show>
  )
}
