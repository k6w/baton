import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { REMOTE_PAGE, REMOTE_SCRIPT } from "./remote-page.ts"
import { webBoot } from "./web/client.ts"
import { fuzzyMatch, highlight, isLongPaste, pasteLabel, spending, tabFor, withPastes } from "./web/compose.ts"
import { ICON_PATHS } from "./web/icons.ts"
import { LOGO_OF, LOGO_SPRITE, LOGOS } from "./web/logos.ts"
import { webNet } from "./web/net.ts"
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
  test("the spend meter follows the budget, which counts from the resume; the run's total is named apart", () => {
    // resumed: $8 in the whole run, $1 since the resume, heading for $2 of $4
    const f = { projectedUsd: 9, budgetUsd: 4, budgetUsed: 0.25, budgetProjected: 0.5 }
    expect(spending(8, f)).toEqual({ spent: 1, end: 2, limit: 4, used: 0.25, whole: 8 })
    // never resumed: one figure
    expect(spending(1, f)).toEqual({ spent: 1, end: 2, limit: 4, used: 0.25 })
    // no budget: the run's own total and forecast
    expect(spending(8, { projectedUsd: 9 })).toEqual({ spent: 8, end: 9 })
    expect(spending(0)).toEqual({ spent: 0, end: 0 })
  })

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

  test("a long paste is a chip beside the text and goes out whole after it; one line stays text", () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n")
    expect(isLongPaste(long)).toBe(true)
    expect(isLongPaste("short\ntext")).toBe(false)
    expect(isLongPaste(`${"x".repeat(500)}\n${"y".repeat(500)}`)).toBe(true)
    expect(isLongPaste(`${"x".repeat(900)}\n`)).toBe(false)
    expect(isLongPaste("x".repeat(4001))).toBe(true)
    expect(pasteLabel(1, long)).toBe("Pasted text #1 · 40 lines")
    expect(pasteLabel(2, "x")).toBe("Pasted text #2 · 1 line")
    expect(withPastes("look at this", [{ text: long }, { text: "two" }])).toBe(`look at this\n\n${long}\n\ntwo`)
    expect(withPastes("just text", [])).toBe("just text")
    expect(withPastes("@codex-1", [{ text: "log" }])).toBe("@codex-1 log")
    expect(withPastes("", [{ text: long }])).toBe(long)
    // what you paste is never run as a command or sent to an agent it happens to name
    expect(withPastes("", [{ text: "/kill all" }])).toBe("Pasted text:\n\n/kill all")
  })

  test("the embedded helpers run on their own (no outside references)", () => {
    for (const fn of [fuzzyMatch, highlight, isLongPaste, pasteLabel, withPastes]) {
      const copy = new Function(`return (${fn.toString()})`)()
      expect(typeof copy).toBe("function")
    }
    const hl = new Function(`return (${highlight.toString()})`)()
    expect(hl("const x = 1", "ts")).toBe(highlight("const x = 1", "ts"))
    const fz = new Function(`return (${fuzzyMatch.toString()})`)()
    expect(fz("mrg", "merge")).toEqual(fuzzyMatch("mrg", "merge"))
  })

  test("the page's script doesn't shadow browser globals it relies on", () => {
    const src = REMOTE_SCRIPT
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

test("the page asks for a digest after 5+ minutes hidden, shows forecasts, and queue, steer and stop-and-send for a working agent", () => {
  expect(REMOTE_PAGE).toContain("visibilitychange")
  expect(REMOTE_PAGE).toContain("/api/digest?since=")
  expect(REMOTE_PAGE).toContain("While you were away")
  // the spend block: the pace per hour and where it ends up
  expect(REMOTE_PAGE).toContain("by the end")
  expect(REMOTE_PAGE).toMatch(/f\??\.spendPerHour/)
  expect(REMOTE_PAGE).toContain('id="dlv"')
  // all three, by name, for a new message and for one that is waiting
  for (const w of ["queue", "steer", "interrupt"]) expect(REMOTE_SCRIPT).toMatch(new RegExp(`\\["${w}", "[A-Z]`))
  expect(REMOTE_SCRIPT).toContain("data-qdlv=")
  expect(REMOTE_SCRIPT).toContain("/api/deliver")
  expect(REMOTE_SCRIPT).toMatch(/store\.set\("delivery", id\)/)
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
    const src = REMOTE_SCRIPT
    const used = new Set([...src.matchAll(/(?:icon|doIt)\("([\w-]+)"/g)].map((m) => m[1] as string))
    // the regex still finds them (a renamed helper would make this test empty)
    expect(used.size).toBeGreaterThan(20)
    // names picked at run time: tool kinds, inbox kinds, tabs, palette rows
    for (const n of ["term", "read", "edit", "write", "delete", "search", "web", "fetch", "think", "check", "tool", "msg", "wait", "merge", "agents"])
      used.add(n)
    for (const n of ["inbox", "lead", "changes", "run", "plan", "activity", "bolt", "alert", "eye", "device", "stop", "undo", "pin", "branch"]) used.add(n)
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
    const src = REMOTE_SCRIPT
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
    expect(frames).toEqual(["breathe", "bump", "spin"])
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
    const src = REMOTE_SCRIPT
    expect(src).toMatch(/instantly\(\(\) => W\.go\(/)
    expect(REMOTE_PAGE).toContain("prefers-reduced-motion: reduce")
    expect(src).toContain('classList.add("leaving")')
    expect(src).toContain("closeLayer(")
  })
})

describe("the layout: team, conversation, actions", () => {
  test("a header for where you are, and autonomy as one labelled control in the actions", () => {
    expect(REMOTE_PAGE).toContain('id="runhead"')
    expect(REMOTE_PAGE).toContain('id="insp" aria-label="Actions and details"')
    const src = REMOTE_SCRIPT
    expect(src.match(/id="auto"/g)?.length).toBe(1)
    expect(src).toContain('id="auto" role="radiogroup" aria-label="When agents ask you"')
    expect(src).toContain('role="radio" aria-checked=')
    for (const level of ["ask", "normal", "auto", "yolo"]) expect(src).toMatch(new RegExp(`\\["${level}", "\\w+", "`))
  })

  test("agents are shown by their own logo with live status, never by letters", () => {
    const src = REMOTE_SCRIPT
    expect(src).not.toContain('class="face"')
    expect(src).toContain('class="ab ')
    expect(src).toContain('href="#l-')
    expect(STYLES).toMatch(/\.ab > i \{/)
    expect(STYLES).toMatch(/\.ab\.work::after \{/)
    // every adapter's logo is a drawing in the page
    for (const id of Object.values(LOGO_OF)) expect(REMOTE_PAGE, id).toContain(`<symbol id="l-${id}"`)
    for (const id of ["claude", "codex", "gemini", "opencode", "cursor", "copilot", "goose", "qwen"]) expect(LOGO_OF[id], id).toBeDefined()
    expect(LOGO_SPRITE.match(/<symbol /g)?.length).toBe(Object.keys(LOGOS).length)
    // the page's copies are the files in docs/assets/agents, whatever else the process has imported
    for (const [name, svg] of Object.entries(LOGOS))
      expect(svg, name).toBe(
        readFileSync(join(import.meta.dir, `../../../docs/assets/agents/${name}.svg`), "utf8")
          .replace(/\r\n/g, "\n")
          .trim(),
      )
    expect(LOGO_SPRITE).not.toMatch(/<script|\son\w+=|href="http/)
  })

  test("code blocks get a header with their language and Copy; chat and Baton's notes stay quiet", () => {
    const src = REMOTE_SCRIPT
    expect(src).toContain('class="code-h"')
    expect(src).toContain('closest(".code")')
    // folded, a note is one line that opens in place; the switches for what a conversation shows are in the actions
    expect(src).toContain('class="say-h" data-toggle=')
    expect(STYLES).toMatch(/\.say-h \{/)
    expect(src).toContain("data-coordsw")
    expect(src).toContain("data-verbose")
  })

  test("nothing can be wider than the page: long words break, code and tables scroll or wrap in their own box", () => {
    expect(STYLES).toMatch(/\.md \{[^}]*overflow-wrap: anywhere/)
    expect(STYLES).toMatch(/\.pt \{[^}]*overflow-wrap: anywhere/)
    expect(STYLES).toMatch(/\.tbl \{[^}]*overflow-x: auto/)
    expect(STYLES).toMatch(/\.code pre \{[^}]*overflow: auto/)
    expect(STYLES).toMatch(/\.code pre\.wrap, \.well pre \{[^}]*white-space: pre-wrap[^}]*overflow-wrap: anywhere/)
    expect(STYLES).toMatch(/\.content \{[^}]*min-width: 0/)
  })

  test("the page uses the command, catalogue, spawn and history routes, with buttons for each", () => {
    for (const path of [
      "/api/commands",
      "/api/command",
      "/api/catalog",
      "/api/spawn",
      "/api/runs",
      "/api/runs/resume",
      "/api/runs/new",
      "/api/runs/rename",
      "/api/runs/pin",
    ])
      expect(REMOTE_SCRIPT, path).toContain(path)
    for (const attr of ["data-new", "data-newchat", 'data-go="history"', "data-resume", "data-commands", "data-form", "data-run"])
      expect(REMOTE_PAGE, attr).toContain(attr)
  })

  test("utility icons share the node trait, and thinking is no longer a sparkle", () => {
    for (const n of ["search", "delete", "info", "tool", "web", "bolt", "think", "fetch", "copy", "cmd", "check"]) expect(ICON_PATHS[n]).toContain("<circle")
    expect(ICON_PATHS.think).not.toMatch(/l1\.35 3\.9/)
  })
})

describe("the live stream", () => {
  /** net.ts on its own, as the page runs it, with the browser replaced by what a test can steer. */
  function net(answer: (n: number) => Response | Promise<Response>) {
    const on: Record<string, () => void> = {}
    const waits: { fn: () => void; ms: number }[] = []
    const stored: string[] = []
    const seen: Record<string, string>[] = []
    const gates: string[] = []
    const add = (name: string, fn: () => void) => {
      on[name] = fn
    }
    const W: any = {
      S: { feeds: {}, conn: "connecting", me: "you" },
      doc: { addEventListener: add, visibilityState: "visible", documentElement: { classList: { add() {} } } },
      esc: (s: string) => s,
      gate: (t: string) => gates.push(t),
      token: "key",
      viewOnly: false,
      TOKEN_KEY: "k",
      drawConn() {},
      news() {},
      draw() {},
      toast() {},
    }
    const storage = { getItem: () => null, setItem: (k: string) => stored.push(`set ${k}`), removeItem: (k: string) => stored.push(`remove ${k}`) }
    const fetchIt = (_path: string, o: { headers: Record<string, string> }) => {
      seen.push(o.headers)
      return Promise.resolve(answer(seen.length))
    }
    const setTimer = (fn: () => void, ms: number) => waits.push({ fn, ms })
    new Function("window", "fetch", "sessionStorage", "localStorage", "setInterval", "setTimeout", "clearTimeout", `return (${webNet.toString()})`)(
      { addEventListener: add },
      fetchIt,
      storage,
      storage,
      () => 0,
      setTimer,
      () => {},
    )(W)
    return { W, on, waits, stored, seen, gates }
  }
  const settle = () => new Promise((r) => setTimeout(r, 5))
  const view = (text: string) =>
    `${JSON.stringify({
      now: 1,
      feeds: {
        a: [
          { k: "text", id: "1", text: "same" },
          { k: "text", id: "2", text },
        ],
      },
    })}\n`

  test("a lost stream retries by itself with growing pauses, for as long as it takes", async () => {
    const t = net(() => new Response("", { status: 503 }))
    t.W.connect()
    await settle()
    for (let i = 0; i < 12; i++) {
      t.waits.at(-1)?.fn()
      await settle()
    }
    expect(t.seen.length).toBe(13)
    const ms = t.waits.map((w) => w.ms)
    expect(ms[0]).toBeLessThanOrEqual(600)
    expect(ms.at(-1)).toBeGreaterThan(7000)
    expect(Math.max(...ms)).toBeLessThanOrEqual(12_000)
    // the same id every time, so a reconnect replaces its own old stream
    expect(new Set(t.seen.map((h) => h["x-baton-client"])).size).toBe(1)
    expect(t.seen[0]?.["x-baton-client"]).toMatch(/^[0-9a-f]{24}$/)
  })

  test("coming back online or to the tab retries at once, then catches up keeping what didn't change", async () => {
    const t = net((n) => (n === 1 ? new Response(view("before")) : n === 2 ? new Response("", { status: 503 }) : new Response(view("after"))))
    t.W.connect()
    await settle()
    const first = t.W.S.feeds.a
    expect(first[1].text).toBe("before")
    // the first stream ended
    expect(t.W.S.conn).toBe("offline")
    t.waits.at(-1)?.fn()
    await settle()
    expect(t.seen.length).toBe(2)
    for (const e of ["online", "focus", "visibilitychange"]) expect(t.on[e]).toBeFunction()
    t.on.online?.()
    await settle()
    expect(t.seen.length).toBe(3)
    expect(t.W.S.feeds.a[1].text).toBe("after")
    expect(t.W.S.feeds.a[0]).toBe(first[0])
  })

  test("a refused key shows the pairing page but stays stored", async () => {
    const t = net(() => new Response("{}", { status: 401 }))
    t.W.connect()
    await settle()
    expect(t.gates).toEqual(["This device was signed out"])
    expect(t.waits).toEqual([])
    expect(t.stored.filter((x) => x.startsWith("remove"))).toEqual([])
  })
})

test("an open dialog closes when the page changes, except the first question about your name", () => {
  let closed = 0
  let keep = false
  const on: Record<string, () => void> = {}
  const el = {
    addEventListener() {},
    querySelector: (s: string) => (s === "[data-keep]" && keep ? {} : null),
    scrollHeight: 0,
    scrollTop: 0,
    clientHeight: 0,
  }
  const W: any = {
    S: { view: null, route: { name: "lead", id: "" }, me: "you" },
    $: () => el,
    doc: { querySelectorAll: () => [], visibilityState: "visible" },
    parseRoute: () => ({ name: "changes", id: "" }),
    drawConn() {},
    liveLeave() {},
    tab() {},
    connect() {},
    loadCommands() {},
    endSearch() {},
    closeLayer: (now: boolean) => {
      expect(now).toBe(true)
      closed++
    },
  }
  const pushed: string[] = []
  const names = ["window", "location", "history", "ResizeObserver", "setInterval"]
  new Function(...names, `return (${webBoot.toString()})`)(
    { addEventListener: (n: string, fn: () => void) => (on[n] = fn) },
    { hash: "#/lead" },
    { pushState: (_s: unknown, _t: string, h: string) => pushed.push(h) },
    class {
      observe() {}
    },
    () => 0,
  )(W)
  expect(closed).toBe(0)
  W.go("history")
  expect(pushed).toEqual(["#/history"])
  expect(closed).toBe(1)
  // the browser's own Back button too
  on.popstate?.()
  expect(W.S.route.name).toBe("changes")
  expect(closed).toBe(2)
  keep = true
  W.go("lead")
  expect(closed).toBe(2)
})
