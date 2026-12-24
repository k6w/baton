/**
 * Reactive UI state. The run state (RunState, from the SDK) is mutable and updated by the
 * event stream; we expose it to Solid through a throttled `version` signal so a burst of
 * hundreds of token deltas becomes at most one re-render per frame.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  type BatonConfig,
  defaultUser,
  type FeedItem,
  parseLayoutPreset,
  projectBatonDir,
  projectUiOverrides,
  type RunState,
  stateDir,
  type UiConfig,
} from "@batonsh/kernel"
import type { BatonEvent, ResourcesSnapshot, ReviewComment, WrongProjectView } from "@batonsh/protocol"
import type { BatonClient } from "@batonsh/sdk"
import { DEFAULT_VERBS, type ResolvedTheme, SPINNERS, STYLES, type StylePrefs } from "@batonsh/themes"
import { type Accessor, createSignal, type Setter } from "solid-js"
import { createStore, type SetStoreFunction } from "solid-js/store"
import { commandItem, fitsToast, TOAST_MAX } from "./command-result.ts"
import { Keymap } from "./keymap.ts"
import { loadOnboarding, saveOnboarding } from "./onboarding.ts"
import type { Replay } from "./replay.ts"
import { bindStreamer } from "./ui/mask.ts"

/** UI preferences that can change at runtime (persisted to the state dir, never to config files). */
export type Prefs = Pick<
  UiConfig,
  | "theme"
  | "appearance"
  | "layout"
  | "layout_preset"
  | "icons"
  | "border"
  | "density"
  | "render_style"
  | "show_bus"
  | "show_thoughts"
  | "animations"
  | "spinner"
  | "style"
  | "frame"
  | "status_style"
  | "background"
  | "brand_borders"
  | "markdown"
  | "verbose"
  | "vim"
  | "syntax"
  | "streamer"
>

export const PREF_KEYS: (keyof Prefs)[] = [
  "theme",
  "appearance",
  "layout",
  "layout_preset",
  "icons",
  "border",
  "density",
  "render_style",
  "show_bus",
  "show_thoughts",
  "animations",
  "spinner",
  "style",
  "frame",
  "status_style",
  "background",
  "brand_borders",
  "markdown",
  "verbose",
  "vim",
  "syntax",
  "streamer",
]

/**
 * The theme as painted: `background = terminal` makes the app and pane backgrounds
 * transparent so the terminal's own background (and its opacity / blur) shows through.
 * Overlays keep a solid fill so they stay readable.
 */
export function paintedTheme(t: ResolvedTheme, background: Prefs["background"]): ResolvedTheme {
  if (background !== "terminal") return t
  return { ...t, background: "transparent", backgroundPanel: "transparent" }
}

/** The spinner to draw: a named one, or yours (spinner = "custom" with spinner_frames / spinner_interval). */
export function spinnerOf(name: string, ui: Pick<UiConfig, "spinner_frames" | "spinner_interval">): { frames: string[]; interval: number } {
  if (name === "custom" && ui.spinner_frames?.length) return { frames: ui.spinner_frames, interval: ui.spinner_interval ?? 100 }
  const named = SPINNERS[name] ?? SPINNERS.star!
  return { frames: named.frames, interval: ui.spinner_interval && name === "custom" ? ui.spinner_interval : named.interval }
}

/** `ui.spinner_color`: a theme token name or "#rrggbb" replaces the theme's spinner colour. */
export function withSpinnerColor(t: ResolvedTheme, color: string | undefined): ResolvedTheme {
  const c = color?.trim()
  if (!c) return t
  const v = /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : (t as unknown as Record<string, string>)[c]
  return typeof v === "string" && v.startsWith("#") ? { ...t, spinner: v } : t
}

/** Where runtime prefs live: ~/.local/state/baton/ui.json, or <project>/.baton/ui.json with ui.remember = "project". */
export function prefsPath(projectRoot?: string): string {
  return projectRoot ? join(projectBatonDir(projectRoot), "ui.json") : join(stateDir(), "ui.json")
}

function readPrefsFile(path: string): Partial<Prefs> {
  try {
    if (!existsSync(path)) return {}
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of PREF_KEYS) if (raw[k] !== undefined) out[k] = raw[k]
    return out as Partial<Prefs>
  } catch {
    return {}
  }
}

/** Your saved runtime prefs: the global file, then this project's own (.baton/ui.json) over it. */
export function loadPrefs(projectRoot?: string): Partial<Prefs> {
  return { ...readPrefsFile(prefsPath()), ...(projectRoot ? readPrefsFile(prefsPath(projectRoot)) : {}) }
}

function readJson(path: string): Record<string, unknown> {
  try {
    if (!existsSync(path)) return {}
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function savePrefs(p: Partial<Prefs>, projectRoot?: string): void {
  try {
    const path = prefsPath(projectRoot)
    mkdirSync(dirname(path), { recursive: true })
    // layout presets saved there (/layout save with ui.remember = "project") stay
    const { layouts } = readJson(path)
    writeFileSync(path, JSON.stringify(layouts && typeof layouts === "object" ? { ...p, layouts } : p, null, 2))
  } catch {}
}

/** Layout presets saved in a ui.json (`"layouts": { "<name>": { … } }`), unvalidated. */
export function loadSavedLayouts(projectRoot?: string): Record<string, unknown> {
  const { layouts } = readJson(prefsPath(projectRoot))
  return layouts && typeof layouts === "object" && !Array.isArray(layouts) ? (layouts as Record<string, unknown>) : {}
}

/** Write (or with `preset` undefined, remove) one layout preset in a ui.json, keeping everything else. */
export function saveLayoutToPrefs(name: string, preset: unknown, projectRoot?: string): void {
  const path = prefsPath(projectRoot)
  const data = readJson(path)
  const layouts = { ...(data.layouts && typeof data.layouts === "object" ? (data.layouts as Record<string, unknown>) : {}) }
  if (preset === undefined) delete layouts[name]
  else layouts[name] = preset
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ ...data, layouts }, null, 2))
}

/**
 * Layer the prefs: built-in → global config → your saved runtime prefs → this project's `[ui]`
 * (the project wins, so a repo can pin its theme or layout). Returns the prefs and, per key,
 * where the value came from.
 */
export function layerPrefs(
  base: Prefs,
  saved: Partial<Prefs>,
  pinned: Record<string, unknown>,
): { prefs: Prefs; source: Partial<Record<keyof Prefs, "project" | "you">> } {
  const prefs = { ...base }
  const source: Partial<Record<keyof Prefs, "project" | "you">> = {}
  // a project that picks a style also pins the parts of it it doesn't set itself
  const pinnedKeys = new Set(PREF_KEYS.filter((k) => pinned[k] !== undefined))
  if (pinnedKeys.has("style")) for (const k of Object.keys(STYLES[0]!.prefs) as (keyof Prefs)[]) pinnedKeys.add(k)
  for (const k of PREF_KEYS) {
    if (pinnedKeys.has(k)) source[k] = "project"
    else if (saved[k] !== undefined) {
      ;(prefs as Record<string, unknown>)[k] = saved[k]
      source[k] = "you"
    }
  }
  return { prefs, source }
}

/** What the full-result overlay opens: a bus message (its stored full text) and who sent it. */
export interface FullResultRef {
  messageId?: string
  resultId?: string
  from: string
  ts: number
}

export type Overlay =
  | null
  | "palette"
  | "history"
  | "compare"
  | "inbox"
  | "help"
  | "theme"
  | "layouts"
  | "changes"
  | "diff"
  | "tasks"
  | "settings"
  | "peek"
  | "result"
  | "welcome"
  | "guide"
  | "recipes"
  | "costs"
  | "style"
  | "web"
  | "scores"
  | "todos"
  | "doctor"
  | "init"
  // team views (components/TeamViews.tsx)
  | "timeline"
  | "talk"
  | "radar"
  | "takeover"
  | "digest"
  | "mem"
  | "ps"
  | "learned"
  | "planmd"
  | "permissions"
  | "btw"
  | "dictation"
export type Focus = { kind: "input" } | { kind: "agent"; agentId: string }

export interface Toast {
  id: number
  text: string
  level: "info" | "warn" | "error"
}

// biome-ignore lint/suspicious/noConfusingVoidType: handlers that return nothing count as "handled"
export type ComposerAction = (id: string) => boolean | undefined | void

export interface UiState {
  client: BatonClient | undefined
  run: RunState
  /** Reactive config store: reads inside components track, so live edits re-render. */
  config: BatonConfig
  setConfig: SetStoreFunction<BatonConfig>
  prefs: Prefs
  setPrefs: SetStoreFunction<Prefs>
  persistPrefs: () => void
  /** Where a pref's value came from: the project's [ui] config, your saved prefs, or (undefined) the config files. */
  prefSource: (k: keyof Prefs) => "project" | "you" | undefined
  /** You changed a pref at runtime (it now shows as yours). */
  notePrefChange: (k: keyof Prefs) => void
  /** False in tests / embedded use: nothing is written to the state dir, no first-run screens. */
  persistent: boolean
  /** The theme as painted (background mode applied). */
  theme: Accessor<ResolvedTheme>
  /** The theme as loaded — use this to save/restore (previews). */
  rawTheme: Accessor<ResolvedTheme>
  setTheme: Setter<ResolvedTheme>
  version: Accessor<number>
  bump: () => void
  frame: Accessor<number>
  now: Accessor<number>
  focus: Accessor<Focus>
  setFocus: Setter<Focus>
  zoomed: Accessor<string | null>
  setZoomed: Setter<string | null>
  overlay: Accessor<Overlay>
  setOverlay: (o: Overlay) => void
  /** True for one tick after an overlay closes: the closing key must not reach the main input. */
  overlayClosing: Accessor<boolean>
  /** True while an in-pane text box (e.g. zoom search) owns the keyboard. */
  capturing: Accessor<boolean>
  setCapturing: Setter<boolean>
  /** Set by the zoom view: runs zoom.* keymap commands (search, copy, …). */
  zoomAction: Accessor<((id: string) => void) | undefined>
  setZoomAction: (fn: ((id: string) => void) | undefined) => void
  /**
   * Set by the composer (message box): runs input.* keymap commands (input.historySearch,
   * input.editor, input.stash, input.undoClear) and input.escape (esc while typing; return true
   * when the composer used it). Return `false` when it didn't handle the command: the key then does its
   * global job (ctrl+r opens History, ctrl+g the task plan, ctrl+s Settings).
   */
  composerAction: Accessor<ComposerAction | undefined>
  /** Vim mode of the composer (set by it): shown as {vim} in the status bar and the hint bar. */
  vimMode: Accessor<"normal" | "insert" | undefined>
  setVimMode: Setter<"normal" | "insert" | undefined>
  setComposerAction: (fn: ComposerAction | undefined) => void
  /** Set by the orchestrator pane: scrolls its history (dir −1 up / +1 down, by a page). PgUp/PgDn while typing. */
  orchScroll: { current?: (dir: -1 | 1) => void }
  /** Agent shown in the peek overlay. */
  peekAgent: Accessor<string | null>
  setPeekAgent: Setter<string | null>
  /** The daemon's last memory sample (polled while /mem is open or `{mem}` / card field `mem` is used). */
  memory: Accessor<ResourcesSnapshot | undefined>
  setMemory: Setter<ResourcesSnapshot | undefined>
  /** The bus message / result the full-result overlay shows. */
  fullResult: Accessor<FullResultRef | null>
  setFullResult: Setter<FullResultRef | null>
  /** Agent whose diff the diff overlay shows. */
  diffAgent: Accessor<string | null>
  setDiffAgent: Setter<string | null>
  /** Diff review comments per worker (agent id): pending until sent, then threads until resolved. Survive closing the diff view. */
  reviewComments: Accessor<ReadonlyMap<string, readonly ReviewComment[]>>
  setReviewComments: (agentId: string, f: (cs: readonly ReviewComment[]) => readonly ReviewComment[]) => void
  /** Attached while the run's past still comes in: how much of it is here (0–100). */
  loading: Accessor<number | undefined>
  setLoading: Setter<number | undefined>
  page: Accessor<number>
  setPage: Setter<number>
  toasts: Accessor<Toast[]>
  toast: (text: string, level?: Toast["level"]) => void
  /** A command's reply: a one-line confirmation toasts; longer output and errors become a block in the lead's feed. */
  report: (command: string, text: string, level?: Toast["level"]) => void
  /** `!!command` runs from this terminal, shown inline in the orchestrator pane (tool items, oldest first). */
  shellRuns: Accessor<FeedItem[]>
  setShellRuns: Setter<FeedItem[]>
  /** "Baton is running in the wrong project" (project.check), until moved or ignored. */
  wrongProject: Accessor<WrongProjectView | undefined>
  setWrongProject: Setter<WrongProjectView | undefined>
  input: Accessor<string>
  setInput: Setter<string>
  keymap: Keymap
  /** Rebuild the keymap after [keys] or ui.leader changed (the keybinding editor). */
  setKeys: (keys: Record<string, string | string[]>, leader?: string) => void
  /** Uses per command id (ui.hints = auto retires hints you know). */
  hintUses: Accessor<Record<string, number>>
  /** Where the rotating tips on the empty lead pane start this session. */
  tipStart: number
  noteUse: (id: string) => void
  /** Composer sub-mode (set by it) so the hint bar can explain its keys: history search. */
  inputMode: Accessor<"history" | undefined>
  setInputMode: Setter<"history" | undefined>
  /** First key of a chord in progress ("ctrl+x"), shown in the hint bar. */
  chord: Accessor<string | undefined>
  setChord: Setter<string | undefined>
  verbs: string[]
  spinnerFrames: Accessor<string[]>
  /** Whether the terminal window has focus (focus reporting; assumed true if unsupported). */
  termFocused: Accessor<boolean>
  setTermFocused: Setter<boolean>
  /** Whether the terminal can show logo images. */
  imageSupport: Accessor<boolean>
  setImageSupport: Setter<boolean>
  home: string
  /** The person at this terminal (shared runs show who did what). */
  me: string
  /** Focus mode (do not disturb) ends at this time; undefined = off. */
  focusUntil: Accessor<number | undefined>
  /** Start focus mode for `minutes` (undefined/0 = end it). Updates held meanwhile are summarised at the end. */
  setFocusMode: (minutes?: number) => void
  /** Count of updates held back during focus mode. */
  heldWhileFocused: () => number
  holdForFocus: () => void
  /** Set when playing back a past run (read-only). */
  replay?: Replay
  /** Leave the live view and replay a past run (set by runTui). */
  requestReplay: (runId: string, atSeq?: number) => void
  /** Fork the team at an event (set by runTui: works in replays too, which have no client). */
  forkRun?: (p: { runId: string; seq: number }) => Promise<{ agents: { name: string; mode: "native" | "summary"; from: string }[] }>
  dispose: () => void
}

export function createUiState(opts: {
  client?: BatonClient
  run: RunState
  config: BatonConfig
  theme: ResolvedTheme
  persist?: boolean
  me?: string
  replay?: Replay
}): UiState {
  const initial = structuredClone(opts.config)
  // layout presets saved in this project's .baton/ui.json (ui.remember = "project") join the config's
  if (opts.persist !== false && opts.run.projectRoot) {
    for (const [name, raw] of Object.entries(loadSavedLayouts(opts.run.projectRoot))) {
      const { preset } = parseLayoutPreset(raw)
      if (preset) initial.ui.layouts = { ...initial.ui.layouts, [name]: preset }
    }
  }
  const [config, setConfig] = createStore<BatonConfig>(initial)
  // `style = "modern"` in a config file implies its frame / status bar / …: any style key still
  // at its built-in default (the classic preset) takes the chosen style's value
  const chosen = STYLES.find((st) => st.name === opts.config.ui.style)
  const classic = STYLES[0]!.prefs
  const styled = <K extends keyof StylePrefs>(k: K, v: StylePrefs[K]): StylePrefs[K] => (chosen && v === classic[k] ? chosen.prefs[k] : v)
  const base: Prefs = {
    style: opts.config.ui.style,
    frame: styled("frame", opts.config.ui.frame),
    status_style: styled("status_style", opts.config.ui.status_style),
    background: styled("background", opts.config.ui.background),
    brand_borders: styled("brand_borders", opts.config.ui.brand_borders),
    theme: opts.config.ui.theme,
    appearance: opts.config.ui.appearance,
    layout: opts.config.ui.layout,
    layout_preset: opts.config.ui.layout_preset,
    icons: opts.config.ui.icons,
    border: styled("border", opts.config.ui.border),
    density: styled("density", opts.config.ui.density),
    render_style: opts.config.ui.render_style,
    show_bus: opts.config.ui.show_bus,
    show_thoughts: opts.config.ui.show_thoughts,
    markdown: opts.config.ui.markdown,
    animations: opts.config.ui.animations,
    spinner: styled("spinner", opts.config.ui.spinner),
    verbose: opts.config.ui.verbose,
    vim: opts.config.ui.vim,
    syntax: opts.config.ui.syntax,
    // older configs (and test fixtures) may not have it
    streamer: opts.config.ui.streamer ?? false,
  }
  const projectRoot = opts.run.projectRoot || undefined
  const layered =
    opts.persist === false ? { prefs: base, source: {} } : layerPrefs(base, loadPrefs(projectRoot), projectRoot ? projectUiOverrides(projectRoot) : {})
  const [prefs, setPrefs] = createStore<Prefs>(layered.prefs)
  bindStreamer(() => prefs.streamer)
  const prefSource = { ...layered.source }
  const [rawTheme, setTheme] = createSignal(opts.theme)
  // cached: theme() is read hundreds of times per frame
  let paintedFrom: ResolvedTheme | undefined
  let paintedBg: Prefs["background"] | undefined
  let painted = opts.theme
  let paintedSpin: string | undefined
  const theme = () => {
    const raw = rawTheme()
    const bg = prefs.background
    const spin = config.ui.spinner_color
    if (raw !== paintedFrom || bg !== paintedBg || spin !== paintedSpin) {
      paintedFrom = raw
      paintedBg = bg
      paintedSpin = spin
      painted = withSpinnerColor(paintedTheme(raw, bg), spin)
    }
    return painted
  }
  const [version, setVersion] = createSignal(0)
  const [frame, setFrame] = createSignal(0)
  const [now, setNow] = createSignal(Date.now())
  const [focus, setFocus] = createSignal<Focus>({ kind: "input" })
  const [zoomed, setZoomed] = createSignal<string | null>(null)
  const [overlay, setOverlaySig] = createSignal<Overlay>(null)
  const [overlayClosing, setOverlayClosing] = createSignal(false)
  const setOverlay = (o: Overlay) => {
    if (o === null && overlay() !== null) {
      setOverlayClosing(true)
      setTimeout(() => setOverlayClosing(false), 0)
    }
    setOverlaySig(() => o)
  }
  const [page, setPage] = createSignal(0)
  const [loading, setLoading] = createSignal<number | undefined>(undefined)
  const [diffAgent, setDiffAgent] = createSignal<string | null>(null)
  const [reviewComments, setReviewMap] = createSignal<ReadonlyMap<string, readonly ReviewComment[]>>(new Map())
  const setReviewComments = (agentId: string, f: (cs: readonly ReviewComment[]) => readonly ReviewComment[]) =>
    setReviewMap((m) => {
      const next = new Map(m)
      const cs = f(m.get(agentId) ?? [])
      if (cs.length) next.set(agentId, cs)
      else next.delete(agentId)
      return next
    })
  const [peekAgent, setPeekAgent] = createSignal<string | null>(null)
  const [memory, setMemory] = createSignal<ResourcesSnapshot | undefined>(undefined)
  const [fullResult, setFullResult] = createSignal<FullResultRef | null>(null)
  const [capturing, setCapturing] = createSignal(false)
  const [zoomAction, setZoomActionSig] = createSignal<((id: string) => void) | undefined>(undefined)
  const [composerAction, setComposerActionSig] = createSignal<ComposerAction | undefined>(undefined)
  let keymap = new Keymap(opts.config.keys, { leader: opts.config.ui.leader })
  const [keymapVersion, setKeymapVersion] = createSignal(0)
  const [chord, setChord] = createSignal<string | undefined>(undefined)
  const [inputMode, setInputMode] = createSignal<"history" | undefined>(undefined)
  const [hintUses, setHintUses] = createSignal<Record<string, number>>(opts.persist === false ? {} : (loadOnboarding().keys ?? {}))
  let saveUses: ReturnType<typeof setTimeout> | undefined
  // each session starts at the next tip
  let tipStart = 0
  if (opts.persist !== false) {
    const o = loadOnboarding()
    tipStart = o.tip ?? 0
    saveOnboarding({ ...o, tip: tipStart + 1 })
  }
  const noteUse = (id: string) => {
    setHintUses((u) => ({ ...u, [id]: (u[id] ?? 0) + 1 }))
    if (opts.persist === false || saveUses) return
    saveUses = setTimeout(() => {
      saveUses = undefined
      saveOnboarding({ ...loadOnboarding(), keys: hintUses() })
    }, 2000)
  }
  const [vimMode, setVimMode] = createSignal<"normal" | "insert" | undefined>(undefined)
  const [toasts, setToasts] = createSignal<Toast[]>([])
  const [shellRuns, setShellRuns] = createSignal<FeedItem[]>([])
  const [wrongProject, setWrongProject] = createSignal<WrongProjectView | undefined>(undefined)
  const [input, setInput] = createSignal("")
  const [imageSupport, setImageSupport] = createSignal(false)
  const [termFocused, setTermFocused] = createSignal(true)

  // Throttled re-render: at most `fps` times per second.
  const frameMs = Math.max(8, Math.floor(1000 / opts.config.ui.fps))
  let scheduled: ReturnType<typeof setTimeout> | undefined
  const bump = () => {
    if (scheduled) return
    scheduled = setTimeout(() => {
      scheduled = undefined
      setVersion((v) => v + 1)
    }, frameMs)
  }

  // Animation clock: only ticks while something is animating.
  const spinnerFrames = () => spinnerOf(prefs.spinner, config.ui).frames
  let animTimer: ReturnType<typeof setInterval> | undefined
  const ensureAnim = () => {
    const anyBusy = [...opts.run.agents.values()].some((a) => a.status === "busy" || a.status === "starting")
    const want = anyBusy && prefs.animations
    if (want && !animTimer) {
      const interval = spinnerOf(prefs.spinner, config.ui).interval
      animTimer = setInterval(() => setFrame((f) => f + 1), interval)
    } else if (!want && animTimer) {
      clearInterval(animTimer)
      animTimer = undefined
    }
  }
  const clock = setInterval(() => {
    setNow(Date.now())
    ensureAnim()
  }, 1000)

  let toastId = 0
  const toastTimers = new Set<ReturnType<typeof setTimeout>>()
  const [focusUntil, setFocusUntil] = createSignal<number | undefined>(undefined)
  let held = 0
  let focusTimer: ReturnType<typeof setTimeout> | undefined
  const setFocusMode = (minutes?: number) => {
    if (focusTimer) clearTimeout(focusTimer)
    focusTimer = undefined
    if (!minutes) {
      if (focusUntil() !== undefined) {
        setFocusUntil(undefined)
        toast(held ? `Focus over — ${held} update${held === 1 ? "" : "s"} came in meanwhile (ctrl+a inbox, ctrl+n next ⚑)` : "Focus over — all quiet")
        held = 0
      }
      return
    }
    held = 0
    setFocusUntil(Date.now() + minutes * 60_000)
    focusTimer = setTimeout(() => setFocusMode(undefined), minutes * 60_000)
  }

  const toast = (text: string, level: Toast["level"] = "info") => {
    const id = ++toastId
    setToasts((t) => [...t.slice(-3), { id, text, level }])
    const timer = setTimeout(
      () => {
        toastTimers.delete(timer)
        setToasts((t) => t.filter((x) => x.id !== id))
      },
      level === "error" ? 6000 : 3500,
    )
    toastTimers.add(timer)
  }

  const report = (command: string, text: string, level: Toast["level"] = "info") => {
    if (level !== "error" && fitsToast(text)) return toast(text.trim(), level)
    if (!text.trim()) return
    setShellRuns((list) => [...list.slice(-49), commandItem(command, text, level === "error")])
    // the lead's feed is hidden (an agent zoomed, a panel open): say where the answer went
    if (zoomed() || overlay()) {
      const first = text.trim().split("\n")[0] ?? ""
      toast(
        level === "error"
          ? first.length > TOAST_MAX
            ? `${first.slice(0, TOAST_MAX - 1)}…`
            : first
          : `${command.trim().split(/\s+/)[0]}: the answer is in the lead's conversation`,
        level,
      )
    }
  }

  return {
    client: opts.client,
    run: opts.run,
    config,
    setConfig,
    prefs,
    setPrefs,
    persistent: opts.persist !== false,
    persistPrefs: () => {
      if (opts.persist === false) return
      const projectWide = config.ui.remember === "project" && projectRoot
      savePrefs({ ...prefs }, projectWide ? projectRoot : undefined)
    },
    prefSource: (k) => prefSource[k],
    notePrefChange: (k) => {
      prefSource[k] = "you"
    },
    theme,
    rawTheme,
    setTheme,
    version,
    bump: () => {
      bump()
      ensureAnim()
    },
    frame,
    now,
    focus,
    setFocus,
    zoomed,
    setZoomed,
    overlay,
    setOverlay,
    overlayClosing,
    loading,
    setLoading,
    page,
    setPage,
    diffAgent,
    setDiffAgent,
    reviewComments,
    setReviewComments,
    peekAgent,
    setPeekAgent,
    memory,
    setMemory,
    fullResult,
    setFullResult,
    capturing,
    setCapturing,
    zoomAction,
    orchScroll: {},
    setZoomAction: (fn) => setZoomActionSig(() => fn),
    composerAction,
    vimMode,
    setVimMode,
    setComposerAction: (fn) => setComposerActionSig(() => fn),
    toasts,
    toast,
    report,
    shellRuns,
    setShellRuns,
    wrongProject,
    setWrongProject,
    input,
    setInput,
    get keymap() {
      keymapVersion()
      return keymap
    },
    setKeys: (keys, leader) => {
      keymap = new Keymap(keys, { leader: leader ?? config.ui.leader })
      setKeymapVersion((v) => v + 1)
    },
    chord,
    setChord,
    hintUses,
    noteUse,
    tipStart,
    inputMode,
    setInputMode,
    verbs: opts.config.ui.verbs?.length ? opts.config.ui.verbs : DEFAULT_VERBS,
    spinnerFrames,
    imageSupport,
    setImageSupport,
    termFocused,
    setTermFocused,
    home: process.env.HOME ?? "",
    me: opts.me ?? defaultUser(),
    focusUntil,
    setFocusMode,
    heldWhileFocused: () => held,
    holdForFocus: () => {
      held++
    },
    replay: opts.replay,
    requestReplay: () => {},
    dispose: () => {
      clearInterval(clock)
      if (animTimer) clearInterval(animTimer)
      if (scheduled) clearTimeout(scheduled)
      for (const t of toastTimers) clearTimeout(t)
      if (focusTimer) clearTimeout(focusTimer)
      if (saveUses) clearTimeout(saveUses)
    },
  }
}

/** Events that should raise a toast / notification. */
export function notableEvent(e: BatonEvent, run: RunState, me?: string): { text: string; level: Toast["level"] } | undefined {
  const name = e.agentId ? (run.agents.get(e.agentId)?.name ?? "agent") : "baton"
  switch (e.type) {
    case "permission.resolved":
      // shared runs: someone else answered a question you may be looking at
      return e.data.who && me && e.data.who !== me
        ? { text: `${e.data.who} ${e.data.kind?.startsWith("allow") ? "allowed" : "denied"} ${name}'s request`, level: "info" }
        : undefined
    case "budget.warn":
      return { text: `Budget ${e.data.scope}: $${e.data.usedUsd.toFixed(2)} of $${e.data.limitUsd}`, level: "warn" }
    case "budget.exceeded":
      return { text: `Budget exceeded (${e.data.scope}) — interrupted`, level: "error" }
    case "error":
      return e.data.fatal ? { text: `${name}: ${e.data.message}`, level: "error" } : undefined
    case "orch.note":
      return e.data.level === "error" ? { text: e.data.text.split("\n")[0] ?? "", level: "error" } : undefined
    case "log":
      return e.data.level === "warn" && /^(config|plugin)\b/.test(e.data.message) ? { text: e.data.message, level: "warn" } : undefined
    case "agent.exited":
      return e.data.reason && e.data.reason !== "closed" && e.data.reason !== "killed" ? { text: `${name} exited: ${e.data.reason}`, level: "warn" } : undefined
    default:
      return undefined
  }
}
