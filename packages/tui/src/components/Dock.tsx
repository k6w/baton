/**
 * A pane docked into the layout by a layout preset (or filling its main area): a live, read-only
 * view of the inbox, the worker changes, the team timeline, the conflict radar or the team's PLAN.
 * The full, interactive view is still its key away (ctrl+a, ctrl+d, alt+l, alt+r, alt+n).
 */
import { attentionItems, type DockPane as DockKind } from "@batonsh/kernel"
import type { BatonEvent } from "@batonsh/protocol"
import { createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { keyText } from "../keymap.ts"
import { clip, type Line } from "../lines.ts"
import { planDocLines } from "../plan-doc.ts"
import { radarFiles, radarSummary } from "../radar.ts"
import { buildTimeline, layoutTimeline, timelinePoller, viewWindow } from "../timeline.ts"
import { Frame, innerSize } from "../ui/Frame.tsx"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { attentionGlyph } from "./Overlays.tsx"
import { planAuthorColor } from "./PlanDoc.tsx"
import { cellSegs } from "./Timeline.tsx"

const TITLES: Record<DockKind, { icon: string; title: string; key: string }> = {
  inbox: { icon: "⚑", title: "inbox", key: "ctrl+a" },
  changes: { icon: "±", title: "changes", key: "ctrl+d" },
  timeline: { icon: "≡", title: "timeline", key: "alt+l" },
  radar: { icon: "◎", title: "radar", key: "alt+r" },
  plan: { icon: "✎", title: "plan", key: "alt+n" },
}

export function DockPane(props: { kind: DockKind; width: number; height: number }) {
  const ui = useUi()
  const inner = () => innerSize(props.width, props.height, ui.prefs.border, 1, ui.prefs.frame)
  const [events, setEvents] = createSignal<BatonEvent[]>([])

  // the timeline needs the run's events: a replay has them, a live run is asked every few seconds
  onMount(() => {
    if (props.kind !== "timeline" || ui.replay || !ui.client) return
    const client = ui.client
    // only what's new since the last poll (the whole run once)
    const poll = timelinePoller((p) => client.call("events.query", p), setEvents)
    const load = () => poll().catch(() => {})
    void load()
    const timer = setInterval(() => void load(), 3000)
    onCleanup(() => clearInterval(timer))
  })

  const lines = createMemo<Line[]>(() => {
    ui.version()
    const t = ui.theme()
    const { width, height } = inner()
    const muted = (text: string): Line => ({ segs: [{ text: clip(text, width), fg: t.textMuted }] })
    const out: Line[] = []
    switch (props.kind) {
      case "inbox": {
        const items = attentionItems(ui.run)
        if (!items.length) return [muted("Nothing needs you.")]
        for (const it of items) {
          const g = attentionGlyph(it.kind)
          const who = it.agentId ? (ui.run.agents.get(it.agentId)?.name ?? "") : ""
          out.push({
            segs: [
              { text: `${g.glyph} `, fg: t[g.token] },
              { text: clip(it.title, Math.max(0, width - 2 - (who ? who.length + 1 : 0))), fg: t.text },
              ...(who ? [{ text: ` ${who}`, fg: t.textSubtle }] : []),
            ],
          })
          if (it.detail && out.length < height) out.push({ segs: [{ text: `  ${clip(it.detail, width - 2)}`, fg: t.textMuted }] })
        }
        return out
      }
      case "changes": {
        const ws = [...ui.run.workspaces.entries()].filter(([, w]) => w.mode === "worktree")
        if (!ws.length) return [muted("No worker branches yet.")]
        for (const [id, w] of ws) {
          const a = ui.run.agents.get(id)
          const look = agentLook(ui, { adapter: a?.adapter ?? "mock", name: a?.name ?? id })
          const status = w.merge?.status ?? (w.conflicts.length ? "conflict" : w.review?.status === "approve" ? "approved" : w.files.length ? "ready" : "clean")
          const tone =
            status === "merged"
              ? t.success
              : status === "conflict" || status === "failed"
                ? t.error
                : status === "ready" || status === "approved"
                  ? t.accent
                  : t.textMuted
          out.push({
            segs: [
              { text: `${look.glyph} `, fg: look.color },
              { text: clip(a?.name ?? id, Math.max(4, width - 24)), fg: t.text, bold: true },
              { text: `  +${w.added}`, fg: t.success },
              { text: ` -${w.removed}`, fg: t.error },
              { text: `  ${status}`, fg: tone },
            ],
          })
          for (const f of w.files.slice(0, 6))
            out.push({
              segs: [
                { text: `  ${clip(f.path, Math.max(0, width - 14))}`, fg: t.textMuted },
                { text: ` +${f.added}`, fg: t.success },
                { text: ` -${f.removed}`, fg: t.error },
              ],
            })
          if (w.files.length > 6) out.push({ segs: [{ text: `  … ${w.files.length - 6} more`, fg: t.textSubtle }] })
        }
        return out
      }
      case "timeline": {
        const evs = ui.replay ? ui.replay.events.slice(0, ui.replay.index) : events()
        const now = ui.replay ? (evs.at(-1)?.ts ?? 0) : ui.now()
        const tl = buildTimeline(evs, ui.replay ? undefined : now)
        if (!tl.lanes.length) return [muted("The timeline fills in as the team works.")]
        const label = Math.min(12, Math.max(6, Math.floor(width / 5)))
        const w = viewWindow(tl, Math.max(4, width - label), 1, tl.end)
        const grid = layoutTimeline(tl, w, now)
        tl.lanes.forEach((l, i) => {
          out.push({
            segs: [{ text: `${clip(l.name, label - 1).padEnd(label - 1)} `, fg: l.isOrchestrator ? t.primary : t.textMuted }, ...cellSegs(t, grid.lanes[i]!)],
          })
        })
        return out
      }
      case "plan":
        return planDocLines(ui.run.planDoc, { theme: t, width, now: ui.now(), color: planAuthorColor(ui) })
      case "radar": {
        const files = radarFiles(ui.run.workspaces, { skipMerged: true })
        if (!files.length) return [muted("No files touched yet.")]
        const s = radarSummary(files)
        out.push({
          segs: [
            { text: `${s.files} files`, fg: t.text },
            { text: s.contended ? `  ${s.contended} contended` : "", fg: t.warning },
            { text: s.overlap ? `  ${s.overlap} overlap` : "", fg: t.error },
          ],
        })
        const rank = { overlap: 0, contended: 1, owned: 2 } as const
        const hot = [...files].sort((a, b) => rank[a.heat] - rank[b.heat] || a.path.localeCompare(b.path))
        for (const f of hot) {
          const tone = f.heat === "overlap" ? t.error : f.heat === "contended" ? t.warning : t.textMuted
          const who = f.editors.join(", ")
          out.push({
            segs: [
              { text: f.heat === "owned" ? "  " : "◆ ", fg: tone },
              { text: clip(f.path, Math.max(0, width - 4 - Math.min(who.length, 16))), fg: f.heat === "owned" ? t.textMuted : t.text },
              { text: ` ${clip(who, 16)}`, fg: t.textSubtle },
            ],
          })
        }
        return out
      }
    }
  })

  const head = () => TITLES[props.kind]
  return (
    <Frame
      width={props.width}
      height={props.height}
      border={ui.prefs.border}
      borderColor={ui.theme().border}
      accent={ui.theme().accent}
      icon={{ text: head().icon, fg: ui.theme().text, bold: true }}
      title={[{ text: head().title, fg: ui.theme().text, bold: true }]}
      right={[{ text: keyText(head().key), fg: ui.theme().textSubtle }]}
    >
      <box flexGrow={1} overflow="hidden">
        <Txt wrapMode="none" value={toStyled(lines().slice(0, Math.max(0, inner().height)), inner().width, Math.max(0, inner().height))} />
      </box>
    </Frame>
  )
}
