/** The shared overlay frame: title bar, key-hint footer, scroll position, empty state, small-screen sizing, icon modes. */
import { afterEach, expect, test } from "bun:test"
import { BatonConfig, RunState } from "@batonsh/kernel"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import type { JSX } from "solid-js"
import { UiContext } from "../context.ts"
import { createUiState } from "../state.ts"
import { EmptyState, Modal, modalBox, parseHints, selectRow, splitTitle } from "./Modal.tsx"

const disposers: (() => void)[] = []
afterEach(() => {
  for (const d of disposers.splice(0)) d()
})

async function mount(view: () => JSX.Element, o: { width?: number; height?: number; icons?: "unicode" | "ascii"; border?: "rounded" | "ascii" } = {}) {
  const ui = createUiState({
    run: new RunState(),
    config: BatonConfig.parse({ ui: { icons: o.icons ?? "unicode", border: o.border ?? "rounded" } }),
    theme: loadTheme("baton", { appearance: "dark" }),
    persist: false,
  })
  if (o.border) ui.setPrefs("border", o.border)
  const t = await testRender(() => <UiContext.Provider value={ui}>{view()}</UiContext.Provider>, { width: o.width ?? 80, height: o.height ?? 24 })
  disposers.push(() => {
    ui.dispose()
    t.renderer.destroy()
  })
  await t.renderOnce()
  return { t, rows: () => t.captureCharFrame().split("\n") }
}

test("frame: icon, title and context in the top border; key hints and scroll position in the bottom one", async () => {
  const m = await mount(() => (
    <Modal
      title="Inbox"
      icon="inbox"
      context="2 waiting on you"
      width={60}
      height={10}
      hint="↑↓ select · enter open · esc close"
      scroll={{ top: 3, visible: 7, total: 30 }}
    >
      <text>body line</text>
    </Modal>
  ))
  const rows = m.rows().filter((r) => r.trim())
  const top = rows.find((r) => r.includes("Inbox"))!
  expect(top).toContain("╭─ ◆ Inbox  2 waiting on you ─")
  expect(top.trimEnd().endsWith("─╮")).toBe(true)
  const bottom = rows.find((r) => r.includes("╰"))!
  expect(bottom).toContain("╰─ ↑↓ select  enter open  esc close ─")
  expect(bottom).toContain("↑ 4–10 of 30 ↓")
  expect(bottom.trimEnd().endsWith("─╯")).toBe(true)
  // every frame row is exactly the modal's width
  const left = top.indexOf("╭")
  for (const r of rows.filter((r) => r.includes("│") || r.includes("╭") || r.includes("╰"))) expect(r.slice(left).trimEnd().length).toBe(60)
  // one row of air between the title and the body
  const ti = m.rows().indexOf(top)
  expect(
    m
      .rows()
      [ti + 1]!.slice(left + 1, left + 59)
      .trim(),
  ).toBe("")
  expect(m.rows()[ti + 2]).toContain("body line")
})

test("ascii icons and ascii borders: plain characters only", async () => {
  const m = await mount(
    () => (
      <Modal title="Settings" icon="settings" width={40} height={6} hint="esc close">
        <text>x</text>
      </Modal>
    ),
    { icons: "ascii", border: "ascii" },
  )
  const f = m.rows().join("\n")
  expect(f).toContain("+- = Settings -")
  expect(f).toContain("+- esc close -")
  expect(f).not.toMatch(/[╭╮╰╯◆]/)
})

test("small terminal: the frame shrinks to the screen with a margin, hints that don't fit are dropped from the end", async () => {
  const m = await mount(
    () => (
      <Modal title="Commands" width={100} height={40} hint="↑↓ select · enter run · tab complete · ctrl+k clear · esc close">
        <text>x</text>
      </Modal>
    ),
    { width: 40, height: 12 },
  )
  const rows = m.rows()
  const top = rows.findIndex((r) => r.includes("Commands"))
  expect(top).toBeGreaterThanOrEqual(0)
  expect(rows[top]!.indexOf("╭")).toBe(1)
  expect(rows[top]!.trimEnd().length).toBe(39)
  const bottom = rows.find((r) => r.includes("╰"))!
  expect(bottom).toContain("↑↓ select")
  expect(bottom).not.toContain("esc close") // no room: dropped whole, never cut
  expect(modalBox({ width: 100, height: 40 }, { width: 40, height: 12 })).toEqual({ w: 38, h: 10, left: 1, top: 1 })
  expect(modalBox({ width: 60, height: 20 }, { width: 200, height: 60 }).top).toBe(13)
})

test("empty state: what belongs here and what to do", async () => {
  const m = await mount(() => (
    <Modal title="Inbox" width={60} height={10}>
      <EmptyState title="All clear." body="Approvals and questions land here." action={["esc", "back to work"]} />
    </Modal>
  ))
  const f = m.rows().join("\n")
  expect(f).toContain("All clear.")
  expect(f).toContain("Approvals and questions land here.")
  expect(f).toContain("esc back to work")
})

test("hint parsing, title splitting and the shared selection row", () => {
  expect(parseHints("↑↓ select · enter: answer · ctrl+t for colors · 1-9 jump · pair a phone")).toEqual([
    ["↑↓", "select"],
    ["enter", "answer"],
    ["ctrl+t", "for colors"],
    ["1-9", "jump"],
    ["", "pair a phone"],
  ])
  expect(splitTitle("Inbox (3)")).toEqual({ title: "Inbox", context: "3" })
  expect(splitTitle("Doctor · 2 to look at")).toEqual({ title: "Doctor", context: "2 to look at" })
  expect(splitTitle("History")).toEqual({ title: "History" })
  const t = loadTheme("baton", { appearance: "dark" })
  const on = selectRow(t, { label: [{ text: "Theme", fg: t.text }], right: "ctrl+t", active: true, width: 30 })
  const off = selectRow(t, { label: [{ text: "Theme", fg: t.text }], right: "ctrl+t", active: false, width: 30 })
  expect(on.bg).toBe(t.selection)
  expect(on.segs[0]!.text).toBe("▌ ")
  expect(on.segs[0]!.fg).toBe(t.focus)
  expect(off.bg).toBeUndefined()
  expect(on.segs.map((s) => s.text).join("").length).toBe(30)
})
