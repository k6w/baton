import { expect, test } from "bun:test"
import { REMOTE_PAGE, REMOTE_SCRIPT } from "../remote-page.ts"
import { readOnlyBadge, readOnlyCss, readOnlySelectors, shareTokenFromHash, watchersText } from "./readonly.ts"

const CLIENT = REMOTE_SCRIPT

test("read-only mode hides every action control: composer, autonomy, approvals, merge, interrupt, sleep, devices", () => {
  const css = readOnlyCss()
  for (const s of [
    "#composer",
    "#auto",
    "[data-merge]",
    "[data-int]",
    "[data-sleep]",
    "[data-qsend]",
    "[data-dev-revoke]",
    "[data-palette]",
    "[data-cmd]",
    "[data-run]",
    "[data-form]",
    "[data-new]",
    "[data-newchat]",
    "[data-resume]",
    "[data-commands]",
    "[data-rvopen]",
    "[data-dlv]",
    "[data-qdlv]",
    "[data-to]",
    "[data-attach]",
    "[data-model]",
    "[data-projects]",
  ])
    expect(css).toContain(`html.ro ${s}`)
  // approvals hide, but opening an agent or dismissing an item (what you see, not the run) stays
  expect(css).toContain('[data-a]:not([data-a="open"]):not([data-a="dismiss"])')
  expect(css).toContain("display: none !important")
  // the selectors still name things the page draws (a renamed attribute would silently show it again)
  for (const s of readOnlySelectors()) {
    const id = /^#([\w-]+)/.exec(s)?.[1]
    const attr = /^\[(data-[\w-]+)/.exec(s)?.[1]
    const where = `${REMOTE_PAGE}${CLIENT}`
    if (id) expect(where).toContain(`id="${id}"`)
    if (attr) expect(where).toContain(attr)
  }
  // and the page carries the stylesheet
  expect(REMOTE_PAGE).toContain("html.ro #composer")
})

test("every action the page can send goes through api(), which refuses on a read-only page", () => {
  // all POSTs are api(path, body) / act(path, body): no direct fetch to an action route
  const directPosts = [...CLIENT.matchAll(/fetch\("(\/api\/[\w/]+)"/g)].map((m) => m[1])
  // leaving is a beacon as the page closes: it acts on nothing, and a share link doesn't send it
  // a pairing link first asks (a GET) whether this browser's key still works
  expect(directPosts.sort()).toEqual(["/api/commands", "/api/dictate", "/api/leave", "/api/pair", "/api/stream"])
  expect(CLIENT).toContain("fetch(`/api/dictate/live?")
  // a recording is binary, so it is posted directly: on a share link the microphone is never wired up
  expect(CLIENT).toMatch(/if \(viewOnly\) \{\s+\$\("mic"\)\.hidden = (true|!0);?\s+return/)
  const keyCheck = /fetch\("\/api\/commands",[\s\S]*?\.then\(/.exec(CLIENT)?.[0]
  expect(keyCheck).toContain("Authorization")
  expect(keyCheck).not.toMatch(/method|body/)
  expect(CLIENT).toMatch(/if \(viewOnly \|\| !tab[^)]*\)\s+return;?\s+fetch\("\/api\/leave"/)
  expect(CLIENT).toMatch(/function api\(path, body\) \{\s+if \(viewOnly && body\)\s+return Promise\.reject/)
  // the command menu doesn't open either
  expect(CLIENT).toMatch(/e\.preventDefault\(\);?\s+if \(viewOnly\)\s+return/)
})

test("a share link's token stays in this tab: it never replaces the device's own key", () => {
  expect(CLIENT).toContain("sessionStorage.setItem(SHARE_KEY, shared)")
  expect(CLIENT).not.toMatch(/localStorage\.setItem\(TOKEN_KEY, (shared|viewOnly)\)/)
  // with a share token, a #t= in the same address is ignored
  expect(CLIENT).toContain("const tm = viewOnly ? null :")
})

test("share tokens from the address fragment", () => {
  expect(shareTokenFromHash("#v=v_abc-DEF_1")).toBe("v_abc-DEF_1")
  expect(shareTokenFromHash("#/inbox&v=v_x")).toBe("v_x")
  expect(shareTokenFromHash("#t=secret")).toBe("")
  expect(shareTokenFromHash("")).toBe("")
})

test("the badge: watching (read-only), who shared it, time left; escaped; nothing for full access", () => {
  const now = 1_000_000
  const b = readOnlyBadge({ readOnly: true, name: "Sam", sharedBy: "Ada <script>", expiresAt: now + 80 * 60_000 }, now)
  expect(b).toContain("watching (read-only)")
  expect(b).toContain("shared by Ada &lt;script&gt;")
  expect(b).toContain("1h 20m left")
  expect(readOnlyBadge({ readOnly: true, name: "Sam", sharedBy: "Ada", expiresAt: now + 5 * 60_000 }, now)).toContain("5m left")
  expect(readOnlyBadge({ readOnly: true, name: "Sam", sharedBy: "Ada", expiresAt: now - 1 }, now)).toContain("expiring")
  expect(readOnlyBadge(undefined, now)).toBe("")
  expect(readOnlyBadge(null, now)).toBe("")
})

test("the header's watchers line", () => {
  expect(watchersText([], "me", 2)).toBe("Only you")
  expect(watchersText([{ name: "me" }], "me", 2)).toBe("Only you")
  expect(
    watchersText(
      [
        { name: "Sam", readOnly: true },
        { name: "iPhone", readOnly: false },
      ],
      "me",
      2,
    ),
  ).toBe("2 watching: Sam (read-only), iPhone")
  expect(watchersText([{ name: "a" }, { name: "b" }, { name: "c" }], "", 2)).toBe("3 watching: a, b +1")
})

test("the helpers run on their own (they are embedded with toString())", () => {
  for (const f of [shareTokenFromHash, readOnlyBadge, watchersText]) {
    const g = new Function(`return (${f.toString()})`)() as typeof f
    expect(typeof g).toBe("function")
  }
  const badge = new Function(`return (${readOnlyBadge.toString()})`)() as typeof readOnlyBadge
  expect(badge({ readOnly: true, name: "x", sharedBy: "y", expiresAt: 120_000 }, 0)).toContain("2m left")
})
