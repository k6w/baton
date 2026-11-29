import { expect, test } from "bun:test"
import {
  ancestry,
  findLeftovers,
  mentionsDir,
  type ProcDetail,
  parseLsofCwd,
  parseLsofListen,
  parseNetstat,
  parsePsCommands,
  parsePsDetail,
  parseSs,
  parseWindowsDetail,
  readProcessDetails,
  underDir,
} from "./procsweep.ts"

const MB = 1024 ** 2
const T0 = 1_800_000_000_000
const WT = "/home/me/proj/.baton/worktrees/w1"

const ROWS: ProcDetail[] = [
  { pid: 1, ppid: 0, rss: MB, name: "init" },
  { pid: 10, ppid: 1, rss: 50 * MB, name: "baton", started: T0 - 100_000 },
  // the user's: editor and dev server in the project root, a shell opened in the worktree before the agent
  { pid: 20, ppid: 1, rss: 400 * MB, name: "code", cwd: "/home/me/proj", started: T0 - 3_600_000 },
  { pid: 21, ppid: 1, rss: 90 * MB, name: "node", cwd: "/home/me/proj", cmd: "node /home/me/proj/server.js", started: T0 + 5_000 },
  { pid: 22, ppid: 1, rss: 5 * MB, name: "zsh", cwd: WT, started: T0 - 60_000 },
  // a sibling directory with the same prefix is not the worktree
  { pid: 23, ppid: 1, rss: 5 * MB, name: "node", cwd: `${WT}-old`, started: T0 + 1_000 },
  // the agent's: a nohup'd dev server (cwd), a tool named by path, its child, a marked process
  { pid: 30, ppid: 1, rss: 150 * MB, name: "node", cwd: `${WT}/web`, cmd: "node vite", started: T0 + 10_000 },
  { pid: 31, ppid: 30, rss: 40 * MB, name: "esbuild", cwd: "/", started: T0 + 11_000 },
  { pid: 32, ppid: 1, rss: 20 * MB, name: "python", cwd: "/tmp", cmd: `python ${WT}/tools/watch.py`, started: T0 + 12_000 },
  { pid: 33, ppid: 1, rss: 900 * MB, name: "blender", cwd: "/home/me", agentId: "a1", started: T0 + 13_000 },
  // another agent's marked process
  { pid: 34, ppid: 1, rss: 30 * MB, name: "node", cwd: "/tmp", agentId: "a2", started: T0 + 13_000 },
]

test("sweep by cwd / command line / marker, with children; user processes and older ones never listed", () => {
  const out = findLeftovers({ rows: ROWS, agentId: "a1", worktree: WT, since: T0, exclude: new Set([10]), ports: new Map([[30, [5173]]]), win: false })
  expect(out.map((p) => [p.pid, p.via])).toEqual([
    [33, "env"],
    [30, "cwd"],
    [31, "child"],
    [32, "cmdline"],
  ])
  expect(out.find((p) => p.pid === 30)?.ports).toEqual([5173])
  for (const user of [10, 20, 21, 22, 23, 34]) expect(out.some((p) => p.pid === user)).toBe(false)
})

test("without a worktree only the job and the marker count", () => {
  const out = findLeftovers({ rows: ROWS, agentId: "a1", jobPids: [21], since: T0, win: false })
  expect(out.map((p) => p.pid).sort()).toEqual([21, 33])
})

test("excluded pids stay out even when the job lists them; a child older than its parent is pid reuse", () => {
  const rows: ProcDetail[] = [
    { pid: 5, ppid: 1, rss: MB, name: "daemon", started: T0 },
    { pid: 6, ppid: 9, rss: MB, name: "old", started: T0 - 10_000 },
    { pid: 9, ppid: 1, rss: MB, name: "blender", started: T0 + 1000 },
  ]
  const out = findLeftovers({ rows, agentId: "x", jobPids: [5, 9], exclude: new Set([5]), win: false })
  expect(out.map((p) => p.pid)).toEqual([9])
  // Windows: the console host of a job member is not listed on its own
  const withHost = [...rows, { pid: 11, ppid: 9, rss: MB, name: "conhost", started: T0 + 1100 }]
  expect(findLeftovers({ rows: withHost, agentId: "x", jobPids: [9, 11], win: true }).map((p) => p.pid)).toEqual([9])
})

test("Windows paths: case and slashes don't matter", () => {
  const wt = "C:\\Users\\me\\proj\\.baton\\worktrees\\w1"
  expect(underDir("c:/users/ME/proj/.baton/worktrees/w1/src", wt, true)).toBe(true)
  expect(underDir("C:\\Users\\me\\proj", wt, true)).toBe(false)
  expect(mentionsDir('"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\me\\proj\\.baton\\worktrees\\w1\\dev.js', wt, true)).toBe(true)
  expect(mentionsDir("node C:\\Users\\me\\proj\\.baton\\worktrees\\w10\\dev.js", wt, true)).toBe(false)
  expect(mentionsDir(`node "${wt}"`, wt, true)).toBe(true)
})

test("ancestry: this process up to the root", () => {
  const rows = [
    { pid: 1, ppid: 0, rss: 0, name: "init" },
    { pid: 50, ppid: 1, rss: 0, name: "terminal" },
    { pid: 60, ppid: 50, rss: 0, name: "baton" },
    { pid: 70, ppid: 60, rss: 0, name: "agent" },
  ]
  expect([...ancestry(rows, 60)].sort((a, b) => a - b)).toEqual([1, 50, 60])
})

test("parsers: Windows CIM rows, netstat, ss, lsof, ps", () => {
  const win = parseWindowsDetail(
    [
      "4\t0\t1000\t0\tSystem\t\t",
      '900\t4\t52428800\t1800000000000\tblender.exe\tC:\\Blender\\blender.exe\t"C:\\Blender\\blender.exe" --background  scene.blend',
      "bad",
      "",
    ].join("\r\n"),
  )
  expect(win).toEqual([
    { pid: 4, ppid: 0, rss: 1000, name: "System" },
    {
      pid: 900,
      ppid: 4,
      rss: 52428800,
      name: "blender",
      started: 1800000000000,
      exe: "C:\\Blender\\blender.exe",
      cmd: '"C:\\Blender\\blender.exe" --background  scene.blend',
    },
  ])
  const ns = parseNetstat(
    [
      "Active Connections",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1512",
      "  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       900",
      "  TCP    [::]:5173              [::]:0                 LISTENING       900",
      "  TCP    127.0.0.1:50000        127.0.0.1:5173         ESTABLISHED     77",
    ].join("\r\n"),
  )
  expect(ns.get(900)).toEqual([5173])
  expect(ns.has(77)).toBe(false)
  const ss = parseSs(
    [
      'LISTEN 0      511          0.0.0.0:3000      0.0.0.0:*    users:(("node",pid=4242,fd=20))',
      'LISTEN 0      4096            [::]:8080         [::]:*    users:(("python3",pid=55,fd=3),("python3",pid=56,fd=3))',
    ].join("\n"),
  )
  expect(ss.get(4242)).toEqual([3000])
  expect(ss.get(56)).toEqual([8080])
  expect(parseLsofListen("p123\nf20\nn*:3000\nn127.0.0.1:3001\np9\nn[::1]:9229\n").get(123)).toEqual([3000, 3001])
  expect(parseLsofCwd("p123\nfcwd\nn/Users/me/proj/.baton/worktrees/w1\n").get(123)).toBe("/Users/me/proj/.baton/worktrees/w1")
  const ps = parsePsDetail("  321     1  20480 Sun Nov 29 10:00:00 2026 /Applications/Blender.app/Contents/MacOS/Blender\nnope\n")
  expect(ps[0]).toMatchObject({ pid: 321, ppid: 1, rss: 20480 * 1024, name: "Blender" })
  expect(ps[0]?.started).toBe(Date.parse("Sun Nov 29 10:00:00 2026"))
  expect(parsePsCommands("  321 /usr/bin/node /x/y.js --port 3\n").get(321)).toBe("/usr/bin/node /x/y.js --port 3")
})

test("readProcessDetails finds this process with its command line", async () => {
  const rows = await readProcessDetails()
  const me = rows.find((r) => r.pid === process.pid)
  expect(me).toBeDefined()
  expect(me?.started).toBeGreaterThan(0)
}, 30_000)
