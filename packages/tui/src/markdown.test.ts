import { expect, test } from "bun:test"
import { loadTheme } from "@batonsh/themes"
import { renderFeed } from "./lines.ts"
import { renderMarkdown } from "./markdown.ts"

const t = loadTheme("github-dark")
const text = (md: string, w = 60) => renderMarkdown(md, w, t).map((l) => l.segs.map((s) => s.text).join(""))
const segs = (md: string) => renderMarkdown(md, 80, t).flatMap((l) => l.segs)

test("inline styles: markers become styles, never literal ** or `", () => {
  const s = segs("I added **rate limiting** to `POST /login` with *windows* and ~~old~~ [docs](https://x.dev)")
  expect(s.map((x) => x.text).join("")).toBe("I added rate limiting to POST /login with windows and old docs (https://x.dev)")
  expect(s.find((x) => x.text === "rate")?.bold).toBe(true)
  expect(s.find((x) => x.text === "POST")?.bg).toBe(t.backgroundElement)
  expect(s.find((x) => x.text === "windows")?.italic).toBe(true)
  expect(s.find((x) => x.text === "old")?.dim).toBe(true)
  expect(s.find((x) => x.text === "docs")?.underline).toBe(true)
})

test("lists, nesting, tasks and hanging indents", () => {
  expect(text("- one\n  - nested\n- [x] done\n- [ ] todo\n1. first")).toEqual(["• one", "  ◦ nested", "☑ done", "☐ todo", "1. first"])
  const wrapped = text("- a fairly long bullet that has to wrap onto a second line here", 30)
  expect(wrapped[0]?.startsWith("• ")).toBe(true)
  expect(wrapped[1]?.startsWith("  ")).toBe(true)
  expect(wrapped.every((l) => Bun.stringWidth(l) <= 30)).toBe(true)
})

test("headings, quotes, rules, code blocks and tables", () => {
  const out = renderMarkdown("## Done\n\n> careful\n\n---\n\n```ts\nconst a = 1\n```\n\n| a | b |\n|---|---|\n| 1 | **2** |", 40, t)
  const rows = out.map((l) => l.segs.map((s) => s.text).join(""))
  expect(rows[0]).toBe("Done")
  expect(out[0]?.segs[0]?.bold).toBe(true)
  expect(rows).toContain("▎ careful")
  expect(rows.some((r) => /^─+$/.test(r))).toBe(true)
  expect(out.find((l) => l.segs.some((s) => s.text === "const"))?.bg).toBe(t.backgroundElement)
  expect(rows.some((r) => r.startsWith("a") && r.includes("│"))).toBe(true)
  expect(rows.some((r) => r.includes("┼"))).toBe(true)
})

test("paragraph soft breaks join; escape codes are stripped", () => {
  expect(text("one\ntwo\n\nthree")).toEqual(["one two", "", "three"])
  expect(text("red \x1b[31mtext\x1b[0m")).toEqual(["red text"])
})

test("ui.markdown = false shows the raw text in the feed", () => {
  const item = { kind: "message" as const, id: "m", role: "assistant" as const, text: "a **bold** move", done: true, ts: 0 }
  const ctx = {
    theme: t,
    width: 60,
    look: "codex" as const,
    showThoughts: false,
    maxDiffLines: 10,
    maxOutputLines: 10,
    who: (n: string) => ({ name: n, color: "" }),
  }
  const flat = (markdown?: boolean) => renderFeed([item], { ...ctx, markdown }).map((l) => l.segs.map((s) => s.text).join(""))
  expect(flat()).toEqual(["• a bold move"])
  expect(flat(false)).toEqual(["• a **bold** move"])
})

test("cached blocks: the same text renders the same lines across width and theme switches, and while streaming", () => {
  const dark = loadTheme("github-dark")
  const light = loadTheme("github-light")
  const md = "# Title\n\nSome **bold** prose that wraps over a few rows at a narrow width.\n\n- one `code`\n- two\n\n> quoted"
  const plain = (ls: { segs: { text: string; fg?: string }[] }[]) => ls.map((l) => l.segs.map((s) => `${s.text}|${s.fg}`).join(""))
  const a40 = plain(renderMarkdown(md, 40, dark))
  const a20 = plain(renderMarkdown(md, 20, dark))
  const l40 = plain(renderMarkdown(md, 40, light))
  expect(a20).not.toEqual(a40)
  expect(l40).not.toEqual(a40)
  expect(plain(renderMarkdown(md, 40, dark))).toEqual(a40)
  expect(plain(renderMarkdown(md, 20, dark))).toEqual(a20)
  expect(plain(renderMarkdown(md, 40, light))).toEqual(l40)
  // a growing last paragraph re-renders, earlier ones come from the cache
  const grown = plain(renderMarkdown(`${md}\n\nand more`, 40, dark))
  expect(grown.slice(0, a40.length)).toEqual(a40)
  expect(text(`${md}\n\nand more`, 40).at(-1)).toBe("and more")
})
