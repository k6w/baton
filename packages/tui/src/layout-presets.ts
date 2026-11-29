/**
 * Layout presets in the TUI: switching (/layout <name>, alt+p, the palette, settings), saving the
 * current arrangement (/layout save <name>) and deleting one. Saved presets go to the project:
 * .baton/config.toml `[ui.layouts.<name>]` (comments kept), or .baton/ui.json with ui.remember = "project".
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import {
  activeLayoutPreset,
  BUILTIN_LAYOUT_PRESETS,
  capturePreset,
  cyclePresetName,
  type LayoutPreset,
  layoutPresetNames,
  presetEntries,
  projectPaths,
  type ResolvedPreset,
  removeTomlTable,
  resolveLayoutPreset,
  setTomlValue,
  validatePresetName,
} from "@batonsh/kernel"
import { prefsPath, saveLayoutToPrefs, type UiState } from "./state.ts"

/** Every preset you can switch to: built-ins, then yours. */
export function presetNames(ui: Pick<UiState, "config">): string[] {
  return layoutPresetNames(ui.config.ui.layouts)
}

/** The preset in use (an unknown name shows as "default"). */
export function currentPreset(ui: Pick<UiState, "config" | "prefs">): ResolvedPreset {
  return activeLayoutPreset(ui.prefs.layout_preset, ui.config.ui.layouts)
}

/** What {layout} shows: the preset's name, or the base layout under the default preset. */
export function layoutLabel(ui: Pick<UiState, "config" | "prefs">): string {
  const p = currentPreset(ui)
  return p.name === "default" ? ui.prefs.layout : p.name
}

/** Switch to `name`: its base layout and bus apply as prefs, the rest is drawn from the preset. */
export function applyLayoutPreset(ui: UiState, name: string): ResolvedPreset | undefined {
  const r = resolveLayoutPreset(name, ui.config.ui.layouts)
  if (!r) return undefined
  ui.setPrefs("layout_preset", r.name)
  ui.notePrefChange("layout_preset")
  if (r.preset.base && r.preset.base !== ui.prefs.layout) {
    ui.setPrefs("layout", r.preset.base)
    ui.notePrefChange("layout")
  }
  if (r.preset.bus !== undefined && r.preset.bus !== ui.prefs.show_bus) {
    ui.setPrefs("show_bus", r.preset.bus)
    ui.notePrefChange("show_bus")
  }
  ui.setZoomed(null)
  ui.persistPrefs()
  ui.bump()
  return r
}

export function cycleLayoutPreset(ui: UiState, dir: 1 | -1 = 1): ResolvedPreset | undefined {
  return applyLayoutPreset(ui, cyclePresetName(currentPreset(ui).name, presetNames(ui), dir))
}

/** Where /layout save writes: .baton/ui.json with ui.remember = "project", else .baton/config.toml. */
export function presetTarget(ui: Pick<UiState, "config">, root: string): { kind: "toml" | "json"; path: string } {
  return ui.config.ui.remember === "project" ? { kind: "json", path: prefsPath(root) } : { kind: "toml", path: projectPaths(root).config }
}

function editToml(path: string, edit: (text: string) => string): void {
  const text = existsSync(path) ? readFileSync(path, "utf8") : ""
  const next = edit(text)
  if (next === text) return
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, next)
}

/** Capture the current arrangement as `name` in this project; returns where it went. */
export function saveLayoutPreset(ui: UiState, name: string, root: string): { path: string; preset: LayoutPreset } {
  const bad = validatePresetName(name)
  if (bad) throw new Error(`can't save "${name}": ${bad}`)
  const preset = capturePreset({ preset: currentPreset(ui).preset, layout: ui.prefs.layout, show_bus: ui.prefs.show_bus })
  const target = presetTarget(ui, root)
  if (target.kind === "json") saveLayoutToPrefs(name, Object.fromEntries(presetEntries(preset)), root)
  else
    editToml(target.path, (text) => {
      // replace the whole table so keys you no longer differ on go away
      let t = removeTomlTable(text, `ui.layouts.${name}`)
      for (const [k, v] of presetEntries(preset)) t = setTomlValue(t, `ui.layouts.${name}.${k}`, v)
      return t
    })
  // a store merges objects: clear first so keys the new preset leaves out don't linger
  ui.setConfig("ui", "layouts", name, undefined as never)
  ui.setConfig("ui", "layouts", name, preset)
  ui.setPrefs("layout_preset", name)
  ui.notePrefChange("layout_preset")
  ui.persistPrefs()
  ui.bump()
  return { path: target.path, preset }
}

/** Remove your preset `name` from this project (built-ins can't be deleted, only overridden). */
export function deleteLayoutPreset(ui: UiState, name: string, root: string): { path: string; restored: boolean } {
  if (!Object.hasOwn(ui.config.ui.layouts, name)) {
    if (name in BUILTIN_LAYOUT_PRESETS) throw new Error(`"${name}" is built in: it can't be deleted`)
    throw new Error(`no preset "${name}"`)
  }
  const target = presetTarget(ui, root)
  // remove it from both places, whichever it was saved in
  saveLayoutToPrefs(name, undefined, root)
  editToml(projectPaths(root).config, (text) => removeTomlTable(text, `ui.layouts.${name}`))
  if (ui.config.ui.layout_preset === name) editToml(projectPaths(root).config, (text) => setTomlValue(text, "ui.layout_preset", undefined))
  ui.setConfig("ui", "layouts", name, undefined as never)
  const wasActive = ui.prefs.layout_preset === name
  // a built-in of the same name shows again; otherwise back to default
  if (wasActive && !(name in BUILTIN_LAYOUT_PRESETS)) applyLayoutPreset(ui, "default")
  ui.bump()
  return { path: target.path, restored: name in BUILTIN_LAYOUT_PRESETS }
}
