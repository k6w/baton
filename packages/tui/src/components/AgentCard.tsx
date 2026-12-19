/** One agent in the grid: header (icon, name, label), live activity, status line. */

import { attentionItems, collapseEchoes, displayStatus } from "@batonsh/kernel"
import type { AgentView } from "@batonsh/protocol"
import { mix } from "@batonsh/themes"
import { createMemo } from "solid-js"
import { agentLook, whoFn } from "../agent-style.ts"
import { cardFieldLines, cardTemplate } from "../card-fields.ts"
import { useUi } from "../context.ts"
import { contextMeterSegs } from "../context-meter.ts"
import { highlightVersion } from "../highlight.ts"
import { checkpointSegs, clip, FeedRenderer, identityLines, type Line, statusLine, todoSubtitle, workspaceLine } from "../lines.ts"
import { Frame, innerSize } from "../ui/Frame.tsx"
import { maskGen } from "../ui/mask.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { foldWaits, hasLiveWait } from "../waits.ts"
import { attentionGlyph } from "./Overlays.tsx"

export function AgentCard(props: { agentId: string; width: number; height: number; focused: boolean; onSelect?: () => void; onZoom?: () => void }) {
  const ui = useUi()
  // re-evaluated every tick (cheap) but only *changes* when this agent's events change
  const ver = createMemo(() => {
    ui.version()
    return ui.run.agentVersions.get(props.agentId) ?? 0
  })
  const agent = createMemo(() => {
    ver()
    const a = ui.run.agents.get(props.agentId)
    return a ? { ...a } : undefined
  })
  const look = createMemo(() => {
    const a = agent()
    return a ? agentLook(ui, a) : undefined
  })
  const inner = () => innerSize(props.width, props.height, ui.prefs.border, 1, ui.prefs.frame)

  const wsLine = createMemo(() => {
    ver()
    return workspaceLine(ui.run.workspaces.get(props.agentId), { theme: ui.theme(), width: inner().width, who: whoFn(ui) })
  })

  const syntax = () => ui.prefs.syntax !== false
  // Body lines are recomputed only when this agent's events change (or size/theme/prefs).
  let cacheKey = ""
  let cached: Line[] = []
  // per-item cache: a new event re-renders only the items it changed
  const feedRenderer = new FeedRenderer()
  const body = createMemo(() => {
    const a = agent()
    const l = look()
    if (!a || !l) return []
    const v = ver()
    const { width, height } = inner()
    const folded = foldWaits(collapseEchoes(ui.run.feed(props.agentId).items.slice(-200)), ui.prefs.verbose === true, a.status === "busy")
    // a live wait row counts seconds: the card redraws once a second only while it shows one
    const clock = hasLiveWait(folded) ? Math.floor(ui.now() / 1000) : 0
    const key = `${clock}|${v}|${width}|${height}|${ui.theme().name}|${ui.theme().background}|${ui.prefs.render_style}|${ui.prefs.show_thoughts}|${ui.prefs.verbose}|${ui.prefs.density}|${ui.prefs.icons}|${ui.config.ui.card_fields.join(",")}|${ui.config.ui.card_fields.includes("mem") ? (ui.memory()?.at ?? 0) : 0}|${syntax()}|${highlightVersion()}|${maskGen()}`
    if (key === cacheKey) return cached
    const feed = ui.run.feed(props.agentId).items
    const compact = ui.prefs.density === "compact"
    const bodyH = Math.max(0, height - (wsLine() ? 2 : 1))
    let lines: Line[]
    if (feed.length === 0) {
      lines = [
        ...identityLines(a, { theme: ui.theme(), glyph: l.glyph, fields: ui.config.ui.card_fields, home: ui.home }),
        ...cardFieldLines(a, ui.run, ui.now(), ui.config.ui.card_fields, ui.theme(), ui.memory()),
      ]
    } else {
      const ctx = {
        theme: ui.theme(),
        width,
        look: l.look,
        showThoughts: ui.prefs.show_thoughts || ui.prefs.verbose === true,
        markdown: ui.prefs.markdown,
        syntax: syntax(),
        maxDiffLines: compact ? 2 : 4,
        maxOutputLines: compact ? 1 : 2,
        who: whoFn(ui),
        me: ui.me,
        compact: true,
        rawWaits: ui.prefs.verbose === true,
        now: clock ? clock * 1000 : undefined,
      }
      lines = feedRenderer.renderTail(folded.slice(-60), ctx, key.slice(key.indexOf("|") + 1), bodyH)
    }
    cached = lines.slice(-bodyH)
    cacheKey = key
    return cached
  })

  const status = createMemo(() => {
    const a = agent()
    const l = look()
    if (!a || !l) return []
    const frames = ui.spinnerFrames()
    const line = statusLine(a, {
      theme: ui.theme(),
      look: l.look,
      frame: frames[ui.frame() % frames.length] ?? "·",
      verbs: ui.verbs,
      now: ui.now(),
      shown: displayStatus(ui.run, a.agentId),
      stallMs: ui.config.watchdog.stall_s * 1000,
      shimmer: ui.prefs.animations,
    })
    // "ctx 42%" right after the status: only when the agent reports its context and window
    const gauge = contextMeterSegs(a, ui.theme())
    // when it last saved a checkpoint (what a fresh session would continue from)
    const ckpt = checkpointSegs(a.checkpoint, ui.now(), ui.theme())
    const right = [...(gauge.length ? [{ text: "  " }, ...gauge] : []), ...(ckpt.length ? [{ text: "  " }, ...ckpt] : [])]
    const withGauge = right.length ? { ...line, segs: [...line.segs, ...right] } : line
    const ws = wsLine()
    // ui.card_status: an extra line of your own above the status line
    const extra = cardTemplate(ui.config.ui.card_status, a, ui.run, ui.now(), ui.theme(), { mem: ui.memory() })
    const rows = extra.length ? [{ segs: extra }, withGauge] : [withGauge]
    return ws ? [ws, ...rows] : rows
  })

  const borderColor = () => {
    const t = ui.theme()
    const a = agent()
    if (props.focused) return ui.prefs.brand_borders && look() ? look()!.color : t.focus
    if (a?.status === "awaiting_approval") return t.attention
    if (a?.status === "error") return t.stateError
    if (a?.status === "exited") return t.borderSubtle
    // brand borders: each card glows in its agent's color (dimmer when not focused)
    if (ui.prefs.brand_borders && look() && t.background.startsWith("#")) return mix(look()!.color, t.background, 0.4)
    if (ui.prefs.brand_borders && look()) return look()!.color
    return t.border
  }

  const attention = createMemo(() => {
    ui.version()
    return attentionItems(ui.run).find((x) => x.agentId === props.agentId && x.kind !== "ready")
  })

  const label = () => {
    const a = agent()
    if (!a) return []
    const t = ui.theme()
    // attention chip first: the thing you need to know about this agent
    const it = attention()
    // paused by conflict prevention: who it waits on says more than "conflict"
    if (a.waitingOn && a.status !== "exited" && (!it || it.kind === "conflict" || it.kind === "stalled")) {
      const on = ui.run.agents.get(a.waitingOn.agentId)?.name ?? "another agent"
      return [{ text: `‖ waiting on ${on}`, fg: t.stateWaiting, bold: true }]
    }
    if (it) {
      const st = attentionGlyph(it.kind)
      const words: Record<string, string> = {
        approval: "needs you",
        question: "question",
        failed: "failed",
        stalled: "stuck?",
        looping: "looping?",
        scope: "out of scope",
        conflict: "conflict",
        merge: "merge failed",
        budget: "budget",
        plan: "plan",
      }
      const word = words[it.kind] ?? it.kind
      return [{ text: `${st.glyph} ${word}`, fg: t[st.token], bold: true }]
    }
    // the role is in the title; the label says what it is doing
    const text = a.label && a.label !== a.role ? a.label : a.role ? "" : (a.label ?? "")
    // a todo list says more than a %: the current entry and the count, after the label
    const todo = a.status === "busy" ? todoSubtitle(a.planEntries) : undefined
    if (todo) return [{ text: clip(text ? `${text} · ${todo}` : todo, Math.max(8, Math.floor(props.width / 2))), fg: t.textMuted }]
    const pct = a.progress !== undefined && a.status === "busy" ? ` ${Math.round(a.progress * 100)}%` : ""
    return text || pct ? [{ text: `${text}${pct}`, fg: t.textMuted }] : []
  }

  return (
    <Frame
      width={props.width}
      height={props.height}
      border={ui.prefs.border}
      borderColor={borderColor()}
      focused={props.focused}
      accent={look()?.color}
      icon={look() ? { text: look()!.glyph, fg: look()!.color, bold: true } : undefined}
      logo={look()?.logo}
      title={
        ui.config.ui.card_header && agent()
          ? cardTemplate(ui.config.ui.card_header, agent()!, ui.run, ui.now(), ui.theme(), { glyph: look()?.glyph, mem: ui.memory() })
          : [
              { text: agent()?.name ?? "?", fg: ui.theme().text, bold: true },
              // its role (and r/o for read-only workers) next to the name
              ...(agent()?.role ? [{ text: ` ${agent()?.role}`, fg: ui.theme().textSubtle }] : []),
              ...(agent()?.access === "read-only" ? [{ text: " r/o", fg: ui.theme().info }] : []),
              // plan mode: read-only until you approve its plan
              ...(agent()?.mode === "plan" ? [{ text: " PLAN", fg: ui.theme().warning, bold: true }] : []),
            ]
      }
      right={label()}
      onMouseDown={() => {
        props.onSelect?.()
      }}
    >
      <box flexGrow={1} overflow="hidden">
        <Txt wrapMode="none" value={toStyled(body(), inner().width, Math.max(0, inner().height - status().length))} />
      </box>
      <box height={status().length}>
        <Txt wrapMode="none" value={toStyled(status(), inner().width, status().length)} />
      </box>
    </Frame>
  )
}

export type { AgentView }
