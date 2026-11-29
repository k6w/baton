import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "smol-toml"
import { loadConfig } from "./config.ts"
import {
  activeLayoutPreset,
  BUILTIN_LAYOUT_PRESETS,
  capturePreset,
  cyclePresetName,
  LayoutPreset,
  layoutPresetNames,
  parseLayoutPreset,
  planLayout,
  presetEntries,
  presetPreview,
  resolveLayoutPreset,
  validatePresetName,
} from "./layout-presets.ts"
import { removeTomlTable, setTomlValue } from "./toml-edit.ts"

test("built-ins: default, review, watch, focus — all valid", () => {
  expect(Object.keys(BUILTIN_LAYOUT_PRESETS)).toEqual(["default", "review", "watch", "focus"])
  for (const p of Object.values(BUILTIN_LAYOUT_PRESETS)) expect(LayoutPreset.safeParse(p).success).toBe(true)
  expect(BUILTIN_LAYOUT_PRESETS.review).toMatchObject({ body: "changes", dock: "inbox", lead: "small" })
  expect(BUILTIN_LAYOUT_PRESETS.watch).toMatchObject({ body: "cards", dock: "timeline", dock_side: "top", lead: "compact" })
  expect(BUILTIN_LAYOUT_PRESETS.focus).toMatchObject({ body: "none", lead: "full" })
  expect(BUILTIN_LAYOUT_PRESETS.default).toMatchObject({ body: "cards", dock: "none", lead: "auto" })
  expect(BUILTIN_LAYOUT_PRESETS.default!.base).toBeUndefined()
})

test("resolution: yours win, invalid ones and unknown names fall back", () => {
  const user = { mine: { lead: "small", dock: "radar" }, review: { lead: "full" }, broken: { lead: "huge" } }
  expect(resolveLayoutPreset("mine", user)).toMatchObject({ name: "mine", source: "yours", preset: { lead: "small", dock: "radar", body: "cards" } })
  expect(resolveLayoutPreset("review", user)).toMatchObject({ source: "yours", preset: { lead: "full" } })
  expect(resolveLayoutPreset("watch", user)?.source).toBe("builtin")
  expect(resolveLayoutPreset("broken", user)).toBeUndefined()
  expect(resolveLayoutPreset("nope", user)).toBeUndefined()
  expect(resolveLayoutPreset(undefined)?.name).toBe("default")
  expect(activeLayoutPreset("nope").name).toBe("default")
  expect(layoutPresetNames(user)).toEqual(["default", "review", "watch", "focus", "broken", "mine"])
})

test("validation: names and values", () => {
  expect(validatePresetName("my-review_2")).toBeUndefined()
  expect(validatePresetName("Review")).toBeDefined()
  expect(validatePresetName("save")).toBeDefined()
  expect(validatePresetName("delete")).toBeDefined()
  expect(validatePresetName("grid")).toBeDefined()
  expect(validatePresetName("focus")).toBeUndefined() // a built-in preset, so you may override it
  expect(validatePresetName("")).toBeDefined()
  expect(validatePresetName("a".repeat(33))).toBeDefined()
  expect(parseLayoutPreset({ dock_size: 5 }).error).toContain("dock_size")
  expect(parseLayoutPreset({ body: "diff" }).error).toContain("body")
  expect(parseLayoutPreset({ base: "wide", dock: "inbox", dock_side: "left" }).preset).toMatchObject({ base: "wide", dock_size: 35 })
})

test("cycling wraps both ways and starts at the first from an unknown name", () => {
  const names = ["default", "review", "watch", "focus"]
  expect(cyclePresetName("default", names)).toBe("review")
  expect(cyclePresetName("focus", names)).toBe("default")
  expect(cyclePresetName("default", names, -1)).toBe("focus")
  expect(cyclePresetName("gone", names)).toBe("default")
})

test("plan: review docks the inbox right, the lead small above the changes", () => {
  const plan = planLayout(BUILTIN_LAYOUT_PRESETS.review!, { width: 120, height: 38, hasWorkers: true })
  expect(plan.dock).toEqual({ pane: "inbox", side: "right", w: 42, h: 38 })
  expect(plan.inner).toEqual({ w: 78, h: 38 })
  expect(plan.direction).toBe("row")
  expect(plan.leadOnly).toBe(false)
  expect(plan.leadRows).toBe(8)
})

test("plan: watch docks the timeline on top with a slim lead; focus is the lead alone", () => {
  const watch = planLayout(BUILTIN_LAYOUT_PRESETS.watch!, { width: 120, height: 38, hasWorkers: true })
  expect(watch.dock).toMatchObject({ pane: "timeline", side: "top", w: 120 })
  expect(watch.dock!.h + watch.inner.h).toBe(38)
  expect(watch).toMatchObject({ leadRows: 2, slim: true, leadOnly: false, direction: "column" })
  const focus = planLayout(BUILTIN_LAYOUT_PRESETS.focus!, { width: 120, height: 38, hasWorkers: true })
  expect(focus).toEqual({ inner: { w: 120, h: 38 }, direction: "column", leadOnly: true })
  // default leaves the sizes to the base layout
  const def = planLayout(BUILTIN_LAYOUT_PRESETS.default!, { width: 120, height: 38, hasWorkers: true })
  expect(def).toEqual({ inner: { w: 120, h: 38 }, direction: "column", leadOnly: false })
})

test("plan: small screens drop the dock instead of squeezing, never overflow", () => {
  for (const preset of Object.values(BUILTIN_LAYOUT_PRESETS))
    for (const [width, height] of [
      [20, 6],
      [40, 10],
      [80, 22],
      [120, 38],
      [300, 90],
    ] as const) {
      const plan = planLayout(preset, { width, height, hasWorkers: true })
      const dockW = plan.dock && plan.direction === "row" ? plan.dock.w : 0
      const dockH = plan.dock && plan.direction === "column" ? plan.dock.h : 0
      expect(plan.inner.w + dockW).toBe(width)
      expect(plan.inner.h + dockH).toBe(height)
      expect(plan.inner.w).toBeGreaterThan(0)
      expect(plan.inner.h).toBeGreaterThan(0)
      if (plan.leadRows !== undefined) expect(plan.leadRows).toBeLessThan(plan.inner.h)
    }
  expect(planLayout(BUILTIN_LAYOUT_PRESETS.review!, { width: 40, height: 20, hasWorkers: true }).dock).toBeUndefined()
})

test("capture + entries: only what differs from the defaults (plus lead), back to the same preset", () => {
  const captured = capturePreset({ preset: BUILTIN_LAYOUT_PRESETS.review!, layout: "wide", show_bus: false })
  expect(captured).toMatchObject({ base: "wide", bus: false, body: "changes", dock: "inbox" })
  expect(captured.description).toBeUndefined()
  const entries = Object.fromEntries(presetEntries(captured))
  expect(entries).toEqual({ base: "wide", lead: "small", body: "changes", bus: false, dock: "inbox" })
  expect(LayoutPreset.parse(entries)).toEqual(captured)
  expect(presetEntries(LayoutPreset.parse({}))).toEqual([["lead", "auto"]])
})

test("save / load / delete round trip through .baton/config.toml keeps comments", () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const dir = mkdtempSync(join(tmpdir(), "baton-layouts-"))
  mkdirSync(join(dir, ".baton"), { recursive: true })
  let text = '# my project\n[ui]\ntheme = "nord" # cold\n\n[agents.x]\nadapter = "mock"\n'
  const preset = capturePreset({ preset: BUILTIN_LAYOUT_PRESETS.watch!, layout: "swarm", show_bus: true })
  for (const [k, v] of presetEntries(preset)) text = setTomlValue(text, `ui.layouts.night-watch.${k}`, v)
  text = setTomlValue(text, "ui.layout_preset", "night-watch")
  expect(text).toContain("# my project")
  expect(text).toContain("# cold")
  expect(text).toContain("[ui.layouts.night-watch]")
  writeFileSync(join(dir, ".baton", "config.toml"), text)
  const { config, errors } = loadConfig({ projectRoot: dir })
  expect(errors).toEqual([])
  expect(config.ui.layout_preset).toBe("night-watch")
  expect(config.ui.layouts["night-watch"]).toEqual(preset)
  expect(resolveLayoutPreset("night-watch", config.ui.layouts)?.preset).toEqual(preset)

  const removed = removeTomlTable(text, "ui.layouts.night-watch")
  expect(removed).toContain("# my project")
  expect(removed).toContain("# cold")
  expect(removed).not.toContain("night-watch]")
  const doc = parse(removed) as { ui: Record<string, unknown>; agents: unknown }
  expect(doc.ui.layouts).toBeUndefined()
  expect(doc.agents).toEqual({ x: { adapter: "mock" } })
  // nothing to remove: unchanged
  expect(removeTomlTable(removed, "ui.layouts.gone")).toBe(removed)
  // an inline table goes too
  const inline = removeTomlTable('[ui]\nlayouts = { a = { lead = "full" } }\n', "ui.layouts.a")
  expect((parse(inline) as { ui: { layouts?: Record<string, unknown> } }).ui.layouts?.a).toBeUndefined()
})

test("an invalid preset in config is dropped alone, the rest still loads", () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const dir = mkdtempSync(join(tmpdir(), "baton-layouts-"))
  mkdirSync(join(dir, ".baton"), { recursive: true })
  writeFileSync(join(dir, ".baton", "config.toml"), '[ui]\ntheme = "nord"\n[ui.layouts.ok]\nlead = "small"\n[ui.layouts.bad]\ndock_size = 99\n')
  const { config, errors } = loadConfig({ projectRoot: dir })
  expect(config.ui.theme).toBe("nord")
  expect(config.ui.layouts.ok?.lead).toBe("small")
  expect(errors.some((e) => e.includes("ui.layouts.bad"))).toBe(true)
  expect(loadConfig({ projectRoot: mkdtempSync(join(tmpdir(), "x-")) }).config.ui.layout_preset).toBe("default")
})

test("preview: exact size, every box labelled", () => {
  for (const [name, p] of Object.entries(BUILTIN_LAYOUT_PRESETS)) {
    const lines = presetPreview(p, 30, 10)
    expect(lines).toHaveLength(10)
    for (const l of lines) expect(l.length).toBe(30)
    expect(lines.join("\n")).toContain("lead")
    if (name === "review") expect(lines.join("\n")).toMatch(/changes[\s\S]*inbox|inbox[\s\S]*changes/)
    if (name === "watch") expect(lines[1]).toContain("timeline")
  }
  expect(presetPreview(BUILTIN_LAYOUT_PRESETS.default!, 30, 10, "wide").join("\n")).toContain("cards · wide")
})
