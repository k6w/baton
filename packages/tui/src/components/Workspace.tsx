/** Workspace overlays: Changes (per-worker branches), Diff viewer, Task plan. */

import type { WorkspaceView } from "@batonsh/kernel"
import {
  formatReviewBlock,
  type PatchHunk,
  type ReviewComment,
  type ReviewQuote,
  reviewAddressed,
  reviewDiffLines,
  reviewLocation,
  splitPatch,
} from "@batonsh/protocol"
import type { InputRenderable, ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createResource, createSignal, on, Show } from "solid-js"
import { agentLook, whoFn } from "../agent-style.ts"
import { useUi } from "../context.ts"
import { keyString } from "../keymap.ts"
import { clip, type Line, type Seg, width } from "../lines.ts"
import { maskRef } from "../ui/mask-input.ts"
import { segs, toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { pairChangedLines, type WordSpan, wordDiff } from "../word-diff.ts"
import { ListView, Modal } from "./Overlays.tsx"

async function act<T>(ui: ReturnType<typeof useUi>, p: Promise<T> | undefined, ok: (v: T) => string | undefined) {
  if (!p) return
  try {
    const msg = ok(await p)
    if (msg) ui.toast(msg)
  } catch (e) {
    ui.toast(e instanceof Error ? e.message : String(e), "error")
  }
}

export function ChangesOverlay(props: { onClose: () => void }) {
  const ui = useUi()
  const [sel, setSel] = createSignal(0)
  const rows = createMemo(() => {
    ui.version()
    return [...ui.run.workspaces.entries()]
      .filter(([, w]) => w.mode === "worktree")
      .map(([agentId, w]) => ({ agentId, w, agent: ui.run.agents.get(agentId) }))
      .filter((r) => r.agent)
      .sort((a, b) => b.w.files.length - a.w.files.length)
  })
  const current = () => rows()[Math.min(sel(), rows().length - 1)]
  useKeyboard((k) => {
    const n = rows().length
    const ks = keyString(k)
    const cur = current()
    if (k.name === "escape" || ks === "q") props.onClose()
    else if (k.name === "down" || ks === "j") setSel((s) => (n ? (s + 1) % n : 0))
    else if (k.name === "up" || ks === "k") setSel((s) => (n ? (s - 1 + n) % n : 0))
    else if (!cur) return
    else if (k.name === "return" || k.name === "enter" || ks === "v") {
      ui.setDiffAgent(cur.agentId)
      ui.setOverlay("diff")
    } else if (ks === "m")
      void act(ui, ui.client?.call("workspace.merge", { agentId: cur.agentId }), (r) =>
        r.status === "merged"
          ? `merged ${cur.agent!.name}: ${r.files.length} file(s)`
          : r.status === "empty"
            ? "nothing to merge"
            : `${r.status}: ${r.detail ?? ""}`,
      )
    else if (ks === "s")
      void act(ui, ui.client?.call("workspace.sync", { agentId: cur.agentId }), (r) =>
        r.clean ? `${cur.agent!.name} is up to date` : `conflicts in ${r.conflicts.join(", ")} — agent asked to resolve`,
      )
    else if (ks === "r") void act(ui, ui.client?.call("review.request", { agentId: cur.agentId }), (r) => `${r.reviewer} is reviewing ${cur.agent!.name}`)
    else if (ks === "u") void act(ui, ui.client?.submit(`/undo ${cur.agent!.name}`), (r) => r.output)
  })
  const detail = createMemo<Line[]>(() => {
    const t = ui.theme()
    const cur = current()
    if (!cur) return [{ segs: [{ text: "No worker worktrees yet — workers get one when they start.", fg: t.textMuted }] }]
    const out: Line[] = []
    out.push({
      segs: [
        { text: cur.w.branch ?? "", fg: t.accent },
        { text: `  ${cur.w.path}`, fg: t.textSubtle },
      ],
    })
    for (const f of cur.w.files.slice(0, 8))
      out.push({
        segs: [
          { text: `  ${f.path}  `, fg: t.text },
          { text: `+${f.added}`, fg: t.success },
          { text: ` −${f.removed}`, fg: t.error },
        ],
      })
    if (cur.w.files.length > 8) out.push({ segs: [{ text: `  … ${cur.w.files.length - 8} more`, fg: t.textMuted }] })
    for (const c of cur.w.conflicts)
      out.push({
        segs: [{ text: `▲ ${c.kind === "lease" ? "claimed by" : "conflicts with"} ${whoFn(ui)(c.with).name}: ${c.files.join(", ")}`, fg: t.warning }],
      })
    if (cur.w.review?.notes) out.push({ segs: [{ text: `review: ${cur.w.review.notes.split("\n")[0]}`, fg: t.textMuted }] })
    if (cur.w.merge?.detail && cur.w.merge.status !== "merged") out.push({ segs: [{ text: cur.w.merge.detail.split("\n")[0] ?? "", fg: t.error }] })
    return out
  })
  const status = (w: WorkspaceView): string => {
    if (w.conflicts.length) return "▲ conflict"
    if (w.merge?.status === "verifying" || w.merge?.status === "queued") return "◐ merging"
    if (w.merge?.status === "failed" || w.merge?.status === "conflict") return "✗ merge failed"
    if (w.review?.status === "approve") return "✓ approved"
    if (w.review?.status === "changes_requested") return "changes requested"
    if (w.review?.status === "requested") return "◐ in review"
    if (!w.files.length && w.merge?.status === "merged") return "✓ merged"
    return w.files.length ? "unmerged" : "clean"
  }
  return (
    <Modal title="Changes" icon="changes" width={96} height={26} hint="enter diff · m merge · u undo merge · s sync · r review · esc close">
      <ListView
        items={rows().map((r) => {
          const look = agentLook(ui, r.agent!)
          return {
            label: [
              { text: `${look.glyph} `, fg: look.color },
              { text: r.agent!.name.padEnd(14), fg: ui.theme().text },
              { text: `${String(r.w.files.length).padStart(3)} ${r.w.files.length === 1 ? "file " : "files"} `, fg: ui.theme().textMuted },
              { text: `+${r.w.added}`.padStart(6), fg: ui.theme().success },
              { text: ` −${r.w.removed}`.padEnd(7), fg: ui.theme().error },
            ],
            right: status(r.w),
          }
        })}
        selected={sel()}
        width={92}
        height={Math.max(1, Math.min(10, rows().length || 1))}
      />
      <Txt wrapMode="none" value={segs({ text: "─".repeat(92), fg: ui.theme().borderSubtle })} />
      <Txt wrapMode="none" height={12} value={toStyled(detail(), 92, 12)} />
    </Modal>
  )
}

interface DiffRow {
  line: Line
  /** Commentable target (diff lines only). */
  target?: { path: string; kind: "add" | "del" | "ctx"; n: number; text: string }
  /** The hunk this row belongs to (for accept / reject). */
  hunk?: { path: string; index: number; lines: string[]; key: string }
  /** Comment ids shown on this row (thread rows), for resolving. */
  comments?: string[]
}

/** Display rows of one hunk: kind, text and line number (new side; old side for removals). */
function hunkLines(h: PatchHunk): { kind: "add" | "del" | "ctx"; text: string; n: number }[] {
  const out: { kind: "add" | "del" | "ctx"; text: string; n: number }[] = []
  let o = h.oldStart
  let nn = h.newStart
  for (const raw of h.lines) {
    const c = raw[0]
    if (c === "\\") continue
    if (c === "+") out.push({ kind: "add", text: raw.slice(1), n: nn++ })
    else if (c === "-") out.push({ kind: "del", text: raw.slice(1), n: o++ })
    else {
      out.push({ kind: "ctx", text: raw.slice(1), n: nn })
      o++
      nn++
    }
  }
  return out
}

/** Word spans of a diff line as segments, clipped to `max` columns; changed words get `strong` as background. */
function wordSegs(spans: WordSpan[], max: number, fg: string, bg: string | undefined, strong: string | undefined): Seg[] {
  const out: Seg[] = []
  let used = 0
  for (const sp of spans) {
    const room = max - used
    if (room <= 0) break
    const text = clip(sp.text, room)
    out.push(sp.changed ? { text, fg, bg: strong ?? bg, bold: true, underline: !strong } : { text, fg, bg })
    used += width(text)
    if (text !== sp.text) break
  }
  return out
}

/** Rows (indexes) of a selection from `anchor` to `cursor`: diff lines of the anchor's file only. */
export function selectedRows(rows: readonly { target?: { path: string } }[], anchor: number | null, cursor: number): number[] {
  const at = rows[cursor]?.target
  if (anchor === null || anchor === cursor) return at ? [cursor] : []
  const path = rows[anchor]?.target?.path ?? at?.path
  const out: number[] = []
  for (let i = Math.min(anchor, cursor); i <= Math.max(anchor, cursor); i++) if (rows[i]?.target && rows[i]?.target?.path === path) out.push(i)
  return out
}

let commentSeq = 0

/**
 * Diff review: cursor over the diff (j/k, [ ] by hunk; shift+↑/↓ selects a range), `c` comments
 * on the line or range, `C` sends every pending comment (plus an optional overall note) to the
 * worker as one steering message, `r` resolves the comments on a line, `a` accepts the hunk
 * under the cursor, `x` rejects it (reverse-applied in the worker's worktree), `m` merges.
 * Comments render inline under their line and stay (per worker) until resolved: sent ones show
 * who they went to, and "addressed?" once the worker's diff changes those lines.
 */
export function DiffOverlay(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const agentId = ui.diffAgent()
  const name = agentId ? (ui.run.agents.get(agentId)?.name ?? "agent") : "agent"
  const [patch, { refetch }] = createResource(async () => (agentId && ui.client ? (await ui.client.call("workspace.diff", { agentId })).patch : ""))
  const [cursor, setCursor] = createSignal(0)
  const [anchor, setAnchor] = createSignal<number | null>(null)
  const comments = () => (agentId ? (ui.reviewComments().get(agentId) ?? []) : [])
  const setComments = (f: (cs: readonly ReviewComment[]) => readonly ReviewComment[]) => agentId && ui.setReviewComments(agentId, f)
  const pending = () => comments().filter((c) => !c.sentTo)
  const [accepted, setAccepted] = createSignal<ReadonlySet<string>>(new Set())
  /** What the input line edits: a comment on these lines, or the overall note before sending. */
  const [editing, setEditing] = createSignal<{ kind: "comment"; path: string; lines: ReviewQuote[] } | { kind: "note" } | null>(null)
  let busy = false
  let scroll: ScrollBoxRenderable | undefined
  let inputRef: InputRenderable | undefined
  const w = () => Math.max(40, dims().width - 4)
  const viewH = () => dims().height - 2 - 4

  // the worker keeps working: reload the diff when its worktree's stats change or its turn ends
  // (an edit that keeps the line counts only shows in the stats once the worker is done)
  const wsKey = createMemo(() => {
    ui.version()
    const ws = agentId ? ui.run.workspaces.get(agentId) : undefined
    const status = agentId ? (ui.run.agents.get(agentId)?.status ?? "") : ""
    return ws ? `${status}|${ws.added}/${ws.removed}/${ws.files.map((f) => `${f.path}:${f.added}:${f.removed}`).join(",")}` : ""
  })
  createEffect(on(wsKey, () => void refetch(), { defer: true }))

  /** The current diff's lines, for telling which sent comments the worker has since changed. */
  const nowLines = createMemo(() => reviewDiffLines(patch.latest ?? ""))
  const addressed = (c: ReviewComment) => !!c.sentTo && c.base !== undefined && c.base !== (patch.latest ?? "") && reviewAddressed(c, nowLines())

  const threadRows = (cs: readonly ReviewComment[], indent: number, room: number, hunk?: DiffRow["hunk"]): DiffRow[] => {
    const t = ui.theme()
    const out: DiffRow[] = []
    for (const c of cs) {
      const range = c.lines.length > 1 ? `${reviewLocation(c).split(":").pop()} ` : ""
      const state: Seg[] = !c.sentTo
        ? [{ text: "  pending", fg: t.textMuted }]
        : [{ text: `  sent → ${c.sentTo}`, fg: t.info }, ...(addressed(c) ? [{ text: " · addressed? r resolves", fg: t.success, bold: true }] : [])]
      const head = `${" ".repeat(indent)}┃ ✎ ${range}`
      const lines = c.text.split("\n")
      lines.forEach((l, i) => {
        out.push({
          hunk,
          comments: [c.id],
          line: {
            segs: [
              { text: i === 0 ? head : `${" ".repeat(indent)}┃   `, fg: c.sentTo ? t.info : t.accent },
              { text: clip(l, Math.max(8, room - width(head) - 40)), fg: t.text, bold: !c.sentTo },
              ...(i === lines.length - 1 ? state : []),
            ],
          },
        })
      })
    }
    return out
  }

  const rows = createMemo<DiffRow[]>((prev) => {
    const t = ui.theme()
    // a reload keeps the old rows on screen until the new patch arrives
    if (patch.loading) return prev?.some((r) => r.target) ? prev : [{ line: { segs: [{ text: "loading diff…", fg: t.textMuted }] } }]
    const p = patch()
    const all = comments()
    if (!p?.trim() && !all.length)
      return [
        { line: { segs: [{ text: `Nothing to review from ${name}.`, fg: t.text, bold: true }] } },
        { line: { segs: [{ text: "Its worktree matches what you have, or everything is merged already.", fg: t.textMuted }] } },
      ]
    const out: DiffRow[] = []
    const width = w() - 4
    const strongAdd = t.diffAddedWord
    const strongDel = t.diffRemovedWord
    // each comment hangs under the last line it quotes, where that line still is
    const last = (c: ReviewComment) => c.lines[c.lines.length - 1]
    const placed = new Set<string>()
    for (const f of splitPatch(p ?? "")) {
      const path = f.path ?? "?"
      const body = f.hunks.flatMap((h) => h.lines)
      const added = body.filter((l) => l[0] === "+").length
      const removed = body.filter((l) => l[0] === "-").length
      out.push({
        line: {
          segs: [
            { text: "▸ ", fg: t.accent },
            { text: path, fg: t.text, bold: true },
            { text: `  +${added}`, fg: t.success },
            { text: ` −${removed}`, fg: t.error },
            ...(f.hunks.length ? [] : [{ text: "  (binary or mode change)", fg: t.textMuted }]),
          ],
        },
      })
      const numW = Math.max(3, String(Math.max(0, ...f.hunks.map((h) => Math.max(h.oldStart, h.newStart) + h.lines.length))).length)
      f.hunks.forEach((h, index) => {
        const key = `${path}\n${h.lines.join("\n")}`
        const hunk = { path, index, lines: h.lines, key }
        out.push({
          hunk,
          line: {
            segs: [
              { text: `${" ".repeat(numW)}   `, fg: t.diffLineNumber },
              { text: clip(h.header, width - numW - 16), fg: t.textSubtle },
              ...(accepted().has(key) ? [{ text: "  ✓ accepted", fg: t.success }] : []),
            ],
          },
        })
        const lines = hunkLines(h)
        const partner = pairChangedLines(lines.map((l) => l.kind))
        lines.forEach((l, i) => {
          const bg = l.kind === "add" ? t.diffAddedBg : l.kind === "del" ? t.diffRemovedBg : undefined
          const fg = l.kind === "add" ? t.diffAdded : l.kind === "del" ? t.diffRemoved : t.diffContext
          const ln = String(l.n || "").padStart(numW)
          const sign = l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "
          const max = width - numW - 5
          const other = lines[partner[i] ?? -1]
          const text: Seg[] =
            other && l.kind !== "ctx"
              ? wordSegs(
                  l.kind === "del" ? wordDiff(l.text, other.text).del : wordDiff(other.text, l.text).add,
                  max,
                  fg,
                  bg,
                  l.kind === "add" ? strongAdd : strongDel,
                )
              : [{ text: clip(l.text, max), fg, bg }]
          out.push({
            hunk,
            line: { bg, segs: [{ text: `${ln} ${sign} `, fg: l.kind === "ctx" ? t.diffLineNumber : fg, bg }, ...text] },
            target: { path, kind: l.kind, n: l.n, text: l.text },
          })
          const here = all.filter((c) => {
            const q = last(c)
            return !placed.has(c.id) && c.path === path && q?.kind === l.kind && q.n === l.n && q.text === l.text
          })
          for (const c of here) placed.add(c.id)
          out.push(...threadRows(here, numW, width, hunk))
        })
      })
      out.push({ line: { segs: [] } })
    }
    // threads whose lines the worker has since changed or moved: still there to resolve
    const loose = all.filter((c) => !placed.has(c.id))
    if (loose.length) {
      out.push({ line: { segs: [{ text: "▸ earlier comments (their lines changed)", fg: t.textMuted, bold: true }] } })
      for (const c of loose) {
        out.push({ comments: [c.id], line: { segs: [{ text: `  ${reviewLocation(c)}`, fg: t.textSubtle }] } })
        out.push(...threadRows([c], 2, width))
      }
    }
    return out
  })

  const selection = createMemo(() => new Set(selectedRows(rows(), anchor(), cursor())))
  const view = createMemo<Line[]>(() => {
    const t = ui.theme()
    const sel = selection()
    return rows().map((r, i) =>
      (i === cursor() && (r.target || r.comments)) || sel.has(i)
        ? {
            ...r.line,
            segs: [
              { text: i === cursor() ? "▎" : "┃", fg: i === cursor() ? t.primary : t.accent, bg: r.line.bg },
              ...r.line.segs.map((s, k) => (k === 0 ? { ...s, text: s.text.slice(1) } : s)),
            ],
          }
        : r.line,
    )
  })

  const move = (d: number, extend = false) => {
    if (extend && anchor() === null) setAnchor(cursor())
    else if (!extend) setAnchor(null)
    const list = rows()
    let i = cursor()
    for (let step = 0; step < list.length; step++) {
      i = Math.max(0, Math.min(list.length - 1, i + d))
      // thread rows are stops too (to resolve them); a range only spans diff lines
      if (list[i]?.target || (!extend && list[i]?.comments) || i === 0 || i === list.length - 1) break
    }
    setCursor(i)
    if (scroll) {
      const top = scroll.scrollTop
      if (i < top + 2) scroll.scrollTo(Math.max(0, i - 2))
      else if (i > top + viewH() - 3) scroll.scrollTo(i - viewH() + 3)
    }
  }

  /** Jump to the first line of the next hunk after the cursor's. */
  const nextHunk = () => {
    const list = rows()
    const from = cursor()
    const here = list[from]?.hunk?.key
    const i = list.findIndex((r, k) => k > from && r.target && r.hunk && r.hunk.key !== here)
    if (i > 0) move(i - from)
  }
  /** Jump to the first line of the hunk before the cursor's. */
  const prevHunk = () => {
    const list = rows()
    const here = list[cursor()]?.hunk?.key
    let k = cursor()
    while (k > 0 && (!list[k]?.hunk || list[k]?.hunk?.key === here)) k--
    const target = list[k]?.hunk?.key
    if (!target || target === here) return
    while (k > 0 && list[k - 1]?.hunk?.key === target) k--
    const first = list.findIndex((r, j) => j >= k && r.target)
    if (first >= 0) move(first - cursor())
  }

  const reject = async () => {
    const h = rows()[cursor()]?.hunk
    if (!h) return ui.toast("move to a hunk first (j/k)", "warn")
    if (!agentId || !ui.client || busy) return
    busy = true
    try {
      const r = await ui.client.call("workspace.revertHunk", { agentId, file: h.path, hunkIndex: h.index, expect: h.lines })
      ui.toast(`rejected a hunk in ${r.file} — reverted in ${name}'s worktree`)
      await refetch()
      const list = rows()
      const c = Math.min(cursor(), Math.max(0, list.length - 1))
      const next = list.findIndex((row, k) => k >= c && row.target)
      setCursor(
        next >= 0
          ? next
          : Math.max(
              0,
              list.findLastIndex((row) => row.target),
            ),
      )
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
      void refetch()
    } finally {
      busy = false
    }
  }

  /** Every pending comment, plus the note, as one message: steered into a running turn, else a prompt. */
  const send = async (note: string) => {
    const list = pending()
    if (!list.length || !agentId || !ui.client) return
    const who = ui.run.agents.get(agentId)?.name ?? name
    const block = formatReviewBlock(list, note)
    try {
      await ui.client.submit(`@${who}\n${block}`, "steer")
      const base = patch.latest ?? ""
      const ids = new Set(list.map((c) => c.id))
      const at = Date.now()
      setComments((cs) => cs.map((c) => (ids.has(c.id) ? { ...c, sentTo: who, sentAt: at, base } : c)))
      ui.toast(`sent ${list.length} comment${list.length === 1 ? "" : "s"} to ${who}`)
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
  }

  /** Resolve (or drop, when still pending) the comments on the cursor's line or selection. */
  const resolve = () => {
    const list = rows()
    const at = [...selection(), cursor()]
    const ids = new Set<string>()
    for (const i of at) for (const id of list[i]?.comments ?? []) ids.add(id)
    // on a diff line: the comments hanging under it
    for (const i of at) {
      if (!list[i]?.target) continue
      for (let k = i + 1; k < list.length && list[k]?.comments && !list[k]?.target; k++) for (const id of list[k]?.comments ?? []) ids.add(id)
    }
    if (!ids.size) return ui.toast("no comment here — c adds one", "warn")
    setComments((cs) => cs.filter((c) => !ids.has(c.id)))
    setAnchor(null)
    ui.toast(`resolved ${ids.size} comment${ids.size === 1 ? "" : "s"}`)
    setCursor((c) => Math.min(c, Math.max(0, rows().length - 1)))
  }

  useKeyboard((k) => {
    if (editing()) {
      if (k.name === "escape") setEditing(null)
      return
    }
    const ks = keyString(k)
    if (k.name === "escape" || ks === "q") {
      if (anchor() !== null) setAnchor(null)
      else props.onClose()
    } else if (ks === "shift+down" || ks === "shift+j") move(1, true)
    else if (ks === "shift+up" || ks === "shift+k") move(-1, true)
    else if (k.name === "down" || ks === "j") move(1)
    else if (k.name === "up" || ks === "k") move(-1)
    else if (k.name === "pagedown" || ks === "ctrl+d") move(viewH() - 2)
    else if (k.name === "pageup" || ks === "ctrl+u") move(-(viewH() - 2))
    else if (ks === "c") {
      const list = rows()
      const sel = selectedRows(list, anchor(), cursor())
      const first = list[sel[0] ?? -1]?.target
      if (!first) return ui.toast("move to a diff line first (j/k)", "warn")
      const lines = sel.flatMap((i) => {
        const tg = list[i]?.target
        return tg ? [{ kind: tg.kind, n: tg.n, text: tg.text }] : []
      })
      setTimeout(() => setEditing({ kind: "comment", path: first.path, lines }), 0)
    } else if (ks === "shift+c") {
      if (!pending().length) return ui.toast("no pending comments — c on a line adds one", "warn")
      setTimeout(() => setEditing({ kind: "note" }), 0)
    } else if (ks === "r") resolve()
    else if (ks === "a") {
      const h = rows()[cursor()]?.hunk
      if (!h) return ui.toast("move to a hunk first (j/k)", "warn")
      setAccepted((s) => new Set([...s, h.key]))
      nextHunk()
    } else if (ks === "x") void reject()
    else if (ks === "]") nextHunk()
    else if (ks === "[") prevHunk()
    else if (ks === "m" && agentId)
      void act(ui, ui.client?.call("workspace.merge", { agentId }), (r) => (r.status === "merged" ? `merged ${name}` : `${r.status}: ${r.detail ?? ""}`))
  })

  // start on the first diff line once loaded
  createEffect(() => {
    const list = rows()
    if (cursor() === 0 && !list[0]?.target) {
      const first = list.findIndex((r) => r.target)
      if (first > 0) setCursor(first)
    }
  })

  const title = () => {
    const p = pending().length
    const s = comments().length - p
    return `Diff · ${name}${p ? ` · ${p} pending comment${p === 1 ? "" : "s"}` : ""}${s ? ` · ${s} sent` : ""}`
  }
  const prompt = () => {
    const e = editing()
    if (!e) return ""
    if (e.kind === "note") return `send ${pending().length} → ${name} · overall note (optional): `
    return `✎ ${reviewLocation({ path: e.path, lines: e.lines })} `
  }

  return (
    <Modal
      title={title()}
      icon="diff"
      width={w()}
      height={dims().height - 2}
      hint={
        editing()?.kind === "note"
          ? "enter send · esc cancel"
          : editing()
            ? "enter save comment · esc cancel"
            : "j/k move · shift+↑↓ range · c comment · C send review · r resolve · a accept · x reject · m merge · esc"
      }
    >
      <scrollbox
        ref={(r: ScrollBoxRenderable) => {
          scroll = r
        }}
        flexGrow={1}
        scrollY
      >
        <Txt value={toStyled(view(), w() - 4)} />
      </scrollbox>
      <Show when={editing()}>
        <box height={1} flexDirection="row">
          <Txt value={segs({ text: prompt(), fg: ui.theme().accent })} />
          <input
            ref={(r: InputRenderable) => {
              inputRef = r
              maskRef(r, () => ui.theme().textSubtle)
            }}
            flexGrow={1}
            focused
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={ui.theme().text}
            focusedTextColor={ui.theme().text}
            placeholder={editing()?.kind === "note" ? "e.g. then run the tests" : "what should change here?"}
            onSubmit={
              ((v: unknown) => {
                const text = (typeof v === "string" ? v : (inputRef?.value ?? "")).trim()
                const e = editing()
                setEditing(null)
                if (e?.kind === "note") void send(text)
                else if (e && text) {
                  const id = `rc${++commentSeq}-${Date.now().toString(36)}`
                  setComments((cs) => [...cs, { id, path: e.path, lines: e.lines, text }])
                  setAnchor(null)
                }
              }) as never
            }
          />
        </box>
      </Show>
    </Modal>
  )
}

const STATE_ICON: Record<string, string> = {
  submitted: "○",
  working: "◐",
  input_required: "?",
  auth_required: "⊘",
  completed: "✓",
  failed: "✗",
  canceled: "⊘",
  rejected: "⊘",
}

type PlanField = "title" | "details" | "acceptance" | "deps" | "new"

/**
 * The task plan as an editable table: reorder (J/K), retitle (e), details (d), acceptance check
 * (c), dependencies (p), preferred agent (g), add (n), remove (x). While a plan is proposed, every
 * edit is summarised and sent to the orchestrator with your approval.
 */
export function TasksOverlay(props: { onClose: () => void; onPrefill: (text: string) => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [sel, setSel] = createSignal(0)
  const tasks = createMemo(() => {
    ui.version()
    return ui.run.orderedTasks().map((t) => ({ ...t }))
  })
  const [edits, setEdits] = createSignal<string[]>([])
  const [field, setField] = createSignal<PlanField | null>(null)
  let inputRef: InputRenderable | undefined
  const proposed = () => ui.run.plan?.status === "proposed"
  const [agents] = createResource(async () =>
    ui.client
      ? (await ui.client.call("agents.detect", {}).catch(() => ({ adapters: [] }))).adapters
          .filter((a) => a.installed && a.id !== "acp" && a.id !== "exec")
          .map((a) => a.id)
      : [],
  )
  const agentChoices = () => ["", ...Object.keys(ui.config.agents), ...(agents() ?? [])]
  const note = (text: string) => setEdits((e) => [...e, text])
  const cur = () => tasks()[Math.min(sel(), tasks().length - 1)]
  const open = (f: PlanField) => setTimeout(() => setField(f), 0)

  useKeyboard((k) => {
    if (field()) {
      if (k.name === "escape") setField(null)
      return
    }
    const n = tasks().length
    const ks = keyString(k)
    const t = cur()
    if (k.name === "escape" || ks === "q") {
      // edits to a plan that's already running go straight to the lead
      if (edits().length && !proposed() && ui.run.orchestratorId)
        void act(
          ui,
          ui.client?.send("orchestrator", `The user edited the task plan: ${edits().join("; ")}. Adjust the work accordingly.`),
          () => "plan changes sent to the lead",
        )
      props.onClose()
    } else if (k.name === "down" || ks === "j") setSel((s) => (n ? (s + 1) % n : 0))
    else if (k.name === "up" || ks === "k") setSel((s) => (n ? (s - 1 + n) % n : 0))
    else if ((ks === "shift+j" || ks === "shift+k") && t) {
      const dir = ks === "shift+j" ? "down" : "up"
      const i = tasks().findIndex((x) => x.taskId === t.taskId)
      if ((dir === "up" && i === 0) || (dir === "down" && i === n - 1)) return
      void act(ui, ui.client?.call("task.edit", { taskId: t.taskId, move: dir }), () => undefined)
      setSel(i + (dir === "down" ? 1 : -1))
      note(`moved ${t.taskId} ${dir}`)
    } else if (ks === "a" && proposed()) {
      const order = tasks()
        .filter((x) => x.state !== "canceled")
        .map((x) => x.taskId)
        .join(", ")
      const notes = edits().length ? `The user edited the plan: ${edits().join("; ")}. Task order is now: ${order}. Follow the edited plan.` : undefined
      void act(ui, ui.client?.call("plan.decide", { approved: true, notes }), () => "plan approved")
      setEdits([])
    } else if (ks === "r" && proposed()) {
      props.onClose()
      props.onPrefill("/plan reject ")
    } else if (ks === "x" && t && t.state !== "canceled" && t.state !== "completed") {
      void act(ui, ui.client?.call("task.edit", { taskId: t.taskId, cancel: true }), () => `removed ${t.taskId}`)
      note(`removed task ${t.taskId} ("${t.title}")`)
    } else if (ks === "g" && t) {
      const choices = agentChoices()
      const next = choices[(choices.indexOf(t.agent ?? "") + 1) % choices.length] ?? ""
      void act(ui, ui.client?.call("task.edit", { taskId: t.taskId, agent: next }), () => undefined)
      note(next ? `task ${t.taskId} should be done by ${next}` : `task ${t.taskId}: any agent`)
    } else if (ks === "e" && t) open("title")
    else if (ks === "d" && t) open("details")
    else if (ks === "c" && t) open("acceptance")
    else if (ks === "p" && t) open("deps")
    else if (ks === "n") open("new")
  })

  const commit = (raw: string) => {
    const f = field()
    const t = cur()
    setField(null)
    const v = raw.trim()
    if (f === "new") {
      if (!v) return
      void act(ui, ui.client?.call("task.add", { title: v }), (r) => {
        note(`added task ${r.taskId} ("${v}")`)
        return `added ${r.taskId}`
      })
      return
    }
    if (!t) return
    if (f === "title" && v && v !== t.title) {
      void act(ui, ui.client?.call("task.edit", { taskId: t.taskId, title: v }), () => undefined)
      note(`task ${t.taskId} is now "${v}"`)
    } else if (f === "details" && v !== (t.note ?? "")) {
      void act(ui, ui.client?.call("task.edit", { taskId: t.taskId, description: v }), () => undefined)
      note(`task ${t.taskId} details: ${v}`)
    } else if (f === "acceptance" && v !== (t.acceptance ?? "")) {
      void act(ui, ui.client?.call("task.edit", { taskId: t.taskId, acceptance: v }), () => undefined)
      note(`task ${t.taskId} is done when: ${v || "(no check)"}`)
    } else if (f === "deps") {
      const deps = v
        .split(/[,\s]+/)
        .filter(Boolean)
        .filter((d) => d !== t.taskId)
      const unknown = deps.filter((d) => !ui.run.tasks.has(d))
      if (unknown.length) return ui.toast(`no task ${unknown.join(", ")}`, "error")
      void act(ui, ui.client?.call("task.edit", { taskId: t.taskId, deps }), () => undefined)
      note(deps.length ? `task ${t.taskId} waits for ${deps.join(", ")}` : `task ${t.taskId} has no prerequisites`)
    }
  }

  const color = (state: string) => {
    const t = ui.theme()
    return state === "completed"
      ? t.success
      : state === "failed"
        ? t.error
        : state === "working"
          ? t.stateBusy
          : state === "input_required"
            ? t.warning
            : state === "canceled"
              ? t.textSubtle
              : t.textMuted
  }
  const W = () => Math.min(110, dims().width - 4)
  const H = () => Math.min(30, dims().height - 2)
  const listH = () => Math.max(3, H() - 14)

  const header = (): Line => {
    const t = ui.theme()
    const all = tasks().filter((x) => x.state !== "canceled")
    const done = all.filter((x) => x.state === "completed").length
    const plan = ui.run.plan
    return {
      segs: [
        ...(plan
          ? [{ text: `◆ plan ${plan.status}`, fg: plan.status === "proposed" ? t.warning : plan.status === "approved" ? t.success : t.error, bold: true }]
          : []),
        { text: `${plan ? "  ·  " : ""}${done}/${all.length} done`, fg: t.text },
        ...(proposed() ? [{ text: "    a approve · r reject", fg: t.textMuted }] : []),
      ],
    }
  }

  const rows = createMemo<Line[]>(() => {
    const t = ui.theme()
    const w = W() - 4
    const titleW = Math.max(16, w - 46)
    const out: Line[] = [
      {
        segs: [
          { text: "  #  ", fg: t.textSubtle },
          { text: "   id      ", fg: t.textSubtle },
          { text: "task".padEnd(titleW), fg: t.textSubtle },
          { text: " agent       after       owner", fg: t.textSubtle },
        ],
      },
    ]
    const list = tasks()
    const s = Math.min(sel(), list.length - 1)
    const start = Math.max(0, Math.min(s - Math.floor(listH() / 2), list.length - listH()))
    for (const [i, x] of list.slice(start, start + listH()).entries()) {
      const on = start + i === s
      const bg = on ? t.selection : undefined
      const owner = x.owner ? whoFn(ui)(x.owner) : undefined
      const gone = x.state === "canceled"
      const look = x.agent ? agentLook(ui, { adapter: x.agent, name: x.agent }) : undefined
      out.push({
        bg,
        segs: [
          { text: on ? "› " : "  ", fg: t.primary, bg },
          { text: String(start + i + 1).padStart(2), fg: t.textSubtle, bg },
          { text: ` ${STATE_ICON[x.state] ?? "·"} `, fg: color(x.state), bg },
          { text: x.taskId.padEnd(8), fg: t.textMuted, bg },
          { text: clip(x.title, titleW - 1).padEnd(titleW), fg: gone ? t.textSubtle : t.text, bold: on && !gone, bg },
          { text: " " },
          { text: clip(x.agent ? `${look?.glyph ?? ""} ${x.agent}` : "any", 11).padEnd(12), fg: x.agent ? (look?.color ?? t.accent) : t.textSubtle, bg },
          { text: clip(x.deps.length ? x.deps.join(",") : "—", 11).padEnd(12), fg: t.textMuted, bg },
          { text: clip(owner?.name ?? (gone ? "removed" : ""), 12), fg: owner?.color ?? t.textSubtle, bg },
        ],
      })
    }
    return out
  })

  const detail = createMemo<Line[]>(() => {
    const t = ui.theme()
    const x = cur()
    if (!x) return []
    const w = W() - 4
    const out: Line[] = [{ segs: [{ text: `${x.taskId} · ${x.title}`, fg: t.text, bold: true }] }]
    if (x.note) out.push({ segs: [{ text: clip(x.note.replace(/\s+/g, " "), w), fg: t.textMuted }] })
    if (x.acceptance)
      out.push({
        segs: [
          { text: "done when: ", fg: t.textSubtle },
          { text: clip(x.acceptance, w - 11), fg: t.success },
        ],
      })
    for (const d of x.doneWhen ?? [])
      out.push({
        segs: [
          { text: "done when: ", fg: t.textSubtle },
          { text: clip(d, w - 11), fg: t.success },
        ],
      })
    if (x.boundaries?.length)
      out.push({
        segs: [
          { text: "don't touch: ", fg: t.textSubtle },
          { text: clip(x.boundaries.join("; "), w - 13), fg: t.warning },
        ],
      })
    if (x.evidence === "screenshots") out.push({ segs: [{ text: "evidence: screenshots", fg: t.textSubtle }] })
    if (x.files?.length)
      out.push({
        segs: [
          { text: "files: ", fg: t.textSubtle },
          { text: clip(x.files.join(", "), w - 7), fg: t.textMuted },
        ],
      })
    return out
  })

  const keys = (): Line => {
    const t = ui.theme()
    const k = (key: string, what: string): Seg[] => [
      { text: ` ${key} `, fg: t.text, bg: t.backgroundElement === "transparent" ? undefined : t.backgroundElement, bold: true },
      { text: ` ${what}  `, fg: t.textMuted },
    ]
    return {
      segs: [
        ...k("e", "title"),
        ...k("d", "details"),
        ...k("c", "done when"),
        ...k("g", "agent"),
        ...k("p", "after"),
        ...k("J/K", "move"),
        ...k("n", "new"),
        ...k("x", "remove"),
      ],
    }
  }

  const label: Record<PlanField, string> = { title: "title", details: "details", acceptance: "done when", deps: "after (task ids)", new: "new task" }
  const initial = (f: PlanField) => {
    const x = cur()
    if (!x || f === "new") return ""
    return f === "title" ? x.title : f === "details" ? (x.note ?? "") : f === "acceptance" ? (x.acceptance ?? "") : x.deps.join(", ")
  }

  return (
    <Modal title="Task plan" icon="tasks" width={W()} height={H()} hint="↑↓ select · edit with the keys below · esc close">
      <Txt wrapMode="none" value={toStyled([header()], W() - 4)} />
      <Txt wrapMode="none" value={segs({ text: "─".repeat(W() - 4), fg: ui.theme().borderSubtle })} />
      <Show
        when={tasks().length > 0}
        fallback={
          <Txt value={segs({ text: "No plan yet — the orchestrator records one with plan_tasks. Press n to start one yourself.", fg: ui.theme().textMuted })} />
        }
      >
        <Txt wrapMode="none" height={listH() + 1} value={toStyled(rows(), W() - 4, listH() + 1)} />
        <Txt wrapMode="none" value={segs({ text: "─".repeat(W() - 4), fg: ui.theme().borderSubtle })} />
        <Txt wrapMode="none" height={4} value={toStyled(detail(), W() - 4, 4)} />
      </Show>
      <Show when={field()} fallback={<Txt wrapMode="none" value={toStyled([keys()], W() - 4)} />}>
        <box height={1} flexDirection="row">
          <Txt value={segs({ text: `${label[field()!]}: `, fg: ui.theme().accent, bold: true })} />
          <input
            ref={(r: InputRenderable) => {
              inputRef = r
              r.value = initial(field()!)
              maskRef(r, () => ui.theme().textSubtle)
            }}
            flexGrow={1}
            focused
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={ui.theme().text}
            focusedTextColor={ui.theme().text}
            onSubmit={((v: unknown) => commit(typeof v === "string" ? v : (inputRef?.value ?? ""))) as never}
          />
        </box>
      </Show>
      <Show when={edits().length > 0 && proposed()}>
        <Txt value={segs({ text: `${edits().length} edit${edits().length === 1 ? "" : "s"} will be sent with your approval`, fg: ui.theme().warning })} />
      </Show>
    </Modal>
  )
}
