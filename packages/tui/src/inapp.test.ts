import { describe, expect, test } from "bun:test"
import { BUILTIN_COMMAND_NAMES, LOOK_STYLE_NAMES } from "@batonsh/kernel"
import { STYLES } from "@batonsh/themes"
import { LOCAL_COMMANDS, REMOTE_COMMANDS } from "./completion.ts"
import { customCommandOptions, forgetCustomCommandCache } from "./inapp.ts"

describe("reserved names stay in step with the app", () => {
  test("every command the app completes is reserved, so a custom file can't be shadowed unnoticed", () => {
    const missing = [...Object.keys(REMOTE_COMMANDS), ...Object.keys(LOCAL_COMMANDS)].filter((n) => !BUILTIN_COMMAND_NAMES.has(n))
    expect(missing).toEqual([])
  })
  test("the look preset names the daemon warns about are the app's", () => {
    expect([...LOOK_STYLE_NAMES]).toEqual(STYLES.map((s) => s.name))
  })
  test("no project: no custom completions", () => {
    forgetCustomCommandCache()
    expect(customCommandOptions(undefined)).toEqual([])
  })
})
