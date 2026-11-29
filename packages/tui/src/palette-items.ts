/**
 * The palette's previews, attached to its entries by id (merge:, kill:, int:, msg:, autonomy:,
 * theme:, layout:, layout-preset:), plus the entries that only make sense with one: sleep an agent,
 * fork the team, reject a hunk. Every preview reads; nothing here changes state until `run`.
 */
import { type LayoutBase, presetPreview, resolveLayoutPreset } from "@batonsh/kernel"
import { listThemes, loadTheme } from "@batonsh/themes"
import { AUTONOMY_INFO, type Autonomy } from "./autonomy.ts"
import { themeSample } from "./components/Looks.tsx"
import type { PaletteItem } from "./components/Overlays.tsx"
import { currentPreset } from "./layout-presets.ts"
import { type AgentAction, agentDoc, autonomyDoc, forkDoc, hunkDoc, mergeDoc, type PreviewDoc, type PreviewFn, pictureDoc } from "./palette-preview.ts"
import type { UiState } from "./state.ts"

/** Width / height the pictures (theme sample, layout drawing) are drawn at. */
const ART_W = 54
const ART_H = 10

function client(ui: UiState) {
  if (!ui.client) throw new Error("no daemon connection (replay): nothing to ask")
  return ui.client
}

const AGENT_ACTION: Record<string, AgentAction> = { "kill:": "kill", "int:": "interrupt", "msg:": "message", "sleep:": "sleep" }

/** The preview for an entry id, if it has one. */
export function previewFor(ui: UiState, id: string, themeDirs: { global: string; project?: string }): PreviewFn | undefined {
  const [prefix = "", rest = ""] = id.includes(":") ? [`${id.slice(0, id.indexOf(":") + 1)}`, id.slice(id.indexOf(":") + 1)] : [id, ""]
  const name = (agentId: string) => ui.run.agents.get(agentId)?.name ?? agentId
  if (prefix === "merge:")
    return async () => {
      const p = await client(ui).call("preview.merge", { agentId: rest })
      return mergeDoc(name(rest), p)
    }
  if (AGENT_ACTION[prefix]) {
    const action = AGENT_ACTION[prefix]!
    return async () => agentDoc(action, await client(ui).call("preview.agent", { agentId: rest }))
  }
  if (prefix === "autonomy:") {
    const mode = rest as Autonomy
    return async () => autonomyDoc(AUTONOMY_INFO[mode].label, AUTONOMY_INFO[mode].blurb, await client(ui).call("preview.autonomy", { mode }))
  }
  if (id === "merge-all") return () => mergeAllDoc(ui)
  if (prefix === "theme:") {
    if (rest === "system") return () => pictureDoc("Theme: system", [], "Colors read from your terminal's own palette when applied.")
    return () => {
      const t = listThemes(themeDirs).find((x) => x.name === rest)
      const th = loadTheme(rest, { appearance: t?.appearance, dirs: themeDirs })
      return pictureDoc(`Theme: ${rest}`, themeSample(th, ART_W), `${th.appearance} · enter applies it (ctrl+t previews it on the whole app)`)
    }
  }
  if (prefix === "layout:")
    return () => {
      const p = currentPreset(ui)
      const art = presetPreview(p.preset, ART_W, ART_H, rest as LayoutBase)
      return pictureDoc(
        `Layout: ${rest}`,
        art.map((a) => ({ segs: [{ text: a, fg: ui.theme().border }] })),
        `in your current preset (${p.name})`,
      )
    }
  if (prefix === "layout-preset:")
    return () => {
      const r = resolveLayoutPreset(rest, ui.config.ui.layouts)
      if (!r) return pictureDoc(`Layout preset: ${rest}`, [], "This preset doesn't validate: check ui.layouts in your config.")
      const art = presetPreview(r.preset, ART_W, ART_H, ui.prefs.layout as LayoutBase)
      return pictureDoc(
        `Layout preset: ${rest}`,
        art.map((a) => ({ segs: [{ text: a, fg: ui.theme().border }] })),
        r.preset.description,
      )
    }
  return undefined
}

/** "/merge all": each worktree that would land (from the run state). */
function mergeAllDoc(ui: UiState): PreviewDoc {
  const rows: PreviewDoc["rows"] = []
  for (const a of ui.run.workers()) {
    const ws = ui.run.workspaces.get(a.agentId)
    if (ws?.mode !== "worktree" || !ws.files.length || ws.merge?.status === "merged") continue
    const conflict = ws.conflicts.some((c) => c.kind === "merge")
    rows.push({
      segs: [
        { text: `${a.name} `, bold: true },
        { text: `${ws.files.length} files +${ws.added} −${ws.removed}` },
        ...(conflict ? [{ text: "  ▲ conflicts", fg: "warn" }] : []),
      ],
    })
  }
  if (!rows.length) rows.push({ text: "No worker has unmerged changes: nothing would land.", tone: "muted" })
  else rows.push({ text: "" }, { text: "Merged one by one through the merge queue; each is checked against the house rules first.", tone: "subtle" })
  return { title: "Merge all", rows }
}

/** The hunk each reject entry's preview showed (entries are rebuilt often; this outlives them). */
const shownHunks = new Map<string, string[]>()

/** Entries that only the palette has: sleep a worker, fork the team, reject a hunk. */
export function extraPaletteItems(
  ui: UiState,
  act: { submit: (text: string) => void; toast: (text: string, level?: "warn" | "error") => void },
): PaletteItem[] {
  const items: PaletteItem[] = []
  const fail = (e: unknown) => act.toast(e instanceof Error ? e.message : String(e), "error")
  for (const a of ui.run.workers()) {
    if (a.status === "exited") continue
    items.push({
      id: `sleep:${a.agentId}`,
      label: `Sleep: ${a.name}`,
      detail: "close its session to free memory",
      run: () =>
        void client(ui)
          .call("agent.sleep", { agentId: a.agentId })
          .then((r) =>
            act.toast(
              r.ok ? `${a.name} is asleep: the next message wakes it` : `${a.name} can't sleep now${r.reason ? `: ${r.reason}` : ""}`,
              r.ok ? undefined : "warn",
            ),
          )
          .catch(fail),
    })
  }
  // fork: from the replay's position (f there), or from now
  const r = ui.replay
  const at = r ? r.events[Math.max(0, r.index - 1)] : undefined
  if (at)
    items.push({
      id: `fork:replay:${at.seq}`,
      label: `Fork from replay (#${at.seq})`,
      detail: "/fork — branch the team at this moment",
      run: () => act.submit("/fork"),
      preview: async () => forkDoc(await client(ui).call("preview.fork", { runId: at.runId, seq: at.seq })),
    })
  else if (ui.run.lastSeq > 0 && ui.run.workers().length) {
    const seq = ui.run.lastSeq
    items.push({
      id: `fork:now:${seq}`,
      label: "Fork the team from now",
      detail: `/fork ${seq}`,
      run: () => act.submit(`/fork ${seq}`),
      preview: async () => forkDoc(await client(ui).call("preview.fork", { seq })),
    })
  }
  // reject a hunk: the first hunk of each changed file (the preview shows exactly what goes)
  for (const a of ui.run.workers()) {
    const ws = ui.run.workspaces.get(a.agentId)
    if (ws?.mode !== "worktree" || ws.merge?.status === "merged") continue
    for (const f of ws.files.slice(0, 6)) {
      const load = async () => (await client(ui).call("workspace.diff", { agentId: a.agentId, paths: [f.path] })).patch
      const id = `reject:${a.agentId}:${f.path}`
      items.push({
        id,
        label: `Reject hunk: ${a.name} · ${f.path}`,
        detail: "revert its first hunk in the worktree",
        preview: async () => {
          const d = hunkDoc(a.name, f.path, await load())
          if (d.lines) shownHunks.set(id, d.lines)
          return d
        },
        run: () =>
          void (async () => {
            // the hunk the preview showed, or (pane hidden) the current one; the daemon refuses if it moved on
            const expect = shownHunks.get(id) ?? hunkDoc(a.name, f.path, await load()).lines
            if (!expect) return act.toast(`no hunk left in ${f.path}`, "warn")
            const res = await client(ui).call("workspace.revertHunk", { agentId: a.agentId, file: f.path, hunkIndex: 0, expect })
            act.toast(`rejected a hunk in ${res.file} — reverted in ${a.name}'s worktree`)
          })().catch(fail),
      })
    }
  }
  return items
}

/** Attach the previews to a list of palette entries (entries that already carry one keep it). */
export function withPreviews(ui: UiState, items: PaletteItem[], themeDirs: { global: string; project?: string }): PaletteItem[] {
  return items.map((it) => (it.preview ? it : { ...it, preview: previewFor(ui, it.id, themeDirs) }))
}
