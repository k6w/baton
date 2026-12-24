/** `baton dictation` with a made-up download (never the real one): what the installers read and what people see. */
import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Dictation } from "@batonsh/daemon"
import { BatonConfig } from "@batonsh/kernel"
import { ENGINES } from "../../daemon/src/dictation/catalog.ts"
import { cmdDictation, type DictationIo } from "./dictation.ts"

function rig(config: Partial<BatonConfig["dictation"]> = {}, platform = "win32-x64") {
  const conf = { ...BatonConfig.parse({}).dictation, ...config }
  let fetched = 0
  const service = new Dictation({
    config: () => conf,
    dir: join(mkdtempSync(join(tmpdir(), "baton-dictcli-")), "dictation"),
    platform,
    engines: ENGINES,
    retryMs: 0,
    fetch: async () => {
      fetched++
      throw new Error("offline")
    },
  })
  const run = async (sub?: string, flags: Record<string, string | boolean> = {}, io: DictationIo = {}) => {
    const lines: string[] = []
    await cmdDictation(sub, flags, ".", { service, log: (s) => lines.push(s), progress: () => {}, tty: false, ...io })
    return lines.join("\n")
  }
  return { run, fetched: () => fetched, service }
}

test("--short is what the installers read, before and after a no", async () => {
  const r = rig()
  expect(await r.run(undefined, { short: true })).toBe("missing 681")
  expect(await r.run()).toMatch(/not installed.*681 MB.*baton dictation install/)
  expect(await r.run("skip")).toContain("baton dictation install")
  expect(await r.run(undefined, { short: true })).toBe("declined 681")
  expect(await rig({ command: "x" }).run(undefined, { short: true })).toBe("installed")
  expect(await rig({ enabled: false }).run(undefined, { short: true })).toBe("unavailable")
  // Alpine has no engine
  expect(await rig({}, "linux-x64-musl").run(undefined, { short: true })).toBe("unavailable")
})

test("install says what comes from where, downloads only after a yes, and a failure is an error", async () => {
  const r = rig()
  await r.run("skip")
  await expect(r.run("install")).rejects.toThrow(/no terminal.*--yes/)
  const no = await r.run("install", { model: "whisper-base" }, { tty: true, confirm: async () => false })
  for (const s of ["Whisper base", "170 MB", "huggingface.co", "Apache-2.0", "Nothing was downloaded"]) expect(no).toContain(s)
  expect([r.fetched(), r.service.status().declined]).toEqual([0, true])
  await expect(r.run("install", { yes: true })).rejects.toThrow(/not installed.*offline/)
  expect(r.fetched()).toBeGreaterThan(0)
  // they asked for it: the next press of the key offers it again
  expect(await r.run(undefined, { short: true })).toBe("missing 681")
  await expect(r.run("install", { yes: true, model: "nope" })).rejects.toThrow(/unknown model/)
  await expect(r.run("what")).rejects.toThrow(/usage/)
  expect(await rig({ endpoint: "https://stt.test/v1" }).run("install")).toContain("stt.test")
})
