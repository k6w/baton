/**
 * Looks: the style picker (shapes — frames, status bar, background — as opposed to the theme's
 * colors) and a miniature preview of Baton drawn with the real components, so every style can
 * be judged before it is applied. Moving through the list also previews it on the whole app.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir, projectBatonDir } from "@batonsh/kernel"
import { exportTheme, listThemes, loadTheme, mix, type ResolvedTheme, STYLES, type StylePrefs } from "@batonsh/themes"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { clip, type Line, type Seg, wrap } from "../lines.ts"
import type { Prefs } from "../state.ts"
import { Frame, innerSize } from "../ui/Frame.tsx"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { swatch } from "../ui/widgets.ts"
import { ListView, Modal } from "./Overlays.tsx"
import { renderStatusRow } from "./StatusBar.tsx"

/** A tiny Baton: lead pane, two agent cards, status row — drawn in the given style. */
export function StylePreview(props: { prefs: StylePrefs; width: number; height: number }) {
  const ui = useUi()
  const t = () => ui.theme()
  const claude = () => agentLook(ui, { adapter: "claude", name: "claude-1" })
  const codex = () => agentLook(ui, { adapter: "codex", name: "codex-1" })
  const leadH = () => Math.max(4, Math.floor((props.height - 1) * 0.4))
  const cardH = () => Math.max(4, props.height - 1 - leadH())
  const cardW = () => Math.floor(props.width / 2)
  const p = () => props.prefs
  const border = (color: string) => (p().brand_borders ? (t().background.startsWith("#") ? mix(color, t().background, 0.4) : color) : t().border)
  const body = (lines: Seg[][], w: number, h: number) => toStyled(lines.map((segs) => ({ segs })) as Line[], w, h)

  const leadLines = (): Seg[][] => {
    const th = t()
    return [
      [
        { text: "❯ ", fg: th.primary, bold: true },
        { text: "add tests for the auth module", fg: th.text },
      ],
      [
        { text: "⇄ ", fg: th.textMuted },
        { text: "codex-1", fg: codex().color },
        { text: " → ", fg: th.textMuted },
        { text: "lead", fg: th.busTo },
        { text: "  result ok (+12 −3)", fg: th.success },
      ],
    ]
  }
  const cardLines = (kind: "claude" | "codex"): Seg[][] => {
    const th = t()
    return kind === "claude"
      ? [
          [
            { text: "● ", fg: th.success },
            { text: "Read", fg: th.toolName, bold: true },
            { text: "(auth.ts)", fg: th.toolArgs },
          ],
          [{ text: "  ⎿ 214 lines", fg: th.textMuted }],
          [{ text: "+ expect(login()).ok", fg: th.diffAdded, bg: th.diffAddedBg }],
        ]
      : [
          [
            { text: "• ", fg: th.textMuted },
            { text: "Ran ", fg: th.text, bold: true },
            { text: "bun test", fg: th.toolArgs },
          ],
          [{ text: "  └ 42 pass", fg: th.success }],
          [{ text: "- if (!token) return", fg: th.diffRemoved, bg: th.diffRemovedBg }],
        ]
  }
  const status = () => {
    const th = t()
    const row = renderStatusRow(
      [{ segs: [{ text: "● 2/2 agents running", fg: th.text }] }, { segs: [{ text: "18 calls", fg: th.text }] }],
      [{ segs: [{ text: "⎇ 3 unmerged", fg: th.accent }] }, { segs: [{ text: "app@main", fg: th.statusText }] }],
      { style: p().status_style, width: props.width, theme: th },
    )
    return toStyled([row], props.width)
  }
  const inner = (w: number, h: number) => innerSize(w, h, p().border, 1, p().frame)

  return (
    <box width={props.width} height={props.height} flexDirection="column" backgroundColor={t().background}>
      <Frame
        width={props.width}
        height={leadH()}
        frame={p().frame}
        border={p().border}
        borderColor={t().borderActive}
        focused
        accent={t().primary}
        icon={{ text: claude().glyph, fg: t().primary, bold: true }}
        title={[{ text: "orchestrator", fg: t().text, bold: true }]}
        right={[{ text: "claude · sonnet", fg: t().textMuted }]}
      >
        <Txt wrapMode="none" value={body(leadLines(), inner(props.width, leadH()).width, inner(props.width, leadH()).height)} />
      </Frame>
      <box flexDirection="row" height={cardH()}>
        <Frame
          width={cardW()}
          height={cardH()}
          frame={p().frame}
          border={p().border}
          borderColor={border(claude().color)}
          accent={claude().color}
          icon={{ text: claude().glyph, fg: claude().color, bold: true }}
          title={[{ text: "claude-1", fg: t().text, bold: true }]}
          right={[{ text: "tests", fg: t().textMuted }]}
        >
          <Txt wrapMode="none" value={body(cardLines("claude"), inner(cardW(), cardH()).width, inner(cardW(), cardH()).height)} />
        </Frame>
        <Frame
          width={props.width - cardW()}
          height={cardH()}
          frame={p().frame}
          border={p().border}
          borderColor={border(codex().color)}
          accent={codex().color}
          icon={{ text: codex().glyph, fg: codex().color, bold: true }}
          title={[{ text: "codex-1", fg: t().text, bold: true }]}
          right={[{ text: "fix", fg: t().textMuted }]}
        >
          <Txt wrapMode="none" value={body(cardLines("codex"), inner(props.width - cardW(), cardH()).width, inner(props.width - cardW(), cardH()).height)} />
        </Frame>
      </box>
      <Txt height={1} wrapMode="none" value={status()} />
    </box>
  )
}

export function StylePicker(props: { onClose: () => void; onPick: (name: string) => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const keys = Object.keys(STYLES[0]!.prefs) as (keyof StylePrefs)[]
  // restore exactly what was there (a hand-tuned "custom" combination included) on escape
  const original = Object.fromEntries([...keys, "style"].map((k) => [k, ui.prefs[k as keyof Prefs]])) as Partial<Prefs>
  const startIdx = Math.max(
    0,
    STYLES.findIndex((s) => s.name === ui.prefs.style),
  )
  const [sel, setSel] = createSignal(startIdx)
  const apply = (prefs: Partial<Prefs>) => {
    for (const [k, v] of Object.entries(prefs)) ui.setPrefs(k as keyof Prefs, v as never)
    ui.bump()
  }
  const preview = (i: number) => {
    const st = STYLES[i]
    if (st) apply({ ...st.prefs, style: st.name })
  }
  let done = false
  onCleanup(() => {
    if (!done) apply(original)
  })
  useKeyboard((k) => {
    const n = STYLES.length
    if (k.name === "escape") {
      apply(original)
      done = true
      props.onClose()
    } else if (k.name === "down" || k.name === "j") {
      const i = (sel() + 1) % n
      setSel(i)
      preview(i)
    } else if (k.name === "up" || k.name === "k") {
      const i = (sel() - 1 + n) % n
      setSel(i)
      preview(i)
    } else if (k.name === "return" || k.name === "enter") {
      done = true
      props.onPick(STYLES[sel()]!.name)
      props.onClose()
    }
  })

  const W = () => Math.min(108, dims().width - 4)
  const H = () => Math.min(24, dims().height - 2)
  const listW = 30
  const previewW = () => Math.max(30, W() - listW - 7)
  const previewH = () => H() - 8
  const current = () => STYLES[sel()]!
  const about = createMemo<Line[]>(() => {
    const th = ui.theme()
    const st = current()
    const facts = `${st.prefs.frame} frames · ${st.prefs.border === "none" ? "no box lines" : `${st.prefs.border} lines`} · ${st.prefs.status_style} status · ${st.prefs.background === "terminal" ? "terminal background" : "theme background"}${st.prefs.brand_borders ? " · brand colors" : ""}`
    return [
      { segs: [{ text: st.title, fg: th.text, bold: true }] },
      ...wrap(st.description, W() - 4)
        .slice(0, 2)
        .map((l) => ({ segs: [{ text: l, fg: th.textMuted }] })),
      { segs: [{ text: clip(facts, W() - 4), fg: th.textSubtle }] },
    ]
  })
  return (
    <Modal title="Style" icon="style" scrim={false} width={W()} height={H()} hint="↑↓ preview · enter keep · esc revert · ctrl+t for colors">
      <box flexDirection="row" height={previewH()}>
        <box width={listW}>
          <ListView
            items={STYLES.map((s) => ({
              label: [{ text: s.title, fg: ui.theme().text }],
              right: s.name === ui.prefs.style && s === current() ? "●" : "",
            }))}
            selected={sel()}
            width={listW}
            height={Math.min(STYLES.length, previewH())}
          />
        </box>
        <box width={2} />
        <StylePreview prefs={current().prefs} width={previewW()} height={previewH()} />
      </box>
      <box height={1} />
      <Txt value={toStyled(about(), W() - 4, 4)} height={4} />
    </Modal>
  )
}

/** A code block and a diff in the given theme's syntax and diff colours (theme picker preview). */
export function themeSample(th: ResolvedTheme, width: number): Line[] {
  const kw = { fg: th.syntaxKeyword, bold: true }
  const gutter = (n: string): Seg => ({ text: `${n.padStart(2)} │ `, fg: th.diffLineNumber })
  const code: Seg[][] = [
    [
      gutter("1"),
      { text: "export function ", ...kw },
      { text: "login", fg: th.syntaxFunction },
      { text: "(user", fg: th.text },
      { text: ": ", fg: th.syntaxOperator },
      { text: "User", fg: th.syntaxType },
      { text: ") {", fg: th.text },
    ],
    [gutter("2"), { text: "  // retry once, then give up", fg: th.syntaxComment, italic: true }],
    [
      gutter("3"),
      { text: "  return ", ...kw },
      { text: "fetch", fg: th.syntaxFunction },
      { text: "(", fg: th.text },
      { text: '"/auth"', fg: th.syntaxString },
      { text: ", ", fg: th.text },
      { text: "3", fg: th.syntaxNumber },
      { text: ")", fg: th.text },
    ],
  ]
  const diff: Line[] = [
    {
      segs: [
        { text: "± ", fg: th.accent },
        { text: "src/auth.ts", fg: th.text, bold: true },
        { text: " +1 −1", fg: th.textMuted },
      ],
    },
    {
      bg: th.diffRemovedBg,
      segs: [
        { text: " 4 ", fg: th.diffLineNumber, bg: th.diffRemovedLineNumberBg },
        { text: "- if (!token) return", fg: th.diffRemoved, bg: th.diffRemovedBg },
      ],
    },
    {
      bg: th.diffAddedBg,
      segs: [
        { text: " 4 ", fg: th.diffLineNumber, bg: th.diffAddedLineNumberBg },
        { text: "+ if (!token) throw new AuthError()", fg: th.diffAdded, bg: th.diffAddedBg },
      ],
    },
  ]
  return [
    {
      segs: [
        { text: "┌ ts ", fg: th.textSubtle },
        { text: "─".repeat(Math.max(0, width - 5)), fg: th.borderSubtle },
      ],
    },
    ...code.map((segs) => ({ segs })),
    ...diff,
  ]
}

export type ThemeTab = "all" | "dark" | "light"
const TABS: ThemeTab[] = ["all", "dark", "light"]

/** Theme rows after the filter text and the dark/light tab. */
export function filterThemes<T extends { name: string; appearance?: "dark" | "light" }>(themes: T[], query: string, tab: ThemeTab): T[] {
  const q = query.trim().toLowerCase()
  return themes.filter((t) => (tab === "all" || (t.appearance ?? "dark") === tab) && (!q || t.name.toLowerCase().includes(q)))
}

/** Themes, previewed live on the whole app and in a miniature drawn in your current style. */
export function ThemePicker(props: { onClose: () => void; onPick: (name: string) => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const dirs = { global: join(configDir(), "themes"), project: ui.run.projectRoot ? join(projectBatonDir(ui.run.projectRoot), "themes") : undefined }
  // resolved once: the swatches, the tabs (appearance) and the preview all need it
  const all = listThemes(dirs).map((t) => {
    const resolved = loadTheme(t.name, { appearance: t.appearance, dirs })
    return { ...t, appearance: t.appearance ?? resolved.appearance, resolved }
  })
  const original = ui.rawTheme()
  const [query, setQuery] = createSignal("")
  const [tab, setTab] = createSignal<ThemeTab>("all")
  const shown = createMemo(() => filterThemes(all, query(), tab()))
  const [sel, setSel] = createSignal(
    Math.max(
      0,
      all.findIndex((t) => t.name === ui.prefs.theme),
    ),
  )
  const preview = (i: number) => {
    const t = shown()[i]
    if (t) ui.setTheme(loadTheme(t.name, { appearance: t.appearance ?? ui.prefs.appearance, dirs }))
  }
  const refilter = () => {
    setSel(0)
    preview(0)
  }
  let done = false
  onCleanup(() => {
    if (!done) ui.setTheme(original)
  })
  useKeyboard((k) => {
    const n = shown().length
    if (k.name === "escape") {
      if (query()) {
        setQuery("")
        return refilter()
      }
      ui.setTheme(original)
      done = true
      props.onClose()
    } else if (k.name === "tab") {
      setTab((x) => TABS[(TABS.indexOf(x) + (k.shift ? TABS.length - 1 : 1)) % TABS.length]!)
      refilter()
    } else if (!n && k.name !== "backspace") {
      // nothing matches: only typing and backspace do something
      if (k.sequence && k.sequence.length === 1 && k.sequence >= " " && !k.ctrl && !k.meta) {
        setQuery((q) => q + k.sequence)
        refilter()
      }
    } else if (k.name === "down" || k.name === "pagedown") {
      const i = (sel() + (k.name === "pagedown" ? 10 : 1)) % n
      setSel(i)
      preview(i)
    } else if (k.name === "up" || k.name === "pageup") {
      const i = (sel() - (k.name === "pageup" ? 10 : 1) + n * 10) % n
      setSel(i)
      preview(i)
    } else if (k.name === "return" || k.name === "enter") {
      const t = shown()[sel()]
      if (!t) return
      done = true
      props.onPick(t.name)
      props.onClose()
    } else if (k.name === "backspace") {
      setQuery((q) => q.slice(0, -1))
      refilter()
    } else if (k.sequence && k.sequence.length === 1 && k.sequence >= " " && !k.ctrl && !k.meta) {
      setQuery((q) => q + k.sequence)
      refilter()
    }
  })
  const W = () => Math.min(110, dims().width - 4)
  const H = () => Math.min(28, dims().height - 2)
  const listW = 38
  const previewW = () => W() - listW - 6
  const showPreview = () => previewW() >= 34
  const sampleH = 8
  const current = () => ui.prefs as unknown as StylePrefs
  const head = (): Line[] => {
    const t = ui.theme()
    const segs: Seg[] = TABS.flatMap((x) => [
      { text: x === tab() ? ` ${x} ` : ` ${x} `, fg: x === tab() ? t.background : t.textMuted, bg: x === tab() ? t.primary : undefined, bold: x === tab() },
      { text: " " },
    ])
    segs.push(
      { text: "  ", fg: t.textSubtle },
      { text: query() ? `filter: ${query()}` : "type to filter", fg: query() ? t.text : t.textSubtle, italic: !query() },
    )
    segs.push({ text: `   ${shown().length}/${all.length}`, fg: t.textSubtle })
    return [{ segs }]
  }
  return (
    <Modal
      title="Theme"
      icon="theme"
      scrim={false}
      width={showPreview() ? W() : listW + 4}
      height={H()}
      hint="↑↓ preview · type filter · tab dark/light · enter keep · esc revert"
    >
      <Txt height={1} wrapMode="none" value={toStyled(head(), W() - 4, 1)} />
      <box flexDirection="row" height={H() - 4}>
        <box width={listW}>
          <Show when={shown().length} fallback={<Txt value={toStyled([{ segs: [{ text: "no theme matches", fg: ui.theme().textMuted }] }], listW, 1)} />}>
            <ListView
              items={shown().map((t) => ({
                label: [...swatch(t.resolved), { text: `  ${t.name}`, fg: ui.theme().text }],
                right: t.source === "builtin" ? (t.appearance ?? "") : t.source,
              }))}
              selected={Math.min(sel(), shown().length - 1)}
              width={listW}
              height={H() - 4}
            />
          </Show>
        </box>
        <Show when={showPreview()}>
          <box width={2} />
          <box flexDirection="column" width={previewW()}>
            <StylePreview prefs={current()} width={previewW()} height={Math.max(6, Math.min(14, H() - 5 - sampleH))} />
            <box height={1} />
            <Txt wrapMode="none" height={sampleH} value={toStyled(themeSample(ui.theme(), previewW()), previewW(), sampleH)} />
          </box>
        </Show>
      </box>
    </Modal>
  )
}

/** `/theme export [name]`: the current theme, every token spelled out, as .baton/themes/<name>.json (never overwrites). */
export function exportThemeFile(theme: ResolvedTheme, projectRoot: string, name?: string): { path: string; name: string } {
  const dir = join(projectBatonDir(projectRoot), "themes")
  mkdirSync(dir, { recursive: true })
  const base = (name ?? `${theme.name}-custom`).replace(/[^\w.-]+/g, "-")
  let n = base
  for (let i = 2; existsSync(join(dir, `${n}.json`)); i++) n = `${base}-${i}`
  const path = join(dir, `${n}.json`)
  writeFileSync(path, `${JSON.stringify(exportTheme(theme, n), null, 2)}\n`)
  return { path, name: n }
}
