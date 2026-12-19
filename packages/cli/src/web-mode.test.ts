import { describe, expect, test } from "bun:test"
import { browserCommand, hasTui, shouldOpenBrowser, startsInWeb } from "./web-mode.ts"

describe("web mode", () => {
  test("opens the browser on a normal run", () => {
    expect(shouldOpenBrowser({}, {})).toBe(true)
  })
  test("never opens a browser with --no-open, in CI or in tests", () => {
    expect(shouldOpenBrowser({ "no-open": true }, {})).toBe(false)
    expect(shouldOpenBrowser({}, { CI: "true" })).toBe(false)
    expect(shouldOpenBrowser({}, { NODE_ENV: "test" })).toBe(false)
    expect(shouldOpenBrowser({}, { BATON_NO_OPEN: "1" })).toBe(false)
  })
  test("uses the platform's opener", () => {
    expect(browserCommand("http://127.0.0.1:1/", "darwin")).toEqual(["open", "http://127.0.0.1:1/"])
    expect(browserCommand("http://x/#p=1&q=2", "win32")).toEqual(["rundll32", "url.dll,FileProtocolHandler", "http://x/#p=1&q=2"])
    expect(browserCommand("http://x/", "linux")).toEqual(["xdg-open", "http://x/"])
  })
  test("--web or ui.start = web starts the web view, --tui overrides the setting", () => {
    expect(startsInWeb({}, "tui")).toBe(false)
    expect(startsInWeb({ web: true }, "tui")).toBe(true)
    expect(startsInWeb({}, "web")).toBe(true)
    expect(startsInWeb({ tui: true }, "web")).toBe(false)
  })

  test("a TUI among the viewers means someone else is using the team", () => {
    expect(hasTui([{ via: "web" }, { via: "tui" }])).toBe(true)
    expect(hasTui([{ via: "web" }])).toBe(false)
    expect(hasTui(undefined)).toBe(false)
  })
})
