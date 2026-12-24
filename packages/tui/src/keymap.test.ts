import { afterEach, describe, expect, test } from "bun:test"
import { BatonConfig } from "@batonsh/kernel"
import { completions } from "./completion.ts"
import { fromOption, Keymap, keyString, keyText, setMacKeys } from "./keymap.ts"
import { parseHints } from "./ui/Modal.tsx"

afterEach(() => setMacKeys(false))
/** The key a typed character arrives as, and what it counts as. */
const typed = (ch: string, box?: string) => keyString(fromOption({ name: ch, sequence: ch }, box))

describe("the option key on a Mac", () => {
  test("the characters option types are its shortcuts", () => {
    setMacKeys(true)
    const got = Object.fromEntries([..."√◊∫†¬π®µçø"].map((ch) => [ch, typed(ch)]))
    expect(got).toEqual({
      ...{ "√": "alt+v", "◊": "alt+v", "∫": "alt+b", "†": "alt+t", "¬": "alt+l", π: "alt+p" },
      ...{ "®": "alt+r", µ: "alt+m", ç: "alt+c", ø: "alt+o" },
    })
    expect(new Keymap().resolve(fromOption({ name: "√" }, "a draft"), ["input", "global"])).toBe("input.dictate")
  })

  test("letters of real languages stay text in the message box; ® and µ once there is some", () => {
    setMacKeys(true)
    expect([typed("ç", ""), typed("ø", ""), typed("ç", "fran")]).toEqual(["ç", "ø", "ç"])
    // Greek: π, and its own μ (U+03BC), which option+m doesn't type
    expect([typed("π", "Αυτό "), typed("\u03bc", ""), typed("\u03bc")]).toEqual(["π", "\u03bc", "\u03bc"])
    expect([typed("µ", ""), typed("µ", "5 "), typed("®", "Baton")]).toEqual(["alt+m", "µ", "®"])
    expect([typed("√", "sqrt "), typed("é", ""), typed("v", "")]).toEqual(["alt+v", "é", "v"])
    // a terminal that reports the modifier too leaves no doubt
    expect(keyString(fromOption({ name: "ç", option: true, meta: true }, "x"))).toBe("alt+c")
  })

  test("elsewhere nothing changes", () => {
    expect([typed("√"), keyText("alt+v"), new Keymap().display("alt+v")]).toEqual(["√", "alt+v", "alt+v"])
  })

  test("a Mac reads option, in key names, hints and command help; bindings stay alt", () => {
    setMacKeys(true)
    const km = new Keymap({}, { leader: "alt+x" })
    expect([km.display("alt+v"), km.display("<leader> m"), km.display("ctrl+p")]).toEqual(["option+v", "option+x m", "ctrl+p"])
    expect(km.keysFor("input.dictate")).toEqual(["alt+v", "f8", "ctrl+f"])
    expect(parseHints(keyText("esc hide · alt+b reopens"))).toEqual([
      ["esc", "hide"],
      ["option+b", "reopens"],
    ])
    expect(keyText("default+x, salt+y")).toBe("default+x, salt+y")
    const run = { projectRoot: "", agents: new Map() } as unknown as Parameters<typeof completions>[1]
    expect(completions("/timeline", run, BatonConfig.parse({}))[0]?.detail).toContain("(option+l)")
  })
})
