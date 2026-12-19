/**
 * Peek: look at one agent's latest activity and answer it without leaving the grid.
 * Pending approval → a/A/d/D answer it; otherwise type a reply (sent to that agent, injected
 * into its current turn when the agent supports steering).
 */
import { alwaysAllowRule, collapseEchoes, displayStatus, formatRule } from "@batonsh/kernel"
import type { KeyEvent, TextareaRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, Show } from "solid-js"
import { agentLook, whoFn } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { composerConfig, HistoryCursor, historyFor } from "../input-history.ts"
import { keyString } from "../keymap.ts"
import { type Line, renderFeed, statusLine, workspaceLine } from "../lines.ts"
import { pendingSends, sentLines } from "../outbox.ts"
import { PasteStore } from "../paste.ts"
import { MessageInput, setMessage } from "../ui/MessageInput.tsx"
import { segs, toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { foldWaits, hasLiveWait } from "../waits.ts"
import { alwaysRuleLines, Modal } from "./Overlays.tsx"

export function PeekOverlay(props: { agentId: string; onClose: () => void; onZoom: () => void; onDiff: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const W = () => Math.min(110, dims().width - 4)
  const H = () => Math.min(32, dims().height - 2)
  const agent = createMemo(() => {
    ui.version()
    const a = ui.run.agents.get(props.agentId)
    return a ? { ...a } : undefined
  })
  const approval = createMemo(() => {
    ui.version()
    return [...ui.run.approvals.values()].find((p) => p.agentId === props.agentId)
  })
  const [replying, setReplying] = createSignal(!approval())
  let inputRef: TextareaRenderable | undefined
  const [replyRows, setReplyRows] = createSignal(1)
  // the same saved history as the orchestrator input, and paste chips
  const cfg = () => composerConfig(ui.config.ui)
  const root = () => ui.run.projectRoot || process.cwd()
  const history = () => historyFor(root(), { size: cfg().historySize, scope: cfg().historyScope })
  const cursor = new HistoryCursor(history)
  const paste = new PasteStore(root())
  const browse = (key: KeyEvent) => {
    if ((key.name !== "up" && key.name !== "down") || key.meta || !inputRef) return
    const cur = inputRef.visualCursor
    const rows = inputRef.virtualLineCount ?? 1
    if (key.name === "up" && cur && cur.visualRow > 0) return
    if (key.name === "down" && cur && cur.visualRow < rows - 1) return
    const v = key.name === "up" ? cursor.up(inputRef.plainText) : cursor.down()
    if (v === undefined) return
    key.preventDefault()
    setMessage(inputRef, v)
  }
  /** rows left for the feed: the modal chrome + footer take 8, the reply line(s) the rest */
  const feedH = () => H() - 8 - (replying() ? replyRows() : 1)

  const answer = async (kind: "allow_once" | "allow_always" | "reject_once" | "reject_always") => {
    const p = approval()
    if (!p || !ui.client) return
    const opt = p.options.find((o) => o.kind === kind) ?? p.options.find((o) => o.kind.startsWith(kind.split("_")[0]!))
    try {
      await ui.client.respond(p.agentId, p.requestId, opt?.optionId ?? null)
      ui.toast(`${kind.startsWith("allow") ? "allowed" : "denied"}: ${p.title}`)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
  }

  /** A on a rule broader than the request: asked once (this request id); the next A saves it. */
  const [confirming, setConfirming] = createSignal<string>()
  const always = () => {
    const p = approval()
    if (!p) return
    const { rule, broader } = alwaysAllowRule(p)
    if (rule && broader && confirming() !== p.requestId) {
      setConfirming(p.requestId)
      ui.toast(`A again to save "${formatRule(rule).replace(/\s+/g, " ")}" — it allows more than this request`, "warn")
      return
    }
    setConfirming(undefined)
    void answer("allow_always")
  }

  useKeyboard((k) => {
    const ks = keyString(k)
    if (k.name === "escape") {
      if (replying() && approval()) setReplying(false)
      else props.onClose()
      return
    }
    if (replying()) return
    if (ks === "a" || ks === "y") void answer("allow_once")
    else if (ks === "shift+a") always()
    else if (ks === "d" || ks === "n") void answer("reject_once")
    else if (ks === "shift+d") void answer("reject_always")
    // open on the next tick so the "r" itself doesn't land in the freshly focused input
    else if (ks === "r" || k.name === "tab") setTimeout(() => setReplying(true), 0)
    else if (ks === "z") props.onZoom()
    else if (ks === "x") void ui.client?.interrupt(props.agentId).then(() => ui.toast("interrupted"))
    else if (ks === "v") props.onDiff()
  })

  const lines = createMemo<Line[]>(() => {
    ui.version()
    const a = agent()
    if (!a) return []
    const look = agentLook(ui, a)
    const width = W() - 4
    const height = feedH()
    const folded = foldWaits(collapseEchoes(ui.run.feed(props.agentId).items.slice(-200)), ui.prefs.verbose === true, a.status === "busy")
    const feed = renderFeed(folded.slice(-80), {
      theme: ui.theme(),
      width,
      look: look.look,
      showThoughts: ui.prefs.show_thoughts,
      markdown: ui.prefs.markdown,
      maxDiffLines: 8,
      maxOutputLines: 6,
      who: whoFn(ui),
      me: ui.me,
      rawWaits: ui.prefs.verbose === true,
      now: hasLiveWait(folded) ? ui.now() : undefined,
    })
    // what I said that it hasn't read yet sits under its feed, marked, until it has
    const mine = pendingSends(ui.run).filter((v) => v.input.agentId === props.agentId)
    for (const v of mine) feed.push(...sentLines({ ...v, to: undefined }, width, ui.theme(), { me: ui.me }))
    return feed.slice(-height)
  })

  const footer = createMemo<Line[]>(() => {
    ui.version()
    const a = agent()
    if (!a) return []
    const t = ui.theme()
    const look = agentLook(ui, a)
    const frames = ui.spinnerFrames()
    const out: Line[] = [
      statusLine(a, {
        theme: t,
        look: look.look,
        frame: frames[ui.frame() % frames.length] ?? "·",
        verbs: ui.verbs,
        now: ui.now(),
        shown: displayStatus(ui.run, a.agentId),
      }),
    ]
    const ws = workspaceLine(ui.run.workspaces.get(props.agentId), { theme: t, width: W() - 4, who: whoFn(ui) })
    if (ws) out.push(ws)
    const p = approval()
    if (p)
      out.push({
        segs: [
          { text: "? ", fg: t.warning, bold: true },
          { text: p.title, fg: t.warning, bold: true },
          { text: "   a allow · A always · d deny · D never", fg: t.textMuted },
        ],
      })
    if (p) for (const l of alwaysRuleLines(p, confirming() === p.requestId ? "A" : undefined, t, "A")) out.push({ segs: l })
    return out
  })

  const title = () => {
    const a = agent()
    return a ? `${agentLook(ui, a).glyph} ${a.name}${a.label ? ` · ${a.label}` : ""}` : "agent"
  }

  return (
    <Modal
      title={title()}
      icon="peek"
      width={W()}
      height={H()}
      hint={replying() ? "enter send · shift+enter newline · esc back" : "r reply · z zoom · v diff · x interrupt · esc close"}
    >
      <Txt value={toStyled(lines(), W() - 4, feedH())} height={feedH()} />
      <Txt value={segs({ text: "─".repeat(Math.max(0, W() - 4)), fg: ui.theme().borderSubtle })} />
      <Txt value={toStyled(footer(), W() - 4, 3)} height={3} />
      <Show when={replying()} fallback={<Txt value={segs({ text: approval() ? "r to reply instead" : "r to reply", fg: ui.theme().textSubtle })} />}>
        <box height={replyRows()} flexDirection="row">
          <Txt value={segs({ text: "❯ ", fg: ui.theme().primary, bold: true })} />
          <MessageInput
            ref={(r) => {
              inputRef = r
            }}
            cols={W() - 6}
            onRows={setReplyRows}
            focused
            placeholder={`message ${agent()?.name ?? "agent"} · read at its next step when it is busy · shift+enter newline`}
            onKeyDown={browse}
            paste={paste}
            collapseLines={cfg().pasteCollapseLines}
            root={root()}
            onSubmit={(v) => {
              const text = paste.expand(v.trim())
              const a = agent()
              if (!text || !a || !ui.client) return
              history().add(text)
              cursor.reset()
              paste.prune("")
              setMessage(inputRef, "")
              void ui.client.submit(`@${a.name} ${text}`).then(
                () => ui.toast(`sent to ${a.name}`),
                (e: unknown) => ui.toast(e instanceof Error ? e.message : String(e), "error"),
              )
            }}
          />
        </box>
      </Show>
    </Modal>
  )
}
