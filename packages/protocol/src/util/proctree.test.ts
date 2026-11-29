import { expect, test } from "bun:test"
import { buildTrees, parseProcStat, parsePs, parseWindowsProcs, procName, readProcessTable } from "./proctree.ts"

const MB = 1024 * 1024

test("procName strips directories and .exe", () => {
  expect(procName("C:\\Program Files\\nodejs\\node.exe")).toBe("node")
  expect(procName("/usr/local/bin/claude")).toBe("claude")
  expect(procName("msedge.EXE")).toBe("msedge")
})

test("Windows: Win32_Process rows → trees per agent", () => {
  const text = [
    "4\t0\t1000\tSystem",
    "100\t4\t50000000\texplorer.exe",
    // agent a: claude.exe → node MCP, uv → python
    "200\t1\t300000000\tclaude.exe",
    "201\t200\t80000000\tnode.exe",
    "202\t200\t10000000\tuv.exe",
    "203\t202\t60000000\tpython.exe",
    "204\t201\t400000000\tmsedge.exe",
    // agent b: codex
    "300\t1\t120000000\tcodex.exe",
    "301\t300\t5000000\tpwsh.exe",
    "garbage line",
    "",
  ].join("\r\n")
  const rows = parseWindowsProcs(text)
  expect(rows).toHaveLength(9)
  const trees = buildTrees(
    rows,
    new Map([
      ["a", [200]],
      ["b", [300]],
      ["gone", [999]],
    ]),
  )
  const a = trees.get("a")
  expect(a?.rss).toBe(300000000 + 80000000 + 10000000 + 60000000 + 400000000)
  expect(a?.procs.map((p) => p.name)).toEqual(["msedge", "claude", "node", "python", "uv"])
  expect(trees.get("b")?.procs.map((p) => p.pid)).toEqual([300, 301])
  expect(trees.get("gone")).toEqual({ rss: 0, procs: [] })
})

test("Linux: /proc/<pid>/stat lines (names with spaces and parens)", () => {
  const stats = [
    "500 (claude) S 1 500 500 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 11 0 100 1000000 25000 18446744073709551615",
    "501 (node) S 500 500 500 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 11 0 100 1000000 10000 18446744073709551615",
    "502 (python3 (mcp)) S 501 500 500 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 11 0 100 1000000 5000 18446744073709551615",
    "600 (bash) S 1 600 600 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 11 0 100 1000000 700 18446744073709551615",
  ]
  const rows = stats.map((s) => parseProcStat(s)).filter((r) => !!r)
  expect(rows[2]).toEqual({ pid: 502, ppid: 501, rss: 5000 * 4096, name: "python3 (mcp)" })
  expect(parseProcStat("nonsense")).toBeUndefined()
  const t = buildTrees(rows, new Map([["a", [500]]])).get("a")
  expect(t?.procs.map((p) => p.pid)).toEqual([500, 501, 502])
  expect(t?.rss).toBe((25000 + 10000 + 5000) * 4096)
})

test("macOS: ps -axo pid,ppid,rss,comm", () => {
  const text = `    1     0  12000 /sbin/launchd
  700     1 250000 /Users/x/.local/bin/claude
  701   700  90000 /opt/homebrew/bin/node
  702   701 300000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
  703     1   1000 /bin/zsh
`
  const rows = parsePs(text)
  expect(rows[3]).toEqual({ pid: 702, ppid: 701, rss: 300000 * 1024, name: "Google Chrome" })
  const t = buildTrees(rows, new Map([["a", [700]]])).get("a")
  expect(t?.procs.map((p) => p.name)).toEqual(["Google Chrome", "claude", "node"])
})

test("a process counts once; ppid cycles (pid reuse) end", () => {
  const rows = [
    { pid: 10, ppid: 11, rss: 1 * MB, name: "a" },
    { pid: 11, ppid: 10, rss: 2 * MB, name: "b" },
    { pid: 12, ppid: 12, rss: 3 * MB, name: "self" },
  ]
  const trees = buildTrees(
    rows,
    new Map([
      ["x", [10]],
      ["y", [11, 12]],
    ]),
  )
  expect(trees.get("x")?.procs.map((p) => p.pid)).toEqual([11, 10])
  expect(trees.get("y")?.procs.map((p) => p.pid)).toEqual([12])
})

test("the live process table includes this process", async () => {
  const rows = await readProcessTable()
  expect(rows.some((r) => r.pid === process.pid)).toBe(true)
}, 30_000)
