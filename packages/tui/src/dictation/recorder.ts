/**
 * Recording for dictation. Windows (winmm.ts) and macOS (mac.ts) need nothing installed; Linux uses the first recorder
 * that is there and works, and so does macOS if its own way fails: each prints raw 16 kHz mono samples to its stdout, so no file is written.
 * The recorder runs in the terminal app, not the daemon: the system asks for the microphone on behalf of the
 * terminal the user is looking at.
 */
import { augmentedPath, which } from "@batonsh/protocol"
import { macRecorderCommand } from "./mac.ts"
import { windowsRecorder } from "./winmm.ts"

export interface RecordOptions {
  device?: string
  onAudio: (pcm: Int16Array) => void
  /** Recording ended by itself (unplugged, killed). */
  onError: (e: Error) => void
}
export interface Recorder {
  /** Resolves once the microphone is open; `stop` delivers what is left to `onAudio`, then closes it. */
  start(o: RecordOptions): Promise<{ stop(): Promise<void> }>
  devices(): Promise<string[]>
}

export interface Tool {
  argv: string[]
  env?: Record<string, string>
  /** How long it may take to its first sound, when that is longer than usual. */
  firstSoundMs?: number
}

/** macOS may first ask the user whether the terminal may use the microphone. */
const PERMISSION_MS = 30_000

const RAW = ["-t", "raw", "-r", "16000", "-e", "signed-integer", "-b", "16", "-c", "1", "-"]
const FFMPEG = ["-ac", "1", "-ar", "16000", "-f", "s16le", "-flush_packets", "1", "-"]
const ffmpeg = (format: string, input: string): Tool => ({
  argv: ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-fflags", "nobuffer", "-f", format, "-i", input, ...FFMPEG],
})

/** The recorders worth trying, best first. */
export function recordTools(platform: string, device?: string): Tool[] {
  const sox: Tool = { argv: ["sox", "-q", "-d", ...RAW], ...(device ? { env: { AUDIODEV: device } } : {}) }
  if (platform === "darwin")
    return [
      { argv: macRecorderCommand(device ? ["--device", device] : []), firstSoundMs: PERMISSION_MS },
      sox,
      ffmpeg("avfoundation", `:${device ?? "default"}`),
    ]
  return [
    { argv: ["parecord", "--raw", "--rate=16000", "--channels=1", "--format=s16le", "--latency-msec=50", ...(device ? [`--device=${device}`] : [])] },
    { argv: ["arecord", "-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1", ...(device ? ["-D", device] : [])] },
    sox,
    ffmpeg("pulse", device ?? "default"),
    ffmpeg("alsa", device ?? "default"),
  ]
}

export function installHint(platform: string): string {
  return platform === "darwin"
    ? "Another recorder may work: brew install sox"
    : "recording needs one of parecord (pulseaudio-utils), arecord (alsa-utils), sox or ffmpeg: install one with your package manager"
}

/** Why no recorder got a sound, from their own words. */
export function recordProblem(said: string, platform: string, env: Record<string, string | undefined> = process.env): string {
  if (env.SSH_CONNECTION || env.SSH_TTY) return "this session runs over SSH, so the microphone is on the other computer: dictate in a local terminal"
  if (/permission|not authori[sz]ed|denied|not permitted/i.test(said))
    return platform === "darwin"
      ? "macOS blocked the microphone: allow your terminal in System Settings › Privacy & Security › Microphone, then restart it"
      : `no permission to use the microphone (${said})`
  return `no microphone could be opened${said ? ` (${said})` : ""}`
}

/** How long a recorder may take to deliver its first sound (macOS asks for permission meanwhile). */
const FIRST_SOUND_MS = 4000

export function toolRecorder(
  platform: string,
  tools = recordTools,
  find: (bin: string) => string | undefined = which,
  firstSoundMs = FIRST_SOUND_MS,
): Recorder {
  return {
    async start(o) {
      const found = tools(platform, o.device).flatMap((t) => {
        const bin = t.argv[0] === process.execPath ? process.execPath : find(t.argv[0] as string)
        return bin ? [{ ...t, argv: [bin, ...t.argv.slice(1)] }] : []
      })
      if (!found.length) throw new Error(installHint(platform))
      const said: string[] = []
      for (const t of found) {
        const r = await run(t, o, t.firstSoundMs ?? firstSoundMs)
        if (typeof r !== "string") return r
        if (r && !said.includes(r)) said.push(r)
      }
      const problem = recordProblem(said.join("; "), platform)
      const only = platform === "darwin" && found.every((t) => t.argv[0] === process.execPath)
      throw new Error(only && problem.startsWith("no microphone could") ? `${problem}. ${installHint(platform)}` : problem)
    },
    async devices() {
      if (platform === "darwin") {
        const p = Bun.spawn(macRecorderCommand(["--list"]), { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true })
        return (await new Response(p.stdout).text()).split("\n").filter(Boolean)
      }
      const pactl = find("pactl")
      const arecord = find("arecord")
      const [cmd, parse] = pactl
        ? [[pactl, "list", "short", "sources"], (l: string) => l.split("\t")[1]]
        : arecord
          ? [[arecord, "-L"], (l: string) => (/^\S/.test(l) && l !== "null" ? l : undefined)]
          : [undefined, () => undefined]
      if (!cmd) return []
      const p = Bun.spawn(cmd as string[], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true })
      const out = await new Response(p.stdout).text()
      return out.split("\n").flatMap((l) => (parse as (l: string) => string | undefined)(l) ?? [])
    },
  }
}

/** Start one recorder: the running recording, or what it said when it gave up before any sound came. */
async function run(t: Tool, o: RecordOptions, firstSoundMs: number): Promise<{ stop(): Promise<void> } | string> {
  const p = Bun.spawn(t.argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, PATH: augmentedPath(), ...t.env } })
  let said = ""
  const errors = (async () => {
    for await (const c of p.stderr) said = `${said}${new TextDecoder().decode(c)}`.slice(-2000)
  })().catch(() => {})
  let stopping = false
  /** Ended by itself: said once. */
  const broke = (why: string) => {
    if (stopping) return
    stopping = true
    o.onError(new Error(why))
  }
  let first: () => void = () => {}
  const sound = new Promise<void>((r) => {
    first = r
  })
  const reading = (async () => {
    let odd: Uint8Array | undefined
    for await (const c of p.stdout) {
      const all: Uint8Array = odd ? Buffer.concat([odd, c]) : c
      const even = all.length & ~1
      // copies: a Buffer's own slice() is a view, and its `.buffer` holds more than the slice
      odd = even < all.length ? new Uint8Array(all.subarray(even)) : undefined
      if (even) o.onAudio(new Int16Array(new Uint8Array(all.subarray(0, even)).buffer))
      first()
    }
  })().catch((e: unknown) => {
    broke(`the recording broke off: ${e instanceof Error ? e.message : String(e)}`)
    p.kill("SIGKILL")
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<"late">((r) => {
    timer = setTimeout(() => r("late"), firstSoundMs)
  })
  const outcome = await Promise.race([sound.then(() => "sound" as const), p.exited.then(() => "exit" as const), late])
  clearTimeout(timer)
  const lastWords = () => said.trim().split("\n").at(-1)?.trim().slice(0, 200) ?? ""
  if (outcome === "exit") {
    await Promise.race([errors, Bun.sleep(200)])
    return lastWords()
  }
  if (outcome === "late") {
    p.kill("SIGKILL")
    return lastWords() || "it stayed silent"
  }
  void p.exited.then(async () => {
    if (stopping) return
    await Promise.race([errors, Bun.sleep(200)])
    broke(`the recording stopped${lastWords() ? `: ${lastWords()}` : ""}`)
  })
  return {
    async stop() {
      stopping = true
      // an interrupt lets them write out what they still hold
      p.kill("SIGINT")
      const ended = await Promise.race([reading.then(() => true), Bun.sleep(800).then(() => false)])
      if (!ended) p.kill("SIGKILL")
    },
  }
}

export const systemRecorder = (): Recorder => (process.platform === "win32" ? windowsRecorder : toolRecorder(process.platform))
