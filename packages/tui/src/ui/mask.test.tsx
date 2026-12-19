import { afterEach, expect, test } from "bun:test"
import { homedir } from "node:os"
import type { FeedItem } from "@batonsh/kernel"
import { loadTheme } from "@batonsh/themes"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { FeedRenderer, type Line, type RenderCtx, renderFeed } from "../lines.ts"
import { bindStreamer, maskDeep, maskGen, maskText, streamerOn } from "./mask.ts"
import { segs, toStyled } from "./styled.ts"
import { Txt } from "./Txt.tsx"

const [on, setOn] = createSignal(false)
bindStreamer(on)
afterEach(() => setOn(false))

const t = loadTheme("github-dark")
const ctx = (over: Partial<RenderCtx> = {}): RenderCtx => ({
  theme: t,
  width: 40,
  look: "claude",
  showThoughts: false,
  maxDiffLines: 10,
  maxOutputLines: 10,
  who: (n: string) => ({ name: n, color: t.text }),
  ...over,
})
const text = (ls: Line[]) => ls.map((l) => l.segs.map((s) => s.text).join("")).join("\n")
const styledText = (s: { chunks: { text: string }[] }) => s.chunks.map((c) => c.text).join("")
const SECRET = "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789"

test("off: text passes through untouched; on: masked; the toggle bumps the cache generation", () => {
  expect(maskText("mail me at a@b.io")).toBe("mail me at a@b.io")
  const g = maskGen()
  setOn(true)
  expect(streamerOn()).toBe(true)
  expect(maskGen()).not.toBe(g)
  expect(maskText("mail me at a@b.io")).toBe("mail me at •••@•••")
  expect(maskText(`${homedir()}/code/app`)).toBe("~/code/app")
})

test("maskDeep masks content but keeps ids and enum fields", () => {
  setOn(true)
  const it = { kind: "tool", id: "192.168.0.1", status: "completed", output: "ssh 192.168.0.1", input: { command: "curl a@b.io" } }
  const m = maskDeep(it)
  expect(m).toEqual({ kind: "tool", id: "192.168.0.1", status: "completed", output: "ssh •••", input: { command: "curl •••@•••" } })
  expect(it.output).toBe("ssh 192.168.0.1") // the stored item is never touched
})

test("a secret wrapped over two rows is still masked (items are masked before wrapping)", () => {
  const item: FeedItem = { kind: "message", id: "m", role: "assistant", text: `set ${SECRET} then run`, done: true, ts: 0 }
  expect(text(renderFeed([item], ctx({ width: 24 })))).toContain("abcdefghij")
  setOn(true)
  const out = text(renderFeed([item], ctx({ width: 24 })))
  expect(out).not.toMatch(/abcdefghij|0123456789/)
  expect(out.replace(/\n */g, "")).toContain("OPENAI_API_KEY=[REDACTED]")
})

test("FeedRenderer and toStyled never serve lines cached before a toggle", () => {
  const r = new FeedRenderer()
  const item: FeedItem = { kind: "message", id: "m", role: "assistant", text: "reach me: bob@corp.example.com", done: true, ts: 0 }
  const c = ctx()
  const before = r.render([item], c, "k").lines
  expect(text(before)).toContain("bob@corp.example.com")
  const sBefore = toStyled(before, 40)
  expect(styledText(sBefore)).toContain("bob@corp.example.com")
  setOn(true)
  // the same Line objects: the row cache must not hand back the unmasked chunks
  const sSame = toStyled(before, 40)
  expect(sSame).not.toBe(sBefore)
  expect(styledText(sSame)).not.toContain("bob@")
  const after = r.render([item], c, "k").lines
  expect(r.rendered).toBe(1)
  expect(text(after)).toContain("•••@•••")
  setOn(false)
  expect(text(r.render([item], c, "k").lines)).toContain("bob@corp.example.com")
  expect(styledText(segs({ text: "a@b.io" }))).toBe("a@b.io")
  setOn(true)
  expect(styledText(segs({ text: "a@b.io" }))).toBe("•••@•••")
})

test("on screen: toggling repaints at once, with nothing stale left behind", async () => {
  const lines: Line[] = [{ segs: [{ text: "ip 10.1.2.3" }] }, { segs: [{ text: "call +1 415 555 0132" }] }]
  const r = await testRender(() => <Txt value={toStyled(lines, 30)} />, { width: 32, height: 4 })
  await r.renderOnce()
  expect(r.captureCharFrame()).toContain("10.1.2.3")
  setOn(true)
  await r.renderOnce()
  let f = r.captureCharFrame()
  expect(f).not.toContain("10.1.2.3")
  expect(f).not.toContain("555")
  expect(f).toContain("ip •••")
  setOn(false)
  await r.renderOnce()
  f = r.captureCharFrame()
  expect(f).toContain("10.1.2.3")
  r.renderer.destroy()
})
