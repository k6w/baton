/**
 * Notification sounds: your own file per kind (notify.sounds), the system's sounds (notify.sound =
 * "system": macOS afplay, Linux pw-play / paplay with the freedesktop theme, Windows Media sounds
 * through PowerShell), or Baton's own short chimes (notify.sound = "builtin", synthesized once into
 * the state dir). Without a player it rings the terminal bell. Never blocks, never overlaps (at most
 * one sound every 1.5 s, unless it's the Settings test button).
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { type BatonConfig, stateDir } from "@batonsh/kernel"

export const SOUND_KINDS = ["approval", "question", "done", "error", "merge"] as const

const MAC: Record<string, string> = { approval: "Ping", question: "Tink", done: "Glass", error: "Basso", merge: "Hero" }
const FREEDESKTOP: Record<string, string> = {
  approval: "message-new-instant",
  question: "message",
  done: "complete",
  error: "dialog-error",
  merge: "complete",
}
const WINDOWS: Record<string, string> = {
  approval: "Windows Notify System Generic",
  question: "Windows Notify Messaging",
  done: "Windows Print complete",
  error: "Windows Critical Stop",
  merge: "Windows Notify Email",
}

let last = 0

export interface PlayCommand {
  cmd: string[]
  /** Extra environment for the player (the file path on Windows). */
  env?: Record<string, string>
}

/**
 * The command that plays a sound file on this machine, or undefined (→ bell). The path never goes
 * into PowerShell's command text (it has more quote characters than `'`): it travels in $env:BATON_SND.
 */
export function player(platform = process.platform, which: (bin: string) => string | null = Bun.which): ((file: string) => PlayCommand) | undefined {
  if (platform === "darwin" && which("afplay")) return (f) => ({ cmd: ["afplay", f] })
  if (platform === "win32") {
    const ps = which("powershell") ?? which("pwsh")
    if (!ps) return undefined
    return (f) => ({
      cmd: ["powershell", "-NoProfile", "-NonInteractive", "-Command", "(New-Object Media.SoundPlayer $env:BATON_SND).PlaySync()"],
      env: { BATON_SND: f },
    })
  }
  for (const bin of ["pw-play", "paplay", "aplay"]) if (which(bin)) return (f) => ({ cmd: [bin, f] })
  return undefined
}

/** The file that would play for this kind (undefined → bell). */
export function soundFile(kind: string, cfg: BatonConfig["notify"], platform = process.platform): string | undefined {
  const custom = cfg.sounds[kind]
  if (custom) {
    const p = custom.replace(/^~(?=[/\\])/, homedir())
    return existsSync(p) ? p : undefined
  }
  if (cfg.sound === "builtin") return builtinSound(kind)
  if (cfg.sound !== "system") return undefined
  if (platform === "darwin") {
    const p = `/System/Library/Sounds/${MAC[kind] ?? "Pop"}.aiff`
    return existsSync(p) ? p : undefined
  }
  if (platform === "win32") {
    const media = join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "Media")
    const p = join(media, `${WINDOWS[kind] ?? "Windows Notify"}.wav`)
    return existsSync(p) ? p : existsSync(join(media, "Windows Notify.wav")) ? join(media, "Windows Notify.wav") : undefined
  }
  for (const ext of ["oga", "ogg", "wav"]) {
    const p = `/usr/share/sounds/freedesktop/stereo/${FREEDESKTOP[kind] ?? "complete"}.${ext}`
    if (existsSync(p)) return p
  }
  return undefined
}

/** Notes (Hz) of Baton's chime for each kind: rising for "needs you", a chord for done, falling for errors. */
export const CHIMES: Record<string, number[]> = {
  approval: [659.25, 880],
  question: [880, 659.25, 880],
  done: [523.25, 659.25, 783.99],
  error: [392, 293.66],
  merge: [587.33, 783.99],
}

/** A short chime as a 16-bit mono PCM WAV. */
export function chimeWav(notes: readonly number[], opts: { rate?: number; noteMs?: number; volume?: number } = {}): Uint8Array {
  const rate = opts.rate ?? 22050
  const per = Math.round((rate * (opts.noteMs ?? 110)) / 1000)
  const n = per * notes.length
  const vol = opts.volume ?? 0.35
  const buf = new ArrayBuffer(44 + n * 2)
  const v = new DataView(buf)
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i))
  }
  str(0, "RIFF")
  v.setUint32(4, 36 + n * 2, true)
  str(8, "WAVE")
  str(12, "fmt ")
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, "data")
  v.setUint32(40, n * 2, true)
  for (let k = 0; k < notes.length; k++) {
    const f = notes[k]!
    for (let i = 0; i < per; i++) {
      const tt = i / rate
      // quick attack, exponential decay: a soft bell, no clicks
      const env = Math.min(1, i / (rate * 0.004)) * Math.exp(-tt * 18)
      const s = (Math.sin(2 * Math.PI * f * tt) + 0.3 * Math.sin(4 * Math.PI * f * tt)) * env * vol
      v.setInt16(44 + (k * per + i) * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true)
    }
  }
  return new Uint8Array(buf)
}

/** Path of Baton's own chime for a kind, written to the state dir on first use. */
export function builtinSound(kind: string, dir = join(stateDir(), "sounds")): string | undefined {
  const notes = CHIMES[kind] ?? CHIMES.approval!
  const p = join(dir, `${CHIMES[kind] ? kind : "approval"}.wav`)
  try {
    if (!existsSync(p)) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(p, chimeWav(notes))
    }
    return p
  } catch {
    return undefined
  }
}

/** Play the sound for a kind. `force` (the Settings test button) skips the 1.5 s throttle and plays even with sound off. */
export function playSound(kind: string, cfg: BatonConfig["notify"], opts: { force?: boolean } = {}): "played" | "bell" | "throttled" {
  const now = Date.now()
  if (!opts.force && now - last < 1500) return "throttled"
  last = now
  const file = soundFile(kind, opts.force && cfg.sound === "off" ? { ...cfg, sound: "builtin" } : cfg)
  const play = player()
  if (!file || !play) {
    process.stdout.write("\x07")
    return "bell"
  }
  try {
    // absolute, so a file named "-x.wav" is never read as a player option
    const { cmd, env } = play(resolve(file))
    Bun.spawn(cmd, { windowsHide: true, stdout: "ignore", stderr: "ignore", stdin: "ignore", ...(env ? { env: { ...process.env, ...env } } : {}) }).unref()
    return "played"
  } catch {
    process.stdout.write("\x07")
    return "bell"
  }
}
