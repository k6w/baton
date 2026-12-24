/**
 * Settings screen: every setting, grouped into sections with a short explanation, each drawn
 * with a control that shows what it is (toggle, choice dots, slider, swatch). Edits are written
 * to the project or global config file (comments preserved); looks apply instantly, agent-side
 * settings are reloaded into the daemon. Style and theme open their live galleries.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  BatonConfig,
  configDir,
  getPath,
  loadConfig,
  projectPaths,
  resolveLayoutPreset,
  SECTIONS,
  SETTINGS,
  type SettingDef,
  setTomlValue,
  trustEntries,
  trustSurface,
} from "@batonsh/kernel"
import { listThemes, STYLES } from "@batonsh/themes"
import type { InputRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, Show } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { type AgentOption, agentNoteTone, agentOptions, detectedAgents } from "../agents.ts"
import { useUi } from "../context.ts"
import { type CommandDef, keyString, keyText } from "../keymap.ts"
import { presetNames } from "../layout-presets.ts"
import { clip, type Line, type Seg, width as sw, wrap } from "../lines.ts"
import { effortLevelsFor, modelsFor } from "../models.ts"
import { playSound, SOUND_KINDS } from "../sound.ts"
import { PREF_KEYS, type Prefs } from "../state.ts"
import { maskRef } from "../ui/mask-input.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { choice, keycap, slider, swatch, toggle } from "../ui/widgets.ts"
import { Modal } from "./Overlays.tsx"

const PREFS = new Set<string>(PREF_KEYS)

type Scope = "project" | "global"

function scopePath(scope: Scope, root: string): string {
  return scope === "project" ? projectPaths(root).config : join(configDir(), "config.toml")
}

export function formatValue(v: unknown): string {
  if (v === undefined || v === null || v === "") return "—"
  if (typeof v === "boolean") return v ? "on" : "off"
  if (Array.isArray(v)) return v.length ? v.join(", ") : "none"
  return String(v)
}

/** Settings whose change also moves other keys (a style preset sets all of its shapes). */
function expand(s: SettingDef, v: unknown): [string, unknown][] {
  if (s.key === "ui.style") {
    const st = STYLES.find((x) => x.name === v)
    if (st) return [["ui.style", v], ...Object.entries(st.prefs).map(([k, val]) => [`ui.${k}`, val] as [string, unknown])]
  }
  // your own spinner frames switch the spinner to them
  if (s.key === "ui.spinner_frames" && Array.isArray(v) && v.length)
    return [
      [s.key, v],
      ["ui.spinner", "custom"],
    ]
  return [[s.key, v]]
}

export function SettingsOverlay(props: { onClose: () => void; applyTheme: (name: string) => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const root = ui.run.projectRoot || process.cwd()
  const [section, setSection] = createSignal(0)
  const [row, setRow] = createSignal(0)
  const [pane, setPane] = createSignal<"sections" | "settings">("settings")
  const [scope, setScope] = createSignal<Scope>("project")
  const [editing, setEditing] = createSignal<SettingDef | null>(null)
  const [filter, setFilter] = createSignal<string | null>(null)
  const [tick, setTick] = createSignal(0)
  let editRef: InputRenderable | undefined
  let soundTest = 0
  const themes = listThemes({ global: join(configDir(), "themes"), project: join(projectPaths(root).dir, "themes") }).map((t) => t.name)

  // fresh config + provenance from disk (re-read after every write)
  const loaded = createMemo(() => {
    tick()
    return loadConfig({ projectRoot: root })
  })
  const isPref = (s: SettingDef) => s.key.startsWith("ui.") && PREFS.has(s.key.slice(3))
  const value = (s: SettingDef): unknown => {
    if (isPref(s)) return (ui.prefs as Record<string, unknown>)[s.key.slice(3)]
    if (s.key === "policy.autonomy") return ui.run.autonomy
    return getPath(loaded().config, s.key)
  }
  const source = (s: SettingDef): string => {
    const fromFile = loaded().provenance[s.key]
    // runtime tweaks you saved (ctrl+t, ctrl+l, …) vs the project's own [ui]
    if (isPref(s) && getPath(loaded().config, s.key) !== value(s)) return "you"
    if (isPref(s) && ui.prefSource(s.key.slice(3) as keyof Prefs) === "project") return "project"
    if (s.key === "policy.autonomy" && ui.run.autonomy !== loaded().config.policy.autonomy) return "this run"
    return fromFile ?? "default"
  }

  const visible = createMemo<SettingDef[]>(() => {
    const f = filter()
    if (f) {
      const q = f.toLowerCase()
      // rank: label prefix > label > key > section > help text
      const score = (s: SettingDef) => {
        const l = s.label.toLowerCase()
        if (l.startsWith(q)) return 5
        if (l.includes(q)) return 4
        if (s.key.toLowerCase().includes(q)) return 3
        if (s.section.toLowerCase().includes(q)) return 2
        return s.help.toLowerCase().includes(q) ? 1 : 0
      }
      return SETTINGS.map((s) => ({ s, n: score(s) }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n)
        .map((x) => x.s)
    }
    return SETTINGS.filter((s) => s.section === SECTIONS[section()]!.name)
  })
  const current = () => visible()[Math.min(row(), visible().length - 1)]

  // ── Keys: the keybinding editor
  const keysMode = () => filter() === null && SECTIONS[section()]?.name === "Keys"
  const commandRows = createMemo<CommandDef[]>(() => {
    const seen = new Set<string>()
    return ui.keymap.commands.filter((c) => !seen.has(c.id) && !!seen.add(c.id))
  })
  const [keyRow, setKeyRow] = createSignal(0)
  const [capture, setCapture] = createSignal<{ id: string; add: boolean; first?: string } | null>(null)
  const [keyWarn, setKeyWarn] = createSignal<{ id: string; text: string } | null>(null)
  const currentCommand = () => commandRows()[Math.min(keyRow(), commandRows().length - 1)]
  const writeKeys = (id: string, keys: string[] | undefined) => {
    if (!writeFile([[`keys."${id}"`, keys]], id)) return
    setTick((t) => t + 1)
    ui.setConfig("keys", structuredClone(loaded().config.keys))
    ui.setKeys(loaded().config.keys)
    ui.bump()
    const shown = ui.keymap.keysFor(id).map((k) => ui.keymap.display(k))
    ui.toast(`${id}: ${keys === undefined ? `reset to ${shown.join(", ") || "unbound"}` : shown.join(", ") || "unbound"} → ${scope()} config`)
  }
  /** Capture mode: the next key (or leader + key) becomes the binding. */
  const captureKey = (k: { name: string; ctrl?: boolean; meta?: boolean; shift?: boolean; option?: boolean; sequence?: string }) => {
    const c = capture()
    if (!c) return
    if (k.name === "escape") return setCapture(null)
    const ks = keyString(k)
    const leader = ui.keymap.leader
    if (!c.first && leader && ks === leader) return setCapture({ ...c, first: "<leader>" })
    const binding = c.first ? `${c.first} ${ks}` : ks
    setCapture(null)
    const cmd = ui.keymap.commands.find((x) => x.id === c.id)
    if (!cmd) return
    const clash = ui.keymap.usedBy(binding, cmd.context, c.id)
    setKeyWarn(clash.length ? { id: c.id, text: `▲ ${ui.keymap.display(binding)} also: ${clash.join(", ")}` } : null)
    const keys = c.add ? [...new Set([...ui.keymap.keysFor(c.id), binding])] : [binding]
    writeKeys(c.id, keys)
  }

  /** Write config changes to the scope's file (comments kept), validated first; false when refused. */
  const writeFile = (changes: [string, unknown][], label: string): boolean => {
    const path = scopePath(scope(), root)
    mkdirSync(dirname(path), { recursive: true })
    let next = existsSync(path) ? readFileSync(path, "utf8") : ""
    try {
      for (const [key, val] of changes) next = setTomlValue(next, key, val)
    } catch (e) {
      ui.toast(`can't update ${path}: ${e instanceof Error ? e.message : String(e)}`, "error")
      return false
    }
    // validate the whole file before writing so a bad value can't break the config
    let data: Record<string, unknown>
    try {
      data = Bun.TOML.parse(next) as Record<string, unknown>
    } catch (e) {
      ui.toast(`can't update ${path}: ${e instanceof Error ? e.message : String(e)}`, "error")
      return false
    }
    const check = BatonConfig.safeParse(data)
    if (!check.success) {
      ui.toast(`invalid value for ${label}: ${check.error.issues[0]?.message ?? "?"}`, "error")
      return false
    }
    writeFileSync(path, next)
    // you set these values yourself, so they don't need `baton trust`
    if (scope() !== "global")
      trustEntries(
        root,
        trustSurface(root, data).filter((e) => changes.some(([k]) => e.path === k)),
      )
    return true
  }

  const write = (s: SettingDef, v: unknown) => {
    const changes = expand(s, v)
    if (!writeFile(changes, s.label)) return
    setTick((t) => t + 1)
    // apply live
    for (const [key] of changes) {
      const [sec, k] = key.split(".") as [string, string]
      const fresh = getPath(loaded().config, key)
      if (sec === "ui" && PREFS.has(k)) {
        ui.setPrefs(k as keyof Prefs, fresh as never)
        if (k === "theme" || k === "appearance") props.applyTheme(ui.prefs.theme)
      }
      ;(ui.setConfig as unknown as (a: string, b: string, c: unknown) => void)(sec, k, fresh)
      if (key === "ui.leader") ui.setKeys(loaded().config.keys, String(fresh ?? ""))
    }
    ui.persistPrefs()
    ui.bump()
    if (s.key === "policy.autonomy") void ui.client?.call("run.autonomy", { mode: (v ?? "normal") as "normal" })
    if (!s.ui) void ui.client?.call("config.reload", {}).then((r) => r.errors.length && ui.toast(r.errors[0]!, "warn"))
    ui.toast(`${s.label}: ${formatValue(v ?? getPath(loaded().config, s.key))} → ${scope()} config`)
  }

  /** The agents an adapter setting can take: installed ones, the current value, and "auto" where allowed. */
  const pickable = (s: Pick<SettingDef, "type" | "key">): AgentOption[] => {
    const cur = String(getPath(loaded().config, s.key) ?? "")
    return agentOptions(detectedAgents(ui.client), cur, { auto: s.type.kind === "adapter" && s.type.auto })
  }

  const cycle = (s: SettingDef, dir: 1 | -1) => {
    const v = value(s)
    const t = s.type
    const step = <T,>(opts: readonly T[]) => opts[(opts.indexOf(v as T) + dir + opts.length) % opts.length]
    switch (t.kind) {
      case "enum":
        return write(s, step(t.options))
      case "bool":
        return write(s, !v)
      case "theme":
        return write(s, step(["system", ...themes]))
      case "style":
        return write(s, step(STYLES.map((x) => x.name)))
      case "layout":
        return write(s, step(presetNames(ui)))
      case "adapter": {
        // only agents installed here (the daemon detects them), plus the current value
        const ids = pickable(s).map((o) => o.id)
        const cur = String(v ?? "") // unset = auto = ""
        return write(s, ids[(ids.indexOf(cur) + dir + ids.length) % ids.length] || undefined)
      }
      case "model": {
        // "" = the agent's default; a typed name that isn't in the list still cycles from the start
        if (!getPath(loaded().config, t.adapterKey)) return ui.toast("pick a reviewer agent first: the model applies only to a chosen agent, not auto", "info")
        const opts = ["", ...modelsFor(ui.client, String(getPath(loaded().config, t.adapterKey) ?? ""))]
        const i = opts.indexOf((v as string | undefined) ?? "")
        const next = opts[(i + dir + opts.length) % opts.length]
        if (opts.length === 1) return ui.toast("this agent doesn't list its models: enter to type one", "info")
        return write(s, next || undefined)
      }
      case "effort": {
        // "" = the agent's default; levels come from the chosen agent (and its model)
        const adapter = String(getPath(loaded().config, t.adapterKey) ?? "")
        if (!adapter) return ui.toast("pick an agent first: effort levels belong to the chosen agent, not auto", "info")
        const model = t.modelKey ? (getPath(loaded().config, t.modelKey) as string | undefined) : undefined
        const levels = effortLevelsFor(ui.client, adapter, model)
        if (!levels.length) return ui.toast(`not supported by ${adapter}: it has no effort setting`, "info")
        const opts = ["", ...levels]
        const i = opts.indexOf((v as string | undefined) ?? "")
        return write(s, opts[(i + dir + opts.length) % opts.length] || undefined)
      }
      case "number": {
        const n = typeof v === "number" ? v : (t.min ?? 0)
        const next = Math.max(t.min ?? Number.NEGATIVE_INFINITY, Math.min(t.max ?? Number.POSITIVE_INFINITY, Math.round((n + dir * (t.step ?? 1)) * 100) / 100))
        return write(s, next)
      }
      default:
        setTimeout(() => setEditing(s), 0)
    }
  }

  const commitEdit = (raw: string) => {
    const s = editing()
    setEditing(null)
    if (!s) return
    const text = raw.trim()
    const t = s.type
    if (t.kind === "number") {
      if (text === "" && t.optional) return write(s, undefined)
      const n = Number(text)
      if (!Number.isFinite(n)) return ui.toast("not a number", "error")
      return write(s, n)
    }
    if (t.kind === "list") {
      const items = text.split(/[,\s]+/).filter(Boolean)
      const bad = t.options ? items.filter((i) => !t.options!.includes(i)) : []
      if (bad.length) return ui.toast(`unknown: ${bad.join(", ")} (options: ${t.options!.join(", ")})`, "error")
      return write(s, items)
    }
    if (text === "" && (t.kind !== "string" || t.optional)) return write(s, undefined)
    if ((t.kind === "model" || t.kind === "effort") && text === "") return write(s, undefined)
    write(s, text)
  }

  const open = (s: SettingDef) => {
    if (s.type.kind === "theme") {
      props.onClose()
      ui.setOverlay("theme")
    } else if (s.type.kind === "style") {
      props.onClose()
      ui.setOverlay("style")
    } else if (s.type.kind === "layout") {
      props.onClose()
      ui.setOverlay("layouts")
    } else if (s.type.kind === "string" || s.type.kind === "number" || s.type.kind === "list" || s.type.kind === "model" || s.type.kind === "effort")
      setTimeout(() => setEditing(s), 0)
    else cycle(s, 1)
  }

  useKeyboard((k) => {
    if (capture()) {
      k.preventDefault?.()
      return captureKey(k)
    }
    if (editing()) {
      if (k.name === "escape") setEditing(null)
      return
    }
    // searching: the box takes the typing, and its onSubmit acts on Enter (handling it here too stepped twice)
    if (filter() !== null && k.name !== "escape" && k.name !== "up" && k.name !== "down") return
    const ks = keyString(k)
    const n = visible().length
    if (k.name === "escape") {
      if (filter() !== null) {
        setFilter(null)
        setRow(0)
      } else props.onClose()
      return
    }
    if (ks === "/") {
      // next tick: otherwise the "/" lands in the freshly focused search box
      setTimeout(() => {
        setFilter("")
        setRow(0)
      }, 0)
      return
    }
    // tab: sections ⇄ settings · s: which file changes are written to
    if (k.name === "tab") {
      setPane((p) => (p === "sections" ? "settings" : "sections"))
      return
    }
    if (ks === "s") return setScope((s) => (s === "project" ? "global" : "project"))
    if (pane() === "sections" && filter() === null) {
      if (k.name === "down" || ks === "j") setSection((i) => (i + 1) % SECTIONS.length)
      else if (k.name === "up" || ks === "k") setSection((i) => (i - 1 + SECTIONS.length) % SECTIONS.length)
      else if (k.name === "right" || ks === "l" || k.name === "return" || k.name === "enter") {
        setPane("settings")
        setRow(0)
      }
      return
    }
    if (keysMode()) {
      const rows = commandRows().length
      const c = currentCommand()
      if (k.name === "down" || ks === "j") setKeyRow((r) => (r + 1) % rows)
      else if (k.name === "up" || ks === "k") setKeyRow((r) => (r - 1 + rows) % rows)
      else if (k.name === "pagedown") setKeyRow((r) => Math.min(rows - 1, r + 10))
      else if (k.name === "pageup") setKeyRow((r) => Math.max(0, r - 10))
      else if (k.name === "left" || ks === "h") setPane("sections")
      else if (!c) return
      else if (k.name === "return" || k.name === "enter") setTimeout(() => setCapture({ id: c.id, add: false }), 0)
      else if (ks === "a") setTimeout(() => setCapture({ id: c.id, add: true }), 0)
      else if (k.name === "backspace" || k.name === "delete") writeKeys(c.id, [])
      else if (ks === "r") {
        setKeyWarn(null)
        writeKeys(c.id, undefined)
      }
      return
    }
    const s = current()
    if (k.name === "down" || ks === "j") setRow((r) => (n ? (r + 1) % n : 0))
    else if (k.name === "up" || ks === "k") setRow((r) => (n ? (r - 1 + n) % n : 0))
    else if (
      (k.name === "left" || ks === "h") &&
      s &&
      (s.type.kind === "number" ||
        s.type.kind === "enum" ||
        s.type.kind === "theme" ||
        s.type.kind === "adapter" ||
        s.type.kind === "style" ||
        s.type.kind === "layout" ||
        s.type.kind === "model" ||
        s.type.kind === "effort")
    )
      cycle(s, -1)
    else if (k.name === "left" || ks === "h") setPane("sections")
    else if (!s) return
    else if (k.name === "right" || ks === "l" || ks === "space" || k.name === "space") cycle(s, 1)
    else if (k.name === "return" || k.name === "enter") open(s)
    else if (ks === "r") write(s, undefined)
    else if (ks === "t" && (s.key === "notify.sound" || s.key === "notify.events")) {
      // test button: one sound per kind, in turn
      const kind = SOUND_KINDS[soundTest++ % SOUND_KINDS.length]!
      const how = playSound(kind, loaded().config.notify, { force: true })
      ui.toast(how === "played" ? `played the ${kind} sound` : `no sound player found: rang the bell (${kind})`)
    }
  })

  const W = () => Math.min(120, dims().width - 4)
  const H = () => Math.min(36, dims().height - 2)
  const leftW = 27
  const rightW = () => W() - leftW - 7
  const bodyH = () => H() - 10

  const sectionLines = createMemo<Line[]>(() => {
    const t = ui.theme()
    const out: Line[] = SECTIONS.map((sec, i) => {
      const active = i === section() && filter() === null
      const focused = pane() === "sections" && active
      const bg = focused ? t.selection : undefined
      const count = sec.name === "Keys" ? commandRows().length : SETTINGS.filter((s) => s.section === sec.name).length
      return {
        bg,
        segs: [
          { text: active ? "▌" : " ", fg: t.primary, bg },
          { text: ` ${sec.icon} `, fg: active ? t.primary : t.textSubtle, bg },
          { text: clip(sec.name, leftW - 9).padEnd(leftW - 8), fg: active ? t.text : t.textMuted, bold: active, bg },
          { text: String(count).padStart(3), fg: t.textSubtle, bg },
        ],
      }
    })
    out.push({ segs: [] })
    const quick: [string, string][] = [
      ["ctrl+t", "themes"],
      ["/style", "style gallery"],
      ["shift+tab", "autonomy"],
    ]
    out.push({ segs: [{ text: "  quick keys", fg: t.textSubtle }] })
    for (const [key, what] of quick) out.push({ segs: [{ text: "  " }, keycap(t, key), { text: ` ${what}`, fg: t.textMuted }] })
    return out
  })

  // every control starts with the 2-column slot choices use for their ‹ › arrows
  const control = (s: SettingDef, active: boolean, width: number): Seg[] => {
    const c = rawControl(s, active, width - 2)
    return s.type.kind === "enum" ? c : [{ text: "  " }, ...c]
  }
  const rawControl = (s: SettingDef, active: boolean, width: number): Seg[] => {
    const t = ui.theme()
    const v = value(s)
    const ty = s.type
    // streamer mode: a webhook URL or a command can carry a token
    if (s.sensitive && ui.prefs.streamer && v) return [{ text: "hidden in streamer mode", fg: t.warning }]
    switch (ty.kind) {
      case "bool":
        return toggle(t, !!v, active)
      case "enum": {
        const idx = ty.options.indexOf(String(v))
        const label = ty.labels?.[String(v)] ?? String(v ?? "—")
        const color = s.key === "policy.autonomy" ? (v === "yolo" ? t.error : v === "auto" ? t.warning : v === "ask" ? t.info : t.accent) : t.accent
        const widest = Math.max(...ty.options.map((o) => sw(ty.labels?.[o] ?? o)))
        return choice(t, label, Math.max(0, idx), ty.options.length, active, color, widest)
      }
      case "number": {
        const unit = ty.unit ? (ty.unit === "$" ? "" : ` ${ty.unit}`) : ""
        const shown = v === undefined || v === null ? "—" : `${ty.unit === "$" ? "$" : ""}${v}${unit}`
        if (typeof v === "number" && ty.min !== undefined && ty.max !== undefined && width >= 22)
          return [...slider(t, v, ty.min, ty.max, 10), { text: `  ${shown}`, fg: t.accent, bold: active }]
        return [{ text: shown, fg: v === undefined ? t.textSubtle : t.accent, bold: active }]
      }
      case "theme":
        return [{ text: String(v), fg: t.accent, bold: active }, { text: "  " }, ...swatch(t), { text: active ? "   enter: gallery" : "", fg: t.textSubtle }]
      case "style": {
        const st = STYLES.find((x) => x.name === v)
        return [
          { text: st?.title ?? String(v), fg: t.accent, bold: active },
          { text: `  ${clip(st ? st.description : "your own mix of frames, borders and status bar", Math.max(0, width - 14))}`, fg: t.textSubtle },
        ]
      }
      case "layout": {
        const p = resolveLayoutPreset(String(v), ui.config.ui.layouts)
        const about = p ? (p.preset.description ?? "yours") : "unknown: default is used"
        return [
          { text: String(v), fg: t.accent, bold: active },
          { text: `  ${clip(about, Math.max(0, width - String(v).length - (active ? 18 : 2)))}`, fg: t.textSubtle },
          { text: active ? "  enter: gallery" : "", fg: t.textSubtle },
        ]
      }
      case "adapter": {
        const id = String(v ?? "")
        if (!id)
          return [
            { text: "auto", fg: t.textSubtle, italic: true },
            { text: "  a different vendor than the author", fg: t.textSubtle },
          ]
        const look = agentLook(ui, { adapter: id, name: id })
        const note = detectedAgents(ui.client).length ? pickable(s).find((o) => o.id === id)?.note : undefined
        // not installed: neutral (muted, hollow glyph), never an error
        const missing = note === "not installed"
        return [
          { text: `${missing ? "○" : look.glyph} `, fg: missing ? t.textMuted : look.color, bold: !missing },
          { text: id, fg: missing ? t.textMuted : t.accent, bold: active },
          ...(note ? [{ text: `  ${note}`, fg: agentNoteTone(note) === "warning" ? t.warning : t.textMuted }] : []),
        ]
      }
      case "list": {
        const items = Array.isArray(v) ? (v as string[]) : []
        if (!items.length) return [{ text: "none", fg: t.textSubtle }]
        return items.flatMap((x, i) => [
          { text: i ? " " : "" },
          { text: ` ${x} `, fg: t.text, bg: t.backgroundElement === "transparent" ? undefined : t.backgroundElement },
        ])
      }
      default: {
        const str = v === undefined || v === null || v === "" ? undefined : String(v)
        return str
          ? [{ text: clip(str, width), fg: t.accent, bold: active }]
          : [{ text: (ty as { placeholder?: string }).placeholder ?? "—", fg: t.textSubtle, italic: true }]
      }
    }
  }

  const keyLines = (): Line[] => {
    const t = ui.theme()
    const rw = rightW()
    const sec = SECTIONS[section()]!
    const out: Line[] = [{ segs: [{ text: `${sec.icon} ${sec.name}`, fg: t.primary, bold: true }] }]
    for (const l of wrap(sec.blurb, rw).slice(0, 2)) out.push({ segs: [{ text: l, fg: t.textMuted }] })
    if (ui.keymap.leader)
      out.push({ segs: [{ text: "leader ", fg: t.textSubtle }, keycap(t, ui.keymap.leader), { text: "  (<leader> x in [keys])", fg: t.textSubtle }] })
    out.push({ segs: [] })
    const list = commandRows()
    const height = bodyH() - out.length
    const sel = Math.min(keyRow(), list.length - 1)
    const start = Math.max(0, Math.min(sel - Math.floor(height / 2), list.length - height))
    const overrides = loaded().config.keys
    const titleW = Math.max(16, rw - 40)
    for (const [i, c] of list.slice(start, start + height).entries()) {
      const active = start + i === sel && pane() === "settings"
      const bg = active ? t.selection : undefined
      const cap = capture()
      const warn = keyWarn()
      const mine = overrides[c.id] !== undefined
      let keySegs: Seg[]
      if (cap && cap.id === c.id)
        keySegs = [{ text: cap.first ? `${ui.keymap.leader} … press the next key` : "press a key… (esc cancel)", fg: t.warning, bold: true }]
      else if (!c.keys.length) keySegs = [{ text: "unbound", fg: t.textSubtle, italic: true }]
      else keySegs = c.keys.slice(0, 3).flatMap((k, j) => [...(j ? [{ text: " " }] : []), keycap(t, ui.keymap.display(k))])
      const right: Seg =
        warn && warn.id === c.id ? { text: clip(warn.text, 30), fg: t.warning } : { text: mine ? "(you)" : c.context, fg: mine ? t.info : t.textSubtle }
      const title = clip(c.title, titleW - 1).padEnd(titleW)
      const used = sw(title) + keySegs.reduce((n, x) => n + sw(x.text), 0) + sw(right.text)
      out.push({
        bg,
        segs: [
          { text: mine ? "• " : "  ", fg: t.accent, bg },
          { text: title, fg: active ? t.text : t.textMuted, bold: active, bg },
          ...keySegs.map((x) => ({ ...x, bg: x.bg ?? bg })),
          { text: " ".repeat(Math.max(1, rw - 2 - used)), bg },
          { ...right, bg },
        ],
      })
    }
    return out
  }

  const settingLines = createMemo<Line[]>(() => {
    tick()
    if (keysMode()) return keyLines()
    ui.version()
    const t = ui.theme()
    const rw = rightW()
    const labelW = 24
    const srcW = 13
    const list = visible()
    const out: Line[] = []
    if (filter() === null) {
      const sec = SECTIONS[section()]!
      out.push({ segs: [{ text: `${sec.icon} ${sec.name}`, fg: t.primary, bold: true }] })
      for (const l of wrap(sec.blurb, rw).slice(0, 2)) out.push({ segs: [{ text: l, fg: t.textMuted }] })
      out.push({ segs: [] })
    } else {
      out.push({ segs: [{ text: `${list.length} match${list.length === 1 ? "" : "es"}`, fg: t.textMuted }] })
      out.push({ segs: [] })
    }
    const height = bodyH() - out.length
    const sel = Math.min(row(), list.length - 1)
    const start = Math.max(0, Math.min(sel - Math.floor(height / 2), list.length - height))
    for (const [i, s] of list.slice(start, start + height).entries()) {
      const active = start + i === sel && pane() === "settings"
      const bg = active ? t.selection : undefined
      const src = source(s)
      const changed = src !== "default"
      const ctrlW = rw - labelW - srcW - 3
      const ctrl = control(s, active, ctrlW).map((x) => ({ ...x, bg: x.bg ?? bg }))
      const ctrlUsed = ctrl.reduce((n, x) => n + sw(x.text), 0)
      const prefix = filter() !== null ? `${SECTIONS.find((x) => x.name === s.section)?.icon ?? " "} ` : ""
      const gap = Math.max(1, rw - 2 - labelW - Math.min(ctrlUsed, ctrlW) - srcW)
      out.push({
        bg,
        segs: [
          { text: changed ? "• " : "  ", fg: t.accent, bg },
          { text: clip(`${prefix}${s.label}`, labelW - 1).padEnd(labelW), fg: active ? t.text : t.textMuted, bold: active, bg },
          ...ctrl,
          { text: " ".repeat(gap), bg },
          {
            text: changed ? clip(src === "you" || src === "project" ? `(${src})` : src, srcW).padStart(srcW) : " ".repeat(srcW),
            fg: src.startsWith("this") || src === "you" ? t.warning : t.info,
            bg,
          },
        ],
      })
    }
    if (!list.length) out.push({ segs: [{ text: "no matching settings", fg: t.textMuted }] })
    return out
  })

  const helpLines = createMemo<Line[]>(() => {
    const t = ui.theme()
    if (keysMode()) {
      const c = currentCommand()
      if (!c) return []
      const clash = c.keys.flatMap((k) => ui.keymap.usedBy(k, c.context, c.id).map((o) => `${ui.keymap.display(k)} → ${o}`))
      return [
        {
          segs: [
            { text: c.title, fg: t.text, bold: true },
            { text: `  ${c.id}`, fg: t.textSubtle },
            { text: `  · ${c.context}`, fg: t.textSubtle },
          ],
        },
        {
          segs: [
            {
              text: clash.length ? `shared with: ${clash.join(", ")}` : c.context === "input" ? "while typing in the message box" : `active: ${c.context}`,
              fg: clash.length ? t.warning : t.textMuted,
            },
          ],
        },
      ]
    }
    const s = current()
    if (!s) return []
    const src = source(s)
    return [
      {
        segs: [
          { text: s.label, fg: t.text, bold: true },
          { text: `  ${s.key}`, fg: t.textSubtle },
          { text: src === "default" ? "  · default" : `  · set in ${src}`, fg: src === "default" ? t.textSubtle : t.info },
        ],
      },
      ...wrap(keyText(s.help), W() - 4)
        .slice(0, s.type.kind === "model" ? 2 : 3)
        .map((l) => ({ segs: [{ text: l, fg: t.textMuted }] })),
      ...(s.type.kind === "model" ? [modelLine(s.type.adapterKey)] : []),
      ...(s.type.kind === "effort" ? [effortLine(s.type.adapterKey, s.type.modelKey)] : []),
    ]
  })

  /** "claude supports: low, medium, …" (or "not supported by codex") under an effort setting. */
  const effortLine = (adapterKey: string, modelKey?: string): Line => {
    const t = ui.theme()
    const adapter = String(getPath(loaded().config, adapterKey) ?? "")
    if (!adapter) return { segs: [{ text: "applies once an agent is chosen above (not with auto)", fg: t.textSubtle }] }
    const levels = effortLevelsFor(ui.client, adapter, modelKey ? (getPath(loaded().config, modelKey) as string | undefined) : undefined)
    if (!levels.length) return { segs: [{ text: `not supported by ${adapter} (no effort setting)`, fg: t.warning }] }
    return {
      segs: [
        { text: `${adapter} supports: `, fg: t.textSubtle },
        { text: levels.join(", "), fg: t.info },
      ],
    }
  }

  /** "codex offers: gpt-5, gpt-5-mini, …" under a model setting. */
  const modelLine = (adapterKey: string): Line => {
    const t = ui.theme()
    const adapter = String(getPath(loaded().config, adapterKey) ?? "")
    const list = modelsFor(ui.client, adapter)
    if (!adapter) return { segs: [{ text: "applies once an agent is chosen above (not with auto)", fg: t.textSubtle }] }
    return {
      segs: [
        { text: `${adapter} offers: `, fg: t.textSubtle },
        { text: clip(list.length ? list.join(", ") : "no list (type any model name)", Math.max(0, W() - 8 - adapter.length - 9)), fg: t.info },
      ],
    }
  }

  const hint = () => {
    if (capture()) return "press the new key · esc cancel"
    if (keysMode() && pane() === "settings") return "↑↓ move · enter rebind · a add · ⌫ unbind · r reset · s scope · esc"
    const s = current()
    if (editing()) return "enter save · empty = unset · esc cancel"
    if (pane() === "sections") return "↑↓ section · → settings · / search · esc close"
    const kind = s?.type.kind
    const change =
      kind === "bool"
        ? "space toggle"
        : kind === "theme" || kind === "style" || kind === "layout"
          ? "←→ change · enter gallery"
          : kind === "number" || kind === "model" || kind === "effort"
            ? `←→ ${kind === "model" || kind === "effort" ? "pick" : "adjust"} · enter type`
            : kind === "string" || kind === "list"
              ? "enter edit"
              : "←→ change"
    const test = s?.key === "notify.sound" || s?.key === "notify.events" ? " · t test" : ""
    return `↑↓ move · ${change}${test} · r reset · s scope · / search · esc`
  }

  const header = (): Line[] => {
    const t = ui.theme()
    const f = filter()
    const crumb = f !== null ? `search: ${f}` : `${SECTIONS[section()]!.icon} ${SECTIONS[section()]!.name}${current() ? `  ›  ${current()!.label}` : ""}`
    const scopeSegs: Seg[] = [
      { text: "save to ", fg: t.textMuted },
      { text: scope() === "project" ? "◉ project" : "○ project", fg: scope() === "project" ? t.accent : t.textSubtle, bold: scope() === "project" },
      { text: "  " },
      { text: scope() === "global" ? "◉ global" : "○ global", fg: scope() === "global" ? t.accent : t.textSubtle, bold: scope() === "global" },
      { text: "  " },
      keycap(t, "s"),
    ]
    const sw2 = scopeSegs.reduce((n, x) => n + sw(x.text), 0)
    return [
      {
        segs: [
          { text: clip(crumb, W() - 8 - sw2), fg: t.text, bold: true },
          { text: " ".repeat(Math.max(1, W() - 4 - sw(clip(crumb, W() - 8 - sw2)) - sw2)) },
          ...scopeSegs,
        ],
      },
    ]
  }

  const rule = () => toStyled([{ segs: [{ text: "─".repeat(Math.max(0, W() - 4)), fg: ui.theme().borderSubtle }] }], W() - 4)

  return (
    <Modal title="Settings" icon="settings" width={W()} height={H()} hint={hint()}>
      <Show when={filter() !== null} fallback={<Txt value={toStyled(header(), W() - 4)} />}>
        <box height={1} flexDirection="row">
          <Txt value={toStyled([{ segs: [{ text: "/ ", fg: ui.theme().primary, bold: true }] }], 2)} />
          <input
            ref={(r: InputRenderable) => maskRef(r, () => ui.theme().textSubtle)}
            flexGrow={1}
            focused
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={ui.theme().text}
            focusedTextColor={ui.theme().text}
            placeholder="search settings — try 'yolo', 'background', 'budget'…"
            onInput={(v: string) => {
              setFilter(v)
              setRow(0)
              setPane("settings")
            }}
            onSubmit={
              (() => {
                // Enter in the search box acts on the highlighted result
                const s = current()
                if (s) open(s)
              }) as never
            }
          />
        </box>
      </Show>
      <Txt value={rule()} />
      <box flexDirection="row" height={bodyH()}>
        <box width={leftW} flexDirection="column">
          <Txt value={toStyled(sectionLines(), leftW, bodyH())} />
        </box>
        <Txt
          value={toStyled(
            Array.from({ length: bodyH() }, () => ({ segs: [{ text: "│ ", fg: ui.theme().borderSubtle }] })),
            2,
          )}
        />
        <box width={rightW() + 2} paddingLeft={1}>
          <Txt value={toStyled(settingLines(), rightW(), bodyH())} />
        </box>
      </box>
      <Txt value={rule()} />
      <Show when={editing()} fallback={<Txt value={toStyled(helpLines(), W() - 4, 4)} height={4} />}>
        <box height={1} flexDirection="row">
          <Txt value={toStyled([{ segs: [{ text: `${editing()!.label}: `, fg: ui.theme().primary, bold: true }] }], editing()!.label.length + 2)} />
          <input
            ref={(r: InputRenderable) => {
              editRef = r
              const v = value(editing()!)
              r.value = v === undefined || v === null ? "" : Array.isArray(v) ? v.join(", ") : String(v)
              maskRef(r, () => ui.theme().textSubtle)
            }}
            flexGrow={1}
            focused
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={ui.theme().text}
            focusedTextColor={ui.theme().text}
            placeholder={(editing()!.type as { placeholder?: string }).placeholder ?? ""}
            onSubmit={((v: unknown) => commitEdit(typeof v === "string" ? v : (editRef?.value ?? ""))) as never}
          />
        </box>
        <Txt value={toStyled([{ segs: [{ text: "enter save · empty = unset · esc cancel", fg: ui.theme().textSubtle }] }], W() - 4)} />
      </Show>
    </Modal>
  )
}
