/** Root component: layouts, global keys, command dispatch. */

import { appendFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import {
  type AttentionItem,
  attentionItems,
  BUILTIN_LAYOUT_PRESETS,
  budgetView,
  configDir,
  type DockPane as DockKind,
  type FeedItem,
  formatBudget,
  planLayout,
  projectBatonDir,
  urgentCount,
} from "@batonsh/kernel"
import { FRAME_STYLES, listThemes, loadTheme, matchStyle, STYLES, type StylePrefs } from "@batonsh/themes"
import { onBlur, onFocus, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, Match, onCleanup, Show, Switch } from "solid-js"
import { detectedAgents } from "./agents.ts"
import { AUTONOMY_CYCLE, AUTONOMY_INFO, type Autonomy } from "./autonomy.ts"
import { btwStore } from "./btw-state.ts"
import { copyText } from "./clipboard.ts"
import { completions, LOCAL_COMMANDS } from "./completion.ts"
import { AgentList } from "./components/AgentList.tsx"
import { BtwOverlay } from "./components/Btw.tsx"
import { CompareOverlay } from "./components/Compare.tsx"
import { CostsOverlay } from "./components/Costs.tsx"
import { DockPane } from "./components/Dock.tsx"
import { FullResultOverlay } from "./components/FullResult.tsx"
import { type Cell, computeGrid, Grid } from "./components/Grid.tsx"
import { HintBar } from "./components/HintBar.tsx"
import { HistoryOverlay } from "./components/History.tsx"
import { LayoutPicker } from "./components/LayoutPicker.tsx"
import { DoctorOverlay, GuideOverlay, InitOverlay, RecipesOverlay, WelcomeOverlay } from "./components/Learn.tsx"
import { exportThemeFile, StylePicker, ThemePicker } from "./components/Looks.tsx"
import { isShellPass, Orchestrator } from "./components/Orchestrator.tsx"
import { CommandPalette, HelpOverlay, Inbox, type PaletteItem, Toasts, TodosOverlay } from "./components/Overlays.tsx"
import { PeekOverlay } from "./components/Peek.tsx"
import { ProcessesView } from "./components/Processes.tsx"
import { parseShareArgs, RemoteOverlay } from "./components/Remote.tsx"
import { ReplayBar } from "./components/ReplayBar.tsx"
import { ScoresOverlay } from "./components/Scores.tsx"
import { SettingsOverlay } from "./components/Settings.tsx"
import { StatusBar } from "./components/StatusBar.tsx"
import { openDigest, openTakeover, openTalk, TeamViews } from "./components/TeamViews.tsx"
import { ChangesOverlay, DiffOverlay, TasksOverlay } from "./components/Workspace.tsx"
import { ZoomView } from "./components/ZoomView.tsx"
import { useUi } from "./context.ts"
import { dictationStore } from "./dictation/store.ts"
import type { DigestJump } from "./digest.ts"
import { clippedMessages, latestResult, resultsByAgent } from "./full-result.ts"
import { editMemory, loginInApp } from "./inapp.ts"
import { composerConfig } from "./input-history.ts"
import { CHORD_PENDING, fromOption, type KeyContext, type KeyLike } from "./keymap.ts"
import { applyLayoutPreset, currentPreset, cycleLayoutPreset, deleteLayoutPreset, presetNames, saveLayoutPreset } from "./layout-presets.ts"
import { MemoryPoller, memoryInUse } from "./memory.ts"
import { loadOnboarding, saveOnboarding } from "./onboarding.ts"
import "./chrome-commands.ts"
import { extraPaletteItems, withPreviews } from "./palette-items.ts"
import { setPsFilter } from "./processes.ts"
import { tabTitle } from "./run-title.ts"
import type { Prefs } from "./state.ts"
import { buildSystemTheme } from "./system-theme.ts"
import { maskText } from "./ui/mask.ts"

const debugKeys = process.env.BATON_DEBUG_KEYS

const LAYOUTS: Prefs["layout"][] = ["grid", "list", "focus", "swarm", "wide"]
const ICON_MODES: Prefs["icons"][] = ["auto", "unicode", "nerd", "ascii"]
const BORDERS: Prefs["border"][] = ["rounded", "single", "heavy", "double", "ascii", "none"]
const STYLE_KEYS = Object.keys(STYLES[0]!.prefs) as (keyof StylePrefs)[]

export function App(props: { onExit: (opts: { shutdown: boolean }) => void }) {
  const ui = useUi()
  /** Leave the team working: the daemon stops shutting itself down with this session. */
  const detach = () => {
    ui.toast("leaving the team working in the background · baton re-attaches · baton stop ends it")
    const done = () => props.onExit({ shutdown: false })
    if (!ui.client) return done()
    void ui.client.detach().then(done, done)
  }
  /** Closing Baton stops everything (agents, their tools); `daemon.background` makes it a detach. */
  const leave = () => (ui.config.daemon.background ? detach() : props.onExit({ shutdown: true }))
  const renderer = useRenderer()
  const dims = useTerminalDimensions()

  const themeDirs = () => ({
    global: join(configDir(), "themes"),
    project: ui.run.projectRoot ? join(projectBatonDir(ui.run.projectRoot), "themes") : undefined,
  })

  const applyTheme = async (name: string) => {
    if (name === "system") {
      try {
        const colors = await renderer.getPalette()
        ui.setTheme(buildSystemTheme(colors))
      } catch {
        ui.toast("couldn't read the terminal palette; using baton", "warn")
        ui.setTheme(loadTheme("baton", { dirs: themeDirs() }))
      }
      return
    }
    const known = listThemes(themeDirs()).some((t) => t.name === name)
    if (!known) {
      ui.toast(`unknown theme "${name}"`, "error")
      return
    }
    ui.setTheme(
      loadTheme(name, {
        appearance: ui.prefs.appearance,
        terminalBg: renderer.themeMode === "light" ? "#ffffff" : renderer.themeMode === "dark" ? "#000000" : undefined,
        dirs: themeDirs(),
      }),
    )
  }

  // initial theme (system / auto appearance need the renderer)
  if (ui.prefs.theme === "system" || ui.prefs.appearance === "auto") {
    // once the terminal reports dark/light — unless the user already changed the theme meanwhile
    const initial = ui.rawTheme()
    void renderer.waitForThemeMode(300).then(() => {
      if (ui.rawTheme() === initial) void applyTheme(ui.prefs.theme)
    })
  }

  // first run: welcome (once per machine; /welcome reopens it)
  if (ui.persistent && !loadOnboarding().welcomed && process.env.BATON_NO_WELCOME !== "1")
    setTimeout(() => ui.overlay() === null && ui.setOverlay("welcome"), 300)

  if (ui.persistent && !ui.replay && process.env.BATON_NO_WELCOME !== "1") void dictationStore(ui).announce()

  onFocus(() => ui.setTermFocused(true))
  onBlur(() => ui.setTermFocused(false))

  // logo support: wait for the capability probe
  const capPoll = setInterval(() => {
    const caps = renderer.capabilities
    if (caps) {
      ui.setImageSupport(!!(caps.kitty_graphics || caps.sixel) && process.env.BATON_NO_IMAGES !== "1")
      clearInterval(capPoll)
    }
  }, 100)
  setTimeout(() => clearInterval(capPoll), 3000)
  onCleanup(() => clearInterval(capPoll))

  // focus mode is calmer: no hint bar
  const showHints = () => ui.config.ui.hints !== "never" && !ui.replay && ui.focusUntil() === undefined
  const chromeH = () => (showHints() ? 2 : 1) + (ui.replay ? 2 : 0)

  const setPref = <K extends keyof Prefs>(k: K, v: Prefs[K]) => {
    ui.setPrefs(k, v as never)
    ui.notePrefChange(k)
    // tweaking one part of a style turns it into "custom" (or back into the style it matches)
    if (STYLE_KEYS.includes(k as keyof StylePrefs)) ui.setPrefs("style", matchStyle(ui.prefs))
    ui.persistPrefs()
    ui.bump()
  }

  const applyStyle = (name: string) => {
    const st = STYLES.find((s) => s.name === name)
    if (!st) return ui.toast(`styles: ${STYLES.map((s) => s.name).join(", ")}`, "warn")
    for (const [k, v] of Object.entries(st.prefs)) ui.setPrefs(k as keyof Prefs, v as never)
    ui.setPrefs("style", st.name)
    ui.persistPrefs()
    ui.bump()
  }

  const setAutonomy = (mode: Autonomy) =>
    void call(ui.client?.call("run.autonomy", { mode }), (r) => {
      const info = AUTONOMY_INFO[mode]
      const extra = r.pending.length ? ` · ${r.pending.join(", ")} keep${r.pending.length === 1 ? "s" : ""} its sandbox until restarted` : ""
      ui.toast(`${info.glyph} autonomy: ${info.label} — ${info.blurb}${extra}`, mode === "yolo" ? "warn" : "info")
    })

  // running in the home folder / above the repo / in a folder of repos: offer to move (banner in the lead pane)
  if (ui.client && !ui.replay)
    void ui.client
      .call("project.check", { cwd: process.cwd() })
      .then((r) => ui.setWrongProject(r.warning))
      .catch(() => {})

  // background = terminal: the renderer's own clear color must be transparent too
  createEffect(() => {
    const bg = ui.theme().background
    try {
      renderer.setBackgroundColor(bg)
    } catch {}
  })

  // memory numbers: polled only while the memory view or a {mem} variable / card field shows them
  createEffect(() => {
    const client = ui.client
    if (!client || ui.replay || !(ui.overlay() === "mem" || memoryInUse(ui.config.ui))) return
    const poller = new MemoryPoller(
      () => client.call("resources.snapshot", { watch: true }),
      (s) => ui.setMemory(s),
    )
    poller.start()
    onCleanup(() => poller.stop())
  })

  // ───────────────────────────── layout ─────────────────────────────

  // Only changes when the set of workers changes — keeps cells (and the cards keyed on them) stable.
  const workers = createMemo(
    () => {
      ui.version()
      return ui.run.workers()
    },
    [],
    { equals: (a, b) => a.length === b.length && a.every((x, i) => x.agentId === b[i]?.agentId) },
  )

  const cellCache = new Map<string, Cell>()
  const busCell: Cell = { kind: "bus" }
  const cells = createMemo<Cell[]>(() => {
    const ws = workers()
    const out: Cell[] = ws.map((w) => {
      let c = cellCache.get(w.agentId)
      if (!c) {
        c = { kind: "agent", agentId: w.agentId }
        cellCache.set(w.agentId, c)
      }
      return c
    })
    if (cellCache.size > ws.length * 2 + 16) for (const id of [...cellCache.keys()]) if (!ws.some((w) => w.agentId === id)) cellCache.delete(id)
    if (ui.prefs.show_bus && ws.length > 0 && ui.prefs.layout !== "swarm") out.push(busCell)
    return out
  })

  // the layout preset: what the area beside the lead shows, its size, and a docked pane
  const preset = createMemo(() => currentPreset(ui).preset)
  const plan = createMemo(() =>
    planLayout(preset(), {
      width: dims().width,
      height: dims().height - chromeH(), // status bar (+ hint bar)
      hasWorkers: workers().length > 0,
    }),
  )
  /** A pane (changes, inbox, ...) in place of the cards, unless you zoomed into an agent. */
  const bodyPane = () => {
    const b = preset().body
    return b !== "cards" && b !== "none" && !ui.zoomed() ? b : undefined
  }
  const dockAt = (where: "before" | "after") => {
    const d = plan().dock
    if (!d) return undefined
    return (d.side === "top" || d.side === "left") === (where === "before") ? d.pane : undefined
  }

  const frame = createMemo(() => {
    const pl = plan()
    const W = Math.max(1, pl.inner.w)
    const H = Math.max(1, pl.inner.h)
    const layout = ui.prefs.layout
    const hasWorkers = workers().length > 0
    const minOrch = Math.min(H, 5) // the lead pane always keeps room for its input
    if (pl.leadOnly) return { orch: { w: W, h: H }, grid: { w: W, h: 0 }, direction: "column" as const }
    // the preset sizes the lead: it sits above the body
    if (pl.leadRows !== undefined) return { orch: { w: W, h: pl.leadRows }, grid: { w: W, h: H - pl.leadRows }, direction: "column" as const, slim: pl.slim }
    // too small to split: the orchestrator alone (agents stay reachable via peek/zoom/list)
    if (!hasWorkers || H < 12 || W < 30) return { orch: { w: W, h: H }, grid: { w: W, h: 0 }, direction: "column" as const }
    if (layout === "wide") {
      const orchW = Math.min(W - 20, Math.max(40, Math.round(W * 0.38)))
      if (orchW >= 30) return { orch: { w: orchW, h: H }, grid: { w: W - orchW, h: H }, direction: "row" as const }
    }
    if (layout === "swarm") return { orch: { w: W, h: 2 }, grid: { w: W, h: H - 2 }, direction: "column" as const, slim: true }
    if (layout === "list") {
      const listH = Math.max(3, Math.min(workers().length + 2, Math.max(6, Math.round(H * 0.45)), H - minOrch))
      return { orch: { w: W, h: H - listH }, grid: { w: W, h: listH }, direction: "column" as const }
    }
    const orchH =
      layout === "focus"
        ? Math.max(minOrch, Math.min(10, Math.round(H * 0.3)))
        : Math.max(minOrch, Math.min(H - Math.min(ui.config.ui.min_card_height, H - minOrch), Math.round(H * 0.34)))
    return { orch: { w: W, h: orchH }, grid: { w: W, h: Math.max(0, H - orchH) }, direction: "column" as const }
  })

  const gridCols = () =>
    computeGrid(cells().length, frame().grid.w, frame().grid.h, {
      minW: ui.config.ui.min_card_width,
      minH: ui.config.ui.min_card_height,
      maxCols: ui.config.ui.max_columns,
    }).cols

  const zoomTarget = createMemo(() => {
    const z = ui.zoomed()
    if (z && ui.run.agents.has(z)) return z
    if (ui.prefs.layout === "focus") {
      const f = ui.focus()
      if (f.kind === "agent") return f.agentId
      return workers()[0]?.agentId ?? null
    }
    return null
  })

  // ───────────────────────────── actions ─────────────────────────────

  const focusAgentAt = (idx: number) => {
    const agents = cells().filter((c): c is Extract<Cell, { kind: "agent" }> => c.kind === "agent")
    if (!agents.length) return
    const i = ((idx % agents.length) + agents.length) % agents.length
    ui.setFocus({ kind: "agent", agentId: agents[i]!.agentId })
    const perPage = computeGrid(cells().length, frame().grid.w, frame().grid.h, {
      minW: ui.config.ui.min_card_width,
      minH: ui.config.ui.min_card_height,
      maxCols: ui.config.ui.max_columns,
    }).perPage
    if (perPage > 0) ui.setPage(Math.floor(i / perPage))
  }
  const focusedIndex = () => {
    const f = ui.focus()
    if (f.kind !== "agent") return -1
    return cells()
      .filter((c) => c.kind === "agent")
      .findIndex((c) => c.kind === "agent" && c.agentId === f.agentId)
  }
  /** The lead can be selected like a card: it sits "above" the grid. */
  const leadId = () => [...ui.run.agents.values()].find((a) => a.isOrchestrator && a.status !== "exited")?.agentId
  const leadFocused = () => {
    const f = ui.focus()
    return f.kind === "agent" && f.agentId === leadId()
  }
  const focusedAgent = () => {
    const f = ui.focus()
    return f.kind === "agent" ? ui.run.agents.get(f.agentId) : undefined
  }

  const call = async <T,>(p: Promise<T> | undefined, ok?: (v: T) => void) => {
    if (!p) return
    try {
      const v = await p
      ok?.(v)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
  }

  /** The full-result overlay on `agent`'s newest result (else the newest result of anyone). */
  const openFullResult = (agent?: string) => {
    const r = latestResult(ui.run, agent)
    if (!r) return ui.toast(agent ? `no result from "${agent}" yet` : "no results yet", "warn")
    ui.setFullResult(r)
    ui.setOverlay("result")
  }

  let attentionCursor = -1
  /** Take the user to whatever an attention item is about. */
  const jumpTo = (it: AttentionItem) => {
    ui.setZoomed(null)
    if (it.kind === "plan") return ui.setOverlay("tasks")
    if (it.kind === "approval" || it.kind === "question" || it.kind === "spec" || it.kind === "leftovers") return ui.setOverlay("inbox")
    if (!it.agentId) return ui.toast(it.title)
    const idx = cells()
      .filter((c) => c.kind === "agent")
      .findIndex((c) => c.kind === "agent" && c.agentId === it.agentId)
    if (idx >= 0) focusAgentAt(idx)
    if (it.kind === "ready" || it.kind === "conflict" || it.kind === "merge" || it.kind === "scope") {
      ui.setDiffAgent(it.agentId)
      ui.setOverlay(it.kind === "ready" || it.kind === "scope" ? "diff" : "changes")
    } else {
      ui.setPeekAgent(it.agentId)
      ui.setOverlay("peek")
    }
  }

  // terminal tab title: "⚑ 2 baton · project · what the run is about"
  let lastTitle = ""
  createEffect(() => {
    ui.version()
    if (!ui.config.ui.tab_title) return
    const n = urgentCount(attentionItems(ui.run))
    // streamer mode: the tab title is on screen too (maskText reads the pref, so a toggle re-runs this)
    // (masked before tabTitle clips it: a clipped "bob@cor…" would no longer look like an email)
    const title = tabTitle({ urgent: n, projectName: maskText(ui.run.projectName), title: ui.run.title && maskText(ui.run.title) })
    if (title !== lastTitle) {
      lastTitle = title
      // must not run inside a render phase (OpenTUI session control) — defer to the next tick
      setTimeout(() => {
        try {
          renderer.setTerminalTitle(title)
        } catch {}
      }, 0)
    }
  })
  const prefill = (text: string) => {
    // next tick: the key that triggered this must not land in the freshly focused input
    setTimeout(() => {
      ui.setFocus({ kind: "input" })
      ui.setInput(text)
    }, 0)
  }

  /** Where a "while you were away" jump key leads. */
  const digestJump = (j: DigestJump) => {
    // next tick: the jump key must not reach what opens next
    setTimeout(() => {
      if (j.kind === "agent") {
        if (ui.run.agents.has(j.agentId)) ui.setFocus({ kind: "agent", agentId: j.agentId })
      } else if (j.kind === "questions" || j.kind === "approvals") ui.setOverlay("inbox")
      else if (j.kind === "plan") ui.setOverlay("tasks")
      else ui.setOverlay("timeline")
    }, 0)
  }

  const run = (id: string) => {
    ui.noteUse(id)
    switch (id) {
      case "app.palette":
        ui.setOverlay("palette")
        break
      case "app.help":
        ui.setOverlay("help")
        break
      case "app.quit":
        // from the palette (the key needs a second press: see the keyboard handler)
        if (ui.input()) {
          ui.setInput("")
          break
        }
        leave()
        break
      case "app.shutdown":
        props.onExit({ shutdown: true })
        break
      case "inbox.open":
        ui.setOverlay("inbox")
        break
      case "attention.next": {
        const items = attentionItems(ui.run)
        if (!items.length) {
          ui.toast("nothing needs you right now")
          break
        }
        attentionCursor = (attentionCursor + 1) % items.length
        jumpTo(items[attentionCursor]!)
        break
      }
      case "pane.peek": {
        const a = focusedAgent()
        if (a) {
          ui.setPeekAgent(a.agentId)
          ui.setOverlay("peek")
        }
        break
      }
      case "approvals.allow":
        // never approve blind: open the inbox on the oldest request (it sorts first) so you see what you allow
        if (!ui.run.approvals.size) ui.toast("No approvals waiting")
        else ui.setOverlay("inbox")
        break
      case "theme.pick":
        ui.setOverlay("theme")
        break
      case "settings.open":
        ui.setOverlay("settings")
        break
      case "guide.open":
        ui.setOverlay("guide")
        break
      case "costs.open":
        ui.setOverlay("costs")
        break
      case "timeline.open":
        ui.setOverlay("timeline")
        break
      case "talk.open":
        openTalk(ui, ui.focus().kind === "agent" ? focusedAgent()?.agentId : undefined)
        break
      case "radar.open":
        ui.setOverlay("radar")
        break
      case "mem.open":
        ui.setOverlay("mem")
        break
      case "ps.open":
        setPsFilter(undefined)
        ui.setOverlay("ps")
        break
      case "plandoc.open":
        ui.setOverlay("planmd")
        break
      case "btw.open":
        if (btwStore(ui).thread()) ui.setOverlay("btw")
        else ui.toast("no side answer yet — /btw [@agent] <question>")
        break
      case "result.open": {
        const a = ui.focus().kind === "agent" ? focusedAgent() : undefined
        openFullResult(a && !a.isOrchestrator ? a.agentId : undefined)
        break
      }
      case "digest.open":
        void openDigest(ui, Date.now() - 30 * 60_000)
        break
      case "pane.takeover": {
        const a = focusedAgent()
        if (a && !a.isOrchestrator) openTakeover(ui, a.agentId)
        else ui.toast("focus a worker's card (tab) to take it over", "warn")
        break
      }
      case "history.open":
        ui.setOverlay("history")
        break
      case "compare.open":
        ui.setOverlay("compare")
        break
      case "recipes.open":
        ui.setOverlay("recipes")
        break
      case "welcome.open":
        ui.setOverlay("welcome")
        break
      case "changes.open":
        ui.setOverlay("changes")
        break
      case "tasks.open":
        ui.setOverlay("tasks")
        break
      case "pane.diff": {
        const a = focusedAgent()
        if (a) {
          ui.setDiffAgent(a.agentId)
          ui.setOverlay("diff")
        }
        break
      }
      case "layout.cycle":
        setPref("layout", LAYOUTS[(LAYOUTS.indexOf(ui.prefs.layout) + 1) % LAYOUTS.length]!)
        ui.toast(`layout: ${ui.prefs.layout}`)
        break
      case "layout.preset": {
        const r = cycleLayoutPreset(ui)
        if (r) ui.toast(`layout preset: ${r.name}${r.preset.description ? ` — ${r.preset.description}` : ""}`)
        break
      }
      case "layout.pick":
        ui.setOverlay("layouts")
        break
      case "focus.next":
      case "focus.prev": {
        if (ui.zoomed()) break
        const agents = cells().filter((c) => c.kind === "agent").length
        const idx = focusedIndex()
        const dir = id === "focus.next" ? 1 : -1
        const lead = leadId()
        // order: typing → orchestrator → cards → typing
        if (ui.focus().kind === "input") {
          if (dir === 1 && lead) ui.setFocus({ kind: "agent", agentId: lead })
          else if (agents) focusAgentAt(dir === 1 ? 0 : agents - 1)
        } else if (leadFocused()) {
          if (dir === 1 && agents) focusAgentAt(0)
          else ui.setFocus({ kind: "input" })
        } else if (idx + dir < 0) lead ? ui.setFocus({ kind: "agent", agentId: lead }) : ui.setFocus({ kind: "input" })
        else if (idx + dir >= agents) ui.setFocus({ kind: "input" })
        else focusAgentAt(idx + dir)
        break
      }
      case "focus.input":
        ui.setFocus({ kind: "input" })
        break
      case "grid.left":
        if (leadFocused()) break
        focusAgentAt(focusedIndex() - 1)
        break
      case "grid.right":
        if (leadFocused()) focusAgentAt(0)
        else focusAgentAt(focusedIndex() + 1)
        break
      case "grid.up": {
        if (leadFocused()) break
        const up = focusedIndex() - (ui.prefs.layout === "list" ? 1 : gridCols())
        // from the top row, up selects the orchestrator
        const lead = leadId()
        if (up < 0 && lead) ui.setFocus({ kind: "agent", agentId: lead })
        else focusAgentAt(up)
        break
      }
      case "grid.down":
        if (leadFocused()) focusAgentAt(0)
        else focusAgentAt(focusedIndex() + (ui.prefs.layout === "list" ? 1 : gridCols()))
        break
      case "grid.pageDown": {
        const g = computeGrid(cells().length, frame().grid.w, frame().grid.h, {
          minW: ui.config.ui.min_card_width,
          minH: ui.config.ui.min_card_height,
          maxCols: ui.config.ui.max_columns,
        })
        ui.setPage((p) => Math.min(Math.max(0, g.pages - 1), p + 1))
        break
      }
      case "grid.pageUp":
        ui.setPage((p) => Math.max(0, p - 1))
        break
      case "pane.zoom": {
        const a = focusedAgent()
        if (a) ui.setZoomed(a.agentId)
        break
      }
      case "zoom.close":
        ui.setZoomed(null)
        break
      case "zoom.search":
      case "zoom.next":
      case "zoom.prev":
      case "zoom.top":
      case "zoom.bottom":
      case "zoom.copy":
      case "zoom.copyAll":
      case "zoom.save":
      case "zoom.toggleTool":
      case "zoom.nextTool":
      case "zoom.prevTool":
      case "zoom.expandAll":
      case "zoom.processes":
        ui.zoomAction()?.(id)
        break
      case "input.historySearch":
      case "input.editor":
      case "input.stash":
      case "input.undoClear":
      case "input.dictate":
        // from the palette: the composer runs it (focused first)
        ui.setFocus({ kind: "input" })
        ui.composerAction()?.(id)
        break
      case "view.verbose":
        setPref("verbose", !ui.prefs.verbose)
        ui.toast(ui.prefs.verbose ? "verbose: thoughts and full tool output" : "condensed view")
        break
      case "view.todos":
        ui.setOverlay("todos")
        break
      case "pane.message": {
        const a = focusedAgent()
        if (a) prefill(`@${a.name} `)
        break
      }
      case "pane.copyPath": {
        const a = focusedAgent()
        const ws = a ? ui.run.workspaces.get(a.agentId) : undefined
        if (ws) ui.toast(`${ws.path} — copied via ${copyText(renderer, ws.path)}`)
        break
      }
      case "pane.interrupt": {
        const a = focusedAgent()
        if (a) void call(ui.client?.interrupt(a.agentId), () => ui.toast(`interrupted ${a.name}`))
        break
      }
      case "pane.kill": {
        const a = focusedAgent()
        if (a) void call(ui.client?.kill(a.agentId), () => ui.toast(`killed ${a.name}`))
        break
      }
      case "orch.interrupt": {
        // the composer takes esc first (esc-esc to clear, closing history search, leaving vim insert mode)
        if (ui.composerAction()?.("input.escape") === true) break
        const o = ui.run.orchestratorId ? ui.run.agents.get(ui.run.orchestratorId) : undefined
        if (ui.input()) {
          ui.setInput("")
        } else if (o && o.status === "busy") void call(ui.client?.interrupt(o.agentId), () => ui.toast("interrupted orchestrator"))
        break
      }
      case "toggle.bus":
        setPref("show_bus", !ui.prefs.show_bus)
        break
      case "toggle.streamer":
        setPref("streamer", !ui.prefs.streamer)
        ui.toast(
          ui.prefs.streamer ? "streamer mode on: secrets, emails, IPs, phone numbers and your paths are masked; share links hidden" : "streamer mode off",
        )
        break
      case "toggle.thoughts":
        setPref("show_thoughts", !ui.prefs.show_thoughts)
        ui.toast(`thoughts ${ui.prefs.show_thoughts ? "shown" : "hidden"}`)
        break
      case "toggle.icons":
        setPref("icons", ICON_MODES[(ICON_MODES.indexOf(ui.prefs.icons) + 1) % ICON_MODES.length]!)
        ui.toast(`icons: ${ui.prefs.icons}`)
        break
      case "toggle.border":
        setPref("border", BORDERS[(BORDERS.indexOf(ui.prefs.border) + 1) % BORDERS.length]!)
        break
      case "toggle.look":
        setPref("render_style", ui.prefs.render_style === "native" ? "unified" : "native")
        break
      case "toggle.density":
        setPref("density", ui.prefs.density === "comfy" ? "compact" : "comfy")
        break
      case "toggle.animations":
        setPref("animations", !ui.prefs.animations)
        break
      case "toggle.background":
        setPref("background", ui.prefs.background === "terminal" ? "theme" : "terminal")
        ui.toast(`background: ${ui.prefs.background === "terminal" ? "your terminal's" : "the theme's"}`)
        break
      case "style.pick":
        ui.setOverlay("style")
        break
      case "web.open":
        ui.setOverlay("web")
        break
      case "scores.open":
        ui.setOverlay("scores")
        break
      case "focus.toggle":
        if (ui.focusUntil() !== undefined) ui.setFocusMode(undefined)
        else {
          ui.setFocusMode(25)
          ui.toast("◐ Focus for 25 min: only approvals and errors get through")
        }
        break
      case "autonomy.cycle": {
        const cur = ui.run.autonomy
        setAutonomy(AUTONOMY_CYCLE[(AUTONOMY_CYCLE.indexOf(cur) + 1) % AUTONOMY_CYCLE.length]!)
        break
      }
      case "autonomy.yolo":
        setAutonomy(ui.run.autonomy === "yolo" ? "normal" : "yolo")
        break
    }
  }

  /** /layout: a preset or a base layout, `base <layout>`, `save <name>`, `delete <name>`; bare opens the picker. */
  const layoutCommand = (arg: string) => {
    const [sub = "", name = ""] = arg.split(/\s+/)
    const root = ui.run.projectRoot || process.cwd()
    const usage = () => ui.toast(`presets: ${presetNames(ui).join(", ")} · layouts: ${LAYOUTS.join(", ")} · /layout save|delete <name>`, "warn")
    if (!sub) return ui.setOverlay("layouts")
    if (sub === "save" || sub === "delete" || sub === "rm") {
      if (!name) return ui.toast(`/layout ${sub} <name>`, "warn")
      try {
        if (sub === "save") {
          const r = saveLayoutPreset(ui, name, root)
          ui.toast(`layout preset "${name}" saved to ${r.path}`)
        } else {
          const r = deleteLayoutPreset(ui, name, root)
          ui.toast(r.restored ? `your "${name}" is gone: the built-in one is back` : `layout preset "${name}" deleted`)
        }
      } catch (e) {
        ui.toast(e instanceof Error ? e.message : String(e), "error")
      }
      return
    }
    if (sub === "list") return usage()
    if (sub === "base") {
      if (LAYOUTS.includes(name as Prefs["layout"])) return setPref("layout", name as Prefs["layout"])
      return ui.toast(`layouts: ${LAYOUTS.join(", ")}`, "warn")
    }
    // a preset first ("focus" is the preset), then the base layouts
    const r = applyLayoutPreset(ui, sub)
    if (r) return ui.toast(`layout preset: ${r.name}`)
    if (LAYOUTS.includes(sub as Prefs["layout"])) return setPref("layout", sub as Prefs["layout"])
    usage()
  }

  const localCommand = (text: string): boolean => {
    const m = /^\/(\w+)\s*(.*)$/.exec(text)
    if (!m || !(m[1]! in LOCAL_COMMANDS)) return false
    const arg = m[2]!.trim()
    switch (m[1]) {
      case "theme":
        if (!arg) ui.setOverlay("theme")
        else if (arg === "export" || arg.startsWith("export ")) {
          try {
            const r = exportThemeFile(ui.rawTheme(), ui.run.projectRoot || process.cwd(), arg.slice(6).trim() || undefined)
            ui.toast(`theme saved to ${r.path} — edit it, then /theme ${r.name}`)
          } catch (e) {
            ui.toast(`couldn't export the theme: ${e instanceof Error ? e.message : String(e)}`, "error")
          }
        } else {
          setPref("theme", arg)
          void applyTheme(arg)
        }
        break
      case "layout":
        layoutCommand(arg)
        break
      case "icons":
        if (ICON_MODES.includes(arg as Prefs["icons"])) setPref("icons", arg as Prefs["icons"])
        else ui.toast(`icon modes: ${ICON_MODES.join(", ")}`, "warn")
        break
      case "border":
        if (BORDERS.includes(arg as Prefs["border"])) setPref("border", arg as Prefs["border"])
        else ui.toast(`borders: ${BORDERS.join(", ")}`, "warn")
        break
      case "look":
        setPref("render_style", arg === "unified" ? "unified" : "native")
        break
      case "style":
        if (!arg) ui.setOverlay("style")
        else if (STYLES.some((x) => x.name === arg.split(/\s+/)[0])) applyStyle(arg)
        else return false // an output style (/style concise, /style off …): the daemon's
        break
      case "memory": {
        // only `edit` needs the terminal; the rest is the daemon's
        if (!/^(edit|open)$/i.test(arg)) return false
        void editMemory(ui.run.projectRoot || process.cwd(), { renderer, editor: { configured: composerConfig(ui.config.ui).editor || undefined } })
          .then((m) => ui.report("/memory edit", m))
          .catch((e: unknown) => ui.toast(e instanceof Error ? e.message : String(e), "warn"))
        break
      }
      case "login": {
        const client = ui.client
        if (!arg || !client) return false // the list (or no daemon connection): the daemon answers
        void loginInApp(client, arg.split(/\s+/)[0] as string, { renderer })
          .then((r) => ui.report(`/login ${arg}`, r.message, r.level))
          .catch((e: unknown) => ui.toast(e instanceof Error ? e.message : String(e), "error"))
        break
      }
      case "background":
        if (arg === "theme" || arg === "terminal") setPref("background", arg)
        else run("toggle.background")
        break
      case "frame":
        if (FRAME_STYLES.includes(arg as Prefs["frame"])) setPref("frame", arg as Prefs["frame"])
        else ui.toast(`frames: ${FRAME_STYLES.join(", ")}`, "warn")
        break
      case "bus":
        run("toggle.bus")
        break
      case "thoughts":
        run("toggle.thoughts")
        break
      case "streamer":
        if (arg && arg !== "on" && arg !== "off") ui.toast("/streamer [on|off]", "warn")
        else if (!arg || (arg === "on") !== ui.prefs.streamer) run("toggle.streamer")
        else ui.toast(`streamer mode is already ${arg}`)
        break
      case "zoom": {
        const a = ui.run.findAgent(arg)
        if (a) ui.setZoomed(a.agentId)
        else ui.toast(`no agent "${arg}"`, "error")
        break
      }
      case "help":
        ui.setOverlay("help")
        break
      case "settings":
        ui.setOverlay("settings")
        break
      case "guide":
        ui.setOverlay("guide")
        break
      case "costs":
        ui.setOverlay("costs")
        break
      case "clean": {
        const dryRun = /^(dry|--dry-run|-n)$/.test(arg)
        void call(ui.client?.call("storage.clean", { dryRun }), (r) => ui.report(`/clean${arg ? ` ${arg}` : ""}`, r.summary))
        break
      }
      case "budget": {
        if (!arg) {
          ui.report("/budget", formatBudget(budgetView(ui.run.budgetUsd ?? ui.config.budget.run_usd, ui.run.budgetSpentUsd)))
          break
        }
        const usd = Number(arg.replace(/^\$/, ""))
        if (!Number.isFinite(usd) || usd <= 0) {
          ui.toast("usage: /budget <usd> — e.g. /budget 20", "warn")
          break
        }
        void call(ui.client?.call("run.budget", { usd }), (r) => ui.toast(`run budget: $${r.runUsd} — ${formatBudget(budgetView(r.runUsd, r.spentUsd))}`))
        break
      }
      case "timeline":
        ui.setOverlay("timeline")
        break
      case "talk":
        openTalk(ui, arg || undefined)
        break
      case "radar":
        ui.setOverlay("radar")
        break
      case "mem":
        ui.setOverlay("mem")
        break
      case "ps":
      case "processes":
        setPsFilter(arg || undefined)
        ui.setOverlay("ps")
        break
      case "result":
        openFullResult(arg || undefined)
        break
      case "learned":
        ui.setOverlay("learned")
        break
      case "planmd":
        ui.setOverlay("planmd")
        break
      case "permissions":
        // with arguments it's the daemon's (/permissions add …, remove, allow)
        if (arg) return false
        ui.setOverlay("permissions")
        break
      case "away":
        void openDigest(ui, Date.now() - (Number(arg) > 0 ? Number(arg) : 30) * 60_000)
        break
      case "takeover": {
        const a = arg ? ui.run.findAgent(arg) : focusedAgent()
        if (!a) ui.toast(arg ? `no agent "${arg}"` : "/takeover <agent>", arg ? "error" : "warn")
        else if (a.isOrchestrator) ui.toast("the lead can't be taken over", "warn")
        else openTakeover(ui, a.agentId)
        break
      }
      case "fork": {
        const [first, ...rest] = arg.split(/\s+/).filter(Boolean)
        const seq = Number(first?.replace(/^#/, ""))
        const r = ui.replay
        const at =
          Number.isFinite(seq) && first
            ? { runId: ui.run.runId || r?.events[0]?.runId || "", seq }
            : r
              ? { runId: r.events[0]?.runId ?? "", seq: r.events[Math.max(0, r.index - 1)]?.seq ?? 0 }
              : undefined
        if (!at) {
          ui.toast("/fork <event#> [agents…] — or press f in a replay at the moment to branch from", "warn")
          break
        }
        const p = { runId: at.runId, seq: at.seq, ...(rest.length ? { agents: rest } : {}) }
        const go = ui.client ? ui.client.call("run.fork", p) : ui.forkRun?.(p)
        void call(go, (res) =>
          ui.toast(`forked at #${at.seq}: ${res.agents.map((x) => `${x.name} (${x.mode === "native" ? "session fork" : "from a summary"})`).join(", ")}`),
        )
        break
      }
      case "history":
      case "resume":
        ui.setOverlay("history")
        break
      case "compare":
        ui.setOverlay("compare")
        break
      case "recipes":
        ui.setOverlay("recipes")
        break
      case "welcome":
        ui.setOverlay("welcome")
        break
      case "web":
        ui.setOverlay("web")
        break
      case "share":
        void call(ui.client?.call("remote.share", { ...parseShareArgs(arg), sharedBy: ui.me || undefined }), (r) => {
          const via = copyText(renderer, r.url, { raw: true })
          // the loud part first: a link nobody else can open, or one sent in the clear
          const risk = r.warnings.find((w) => /only works on this machine|Plain HTTP/.test(w))
          ui.toast(
            `read-only link for ${r.share.name} ${via.startsWith("nothing") ? "made" : "copied"} · works for ${r.expiresIn}${risk ? ` · ${risk}` : ""}`,
            risk ? "warn" : undefined,
          )
          ui.setOverlay("web")
        })
        break
      case "a2a":
        void call(ui.client?.call("a2a.start", {}), (r) =>
          ui.toast(`A2A agent at ${r.url} · card: /.well-known/agent-card.json${r.token ? " · token: baton a2a" : ""}`),
        )
        break
      case "focus": {
        if (ui.focusUntil() !== undefined && !arg) ui.setFocusMode(undefined)
        else {
          const mins = Number(arg) || 25
          ui.setFocusMode(mins)
          ui.toast(`◐ Focus for ${mins} min: only approvals and errors get through · /focus again to end`)
        }
        break
      }
      case "scores":
        ui.setOverlay("scores")
        break
      case "doctor":
        ui.setOverlay("doctor")
        break
      case "init":
        ui.setOverlay("init")
        break
      case "vim":
        setPref("vim", arg === "on" ? true : arg === "off" ? false : !ui.prefs.vim)
        ui.toast(`vim mode ${ui.prefs.vim ? "on: esc for normal mode, i to insert" : "off"}`)
        break
      case "dictate":
        void dictationStore(ui).command(arg)
        break
      case "verbose":
        run("view.verbose")
        break
      case "todos":
        run("view.todos")
        break
      case "move":
        moveSession(arg)
        break
      case "quit":
        leave()
        break
      case "detach":
        detach()
        break
      case "shutdown":
        props.onExit({ shutdown: true })
        break
    }
    return true
  }

  /**
   * /move [folder] [--merge|--stop]: re-root the session. The daemon hands over to one in the new
   * folder and closes with reason "move"; run.tsx then exits and the caller reconnects there.
   */
  const moveSession = (arg: string) => {
    if (arg === "ignore") {
      void call(ui.client?.call("project.ignore", {}), () => {
        ui.setWrongProject(undefined)
        ui.toast("ok — Baton won't ask about this folder again")
      })
      return
    }
    const words = arg.split(/\s+/).filter(Boolean)
    const workers = words.includes("--merge") ? "merge" : words.includes("--stop") ? "stop" : undefined
    const dir = words.filter((w) => w !== "--merge" && w !== "--stop").join(" ") || ui.wrongProject()?.guess
    if (!dir) return ui.toast("/move <folder> [--merge|--stop] — the folder the session should run in", "warn")
    const to = resolve(process.cwd(), dir.replace(/^~(?=$|[\\/])/, homedir()))
    void call(ui.client?.call("project.move", { to, ...(workers ? { workers } : {}) }), (r) => {
      if (r.ok) ui.toast(`moving to ${r.to}…`)
      else if (r.workers?.length) ui.toast(`${r.error} — /move ${dir} --merge (land their work) or /move ${dir} --stop`, "warn")
      else ui.toast(r.error ?? "could not move", "error")
    })
  }

  /** `!!command`: runs in the project root; shown in the orchestrator pane while it runs and after. */
  const runShell = (text: string) => {
    const t = text.trim()
    const command = (t.startsWith("!!") ? t.slice(2) : t.slice(1)).trim()
    const id = `sh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const item: FeedItem = {
      kind: "tool",
      id,
      toolKind: "execute",
      name: "shell",
      title: `${t.startsWith("$") ? "$" : "!"} ${command}`,
      status: "in_progress",
      diffs: [],
      ts: Date.now(),
    }
    const update = (patch: Partial<Extract<FeedItem, { kind: "tool" }>>) =>
      ui.setShellRuns((list) => list.map((x) => (x.id === id && x.kind === "tool" ? { ...x, ...patch } : x)))
    if (command) ui.setShellRuns((list) => [...list.slice(-49), item])
    ui.client
      ?.submit(text)
      .then((r) => {
        if (r.shell) update({ status: r.shell.exitCode === 0 ? "completed" : "failed", output: r.shell.output || "(no output)", exitCode: r.shell.exitCode })
      })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        update({ status: "failed", output: msg })
        ui.toast(msg, "error")
      })
  }

  const submit = (text: string, opts: { plain?: boolean } = {}) => {
    dictationStore(ui).seen()
    const lead = text.trimStart()
    ui.noteUse(opts.plain ? "input.submit" : lead.startsWith("/") ? "input.slash" : lead.startsWith("@") ? "input.mention" : "input.submit")
    if (!opts.plain && localCommand(text)) return
    if (!opts.plain && (text.trim().startsWith("!!") || isShellPass(text))) return runShell(text)
    // a message shows up through the daemon's input.pending / input.delivered events (pending until the agent has it)
    const shown = text.trim()
    const isCommand = !opts.plain && shown.startsWith("/")
    ui.client?.submit(text, undefined, opts).then(
      (r) => {
        if (r.output) ui.report(shown, r.output)
      },
      (e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        if (isCommand) ui.report(shown, msg, "error")
        else ui.toast(msg, "error")
      },
    )
  }

  // ───────────────────────────── keyboard ─────────────────────────────

  let lastCtrlC = 0
  useKeyboard((key) => {
    // BATON_DEBUG_KEYS=<file>: log every key with the UI's focus state (for diagnosing input issues)
    if (debugKeys)
      appendFileSync(
        debugKeys,
        `${Date.now()} key=${key.name} seq=${JSON.stringify(key.sequence)} overlay=${ui.overlay()} focus=${ui.focus().kind} zoom=${ui.zoomed()}\n`,
      )
    // ctrl+c while a `$` / `!!` command runs stops it (and nothing else)
    if (key.ctrl && key.name === "c" && !key.meta && !key.shift && ui.shellRuns().some((x) => x.kind === "tool" && x.status === "in_progress")) {
      key.preventDefault?.()
      void ui.client?.submit("!shell").catch(() => {})
      ui.toast("stopping the shell command…")
      return
    }
    // ctrl+c again right after "press ctrl+c again to quit": quit and stop everything. Only after that
    // warning: a ctrl+c that closed an overlay, cleared the input or left a text box doesn't arm it.
    if (key.ctrl && key.name === "c" && !key.meta && !key.shift) {
      const armed = Date.now() - lastCtrlC <= 1500
      lastCtrlC = 0
      if (armed) {
        key.preventDefault?.()
        leave()
        return
      }
    }
    if (ui.capturing()) {
      // an in-pane text box owns the keyboard (it handles its own escape); ctrl+c still gets you out
      if (!(key.ctrl && key.name === "c")) return
      ui.setCapturing(false)
    }
    if (ui.overlay()) {
      // in a taken-over CLI, ctrl+c belongs to the CLI (ctrl+] hands back)
      if (key.ctrl && key.name === "c" && ui.overlay() !== "takeover") ui.setOverlay(null)
      return
    }
    const contexts: KeyContext[] = []
    const typing = ui.focus().kind === "input" && !ui.zoomed()
    if (ui.zoomed()) contexts.push("zoom")
    else if (typing) contexts.push("input")
    else contexts.push("grid")
    contexts.push("global")
    // while completions are open, tab/up/down belong to the input
    if (typing && ["tab", "up", "down"].includes(key.name) && completions(ui.input(), ui.run, ui.config, ui.client).length > 0) return
    // typing in the orchestrator: PgUp/PgDn scroll its history (like zoom), not the agent grid
    if (typing && (key.name === "pageup" || key.name === "pagedown") && ui.orchScroll.current) {
      key.preventDefault?.()
      ui.orchScroll.current(key.name === "pageup" ? -1 : 1)
      return
    }
    // on a Mac option+v arrives as √: take it for the shortcut, unless √ itself is bound or nothing is on alt+v
    let pressed: KeyLike = key
    if (ui.keymap.pending === undefined) {
      const option = fromOption(key, typing ? ui.input() : undefined)
      if (option !== key && !ui.keymap.has(key, contexts) && ui.keymap.has(option, contexts)) pressed = option
    }
    const special = pressed.meta || key.ctrl || key.meta || key.option || ["tab", "pageup", "pagedown", "f1", "f2", "escape"].includes(key.name)
    // leader chords: the second key of a started chord always belongs to the chord
    const inChord = ui.keymap.pending !== undefined
    let id = ui.keymap.resolve(pressed, contexts)
    if (inChord) {
      ui.setChord(undefined)
      key.preventDefault?.()
      if (id && id !== CHORD_PENDING) run(id)
      return
    }
    if (id === CHORD_PENDING) {
      // a plain-letter chord start must not eat what you type
      if (typing && !special) {
        ui.keymap.cancelChord()
        return
      }
      key.preventDefault?.()
      const first = ui.keymap.pending
      ui.setChord(first)
      setTimeout(() => {
        if (ui.keymap.pending === undefined && ui.chord() === first) ui.setChord(undefined)
      }, 1600)
      return
    }
    if (!id) return
    // input.* keys shadow global ones only while the composer takes them (ctrl+r, ctrl+g, ctrl+s);
    // a composer that returns false (or none at all) lets the key do its global job
    if (id.startsWith("input.") && typing) {
      const act = ui.composerAction()
      if (act && act(id) !== false) {
        key.preventDefault?.()
        return
      }
      id = ui.keymap.resolve(pressed, ["global"])
      if (!id) return
    }
    // while typing, only fire global commands bound to modifier / special keys
    if (typing && contexts[0] === "input" && id !== "orch.interrupt" && !special) return
    if (id === "app.quit" && !ui.input()) {
      lastCtrlC = Date.now()
      ui.toast(
        ui.config.daemon.background
          ? "press ctrl+c again to quit (the team keeps working in the background)"
          : "press ctrl+c again to quit and stop all agents · /detach leaves them working",
      )
      return
    }
    key.preventDefault?.()
    run(id)
  })

  // ───────────────────────────── palette items ─────────────────────────────

  const paletteItems = (): PaletteItem[] => {
    const items: PaletteItem[] = []
    for (const c of ui.keymap.commands)
      if (!c.hidden) items.push({ id: c.id, label: c.title, keys: c.keys[0] && ui.keymap.display(c.keys[0]), run: () => run(c.id) })
    for (const t of listThemes(themeDirs()))
      items.push({
        id: `theme:${t.name}`,
        label: `Theme: ${t.name}`,
        detail: t.source === "builtin" ? "" : t.source,
        run: () => {
          setPref("theme", t.name)
          void applyTheme(t.name)
        },
      })
    items.push({
      id: "theme:system",
      label: "Theme: system (terminal colors)",
      run: () => {
        setPref("theme", "system")
        void applyTheme("system")
      },
    })
    for (const l of LAYOUTS) items.push({ id: `layout:${l}`, label: `Layout: ${l}`, run: () => setPref("layout", l) })
    for (const n of presetNames(ui))
      items.push({
        id: `layout-preset:${n}`,
        label: `Layout preset: ${n}`,
        detail: Object.hasOwn(ui.config.ui.layouts, n) ? "yours" : (BUILTIN_LAYOUT_PRESETS[n]?.description ?? ""),
        run: () => void applyLayoutPreset(ui, n),
      })
    for (const m of ICON_MODES) items.push({ id: `icons:${m}`, label: `Icons: ${m}`, run: () => setPref("icons", m) })
    for (const b of BORDERS) items.push({ id: `border:${b}`, label: `Border: ${b}`, run: () => setPref("border", b) })
    for (const st of STYLES) items.push({ id: `style:${st.name}`, label: `Style: ${st.title}`, detail: st.description, run: () => applyStyle(st.name) })
    for (const f of FRAME_STYLES) items.push({ id: `frame:${f}`, label: `Frame: ${f}`, run: () => setPref("frame", f) })
    for (const m of ["normal", "ask", "auto", "yolo"] as const)
      items.push({ id: `autonomy:${m}`, label: `Autonomy: ${AUTONOMY_INFO[m].label}`, detail: AUTONOMY_INFO[m].blurb, run: () => setAutonomy(m) })
    // installed agents (before detection arrives, the well-known ones), plus your profiles
    const found = detectedAgents(ui.client).filter((a) => a.installed && a.id !== "mock")
    const adapters = [
      ...(found.length ? found.map((a) => a.id) : ["claude", "codex", "opencode", "gemini", "cursor", "copilot"]),
      ...Object.keys(ui.config.agents),
    ]
    for (const a of [...new Set(adapters)])
      items.push({ id: `spawn:${a}`, label: `Spawn: ${a}`, detail: "start a new agent", run: () => submit(`/spawn ${a}`) })
    items.push({ id: "merge-all", label: "Merge all worker changes", detail: "/merge all", run: () => submit("/merge all") })
    for (const a of ui.run.workers()) {
      if (ui.run.workspaces.get(a.agentId)?.mode === "worktree") {
        items.push({
          id: `diff:${a.agentId}`,
          label: `Diff: ${a.name}`,
          run: () => {
            ui.setDiffAgent(a.agentId)
            ui.setOverlay("diff")
          },
        })
        items.push({ id: `merge:${a.agentId}`, label: `Merge: ${a.name}`, run: () => submit(`/merge ${a.name}`) })
        items.push({ id: `review:${a.agentId}`, label: `Review: ${a.name}`, detail: "cross-vendor review", run: () => submit(`/review ${a.name}`) })
      }
      items.push({ id: `zoom:${a.agentId}`, label: `Zoom: ${a.name}`, detail: a.label, run: () => ui.setZoomed(a.agentId) })
      items.push({ id: `msg:${a.agentId}`, label: `Message: ${a.name}`, run: () => prefill(`@${a.name} `) })
      items.push({ id: `int:${a.agentId}`, label: `Interrupt: ${a.name}`, run: () => void call(ui.client?.interrupt(a.agentId)) })
      items.push({ id: `kill:${a.agentId}`, label: `Kill: ${a.name}`, run: () => void call(ui.client?.kill(a.agentId)) })
    }
    for (const r of resultsByAgent(ui.run)) {
      const name = ui.run.agents.get(r.from)?.name ?? r.from
      items.push({
        id: `result:${r.messageId}`,
        label: `Open full result: ${name}`,
        detail: r.resultId ?? "",
        run: () => {
          ui.setFullResult(r)
          ui.setOverlay("result")
        },
      })
    }
    for (const m of clippedMessages(ui.run)) {
      const name = (id: string) => ui.run.agents.get(id)?.name ?? id
      items.push({
        id: `fullmsg:${m.messageId}`,
        label: `Open full message: ${name(m.from)} → ${name(m.to)}`,
        detail: m.messageId,
        run: () => {
          ui.setFullResult(m)
          ui.setOverlay("result")
        },
      })
    }
    items.push({ id: "agents", label: "Show installed agents", detail: "/agents", run: () => submit("/agents") })
    items.push({ id: "interrupt-all", label: "Interrupt everyone", run: () => submit("!all") })
    items.push(...extraPaletteItems(ui, { submit, toast: ui.toast }))
    return withPreviews(ui, items, themeDirs())
  }

  // ───────────────────────────── view ─────────────────────────────

  const inputFocused = () => ui.focus().kind === "input" && !ui.zoomed()
  /** A click on the lead pane works like one on an agent card: select it; a second click within 400 ms zooms. */
  let lastLeadClick = 0
  const leadClick = () => {
    const id = leadId()
    if (!id) return
    const now = Date.now()
    if (now - lastLeadClick < 400) ui.setZoomed(id)
    else ui.setFocus({ kind: "agent", agentId: id })
    lastLeadClick = now
  }

  return (
    <box width={dims().width} height={dims().height} flexDirection="column" backgroundColor={ui.theme().background}>
      <box flexDirection={plan().direction} height={dims().height - chromeH()}>
        <Show when={dockAt("before")} keyed>
          {(kind: DockKind) => <DockPane kind={kind} width={plan().dock?.w ?? 0} height={plan().dock?.h ?? 0} />}
        </Show>
        <box flexDirection={frame().direction} width={plan().inner.w} height={plan().inner.h}>
          <Orchestrator
            width={frame().orch.w}
            height={frame().orch.h}
            focused={inputFocused()}
            selected={!!leadId() && ui.focus().kind === "agent" && (ui.focus() as { agentId: string }).agentId === leadId()}
            onSubmit={submit}
            slim={!!frame().slim}
            onPaneClick={leadClick}
            onInputClick={() => ui.setFocus({ kind: "input" })}
          />
          <Show when={frame().grid.h > 0 && frame().grid.w > 0}>
            <Switch>
              <Match when={bodyPane()} keyed>
                {(kind: DockKind) => <DockPane kind={kind} width={frame().grid.w} height={frame().grid.h} />}
              </Match>
              <Match when={zoomTarget()}>
                <ZoomView agentId={zoomTarget()!} width={frame().grid.w} height={frame().grid.h} />
              </Match>
              <Match when={!zoomTarget() && ui.prefs.layout === "list"}>
                <AgentList
                  width={frame().grid.w}
                  height={frame().grid.h}
                  agentIds={cells()
                    .filter((c) => c.kind === "agent")
                    .map((c) => (c as { agentId: string }).agentId)}
                />
              </Match>
              <Match when={!zoomTarget()}>
                <Grid
                  width={frame().grid.w}
                  height={frame().grid.h}
                  cells={cells()}
                  onSelect={(id) => ui.setFocus({ kind: "agent", agentId: id })}
                  onZoom={(id) => ui.setZoomed(id)}
                />
              </Match>
            </Switch>
          </Show>
        </box>
        <Show when={dockAt("after")} keyed>
          {(kind: DockKind) => <DockPane kind={kind} width={plan().dock?.w ?? 0} height={plan().dock?.h ?? 0} />}
        </Show>
      </box>
      <Show when={ui.replay}>
        <ReplayBar replay={ui.replay!} width={dims().width} onExit={() => props.onExit({ shutdown: false })} />
      </Show>
      <Show when={showHints()}>
        <HintBar width={dims().width} />
      </Show>
      <StatusBar width={dims().width} />
      <Toasts width={dims().width} />
      <Switch>
        <Match when={ui.overlay() === "palette"}>
          <CommandPalette items={paletteItems()} onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "theme"}>
          <ThemePicker
            onClose={() => ui.setOverlay(null)}
            onPick={(name) => {
              setPref("theme", name)
              void applyTheme(name)
            }}
          />
        </Match>
        <Match when={ui.overlay() === "btw"}>
          <BtwOverlay store={btwStore(ui)} onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "result" && ui.fullResult()}>
          <FullResultOverlay target={ui.fullResult()!} onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "layouts"}>
          <LayoutPicker
            onClose={() => ui.setOverlay(null)}
            onPick={(name) => {
              const r = applyLayoutPreset(ui, name)
              if (r) ui.toast(`layout preset: ${r.name}`)
            }}
          />
        </Match>
        <Match when={ui.overlay() === "inbox"}>
          <Inbox onClose={() => ui.setOverlay(null)} onJump={jumpTo} onPrefill={prefill} />
        </Match>
        <Match when={ui.overlay() === "peek" && ui.peekAgent()}>
          <PeekOverlay
            agentId={ui.peekAgent()!}
            onClose={() => ui.setOverlay(null)}
            onZoom={() => {
              ui.setZoomed(ui.peekAgent())
              ui.setOverlay(null)
            }}
            onDiff={() => {
              ui.setDiffAgent(ui.peekAgent())
              ui.setOverlay("diff")
            }}
          />
        </Match>
        <Match when={ui.overlay() === "doctor"}>
          <DoctorOverlay
            onClose={() => ui.setOverlay(null)}
            onFix={(fix) => {
              if (fix.kind === "copy") ui.toast(`${fix.value} — copied via ${copyText(renderer, fix.value)}`)
              else if (fix.kind === "init") ui.setOverlay("init")
              else if (fix.kind === "overlay") ui.setOverlay(fix.value as never)
              else {
                ui.setOverlay(null)
                prefill(fix.value)
              }
            }}
          />
        </Match>
        <Match when={ui.overlay() === "init"}>
          <InitOverlay onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "todos"}>
          <TodosOverlay onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "help"}>
          <HelpOverlay onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "welcome"}>
          <WelcomeOverlay
            onClose={() => {
              saveOnboarding({ ...loadOnboarding(), welcomed: true })
              ui.setOverlay(null)
            }}
            onTask={(text) => prefill(text)}
            onGuide={() => ui.setOverlay("guide")}
            onStyle={applyStyle}
            onTheme={(dir) => {
              const names = ["system", ...listThemes(themeDirs()).map((t) => t.name)]
              const next = names[(names.indexOf(ui.prefs.theme) + dir + names.length) % names.length]!
              setPref("theme", next)
              void applyTheme(next)
            }}
            onAutonomy={setAutonomy}
          />
        </Match>
        <Match when={ui.overlay() === "compare"}>
          <CompareOverlay
            onClose={() => ui.setOverlay(null)}
            onDiff={(id) => {
              ui.setDiffAgent(id)
              ui.setOverlay("diff")
            }}
          />
        </Match>
        <Match when={ui.overlay() === "history"}>
          <HistoryOverlay onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "costs"}>
          <CostsOverlay onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "guide"}>
          <GuideOverlay
            onClose={() => ui.setOverlay(null)}
            onTry={(action) => {
              // next tick: the key that closed the guide must not reach what opens next
              setTimeout(() => {
                if (action === "agents") submit("/agents")
                else if (action.startsWith("prefill:")) prefill(action.slice(8))
                else run(action)
              }, 0)
            }}
          />
        </Match>
        <Match when={ui.overlay() === "recipes"}>
          <RecipesOverlay
            onClose={() => ui.setOverlay(null)}
            onPick={(name) => {
              ui.setOverlay(null)
              prefill(`/recipe ${name} `)
            }}
          />
        </Match>
        <Match when={ui.overlay() === "scores"}>
          <ScoresOverlay onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "web"}>
          <RemoteOverlay onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "style"}>
          <StylePicker onClose={() => ui.setOverlay(null)} onPick={applyStyle} />
        </Match>
        <Match when={ui.overlay() === "settings"}>
          <SettingsOverlay onClose={() => ui.setOverlay(null)} applyTheme={(n) => void applyTheme(n)} />
        </Match>
        <Match when={ui.overlay() === "changes"}>
          <ChangesOverlay onClose={() => ui.setOverlay(null)} />
        </Match>
        <Match when={ui.overlay() === "diff"}>
          <DiffOverlay onClose={() => ui.setOverlay(ui.run.workspaces.size ? "changes" : null)} />
        </Match>
        <Match when={ui.overlay() === "tasks"}>
          <TasksOverlay onClose={() => ui.setOverlay(null)} onPrefill={prefill} />
        </Match>
      </Switch>
      <TeamViews onJump={digestJump} />
      <Show when={ui.overlay() === "ps"}>
        <ProcessesView onClose={() => ui.setOverlay(null)} />
      </Show>
    </box>
  )
}
