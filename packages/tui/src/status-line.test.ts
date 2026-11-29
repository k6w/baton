import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { renderTemplate, templateChips } from "./components/StatusBar.tsx"
import { burnRate, ctxBar, firstLine, formatElapsed, parseAnsi, runStatusCommand } from "./status-line.ts"

test("parseAnsi keeps SGR colours and drops every other escape", () => {
  const s = parseAnsi("\x1b[1;31mred\x1b[0m plain \x1b[38;5;46mg\x1b[38;2;1;2;3mt\x1b[2J\x1b]0;title\x07!\x07", "#999999")
  expect(s.map((x) => x.text).join("")).toBe("red plain gt!")
  expect(s[0]).toMatchObject({ text: "red", fg: "#cd0000", bold: true })
  expect(s[1]).toMatchObject({ text: " plain ", fg: "#999999" })
  expect(s[1]!.bold).toBeUndefined()
  expect(s[2]!.fg).toBe("#00ff00")
  expect(s[3]!.fg).toBe("#010203")
})

test("firstLine, elapsed, ctx bar, burn rate", () => {
  expect(firstLine("\n  \nhello\nworld")).toBe("hello")
  expect(formatElapsed(42_000)).toBe("42s")
  expect(formatElapsed(12 * 60_000 + 5_000)).toBe("12m 05s")
  expect(formatElapsed(3_720_000)).toBe("1h 02m")
  expect(ctxBar(62)).toBe("▰▰▰▱▱")
  expect(ctxBar(100)).toBe("▰▰▰▰▰")
  const t0 = 1_000_000
  expect(burnRate([{ ts: t0, cost: 0 }], t0)).toBeUndefined()
  // $0.50 over 6 minutes = $5/h
  expect(
    burnRate(
      [
        { ts: t0, cost: 1 },
        { ts: t0 + 360_000, cost: 1.5 },
      ],
      t0 + 360_000,
    ),
  ).toBeCloseTo(5)
  // samples older than the window don't count
  expect(
    burnRate(
      [
        { ts: t0 - 20 * 60_000, cost: 0 },
        { ts: t0, cost: 1 },
        { ts: t0 + 60_000, cost: 1 },
      ],
      t0 + 60_000,
    ),
  ).toBe(0)
})

test("multi-part variables render all their pieces", () => {
  const v = {
    custom: {
      text: "ab",
      parts: [
        { text: "a", fg: "#ff0000" },
        { text: "b", fg: "#00ff00" },
      ],
    },
  }
  expect(renderTemplate("x {custom} y", v, "#fff").map((s) => s.fg)).toEqual(["#fff", "#ff0000", "#00ff00", "#fff"])
  expect(templateChips("{custom}", v, "#fff")[0]!.segs.length).toBe(2)
})

test("status command gets the run as JSON on stdin and returns its first line", async () => {
  const payload = { run: { id: "r1", mode: "orchestrator", autonomy: "normal", cost: 1.5, tokens: 10, repo: "demo" }, agents: [], attention: 2 }
  const dir = mkdtempSync(join(tmpdir(), "baton-status-"))
  const script = join(dir, "status.js")
  writeFileSync(script, `const j = JSON.parse(await Bun.stdin.text()); console.log("\x1b[32m" + j.run.repo + " " + j.attention); console.log("second")`)
  const cmd = `bun "${script}"`
  const out = await runStatusCommand(cmd, payload, { timeoutMs: 5000 })
  expect(out).toBe("\x1b[32mdemo 2")
  // failing or slow commands give nothing (the bar keeps its last value)
  expect(await runStatusCommand(`bun -e "process.exit(3)"`, payload, { timeoutMs: 5000 })).toBeUndefined()
  expect(await runStatusCommand(`bun -e "await Bun.sleep(3000)"`, payload, { timeoutMs: 200 })).toBeUndefined()
})

test("a status command that times out is killed with everything it started", async () => {
  const dir = mkdtempSync(join(tmpdir(), "baton-status-"))
  const beat = join(dir, "grandchild-beat")
  const child = join(dir, "child.ts")
  const parent = join(dir, "parent.ts")
  // the grandchild writes a heartbeat until it's killed
  writeFileSync(
    child,
    `const fs = require("node:fs")\nfor (let i = 0; ; i++) {\n  fs.writeFileSync(${JSON.stringify(beat)}, String(i))\n  await Bun.sleep(100)\n}\n`,
  )
  writeFileSync(parent, `Bun.spawn([process.execPath, ${JSON.stringify(child)}], { stdout: "inherit" })\nawait Bun.sleep(60_000)\n`)
  const payload = { run: {}, agents: [] } as never
  // quoted program and argument: cmd.exe must get them intact
  const run = runStatusCommand(`"${process.execPath}" "${parent}"`, payload, { timeoutMs: 5000 })
  expect(await run).toBeUndefined()
  expect(existsSync(beat)).toBe(true)
  await Bun.sleep(1500)
  const a = readFileSync(beat, "utf8")
  await Bun.sleep(1000)
  expect(readFileSync(beat, "utf8")).toBe(a)
}, 30_000)
