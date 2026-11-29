/**
 * Hint bar: the handful of keys that matter in the current context, built from the live
 * keymap (so rebinds show up). Leads with what needs attention. ui.hints: auto (hints you know retire) · always · never.
 */

import { attentionItems, urgentCount } from "@batonsh/kernel"
import { createMemo } from "solid-js"
import { completions } from "../completion.ts"
import { useUi } from "../context.ts"
import type { Seg } from "../lines.ts"
import { clip, width as sw } from "../lines.ts"
import { hintShows } from "../onboarding.ts"
import { segs } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"

export function HintBar(props: { width: number }) {
  const ui = useUi()
  const key = (id: string, fallback = "") => {
    const k = ui.keymap.keysFor(id)[0]
    return k ? ui.keymap.display(k) : fallback
  }
  /** A key for a global command that still reaches it while typing (input.* keys shadow ctrl+s etc.). */
  const typingKey = (id: string) => {
    const shadowed = new Set(ui.keymap.commands.filter((c) => c.context === "input").flatMap((c) => c.keys.map((k) => ui.keymap.display(k))))
    const k = ui.keymap
      .keysFor(id)
      .map((x) => ui.keymap.display(x))
      .find((x) => !shadowed.has(x))
    return k ?? ""
  }
  const content = createMemo(() => {
    ui.version()
    const t = ui.theme()
    const hints: [string, string][] = []
    const zoomed = ui.zoomed()
    const focus = ui.focus()
    const chord = ui.chord()
    if (chord) {
      // a chord is waiting for its second key: list what it can be
      const next = ui.keymap.commands.flatMap((c) =>
        c.keys
          .map((k) => ui.keymap.display(k))
          .filter((k) => k.startsWith(`${chord} `))
          .map((k) => [k.slice(chord.length + 1), c.title] as [string, string]),
      )
      const out: Seg[] = [{ text: ` ${chord} …`, fg: t.accent, bold: true }, { text: "  " }]
      for (const [k, label] of next.slice(0, 8)) out.push({ text: k, fg: t.text, bold: true }, { text: ` ${clip(label, 24)}`, fg: t.textMuted }, { text: "  " })
      const used = out.reduce((n, x) => n + sw(x.text), 0)
      return segs(...out.map((x) => ({ ...x, text: clip(x.text, props.width) })), { text: " ".repeat(Math.max(0, props.width - used)) })
    }
    const typing = focus.kind === "input" && !zoomed
    const mode = ui.config.ui.hints
    const uses = ui.hintUses()
    // [key, what it does, command id: auto mode retires it once you've used it a few times]
    const add = (...hs: [string, string, string?][]) => {
      for (const h of hs) if (hintShows(mode, uses, h[2])) hints.push([h[0], h[1]])
    }
    if (typing && ui.prefs.vim && ui.vimMode() === "normal")
      add(["i a", "insert"], ["hjkl", "move"], ["w b", "words"], ["x", "delete"], ["dd", "delete line"], ["cw", "change word"], ["enter", "send"])
    else if (typing && ui.inputMode() === "history")
      add([key("input.historySearch", "ctrl+r"), "older match"], ["enter", "use it"], ["→", "edit it"], ["esc", "cancel"])
    else if (typing && ui.input() && completions(ui.input(), ui.run, ui.config, ui.client).length > 0)
      add(["tab", "complete"], ["↑↓", "pick"], ["esc", "close"])
    else if (zoomed)
      add(
        [key("zoom.close", "esc"), "back"],
        ["↑↓", "scroll"],
        [key("zoom.nextTool", "]"), "next tool", "zoom.nextTool"],
        [key("zoom.toggleTool", "enter"), "expand", "zoom.toggleTool"],
        [key("view.verbose", "ctrl+o"), ui.prefs.verbose ? "condensed" : "verbose", "view.verbose"],
        [key("attention.next"), "next ⚑", "attention.next"],
        [key("app.palette"), "commands"],
      )
    else if (focus.kind === "agent")
      add(
        [key("pane.peek", "space"), "peek & reply", "pane.peek"],
        [key("pane.zoom", "z"), "zoom", "pane.zoom"],
        [key("pane.message", "m"), "message", "pane.message"],
        [key("pane.diff", "d"), "diff", "pane.diff"],
        [key("pane.interrupt", "x"), "stop", "pane.interrupt"],
        ["hjkl", "move", "grid.down"],
        [key("focus.next", "tab"), "next", "focus.next"],
        [key("focus.input", "esc").replace("escape", "esc"), "input", "focus.input"],
        [key("app.help", "?"), "keys"],
      )
    else
      add(
        ["enter", "send", "input.submit"],
        ["@", "talk to an agent", "input.mention"],
        ["/", "commands", "input.slash"],
        [key("focus.next", "tab"), "agents", "focus.next"],
        [key("autonomy.cycle", "shift+tab"), "autonomy", "autonomy.cycle"],
        [key("changes.open"), "changes", "changes.open"],
        [key("input.historySearch", "ctrl+r"), "history", "input.historySearch"],
        [typingKey("settings.open"), "settings", "settings.open"],
        [key("app.palette"), "palette"],
      )
    const out: Seg[] = [{ text: " " }]
    const n = urgentCount(attentionItems(ui.run))
    if (n)
      out.push(
        { text: `⚑ ${n} need${n === 1 ? "s" : ""} you`, fg: t.attention, bold: true },
        { text: ` ${key("attention.next")} `, fg: t.textMuted },
        { text: "  " },
      )
    for (const [k, label] of hints) {
      if (!k) continue
      out.push({ text: k, fg: t.text, bold: true }, { text: ` ${label}`, fg: t.textMuted }, { text: "  " })
    }
    // trim to width
    let w = 0
    const fitted: Seg[] = []
    for (const s of out) {
      if (w + sw(s.text) > props.width) {
        fitted.push({ ...s, text: clip(s.text, props.width - w) })
        break
      }
      fitted.push(s)
      w += sw(s.text)
    }
    const used = fitted.reduce((n, x) => n + sw(x.text), 0)
    return segs(...fitted, { text: " ".repeat(Math.max(0, props.width - used)) })
  })
  return (
    <box height={1} width={props.width} backgroundColor={ui.theme().background}>
      <Txt value={content()} />
    </box>
  )
}
