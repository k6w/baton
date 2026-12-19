import { afterEach, expect, test } from "bun:test"
import { homedir } from "node:os"
import type { FeedItem } from "@batonsh/kernel"
import { loadTheme } from "@batonsh/themes"
import type { TextareaRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { FeedRenderer, type Line, type RenderCtx, renderFeed } from "../lines.ts"
import { bindStreamer, maskDeep, maskGen, maskText, sensitiveSpans, streamerOn } from "./mask.ts"
import { maskedInputs, maskRef } from "./mask-input.ts"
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

test("sensitiveSpans: the tokens that mask, runs joined, pairs that only mask together", () => {
  setOn(true)
  const s = "mail a@b.io and Bearer abcdefghijklmnopqrstuv now"
  const spans = sensitiveSpans(s)
  expect(spans.map(([a, b]) => s.slice(a, b))).toEqual(["a@b.io", "Bearer abcdefghijklmnopqrstuv"])
  expect(sensitiveSpans("nothing here")).toEqual([])
  setOn(false)
})

test("sensitiveSpans: a 100 KB paste stays cheap to re-check on every keystroke, and edits give what a fresh scan gives", () => {
  setOn(true)
  // all-different tokens (the memo can't help), a secret every few KB
  let t = ""
  for (let i = 0; t.length < 100_000; i++)
    t += `word-${i}.${(i * 7919) % 100003}${i % 13 ? " " : "\n"}${i % 700 === 0 ? "sk-ant-abcdefghijklmnopqrstuvwx " : ""}`
  const fresh = (x: string) => {
    // a streamer flip drops what the last scan remembered
    setOn(false)
    streamerOn()
    setOn(true)
    streamerOn()
    return sensitiveSpans(x)
  }
  const shown = (x: string, sp: [number, number][]) => sp.map(([a, b]) => x.slice(a, b).trim()).join("|")
  let t0 = performance.now()
  sensitiveSpans(t)
  const first = performance.now() - t0
  t0 = performance.now()
  for (let k = 0; k < 20; k++) {
    t = `${t.slice(0, 50_000)}x${t.slice(50_000)}`
    sensitiveSpans(t)
  }
  const perKey = (performance.now() - t0) / 20
  // (it was ~270 ms a key; generous bounds for a loaded machine)
  expect(first).toBeLessThan(3000)
  expect(perKey).toBeLessThan(60)
  // edits anywhere, including ones that make or break a secret, match a scan from scratch
  for (const [at, cut, ins] of [
    [50_010, 0, " Bearer abcdefghijklmnopqrstuvwxyz "],
    [20_000, 30, ""],
    [99_000, 0, " bob@corp-mail.io"],
    [5, 0, "sk-ant-zzzzzzzzzzzzzzzzzzzzzzzz "],
  ] as const) {
    t = t.slice(0, at) + ins + t.slice(at + cut)
    expect(shown(t, sensitiveSpans(t))).toBe(shown(t, fresh(t)))
  }
  expect(shown(t, sensitiveSpans(t))).toContain("Bearer abcdefghijklmnopqrstuvwxyz")
  expect(shown(t, sensitiveSpans(t))).toContain("bob@corp-mail.io")
  setOn(false)
})

test("inputs: a secret typed in a text box is painted over (fg = bg) while streamer mode is on; the value stays", async () => {
  let box: TextareaRenderable | undefined
  const r = await testRender(
    () => (
      <textarea
        ref={(x: TextareaRenderable) => {
          box = x
          maskRef(x, () => "#808080")
        }}
        width={40}
        height={2}
      />
    ),
    { width: 42, height: 3 },
  )
  // no manual repaint: the edit itself (content-changed) and the streamer flip must trigger it
  box!.setText("key sk-ant-abcdefghijklmnopqrstuvwx ok")
  await Promise.resolve()
  const hidden = async () => {
    await r.renderOnce()
    const row = r.captureSpans().lines[0]!
    const secret = row.spans.filter((sp) => sp.text.includes("sk-ant"))
    const plain = row.spans.find((sp) => sp.text.includes("key"))
    return { same: secret.length > 0 && secret.every((sp) => sp.fg.equals(sp.bg)), plainSame: plain ? plain.fg.equals(plain.bg) : false }
  }
  expect((await hidden()).same).toBe(false)
  setOn(true)
  await r.renderOnce()
  let h = await hidden()
  expect(h.same).toBe(true)
  expect(h.plainSame).toBe(false)
  expect(box!.plainText).toBe("key sk-ant-abcdefghijklmnopqrstuvwx ok")
  // typed while on: the new secret is painted over too
  box!.setText("key ok sk-ant-zyxwvutsrqponmlkjihgfedcba")
  await Promise.resolve()
  expect((await hidden()).same).toBe(true)
  setOn(false)
  await r.renderOnce()
  h = await hidden()
  expect(h.same).toBe(false)
  // destroyed: no longer watched (nothing kept alive until the next streamer flip)
  const watched = maskedInputs()
  box!.destroy()
  expect(maskedInputs()).toBe(watched - 1)
  r.renderer.destroy()
})
