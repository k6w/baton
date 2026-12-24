/** The model's process, seen from the daemon: started on demand, kept warm between clips, gone when idle. */
import { join } from "node:path"
import { readLines } from "@batonsh/protocol"
import { REPLY, type WorkerJob, type WorkerReply } from "./worker.ts"

export interface SpeechEngine {
  /** Resolves once the model is loaded. */
  ready: Promise<void>
  transcribe(pcm: Int16Array): Promise<string>
  stop(): void
  /** Resolves when the process has ended. */
  gone: Promise<unknown>
  readonly dead: boolean
}

/** From source: the worker's entry file; compiled: this same binary's hidden command. */
export function workerCommand(): string[] {
  const compiled = !!process.env.BATON_TARGET || /\$bunfs|~BUN/.test(Bun.main)
  return compiled ? [process.execPath, "dictation-worker"] : [process.execPath, join(import.meta.dir, "worker-main.ts")]
}

export function startEngine(job: WorkerJob, command = workerCommand()): SpeechEngine {
  const p = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true })
  const waiting: { resolve: (text: string) => void; reject: (e: Error) => void }[] = []
  let dead = false
  let complaint = ""
  const expect = () => new Promise<string>((resolve, reject) => waiting.push({ resolve, reject }))
  const fail = (why: string) => {
    dead = true
    for (const w of waiting.splice(0)) w.reject(new Error(why))
  }
  const send = (line: string) => {
    p.stdin.write(`${line}\n`)
    p.stdin.flush()
  }
  void (async () => {
    for await (const line of readLines(p.stderr)) if (line.trim()) complaint = line.trim()
  })().catch(() => {})
  void (async () => {
    for await (const line of readLines(p.stdout)) {
      if (!line.startsWith(REPLY)) continue
      const r = JSON.parse(line.slice(REPLY.length)) as WorkerReply
      const w = waiting.shift()
      if ("error" in r) w?.reject(new Error(r.error))
      else w?.resolve("text" in r ? r.text : "")
    }
  })().catch(() => {})
  void p.exited.then((code) => fail(`the speech engine stopped (exit code ${code})${complaint ? `: ${complaint.slice(0, 300)}` : ""}`))
  const ready = expect().then(() => {})
  // nobody may be waiting for a model that was only being warmed up
  ready.catch(() => {})
  send(JSON.stringify(job))
  return {
    ready,
    transcribe: (pcm) => {
      if (dead) return Promise.reject(new Error("the speech engine stopped"))
      const r = expect()
      send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64"))
      return r
    },
    stop: () => {
      dead = true
      p.kill()
    },
    gone: p.exited,
    get dead() {
      return dead
    },
  }
}
