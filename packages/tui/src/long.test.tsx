/** Long conversations: what is off screen costs nothing, and scrolling back still reaches the start. */
import { beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventStore, loadConfig, RunState } from "@batonsh/kernel"
import type { BatonClient } from "@batonsh/sdk"
import { loadTheme } from "@batonsh/themes"
import type { ScrollBoxRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { Orchestrator } from "./components/Orchestrator.tsx"
import { ZoomView } from "./components/ZoomView.tsx"
import { UiContext } from "./context.ts"
import { FeedRenderer, type Line, type RenderCtx } from "./lines.ts"
import { type MarkdownResume, renderMarkdown } from "./markdown.ts"
import { createUiState } from "./state.ts"
import { ScrollLines } from "./ui/ScrollLines.tsx"

beforeAll(() => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
})

const theme = loadTheme("baton")
const L = (text: string): Line => ({ segs: [{ text }] })
type Node = { getChildren(): Node[]; plainText?: string }
/** Characters held by the mounted text nodes. */
const mounted = (n: Node): number => (n.plainText?.length ?? 0) + n.getChildren().reduce((s, c) => s + mounted(c), 0)

const MD = [
  "## Title\r\n\r\nSome **bold** prose\nthat goes on `here`.\n\n",
  "- one\n  goes on\n- two\n\n  indented after a gap\n\n",
  "```ts\nconst a = 1\n\n\nconst b = 2\n```\n\n",
  "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n> quoted\n\n---\n\n",
  "~~~\nopen ``` inside\n\n~~~\nafter the fence\n\n\n\nlast line",
].join("")

test("a streaming message: the lines are those of a full render at every step, and finished ones stay the same objects", () => {
  const resume: MarkdownResume = {}
  for (let n = 1; n <= MD.length; n++) {
    const src = MD.slice(0, n).trim()
    expect(renderMarkdown(src, 30, theme, undefined, {}, resume)).toEqual(renderMarkdown(src, 30, theme))
  }
  const ctx: RenderCtx = { theme, width: 40, look: "claude", showThoughts: true, maxDiffLines: 4, maxOutputLines: 2, who: (n) => ({ name: n, color: "#fff" }) }
  const item = { kind: "message" as const, id: "m", role: "assistant" as const, text: `${MD}\n\n`, done: false, ts: 1 }
  const r = new FeedRenderer()
  const before = r.render([item], ctx, "k", () => ({ text: " " })).lines
  item.text += "and one more"
  const after = r.render([item], ctx, "k", () => ({ text: " " })).lines
  expect(after.length).toBeGreaterThan(before.length)
  // all but the "●" row (rebuilt) and the end
  expect(before.slice(1, -1).every((l, i) => l === after[i + 1])).toBe(true)
})

test("ScrollLines mounts the rows near the viewport, wherever it is", async () => {
  const rows = Array.from({ length: 20_000 }, (_, i) => L(`row ${i}.`))
  const [lines, setLines] = createSignal<Line[]>(rows)
  let box!: ScrollBoxRenderable
  const t = await testRender(
    () => (
      <ScrollLines
        ref={(r) => {
          box = r
        }}
        lines={lines()}
        width={12}
        height={20}
        fixed
      />
    ),
    { width: 14, height: 20 },
  )
  const frame = async () => {
    await t.renderOnce()
    await Bun.sleep(5)
    await t.renderOnce()
    // without the scrollbar's column
    return t
      .captureCharFrame()
      .split("\n")
      .map((l) => l.slice(0, 12))
      .join("\n")
  }
  expect(await frame()).toContain("row 19999.")
  expect(mounted(t.renderer.root as never)).toBeLessThan(5000)
  for (const top of [0, 7000, 7015, 12_345]) {
    box.scrollTo(top)
    const f = await frame()
    for (const i of [0, 10, 19]) expect(f).toContain(`row ${top + i}.`)
    expect(mounted(t.renderer.root as never)).toBeLessThan(5000)
  }
  // reading in the middle: text added or removed above, or streamed below, leaves it where it is
  const reading = await frame()
  setLines([...Array.from({ length: 30_000 }, (_, i) => L(`old ${i}.`)), ...rows, L("new")])
  expect(await frame()).toBe(reading)
  setLines(rows.slice(500))
  expect(await frame()).toBe(reading)
  // back at the bottom it follows again
  box.scrollTo(Number.MAX_SAFE_INTEGER)
  await frame()
  setLines([...lines(), L("newest")])
  expect(await frame()).toContain("newest")
  t.renderer.destroy()
})

/** A run of `n` steps by a lead and a worker (messages and tool calls, some cut by a queue or a slow result). */
function longRun(n: number) {
  const store = new EventStore()
  const runId = store.createRun("/tmp")
  const run = new RunState()
  store.subscribe((e) => run.apply(e))
  const add = (agentId: string, type: string, data: unknown) => store.append(runId, { type, data } as never, { agentId, trusted: true })
  add("lead", "agent.spawned", { agentId: "lead", name: "lead", adapter: "claude", cwd: "/tmp", isOrchestrator: true })
  add("a", "agent.spawned", { agentId: "a", name: "claude-1", adapter: "claude", cwd: "/tmp" })
  for (const id of ["lead", "a"]) add(id, "turn.started", { turnId: `t${id}`, prompt: `the very first prompt for ${id}` })
  add("a", "input.pending", { inputId: "i1", text: "queued early", mode: "queue" })
  for (let i = 0; i < n; i++) {
    for (const id of ["lead", "a"]) {
      if (i % 3) {
        for (const part of ["say", "ing ", `${id}-${i}.`]) add(id, "message.delta", { messageId: `${id}m${i}`, role: "assistant", text: part })
        // every other message was interrupted: only its deltas are in the log
        if (i % 2) add(id, "message.completed", { messageId: `${id}m${i}`, role: "assistant", text: `saying ${id}-${i}.` })
      } else {
        add(id, "tool.call", { toolCallId: `${id}c${i}`, kind: "execute", name: "Bash", title: `Bash(step ${id}-${i}.)`, status: "in_progress" })
        add(id, "tool.update", { toolCallId: `${id}c${i}`, status: "completed", content: [{ type: "terminal", output: "ok", exitCode: 0 }] })
      }
    }
    if (i === Math.floor(n / 2)) add("a", "input.delivered", { inputId: "i1" })
  }
  const client = {
    closed: false,
    call: async (method: string, p: object) => (method === "events.query" ? { events: store.query({ ...p, runId }) } : {}),
  } as unknown as BatonClient
  const { config } = loadConfig({ projectRoot: "/tmp" })
  const ui = createUiState({ client, run, config: { ...config, ui: { ...config.ui, fps: 120 } }, theme, persist: false })
  return { ui, run, add }
}

for (const pane of ["zoom", "lead"] as const)
  test(`${pane}: scrolling up reaches the first message, every item once and in order; the bottom lets it go again`, async () => {
    const N = 900
    const { ui, run, add } = longRun(N)
    const id = pane === "zoom" ? "a" : "lead"
    if (pane === "zoom") ui.setZoomed("a")
    const t = await testRender(
      () => (
        <UiContext.Provider value={ui}>
          {pane === "zoom" ? <ZoomView agentId="a" width={80} height={40} /> : <Orchestrator width={80} height={40} focused={true} onSubmit={() => {}} />}
        </UiContext.Provider>
      ),
      { width: 80, height: 40 },
    )
    const frame = async () => {
      await t.renderOnce()
      await Bun.sleep(4)
      await t.renderOnce()
      return t.captureCharFrame()
    }
    const find = (n: { getChildren(): unknown[] }): ScrollBoxRenderable | undefined => {
      if ("verticalScrollBar" in n) return n as unknown as ScrollBoxRenderable
      for (const c of n.getChildren()) {
        const r = find(c as never)
        if (r) return r
      }
      return undefined
    }
    expect(await frame()).toContain(`${id}-${N - 1}.`)
    const box = find(t.renderer.root as never)!
    const bottomHeight = box.scrollHeight
    const seen: number[] = []
    const read = (f: string) => {
      const nums = [...f.matchAll(new RegExp(`\\b${id}-(\\d+)\\.`, "g"))].map((m) => Number(m[1]))
      // one screen: consecutive items, in order
      for (let i = 1; i < nums.length; i++) expect(nums[i]).toBe(nums[i - 1]! + 1)
      for (const n of nums) if (!seen.includes(n)) seen.push(n)
      return nums
    }
    let f = ""
    for (let i = 0; i < 1000 && !f.includes("the very first prompt"); i++) {
      box.scrollBy(-34)
      f = await frame()
      read(f)
      // work goes on meanwhile: what is being read doesn't move or vanish
      if (i === 20) {
        for (let k = 0; k < 300; k++) add(id, "message.completed", { messageId: `x${k}`, role: "assistant", text: `late ${k}` })
        ui.bump()
        await Bun.sleep(20)
        expect(read(await frame())).toEqual(read(f))
      }
    }
    expect(f).toContain("the very first prompt")
    // nothing was skipped on the way, up to where the scrolling began
    const max = Math.max(...seen)
    expect(seen.length).toBe(max + 1)
    expect(max).toBeGreaterThan(N - 60)
    box.scrollTo(Number.MAX_SAFE_INTEGER)
    await frame()
    expect(await frame()).toContain("late 299")
    expect(box.scrollHeight).toBeLessThan(bottomHeight * 2)
    expect(run.feed(id).items.length).toBeLessThanOrEqual(400)
    t.renderer.destroy()
    ui.dispose()
  }, 60_000)
