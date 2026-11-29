/**
 * Conflict radar (/radar): the files the team edited or claimed, as a tree. Each file shows its
 * agents in their colours; amber where one edits what another claimed, red where two worktrees
 * collide (a predicted merge conflict, or both edited it). `s` syncs the agents on the file,
 * `m` messages them about it.
 */
import type { RunState } from "@batonsh/kernel"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal } from "solid-js"
import { agentLook } from "../agent-style.ts"
import { useUi } from "../context.ts"
import type { Line, Seg } from "../lines.ts"
import { clip } from "../lines.ts"
import { type RadarNode, radarFiles, radarSummary, radarTargets, radarTree } from "../radar.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

export interface RadarViewProps {
  onClose: () => void
  /** A replay's state (read-only: no actions); default the live run. */
  state?: RunState
}

export function RadarView(props: RadarViewProps) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const run = () => props.state ?? ui.run
  const [sel, setSel] = createSignal(0)
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set())
  const [busy, setBusy] = createSignal(false)

  const files = createMemo(() => {
    ui.version()
    return radarFiles(run().workspaces)
  })
  const nodes = createMemo(() => radarTree(files(), collapsed()))
  const current = () => nodes()[Math.min(sel(), Math.max(0, nodes().length - 1))]
  const name = (id: string) => run().agents.get(id)?.name ?? id

  const W = () => Math.min(dims().width - 4, 120)
  const H = () => Math.max(10, dims().height - 4)

  const act = async (what: "sync" | "message", node: RadarNode | undefined) => {
    const ids = radarTargets(node).filter((id) => run().agents.has(id))
    if (!node || !ids.length || !ui.client || props.state || busy()) return
    setBusy(true)
    try {
      if (what === "sync") {
        const res: string[] = []
        for (const id of ids) {
          const r = await ui.client.call("workspace.sync", { agentId: id })
          res.push(`${name(id)} ${r.clean ? "synced" : `conflicts: ${r.conflicts.join(", ")}`}`)
        }
        ui.toast(res.join(" · "))
      } else {
        const others = (id: string) =>
          ids
            .filter((x) => x !== id)
            .map(name)
            .join(", ")
        for (const id of ids)
          await ui.client.call("bus.send", {
            to: id,
            body: `Heads-up: ${node.path} is also being changed by ${others(id) || "another agent"}. Agree who owns it before you edit it further (claim_files), and sync before you merge.`,
            kind: "chat",
            delivery: "queue",
          })
        ui.toast(`messaged ${ids.map(name).join(" and ")} about ${node.name}`)
      }
    } catch (e) {
      ui.toast(`${what} failed: ${e instanceof Error ? e.message : String(e)}`, "error")
    } finally {
      setBusy(false)
    }
  }

  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "q") props.onClose()
    else if (k.name === "up" || k.name === "k") setSel((i) => Math.max(0, i - 1))
    else if (k.name === "down" || k.name === "j") setSel((i) => Math.min(Math.max(0, nodes().length - 1), i + 1))
    else if (k.name === "return" || k.name === "enter" || k.name === "space") {
      const n = current()
      if (!n?.dir) return
      const next = new Set(collapsed())
      if (next.has(n.path)) next.delete(n.path)
      else next.add(n.path)
      setCollapsed(next)
    } else if (k.name === "s") void act("sync", current())
    else if (k.name === "m") void act("message", current())
  })

  const lines = createMemo<Line[]>(() => {
    const t = ui.theme()
    const out: Line[] = []
    const sum = radarSummary(files())
    out.push({
      segs: [
        { text: `${sum.files} file${sum.files === 1 ? "" : "s"}`, fg: t.text },
        { text: "  ·  ", fg: t.textSubtle },
        { text: `${sum.overlap} overlapping`, fg: sum.overlap ? t.error : t.textSubtle, bold: sum.overlap > 0 },
        { text: "  ·  ", fg: t.textSubtle },
        { text: `${sum.contended} contended`, fg: sum.contended ? t.warning : t.textSubtle },
      ],
    })
    out.push({ segs: [] })
    const all = nodes()
    if (!all.length) {
      out.push({ segs: [{ text: "No edits or claims yet: files appear here as agents change or claim them.", fg: t.textMuted }] })
      return out
    }
    const room = Math.max(3, H() - 8)
    const top = Math.max(0, Math.min(sel() - Math.floor(room / 2), all.length - room))
    all.slice(top, top + room).forEach((n, j) => {
      const i = top + j
      const on = i === sel()
      const heatFg = n.heat === "overlap" ? t.error : n.heat === "contended" ? t.warning : undefined
      const first = n.agents[0]
      const ownFg = first && run().agents.get(first) ? agentLook(ui, run().agents.get(first)!).color : t.text
      const fold = n.dir ? (collapsed().has(n.path) ? "▸ " : "▾ ") : "  "
      const label = `${"  ".repeat(n.depth)}${fold}${n.name}${n.dir ? "/" : ""}`
      const chips: Seg[] = []
      for (const id of n.agents) {
        const a = run().agents.get(id)
        const look = a ? agentLook(ui, a) : undefined
        const edits = n.file?.editors.includes(id)
        chips.push({ text: ` ${look?.glyph ?? "●"}${clip(name(id), 12)}${n.file && !edits ? "(claim)" : ""}`, fg: look?.color ?? t.textMuted })
      }
      const stats = n.file && (n.file.added || n.file.removed) ? `  +${n.file.added} -${n.file.removed}` : ""
      out.push({
        segs: [
          { text: on ? "▸" : " ", fg: t.primary },
          { text: n.heat === "overlap" ? "!" : n.heat === "contended" ? "~" : " ", fg: heatFg ?? t.textSubtle, bold: true },
          { text: clip(label, 44).padEnd(45), fg: heatFg ?? (n.dir ? t.textMuted : ownFg), bold: on || n.heat === "overlap" },
          ...chips,
          { text: stats, fg: t.textSubtle },
        ],
        ...(on ? { bg: t.backgroundElement } : {}),
      })
    })
    const cur = current()
    if (cur?.file?.conflicts.length) {
      out.push({ segs: [] })
      out.push({ segs: [{ text: `predicted merge conflict: ${cur.file.conflicts.map(name).join(" × ")}`, fg: t.error }] })
    }
    return out
  })

  return (
    <Modal
      title="Conflict radar"
      icon="radar"
      width={W()}
      height={Math.min(H(), lines().length + 3)}
      hint={props.state || !ui.client ? "↑/↓ file · enter fold · esc close" : "↑/↓ file · enter fold · s sync · m message them · esc close"}
    >
      <Txt value={toStyled(lines(), W() - 4)} />
    </Modal>
  )
}
