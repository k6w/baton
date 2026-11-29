import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "./config.ts"

test("ui.digest_after_s and ui.takeover survive loadConfig (declared, with defaults)", () => {
  process.env.BATON_CONFIG_DIR = mkdtempSync(join(tmpdir(), "baton-cfg-"))
  const dir = mkdtempSync(join(tmpdir(), "baton-uikeys-"))
  mkdirSync(join(dir, ".baton"), { recursive: true })
  writeFileSync(join(dir, ".baton", "config.toml"), '[ui]\ndigest_after_s = 60\ntakeover = "attach"\n')
  const { config } = loadConfig({ projectRoot: dir })
  expect(config.ui.digest_after_s).toBe(60)
  expect(config.ui.takeover).toBe("attach")
  const plain = loadConfig({ projectRoot: mkdtempSync(join(tmpdir(), "baton-uikeys-")) }).config
  expect(plain.ui.digest_after_s).toBe(300)
  expect(plain.ui.takeover).toBe("embedded")
})
