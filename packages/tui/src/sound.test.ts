import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BatonConfig, noticeFor, RunState, shouldNotify } from "@batonsh/kernel"
import { builtinSound, CHIMES, chimeWav, player, SOUND_KINDS, soundFile } from "./sound.ts"

const notify = (o: Record<string, unknown> = {}) => BatonConfig.parse({ notify: o }).notify

test("chimes are valid PCM WAV files, one per kind", () => {
  for (const k of SOUND_KINDS) expect(CHIMES[k]).toBeDefined()
  const wav = chimeWav([440, 880], { rate: 8000, noteMs: 50 })
  const v = new DataView(wav.buffer)
  expect(new TextDecoder().decode(wav.slice(0, 4))).toBe("RIFF")
  expect(new TextDecoder().decode(wav.slice(8, 12))).toBe("WAVE")
  expect(v.getUint32(24, true)).toBe(8000)
  expect(v.getUint32(40, true)).toBe(2 * 400 * 2) // 2 notes × 400 samples × 16 bit
  const dir = mkdtempSync(join(tmpdir(), "baton-snd-"))
  const p = builtinSound("done", dir)!
  expect(readFileSync(p).length).toBeGreaterThan(44)
  expect(builtinSound("nope", dir)).toBe(join(dir, "approval.wav"))
})

test("soundFile: your file, builtin, system per platform, off", () => {
  const dir = mkdtempSync(join(tmpdir(), "baton-snd-"))
  const mine = join(dir, "ding.wav")
  writeFileSync(mine, "x")
  expect(soundFile("approval", notify({ sounds: { approval: mine } }))).toBe(mine)
  expect(soundFile("approval", notify({ sound: "off" }))).toBeUndefined()
  expect(soundFile("question", notify({ sound: "builtin" }))).toMatch(/question\.wav$/)
  if (process.platform === "win32") expect(soundFile("error", notify({ sound: "system" }), "win32")).toMatch(/Windows Critical Stop\.wav$/)
})

test("player: PowerShell on Windows, afplay on macOS, pw-play on Linux, none → bell", () => {
  const has = (bins: string[]) => (b: string) => (bins.includes(b) ? `/bin/${b}` : null)
  const win = player("win32", has(["powershell"]))!
  const hostile = "x’) ; Write-Output INJECTED ; (’.wav"
  const w = win(hostile)
  // the path never enters the PowerShell command text: it travels in an environment variable
  expect(w.cmd).toEqual(["powershell", "-NoProfile", "-NonInteractive", "-Command", "(New-Object Media.SoundPlayer $env:BATON_SND).PlaySync()"])
  expect(w.cmd.join(" ")).not.toContain("INJECTED")
  expect(w.env).toEqual({ BATON_SND: hostile })
  expect(player("darwin", has(["afplay"]))!("a").cmd).toEqual(["afplay", "a"])
  expect(player("linux", has(["paplay"]))!("a").cmd).toEqual(["paplay", "a"])
  expect(player("linux", has([]))).toBeUndefined()
})

test.if(process.platform === "win32")("a hostile sound file name can't run PowerShell code", () => {
  const w = player("win32", (b) => (b === "powershell" ? b : null))!("x’) ; Write-Output INJECTED ; (’.wav")
  // swap PlaySync for something that echoes the path, so the run is quick and visible
  const cmd = [
    ...w.cmd.slice(0, -1),
    w.cmd.at(-1)!.replace("(New-Object Media.SoundPlayer $env:BATON_SND).PlaySync()", "Write-Output ('path=' + $env:BATON_SND)"),
  ]
  const r = Bun.spawnSync(cmd, { env: { ...process.env, ...w.env }, stdout: "pipe", stderr: "pipe" })
  const out = r.stdout.toString()
  expect(out).toContain("path=")
  expect(out.split(/\r?\n/).some((l) => l.trim() === "INJECTED")).toBe(false)
})

test("questions are their own notify kind (on by default, through focus mode)", () => {
  const run = new RunState()
  const e = {
    type: "question.requested",
    agentId: "a1",
    ts: 1,
    seq: 1,
    runId: "r",
    data: { requestId: "q", questions: [{ question: "Which db?", header: "db", options: [], multiSelect: false }] },
  }
  const n = noticeFor(e as never, run)!
  expect(n.kind).toBe("question")
  expect(shouldNotify(n, notify(), false).desktop).toBe(true)
  expect(shouldNotify(n, notify(), false, true).desktop).toBe(true)
  expect(shouldNotify(n, notify({ events: ["approval"] }), false).desktop).toBe(false)
})
