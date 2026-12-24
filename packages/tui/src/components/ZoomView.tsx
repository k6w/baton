/** Full-size view of one agent with its complete, scrollable history. */

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { collapseEchoes, displayStatus } from "@batonsh/kernel"
import type { ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useRenderer } from "@opentui/solid"
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { agentLook, whoFn } from "../agent-style.ts"
import { copyText } from "../clipboard.ts"
import { useUi } from "../context.ts"
import { enableTreeSitter, highlightVersion } from "../highlight.ts"
import { checkpointSegs, contextGauge, FeedRenderer, identityLines, type Line, type Seg, statusLine } from "../lines.ts"
import { contextPct } from "../models.ts"
import { createScrollback } from "../older.ts"
import { setPsFilter } from "../processes.ts"
import { Frame, innerSize } from "../ui/Frame.tsx"
import { maskText } from "../ui/mask.ts"
import { ScrollLines } from "../ui/ScrollLines.tsx"
import { segs, toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { foldWaits, hasLiveWait } from "../waits.ts"
import { findMatches, highlight, lineText } from "../zoom-text.ts"

/** Rows an expanded diff or output shows at first; enter on the call shows all of it. */
const LONG = 400

export function ZoomView(props: { agentId: string; width: number; height: number }) {
  const ui = useUi()
  const ver = createMemo(() => {
    ui.version()
    return ui.run.agentVersions.get(props.agentId) ?? 0
  })
  const agent = createMemo(() => {
    ver()
    const a = ui.run.agents.get(props.agentId)
    return a ? { ...a } : undefined
  })
  const look = createMemo(() => (agent() ? agentLook(ui, agent()!) : undefined))
  const inner = () => innerSize(props.width, props.height, ui.prefs.border, 1, ui.prefs.frame)
  const syntax = () => ui.prefs.syntax !== false
  // tree-sitter refines ts/js code blocks once its worker answers (not under test: no worker)
  const [hlVer, setHlVer] = createSignal(highlightVersion())
  onMount(() => {
    if (process.env.NODE_ENV === "test" || !syntax()) return
    onCleanup(enableTreeSitter(() => setHlVer(highlightVersion())))
  })
  const verbose = () => ui.prefs.verbose === true
  // tool calls are collapsed to one row; enter expands the selected one, e all of them
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
  const [full, setFull] = createSignal<ReadonlySet<string>>(new Set())
  const [allOpen, setAllOpen] = createSignal(false)
  const [selected, setSelected] = createSignal<string | undefined>()
  const back = createScrollback(ui, () => props.agentId)
  const items = createMemo(() => {
    ver()
    return back.recent(foldWaits(collapseEchoes(back.feed()), verbose(), agent()?.status === "busy"))
  })
  /** Tool calls the cursor can visit (the TodoWrite call is drawn as its todo list). */
  const tools = createMemo(() =>
    items()
      .filter((it) => it.kind === "tool" && !(it.name === "TodoWrite" && !it.parentId))
      .map((it) => it.id),
  )
  const renderer = new FeedRenderer()
  let starts = new Map<string, number>()
  const rendered = createMemo(() => {
    const a = agent()
    const l = look()
    if (!a || !l) return { lines: [] as Line[], headLen: 0 }
    const t = ui.theme()
    const head = identityLines(a, { theme: t, glyph: l.glyph, fields: ["version", "model", "dir", "approval", "role", "session"], home: ui.home })
    const open = allOpen()
    const exp = expanded()
    const sel = selected()
    const width = inner().width - 2
    const ctx = {
      theme: t,
      width,
      look: l.look,
      showThoughts: true,
      markdown: ui.prefs.markdown,
      syntax: syntax(),
      codeVersion: hlVer(),
      verbose: verbose(),
      now: hasLiveWait(items()) ? ui.now() : undefined,
      collapsible: true,
      expanded: open ? { has: () => true } : exp,
      full: full(),
      verboseKey: ui.keymap.keysFor("view.verbose")[0] ?? "ctrl+o",
      maxDiffLines: LONG,
      maxOutputLines: LONG,
      who: whoFn(ui),
      me: ui.me,
    }
    const ctxKey = `${t.name}|${t.background}|${width}|${l.look}|${ui.prefs.markdown}|${ctx.syntax}|${ctx.verbose}|${open}`
    const blank: Seg = { text: " " }
    const cursor: Seg = { text: "▌", fg: l.color ?? t.accent }
    const feed = renderer.render(items(), ctx, ctxKey, (it) => (it.id === sel ? cursor : blank))
    // who this is, once; above older messages a line says there are more
    const above = back.topLine(ui)
    const headLen = head.length + 1 + above.length
    starts = feed.starts
    return { lines: [...head, { segs: [{ text: "" }] }, ...above, ...feed.lines], headLen }
  })
  const lines = () => rendered().lines
  const scrollToTool = (id: string) => {
    const at = starts.get(id)
    if (at === undefined || !scroll) return
    scroll.stickyScroll = false
    scroll.scrollTo(Math.max(0, rendered().headLen + at - 2))
  }
  const moveTool = (dir: 1 | -1) => {
    const ids = tools()
    if (!ids.length) return
    const cur = selected()
    const i = cur ? ids.indexOf(cur) : -1
    // nothing selected yet: start at the newest call (where the view usually is)
    if (i === 0 && dir < 0) back.more()
    const next = i < 0 ? ids.length - 1 : Math.max(0, Math.min(ids.length - 1, i + dir))
    const id = ids[next] as string
    setSelected(id)
    queueMicrotask(() => scrollToTool(id))
  }
  /** More rows than an expanded call shows at first. */
  const isLong = (id: string) => {
    const it = items().find((x) => x.id === id)
    return it?.kind === "tool" && (it.diffs.reduce((n, d) => n + d.lines.length, 0) > LONG || (it.output?.split("\n").length ?? 0) > LONG)
  }
  const toggleTool = () => {
    const ids = tools()
    const sel = selected()
    const id = sel && ids.includes(sel) ? sel : ids[ids.length - 1]
    if (!id) return
    setSelected(id)
    const isOpen = allOpen() || expanded().has(id)
    if (isOpen && !full().has(id) && isLong(id)) {
      setFull(new Set(full()).add(id))
      return
    }
    if (full().has(id)) setFull(new Set([...full()].filter((x) => x !== id)))
    if (allOpen()) {
      // leaving "all expanded": keep everything but this one open
      setAllOpen(false)
      setExpanded(new Set(ids.filter((x) => x !== id)))
    } else {
      const s = new Set(expanded())
      if (s.has(id)) s.delete(id)
      else s.add(id)
      setExpanded(s)
    }
    queueMicrotask(() => scrollToTool(id))
  }
  const status = () => {
    const a = agent()
    const l = look()
    if (!a || !l) return []
    const frames = ui.spinnerFrames()
    return [
      statusLine(a, {
        theme: ui.theme(),
        look: l.look,
        frame: frames[ui.frame() % frames.length] ?? "·",
        verbs: ui.verbs,
        now: ui.now(),
        shown: displayStatus(ui.run, a.agentId),
        stallMs: ui.config.watchdog.stall_s * 1000,
        shimmer: ui.prefs.animations,
      }),
    ]
  }
  const usage = () => {
    const a = agent()
    const t = ui.theme()
    if (!a) return []
    return [
      { text: `${a.toolCalls} calls`, fg: t.textMuted },
      { text: " · ", fg: t.textSubtle },
      { text: `+${a.diff.added} -${a.diff.removed}`, fg: t.textMuted },
      { text: " · ", fg: t.textSubtle },
      { text: `$${a.usage.costUsd.toFixed(2)}`, fg: t.textMuted },
      ...(a.usage.contextTokens !== undefined || a.usage.contextPct !== undefined
        ? [{ text: " · ", fg: t.textSubtle }, ...contextGauge(contextPct(a), t)]
        : []),
      ...(a.checkpoint ? [{ text: " · ", fg: t.textSubtle }, ...checkpointSegs(a.checkpoint, ui.now(), t)] : []),
      { text: "  esc to close", fg: t.textSubtle },
    ]
  }
  let scroll: ScrollBoxRenderable | undefined
  const cliRenderer = useRenderer()
  const [searching, setSearchingSig] = createSignal(false)
  const setSearching = (v: boolean) => {
    setSearchingSig(v)
    ui.setCapturing(v)
  }
  const [query, setQuery] = createSignal("")
  const [hit, setHit] = createSignal(0)
  const matches = createMemo(() => findMatches(lines(), query()))
  const shown = createMemo(() => {
    const q = query()
    if (!q) return lines()
    const t = ui.theme()
    const cur = matches()[hit()]
    return lines().map((l, i) => (i === cur ? highlight(l, q, { fg: t.background, bg: t.warning }) : highlight(l, q, { fg: t.text, bg: t.selection })))
  })
  const jump = (i: number) => {
    const m = matches()
    if (!m.length || !scroll) return
    const idx = ((i % m.length) + m.length) % m.length
    setHit(idx)
    scroll.stickyScroll = false
    scroll.scrollTo(Math.max(0, (m[idx] as number) - 3))
  }
  const transcript = () => {
    back.all()
    return lines().map(lineText).join("\n")
  }
  const lastMessage = () => {
    const items = ui.run.feed(props.agentId).items
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!
      if (it.kind === "message" && it.role === "assistant" && it.text.trim()) return it.text
    }
    return ""
  }
  // keymap-driven actions (rebindable: zoom.search, zoom.copy, …)
  ui.setZoomAction((id) => {
    switch (id) {
      case "zoom.search":
        back.all()
        setTimeout(() => setSearching(true), 0)
        break
      case "zoom.next":
        jump(hit() + 1)
        break
      case "zoom.prev":
        jump(hit() - 1)
        break
      case "zoom.top":
        if (scroll) {
          scroll.stickyScroll = false
          scroll.scrollTo(0)
          // the very start of the conversation: read what isn't here yet
          void back.toStart().then(() => setTimeout(() => !scroll?.stickyScroll && scroll?.scrollTo(0), 50))
        }
        break
      case "zoom.bottom":
        if (scroll) {
          scroll.scrollTo(Number.MAX_SAFE_INTEGER)
          scroll.stickyScroll = true
        }
        break
      case "zoom.copy": {
        const text = lastMessage()
        if (!text) {
          ui.toast("no message to copy", "warn")
          break
        }
        ui.toast(`copied the last message via ${copyText(cliRenderer, text)}`)
        break
      }
      case "zoom.processes": {
        const name = ui.run.agents.get(props.agentId)?.name
        setPsFilter(name)
        ui.setOverlay("ps")
        break
      }
      case "zoom.copyAll":
        ui.toast(`copied the transcript via ${copyText(cliRenderer, transcript())}`)
        break
      case "zoom.nextTool":
        moveTool(1)
        break
      case "zoom.prevTool":
        moveTool(-1)
        break
      case "zoom.toggleTool":
        toggleTool()
        break
      case "zoom.expandAll":
        setExpanded(new Set<string>())
        setAllOpen(!allOpen())
        ui.toast(allOpen() ? "every tool call expanded" : "tool calls collapsed")
        break
      case "zoom.save": {
        const a = agent()
        const dir = join(ui.run.projectRoot || process.cwd(), ".baton", "transcripts")
        mkdirSync(dir, { recursive: true })
        const path = join(dir, `${a?.name ?? "agent"}-${new Date().toISOString().replace(/[:.]/g, "-")}.md`)
        // streamer mode: masked like the screen
        writeFileSync(path, maskText(`# ${a?.name ?? "agent"}${a?.label ? ` — ${a.label}` : ""}\n\n\`\`\`\n${transcript()}\n\`\`\`\n`))
        ui.toast(`saved ${path}`)
        break
      }
    }
  })
  onCleanup(() => {
    ui.setZoomAction(undefined)
    ui.setCapturing(false)
  })
  useKeyboard((k) => {
    if (searching() && k.name === "escape") {
      setSearching(false)
      setQuery("")
    }
  })
  return (
    <Frame
      width={props.width}
      height={props.height}
      border={ui.prefs.border}
      borderColor={ui.theme().focus}
      focused
      accent={look()?.color}
      icon={look() ? { text: look()!.glyph, fg: look()!.color, bold: true } : undefined}
      logo={look()?.logo}
      title={[
        { text: agent()?.name ?? "?", fg: ui.theme().text, bold: true },
        { text: agent()?.label ? ` · ${agent()!.label}` : "", fg: ui.theme().textMuted },
        { text: verbose() ? " · verbose" : "", fg: ui.theme().accent },
      ]}
      right={usage()}
    >
      <ScrollLines
        ref={(r) => {
          scroll = r
        }}
        height={Math.max(1, inner().height - 1)}
        focused={ui.overlay() === null && !searching() && ui.zoomed() === props.agentId}
        lines={shown()}
        width={inner().width - 1}
        onNearTop={back.more}
        onFollow={back.following}
      />
      <Show
        when={searching()}
        fallback={
          <box height={1} flexShrink={0}>
            <Txt height={1} value={toStyled(status(), inner().width, 1)} />
          </box>
        }
      >
        <box height={1} flexShrink={0} flexDirection="row">
          <Txt value={segs({ text: "/ ", fg: ui.theme().primary, bold: true })} />
          <input
            flexGrow={1}
            focused
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={ui.theme().text}
            focusedTextColor={ui.theme().text}
            placeholder="search this agent's history · enter next · esc close"
            onInput={(v: string) => {
              setQuery(v)
              setHit(0)
              queueMicrotask(() => jump(0))
            }}
            onSubmit={(() => jump(hit() + 1)) as never}
          />
          <Txt value={segs({ text: query() ? ` ${matches().length ? hit() + 1 : 0}/${matches().length}` : "", fg: ui.theme().textMuted })} />
        </box>
      </Show>
    </Frame>
  )
}
