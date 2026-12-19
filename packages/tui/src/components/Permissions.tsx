/**
 * /permissions: every approval rule in the order Baton tries them — deny rules from your config files
 * first, then session rules, then the files' other rules (yours from ~/.config/baton/config.toml
 * before the project's .baton/config.toml) — with where each comes from. `a` adds one (typed like `/permissions add`), `d` deletes the selected one (asks first).
 * Config files are edited in place by the daemon; comments and formatting stay.
 */
import type { ResolvedTheme } from "@batonsh/themes"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, onMount } from "solid-js"
import { useUi } from "../context.ts"
import { clip, type Line } from "../lines.ts"
import { toStyled } from "../ui/styled.ts"
import { Txt } from "../ui/Txt.tsx"
import { Modal } from "./Overlays.tsx"

export interface PermissionRow {
  id: string
  source: "session" | "user" | "project" | "local"
  text: string
  path?: string
  untrusted?: boolean
}

export const ADD_HINT = "allow|deny|ask [kind,…] [@agent] [regex]  ·  --project / --user saves it in that file (default: this session)"

const SOURCE_LABEL: Record<PermissionRow["source"], string> = { session: "session", user: "user   ", project: "project", local: "local  " }

/** The overlay's lines: one row per rule, the selected one with its file; the add box or the delete question last. */
export function permissionLines(
  rows: readonly PermissionRow[],
  o: { theme: ResolvedTheme; sel: number; width: number; adding?: string; confirm?: string; loading?: boolean },
): Line[] {
  const t = o.theme
  if (o.loading) return [{ segs: [{ text: "loading…", fg: t.textMuted }] }]
  const out: Line[] = []
  if (!rows.length)
    out.push(
      { segs: [{ text: "No rules yet: the preset and autonomy level decide.", fg: t.text }] },
      { segs: [{ text: "a adds one · A on an approval in the inbox always allows it (saves a session rule)", fg: t.textMuted }] },
    )
  const color = (s: PermissionRow["source"]) => (s === "session" ? t.info : s === "user" ? t.accent : t.warning)
  rows.forEach((r, i) => {
    const active = i === o.sel
    const bg = active ? t.selection : undefined
    out.push({
      segs: [
        { text: active ? "› " : "  ", fg: t.accent, bg },
        { text: `${r.id.padEnd(4)} `, fg: t.textMuted, bg },
        { text: `${SOURCE_LABEL[r.source]} `, fg: color(r.source), bg },
        { text: clip(r.text, Math.max(10, o.width - 18)), fg: r.untrusted ? t.textMuted : t.text, bg, bold: active },
      ],
    })
    if (active && (r.path || r.untrusted))
      out.push({
        segs: [
          { text: `      ${r.path ?? ""}`, fg: t.textSubtle },
          ...(r.untrusted ? [{ text: "  not trusted yet: run baton trust to apply it", fg: t.warning }] : []),
        ],
      })
  })
  if (o.adding !== undefined)
    out.push(
      { segs: [{ text: "" }] },
      {
        segs: [
          { text: "new rule › ", fg: t.accent, bold: true },
          { text: `${o.adding}▏`, fg: t.text },
        ],
      },
      { segs: [{ text: `  ${ADD_HINT}`, fg: t.textMuted }] },
    )
  if (o.confirm) out.push({ segs: [{ text: "" }] }, { segs: [{ text: `${o.confirm}  y delete · any other key keep`, fg: t.warning, bold: true }] })
  return out
}

export function PermissionsView(props: { onClose: () => void }) {
  const ui = useUi()
  const dims = useTerminalDimensions()
  const [rows, setRows] = createSignal<PermissionRow[]>([])
  const [loading, setLoading] = createSignal(true)
  const [sel, setSel] = createSignal(0)
  const [adding, setAdding] = createSignal<string | undefined>()
  const [confirm, setConfirm] = createSignal<PermissionRow | undefined>()
  const W = () => Math.min(dims().width - 4, 120)

  const run = async (command: string) => {
    const r = await ui.client?.submit(command)
    return r?.output ?? ""
  }
  const load = async () => {
    try {
      setRows(JSON.parse((await run("/permissions --json")) || "[]") as PermissionRow[])
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    setLoading(false)
    setSel((i) => Math.max(0, Math.min(i, rows().length - 1)))
  }
  onMount(() => void load())

  const act = async (command: string) => {
    try {
      ui.toast(await run(command))
    } catch (e) {
      ui.toast(e instanceof Error ? e.message : String(e), "error")
    }
    await load()
  }

  useKeyboard((k) => {
    const typed = adding()
    if (typed !== undefined) {
      if (k.name === "escape") setAdding(undefined)
      else if (k.name === "return" || k.name === "enter") {
        setAdding(undefined)
        if (typed.trim()) void act(`/permissions add ${typed.trim()}`)
      } else if (k.name === "backspace") setAdding(typed.slice(0, -1))
      else if (k.sequence && !k.ctrl && !k.meta && k.sequence.length >= 1 && !/[\x00-\x1f\x7f]/.test(k.sequence)) setAdding(typed + k.sequence)
      return
    }
    const c = confirm()
    if (c) {
      setConfirm(undefined)
      if (k.name === "y") void act(`/permissions remove ${c.id}`)
      return
    }
    if (k.name === "escape" || k.name === "q") props.onClose()
    else if (k.name === "up" || k.name === "k") setSel((i) => Math.max(0, i - 1))
    else if (k.name === "down" || k.name === "j") setSel((i) => Math.min(Math.max(0, rows().length - 1), i + 1))
    else if (k.name === "a" || k.name === "n") setAdding("")
    else if ((k.name === "d" || k.name === "x" || k.name === "delete") && rows()[sel()]) setConfirm(rows()[sel()])
    else if (k.name === "r") void load()
  })

  const lines = createMemo(() =>
    permissionLines(rows(), {
      theme: ui.theme(),
      sel: sel(),
      width: W() - 4,
      loading: loading(),
      ...(adding() !== undefined ? { adding: adding() } : {}),
      ...(confirm() ? { confirm: `Delete ${confirm()!.id} (${confirm()!.source}): ${clip(confirm()!.text, 50)}?` } : {}),
    }),
  )

  return (
    <Modal
      title="Permissions"
      icon="settings"
      context={`${rows().length}`}
      width={W()}
      height={Math.min(dims().height - 4, Math.max(9, lines().length + 3))}
      hint={adding() !== undefined ? "enter add · esc cancel" : "↑/↓ select · a add · d delete · r reload · esc close · first match decides"}
    >
      <Txt value={toStyled(lines(), W() - 4)} />
    </Modal>
  )
}
