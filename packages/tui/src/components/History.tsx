/** History: past runs of this project — search, rename, pin, resume, export to Markdown. */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { formatCost, formatDuration } from "@batonsh/kernel"
import type { InputRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createMemo, createResource, createSignal, Show } from "solid-js"
import { useUi } from "../context.ts"
import { filterRuns } from "../history-filter.ts"
import { keyString } from "../keymap.ts"
import { clip, type Line } from "../lines.ts"
import { maskText } from "../ui/mask.ts"
import { maskRef } from "../ui/mask-input.ts"
import { segs, toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { ListView, Modal } from "./Overlays.tsx"

function ago(ts: number, now: number): string {
  const d = now - ts
  if (d < 60_000) return "just now"
  if (d < 3600_000) return `${Math.round(d / 60_000)}m ago`
  if (d < 86_400_000) return `${Math.round(d / 3600_000)}h ago`
  return new Date(ts).toLocaleDateString()
}

/**
 * `/` searches (task text, run name, agent names, date), `n` names the selected run, `P` pins it
 * to the top. Names and pins are kept by the daemon (run.meta).
 */
export function HistoryOverlay(props: { onClose: () => void }) {
  const ui = useUi()
  const [sel, setSel] = createSignal(0)
  const [query, setQuery] = createSignal("")
  const [mode, setMode] = createSignal<"list" | "search" | "rename">("list")
  let inputRef: InputRenderable | undefined
  const [all, { refetch }] = createResource(async () => (ui.client ? (await ui.client.call("runs.list", { limit: 50 }).catch(() => ({ runs: [] }))).runs : []))
  const runs = createMemo(() => filterRuns(all() ?? [], query()))
  const current = () => runs()[Math.min(sel(), Math.max(0, runs().length - 1))]
  const act = async <T,>(p: Promise<T> | undefined, ok: (v: T) => string) => {
    if (!p) return
    try {
      ui.toast(ok(await p))
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
  }
  /** Keep the selection on the same run after a reload (pinning moves it). */
  const reload = async (runId: string) => {
    await refetch()
    const i = runs().findIndex((x) => x.runId === runId)
    if (i >= 0) setSel(i)
  }
  const open = (m: "search" | "rename") => setTimeout(() => setMode(m), 0)
  useKeyboard((k) => {
    const n = runs().length
    const ks = keyString(k)
    if (mode() === "rename") {
      if (k.name === "escape") setMode("list")
      return
    }
    if (mode() === "search") {
      if (k.name === "escape") {
        // first esc leaves the field; the filter stays until a second esc clears it
        setMode("list")
        if (!query()) setSel(0)
      } else if (k.name === "down") setSel((s) => (n ? (s + 1) % n : 0))
      else if (k.name === "up") setSel((s) => (n ? (s - 1 + n) % n : 0))
      return
    }
    const r = current()
    if (k.name === "escape") {
      if (query()) {
        setQuery("")
        setSel(0)
      } else props.onClose()
    } else if (k.name === "down" || ks === "j") setSel((s) => (n ? (s + 1) % n : 0))
    else if (k.name === "up" || ks === "k") setSel((s) => (n ? (s - 1 + n) % n : 0))
    else if (ks === "/") open("search")
    else if (!r) return
    else if (k.name === "return" || k.name === "enter" || ks === "r") {
      props.onClose()
      // answered once its conversation is on screen (the open run too: that brings back a lead that is gone)
      void act(ui.client?.call("run.resume", { runId: r.runId }), (v) =>
        v.agents.length ? `resumed ${v.agents.join(", ")}` : `"${clip(r.name ?? r.title, 40)}" is on screen`,
      )
    } else if (ks === "p") {
      props.onClose()
      ui.requestReplay(r.runId)
    } else if (ks === "shift+p") {
      void act(ui.client?.call("run.meta", { runId: r.runId, pinned: !r.pinned }), (v) => {
        void reload(r.runId)
        return v.pinned ? "pinned to the top" : "unpinned"
      })
    } else if (ks === "n") open("rename")
    else if (ks === "e" || ks === "shift+e" || ks === "h") {
      const format = ks === "e" ? "md" : ks === "h" ? "html" : "jsonl"
      void act(ui.client?.call("run.export", { runId: r.runId, format }), (v) => {
        const dir = join(ui.run.projectRoot || process.cwd(), ".baton", "exports")
        mkdirSync(dir, { recursive: true })
        const path = join(dir, `${r.runId}.${format}`)
        // streamer mode: the export is masked like the screen (it gets opened on stream)
        writeFileSync(path, maskText(v.text))
        return `exported ${path}${ui.prefs.streamer ? " (masked: streamer mode)" : ""}`
      })
    }
  })
  const rename = (raw: string) => {
    const r = current()
    setMode("list")
    if (!r) return
    const name = raw.trim()
    if (name === (r.name ?? "")) return
    void act(ui.client?.call("run.meta", { runId: r.runId, name: name || null }), (v) => {
      void reload(r.runId)
      return v.name ? `renamed to "${v.name}"` : "name cleared"
    })
  }
  const detail = createMemo<Line[]>(() => {
    const r = current()
    const t = ui.theme()
    if (!r) return []
    return [
      {
        segs: [
          ...(r.pinned ? [{ text: "◆ ", fg: t.accent }] : []),
          { text: r.name ?? r.title, fg: t.text, bold: true },
          ...(r.name ? [{ text: `  ${clip(r.title, 60)}`, fg: t.textMuted }] : []),
        ],
      },
      {
        segs: [
          { text: `${new Date(r.startedAt).toLocaleString()}`, fg: t.textMuted },
          { text: r.endedAt ? ` · ${formatDuration(r.endedAt - r.startedAt)}` : r.current ? " · running now" : "", fg: t.textMuted },
          ...(r.unfinished ? [{ text: " · ◐ left with its lead up (enter resumes the conversation)", fg: t.accent }] : []),
          {
            text: ` · ${r.agents} agent${r.agents === 1 ? "" : "s"} (${clip((r.agentNames?.length ? r.agentNames : r.adapters).join(", "), 40)})`,
            fg: t.textMuted,
          },
        ],
      },
      {
        segs: [
          { text: `${r.toolCalls} tool calls · `, fg: t.textMuted },
          { text: `+${r.added}`, fg: t.success },
          { text: ` −${r.removed}`, fg: t.error },
          { text: ` · ${r.merged} merge${r.merged === 1 ? "" : "s"} · ${formatCost(r.costUsd)}`, fg: t.textMuted },
        ],
      },
      { segs: [] },
      {
        segs: [
          {
            text: r.current
              ? "this is the current run · p replay · n name · P pin · e markdown · h html · E jsonl"
              : "enter resume (agents restart with their sessions) · p replay · n name · P pin · e md · h html · E jsonl",
            fg: t.textSubtle,
          },
        ],
      },
    ]
  })
  const searchBar = () => {
    const t = ui.theme()
    const total = all()?.length ?? 0
    return segs(
      { text: "/ ", fg: t.primary, bold: true },
      { text: query() || "type / to search task, name, agent, date", fg: query() ? t.text : t.textSubtle },
      { text: query() ? `   ${runs().length} of ${total}` : "", fg: t.textMuted },
    )
  }
  const listH = () => Math.min(12, Math.max(1, runs().length || 1))
  return (
    <Modal
      title="History"
      icon="history"
      width={96}
      height={25}
      hint={
        mode() === "search"
          ? "type to filter · ↑↓ select · enter/esc done"
          : mode() === "rename"
            ? "enter save name (empty clears) · esc cancel"
            : "↑↓ select · / search · enter resume · n name · P pin · e export · esc close"
      }
    >
      <Show
        when={mode() === "search"}
        fallback={
          <Show when={mode() === "rename"} fallback={<Txt wrapMode="none" value={searchBar()} />}>
            <box height={1} flexDirection="row">
              <Txt wrapMode="none" value={segs({ text: "name: ", fg: ui.theme().accent, bold: true })} />
              <input
                ref={(el: InputRenderable) => {
                  inputRef = el
                  el.value = current()?.name ?? ""
                  maskRef(el, () => ui.theme().textSubtle)
                }}
                flexGrow={1}
                focused
                placeholder={current()?.title ?? ""}
                backgroundColor="transparent"
                focusedBackgroundColor="transparent"
                textColor={ui.theme().text}
                focusedTextColor={ui.theme().text}
                placeholderColor={ui.theme().textSubtle}
                onSubmit={((v: unknown) => rename(typeof v === "string" ? v : (inputRef?.value ?? ""))) as never}
              />
            </box>
          </Show>
        }
      >
        <box height={1} flexDirection="row">
          <Txt wrapMode="none" value={segs({ text: "/ ", fg: ui.theme().primary, bold: true })} />
          <input
            ref={(el: InputRenderable) => {
              el.value = query()
              maskRef(el, () => ui.theme().textSubtle)
            }}
            flexGrow={1}
            focused
            placeholder="task, name, agent, date…"
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={ui.theme().text}
            focusedTextColor={ui.theme().text}
            placeholderColor={ui.theme().textSubtle}
            onInput={(v: string) => {
              setQuery(v)
              setSel(0)
            }}
            onSubmit={() => setMode("list")}
          />
        </box>
      </Show>
      <Show
        when={runs().length > 0}
        fallback={
          <Txt
            value={segs({
              text: all.loading ? "loading…" : query() ? `No runs match "${query()}".` : "No runs yet.",
              fg: ui.theme().textMuted,
            })}
          />
        }
      >
        <ListView
          items={runs().map((r) => ({
            label: [
              {
                text: r.current ? "● " : r.pinned ? "◆ " : r.unfinished ? "◐ " : r.continued ? "→ " : "  ",
                fg: r.current ? ui.theme().success : ui.theme().accent,
              },
              { text: ago(r.lastActiveAt ?? r.startedAt, ui.now()).padEnd(12), fg: ui.theme().textMuted },
              { text: clip(r.name ?? r.title, r.continued ? 50 : 52), fg: ui.theme().text },
            ],
            right: `${r.agents}⚇ ${formatCost(r.costUsd)}`,
          }))}
          selected={Math.min(sel(), Math.max(0, runs().length - 1))}
          width={92}
          height={listH()}
        />
        <Txt value={segs({ text: "─".repeat(92), fg: ui.theme().borderSubtle })} />
        <Txt value={toStyled(detail(), 92, 5)} height={5} />
      </Show>
    </Modal>
  )
}
