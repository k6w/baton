import { describe, expect, test } from "bun:test"
import { REMOTE_PAGE } from "./remote-page.ts"
import { webClient } from "./web/client.ts"
import { expandPastes, fuzzyMatch, highlight, isLongPaste, pasteLabel } from "./web/compose.ts"

test("the web page's script compiles and nothing in it closes the script tag early", () => {
  const scripts = [...REMOTE_PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? "")
  expect(scripts.length).toBe(1)
  const js = scripts[0] ?? ""
  expect(() => new Function(js)).not.toThrow()
  // the page is one template: anything left unreplaced outside the script would show up as text
  expect(REMOTE_PAGE.replace(/<script>[\s\S]*?<\/script>/, "")).not.toContain("${")
  expect(REMOTE_PAGE).toContain('<symbol id="i-inbox"')
})

test("no external assets: everything the page needs is in it", () => {
  expect(REMOTE_PAGE).not.toMatch(/<(script|link)[^>]+(src|href)="https?:/)
  expect(REMOTE_PAGE).not.toMatch(/@import|url\(https?:/)
})

test("the page pairs from a #p= code, asks before merging, and never puts its own key in a link", () => {
  expect(REMOTE_PAGE).toContain("/api/pair")
  expect(REMOTE_PAGE).toContain("[#&]p=")
  expect(REMOTE_PAGE).toMatch(/agentId: id, confirm: (true|!0)/)
  expect(REMOTE_PAGE).toContain("/api/devices/revoke")
  // copying "this page's link" would hand out this device's key
  expect(REMOTE_PAGE).not.toContain(["/#t=$", "{token}"].join(""))
})

describe("composer and conversation helpers", () => {
  test("fuzzy: in order, word starts and prefixes first; no match is null", () => {
    expect(fuzzyMatch("mrg", "merge")).not.toBeNull()
    expect(fuzzyMatch("xyz", "merge")).toBeNull()
    expect(fuzzyMatch("", "anything")).toEqual({ score: 0, positions: [] })
    const files = ["packages/daemon/src/app.ts", "src/app.tsx", "docs/approach.md"]
    const ranked = files.map((f) => ({ f, m: fuzzyMatch("src/ap", f) })).filter((x) => x.m)
    expect(ranked.map((x) => x.f)).toContain("src/app.tsx")
    ranked.sort((a, b) => (b.m?.score ?? 0) - (a.m?.score ?? 0))
    expect(ranked[0]?.f).toBe("src/app.tsx")
    // positions point at the matched characters
    expect(fuzzyMatch("rv", "review")?.positions).toEqual([0, 2])
    // a prefix beats a scattered match
    expect((fuzzyMatch("me", "merge")?.score ?? 0) > (fuzzyMatch("me", "rename")?.score ?? 0)).toBe(true)
  })

  test("highlight: tokens per language, everything escaped, unknown languages plain", () => {
    const ts = highlight('const a = "<b>" // hi\nfoo(1)', "ts")
    expect(ts).toContain('<span class="hl-k">const</span>')
    expect(ts).toContain('<span class="hl-s">&quot;&lt;b&gt;&quot;</span>')
    expect(ts).toContain('<span class="hl-c">// hi</span>')
    expect(ts).toContain('<span class="hl-f">foo</span>')
    expect(ts).toContain('<span class="hl-n">1</span>')
    expect(highlight("def f(x):\n    return None  # done", "py")).toContain('<span class="hl-l">None</span>')
    expect(highlight('{"a": true, "b": 2}', "json")).toContain('<span class="hl-p">&quot;a&quot;</span>')
    expect(highlight('echo "$HOME" # c', "sh")).toContain('<span class="hl-c"># c</span>')
    expect(highlight('fn main() { let x = 1; println!("hi"); }', "rust")).toContain('<span class="hl-f">println!</span>')
    expect(highlight("func main() { return nil }", "go")).toContain('<span class="hl-l">nil</span>')
    expect(highlight(".a { color: #fff; }", "css")).toContain('<span class="hl-n">#fff</span>')
    expect(highlight('<a href="x">', "html")).toContain('<span class="hl-p">href</span>')
    const diff = highlight("@@ -1 +1 @@\n-old\n+new\n same", "diff")
    expect(diff).toContain('<span class="hl-dd">-old</span>')
    expect(diff).toContain('<span class="hl-da">+new</span>')
    expect(highlight("<script>", "cobol")).toBe("&lt;script&gt;")
    // nothing lost: the text comes back whole
    const code = `let s = \`a $\{b}\` + 'c' /* x */ 0x1F`
    expect(
      highlight(code, "js")
        .replace(/<[^>]+>/g, "")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&"),
    ).toBe(code)
  })

  test("long pastes become a chip and come back whole on send", () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n")
    expect(isLongPaste(long)).toBe(true)
    expect(isLongPaste("short\ntext")).toBe(false)
    expect(isLongPaste("x".repeat(801))).toBe(true)
    const label = pasteLabel(1, long)
    expect(label).toBe("[Pasted text #1 · 40 lines]")
    expect(expandPastes(`look at ${label} please`, [{ n: 1, text: long }])).toBe(`look at ${long} please`)
    // a chip with nothing behind it stays as typed
    expect(expandPastes("[Pasted text #9 · 3 lines]", [])).toBe("[Pasted text #9 · 3 lines]")
  })

  test("the embedded helpers run on their own (no outside references)", () => {
    for (const fn of [fuzzyMatch, highlight, isLongPaste, pasteLabel, expandPastes]) {
      const copy = new Function(`return (${fn.toString()})`)()
      expect(typeof copy).toBe("function")
    }
    const hl = new Function(`return (${highlight.toString()})`)()
    expect(hl("const x = 1", "ts")).toBe(highlight("const x = 1", "ts"))
    const fz = new Function(`return (${fuzzyMatch.toString()})`)()
    expect(fz("mrg", "merge")).toEqual(fuzzyMatch("mrg", "merge"))
  })

  test("the page's script doesn't shadow browser globals it relies on", () => {
    const src = webClient.toString()
    for (const g of ["history", "location", "fetch", "document", "navigator", "localStorage", "setTimeout", "close", "open", "print", "event"])
      expect(src).not.toMatch(new RegExp(`function ${g}[(]|(const|let|var) ${g}[^\\w$]`))
  })

  test("the page wires the new composer and conversation features", () => {
    expect(REMOTE_PAGE).toContain("/api/files?q=")
    expect(REMOTE_PAGE).toContain('id="pastes"')
    expect(REMOTE_PAGE).toContain("data-verbose")
    expect(REMOTE_PAGE).toContain(".hl-k")
  })
})

test("the page asks for a digest after 5+ minutes hidden, shows forecasts, and a steer/queue toggle", () => {
  expect(REMOTE_PAGE).toContain("visibilitychange")
  expect(REMOTE_PAGE).toContain("/api/digest?since=")
  expect(REMOTE_PAGE).toContain("While you were away")
  expect(REMOTE_PAGE).toContain("Spend rate")
  expect(REMOTE_PAGE).toContain('id="dlv"')
  expect(REMOTE_PAGE).toContain('data-dlv="steer"')
})
