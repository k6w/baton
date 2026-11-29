import { describe, expect, test } from "bun:test"
import { REMOTE_PAGE } from "./remote-page.ts"
import { webClient } from "./web/client.ts"
import { expandPastes, fuzzyMatch, highlight, isLongPaste, pasteLabel, tabFor } from "./web/compose.ts"
import { ICON_PATHS } from "./web/icons.ts"
import { STYLES } from "./web/styles.ts"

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
  // the spend block: the pace per hour and where it ends up
  expect(REMOTE_PAGE).toContain("by the end")
  expect(REMOTE_PAGE).toContain("f.spendPerHour")
  expect(REMOTE_PAGE).toContain('id="dlv"')
  expect(REMOTE_PAGE).toContain('data-dlv="steer"')
})

/** The stylesheet minus every @media block whose condition mentions `cond` (braces matched). */
function withoutBlocks(css: string, cond: string): string {
  let out = ""
  let i = 0
  for (;;) {
    const at = css.indexOf("@media", i)
    const open = at < 0 ? -1 : css.indexOf("{", at)
    if (at < 0 || open < 0) return out + css.slice(i)
    if (!css.slice(at, open).includes(cond)) {
      out += css.slice(i, open + 1)
      i = open + 1
      continue
    }
    let depth = 1
    let j = open + 1
    while (depth && j < css.length) {
      if (css[j] === "{") depth++
      else if (css[j] === "}") depth--
      j++
    }
    out += css.slice(i, at)
    i = j
  }
}

describe("the redesign: icons, navigation and motion", () => {
  test("every icon the page draws is in the sprite, all on the one 20px grid", () => {
    const src = webClient.toString()
    const used = new Set([...src.matchAll(/icon\("([\w-]+)"/g)].map((m) => m[1] as string))
    // names picked at run time: tool kinds, inbox kinds, tabs, palette rows
    for (const n of ["term", "read", "edit", "write", "delete", "search", "web", "fetch", "think", "check", "tool", "msg", "wait", "merge", "agents"])
      used.add(n)
    for (const n of ["inbox", "lead", "changes", "run", "plan", "activity", "bolt", "alert", "eye", "device", "stop"]) used.add(n)
    for (const n of used) expect(ICON_PATHS[n], `icon "${n}"`).toBeDefined()
    expect(REMOTE_PAGE).toContain('<symbol id="i-lead" viewBox="0 0 20 20">')
    for (const d of Object.values(ICON_PATHS)) {
      // stroke drawings only: colour and weight come from the stylesheet
      expect(d).not.toMatch(/stroke-width|fill="#|stroke="#/)
      // nothing drawn outside the box
      for (const n of d.replace(/transform="[^"]*"/g, "").match(/-?\d*\.?\d+/g) ?? []) expect(Math.abs(Number(n))).toBeLessThanOrEqual(20)
    }
  })

  test("the phone's tab bar: places in thumb reach, the run sheet behind Run", () => {
    expect(tabFor("inbox", false)).toBe("inbox")
    expect(tabFor("agent", false)).toBe("agents")
    expect(tabFor("diff", false)).toBe("changes")
    expect(tabFor("activity", false)).toBe("run")
    expect(tabFor("plan", false)).toBe("run")
    expect(tabFor("lead", true)).toBe("run")
    const src = webClient.toString()
    expect(src).toMatch(/\["run", "run", "Run"\]/)
    expect(src).toContain('data-menu aria-haspopup="dialog"')
    expect(REMOTE_PAGE).toContain('id="side"')
    expect(REMOTE_PAGE).toContain('class="grab"')
    // hidden while the on-screen keyboard is up, and clear of the home indicator
    expect(STYLES).toMatch(/body\.kb \.tabbar \{[^}]*translate/)
    expect(STYLES).toMatch(/\.tabbar \{[^}]*env\(safe-area-inset-bottom\)/)
  })

  test("one motion system: shared tokens, interruptible transitions, reduced motion respected", () => {
    for (const t of ["--dur-press", "--dur-fast", "--dur-exit", "--dur-base", "--dur-sheet", "--ease-out", "--ease-drawer", "--ease-pop", "--stagger"])
      expect(STYLES).toContain(`${t}:`)
    expect(STYLES).not.toMatch(/transition:\s*all/)
    // keyframes only for looping status and one-shot bumps; everything you interact with transitions
    const frames = [...STYLES.matchAll(/@keyframes (\w+)/g)].map((m) => m[1]).sort()
    expect(frames).toEqual(["breathe", "bump", "halo", "spin", "sweep"])
    // presence: entrances start from @starting-style, exits have their own state
    for (const sel of [".enter", ".leaving", ".toast.out", ".scrim.out", ".skel"]) expect(STYLES).toContain(sel)
    // every entrance, and every scale on press, lives under no-preference
    const outside = withoutBlocks(STYLES.replace(/\/\*[\s\S]*?\*\//g, ""), "prefers-reduced-motion: no-preference")
    expect(outside).not.toContain("@starting-style")
    expect(outside).not.toMatch(/:active[^{]*\{[^}]*scale/)
    // frequent things are instant: switching views, the command menu opening, keyboard navigation
    expect(STYLES).not.toContain(".content.swap")
    expect(STYLES).not.toMatch(/@starting-style \{[^}]*\.pal[ ,{]/)
    expect(STYLES).toContain(".no-motion *::before")
    // hover only for fine pointers; touch gets :active
    expect(STYLES).not.toMatch(/@media \(hover: hover\) \{/)
    const src = webClient.toString()
    expect(src).toContain("instantly(() => go(")
    expect(src).toContain("prefers-reduced-motion: reduce")
    expect(src).toContain('classList.add("leaving")')
    expect(src).toContain("closeLayer()")
  })
})

describe("the desktop layout: run header, agent marks, message types", () => {
  test("a run header with the project, branch, lead status and autonomy as a labelled control", () => {
    expect(REMOTE_PAGE).toContain('id="runhead"')
    expect(REMOTE_PAGE).toContain('id="autoSlot"')
    const src = webClient.toString()
    // one autonomy switch, moved between the header (wide) and the run sheet (phones)
    expect(src).toMatch(/phone\(\) \? \$\("autoSlot"\) : \$\("rhctl"\)/)
    expect(src).toContain('class="rh-lead')
  })

  test("agents are shown by their adapter's mark with live status, never a letter square", () => {
    const src = webClient.toString()
    expect(src).not.toContain('class="face"')
    expect(src).toContain('class="am')
    expect(STYLES).toMatch(/\.am > \.led \{/)
  })

  test("code blocks get a header with their language and Copy; chat and Baton's notes stay quiet", () => {
    const src = webClient.toString()
    expect(src).toContain('class="code-h"')
    expect(src).toContain('t.closest(".code")')
    expect(src).toContain('quiet ? "quiet " : ""')
    expect(STYLES).toMatch(/\.ho\.quiet \{/)
    // folded, a note is one line that opens in place; the View menu holds the conversation switches
    expect(src).toContain('class="ho-line" data-toggle=')
    expect(REMOTE_PAGE).toContain('id="vmenu" role="menu"')
    expect(src).toContain("data-coordsw")
    expect(STYLES).toMatch(/\.side-foot > \.vswitch \{ display: none; \}/)
    // results are not boxes: a rail, not a ring
    expect(STYLES).toMatch(/\.ho \{[^}]*inset 2px 0 0 var\(--rail\)/)
  })

  test("utility icons share the node trait, and thinking is no longer a sparkle", () => {
    for (const n of ["search", "delete", "info", "tool", "web", "bolt", "think", "fetch", "copy", "cmd", "check"]) expect(ICON_PATHS[n]).toContain("<circle")
    expect(ICON_PATHS.think).not.toMatch(/l1\.35 3\.9/)
  })
})
