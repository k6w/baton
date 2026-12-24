/**
 * `baton dictation`: set voice dictation up, or not, without the app. The installers (install.sh, install.ps1) use
 * it too: `--short` tells them whether to ask, `install --yes` and `skip` carry out the answer. The download itself
 * is the daemon's (daemon/src/dictation), which every client shares.
 */
import { Dictation, type DictationConfig } from "@batonsh/daemon"
import { loadConfig } from "@batonsh/kernel"
import type { DictationStatus } from "@batonsh/protocol"
import { ask } from "./init.ts"
import { c } from "./style.ts"

export const DICTATION_USAGE = "usage: baton dictation [status | install [--model <name>] [--yes] | remove | skip]"
const INSTALL = "baton dictation install"

type DictationFlags = Record<string, string | boolean>

export interface DictationIo {
  /** Tests: a service with small pinned files. */
  service?: Dictation
  log?: (s: string) => void
  /** Rewrites one line on a terminal. */
  progress?: (s: string) => void
  tty?: boolean
  confirm?: (q: string) => Promise<boolean>
}

const mb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`
const offered = (s: DictationStatus, id = s.model?.id) => s.offer?.models.find((m) => m.id === id)

/** One line for the installers: `installed`, `declined <MB>`, `missing <MB>` or `unavailable`. */
export function shortStatus(s: DictationStatus): string {
  if (s.state === "ready") return "installed"
  if (s.state !== "setup") return "unavailable"
  return `${s.declined ? "declined" : "missing"} ${Math.max(1, Math.round((offered(s)?.bytes ?? 0) / 1e6))}`
}

export async function cmdDictation(sub: string | undefined, flags: DictationFlags, root: string, io: DictationIo = {}): Promise<void> {
  const log = io.log ?? console.log
  const config = io.service ? undefined : loadConfig({ projectRoot: root }).config.dictation
  const d = io.service ?? new Dictation({ config: () => config as DictationConfig })
  const s = d.status()
  if (flags.short) return log(shortStatus(s))
  switch (sub) {
    case undefined:
    case "status":
      return log(describe(s))
    case "install":
      return install(d, s, flags, io, log)
    case "skip":
      log(
        d.decline().state === "ready"
          ? "Voice dictation is already set up, so it stays. `baton dictation remove` deletes it."
          : `Voice dictation is not installed. To add it later:  ${INSTALL}`,
      )
      return
    case "remove": {
      const { freed } = await d.remove().catch((e: NodeJS.ErrnoException) => {
        // Windows: a daemon that has the speech model loaded holds its files
        if (e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES")
          throw new Error("a running Baton is using the speech engine: try again ten minutes after the last dictation, or use /dictate remove there")
        throw e
      })
      log(freed ? `${c.green("✓")} removed the speech engine and models (${mb(freed)}). To add them again:  ${INSTALL}` : "nothing was downloaded")
      return
    }
    default:
      throw new Error(DICTATION_USAGE)
  }
}

function describe(s: DictationStatus): string {
  if (s.state === "ready") return `${c.green("✓")} voice dictation is set up: ${s.where}${s.model ? ` with ${s.model.title}` : ""}`
  if (s.state === "off") return "voice dictation is switched off (dictation.enabled in your config)"
  if (s.state === "setup") return `voice dictation is not installed. To add it (${mb(offered(s)?.bytes ?? 0)}):  ${INSTALL}`
  return s.error ?? "voice dictation is not available"
}

async function install(d: Dictation, s: DictationStatus, flags: DictationFlags, io: DictationIo, log: (s: string) => void): Promise<void> {
  const model = flags.model
  if (model === true) throw new Error(DICTATION_USAGE)
  if (s.state === "off" || s.state === "unsupported") throw new Error(describe(s))
  if (s.engine !== "local") return log(`nothing to install: your config sends recordings to ${s.where}`)
  const id = typeof model === "string" ? model : s.model?.id
  const m = offered(s, id)
  // what comes from where, before anything is fetched; without an offer the config names a model that is here
  if (m?.bytes && s.offer) {
    log(`${m.title} speech model (${m.license}, ${m.source}) and the ${s.offer.engine.name} engine (${s.offer.engine.license}):`)
    log(c.dim(`${mb(m.bytes)} from ${m.hosts.join(" and ")}, to ${s.offer.dir}. It runs on this computer.`))
    if (!flags.yes) {
      if (!(io.tty ?? process.stdin.isTTY)) throw new Error(`no terminal to ask on: ${INSTALL} --yes downloads it without asking`)
      if (!(await (io.confirm ?? ask)("Download it?"))) return log("Nothing was downloaded.")
    }
  }
  const stop = () => void d.cancelSetup()
  process.once("SIGINT", stop)
  const live = io.progress ?? (process.stdout.isTTY ? (x: string) => process.stdout.write(`\r${x}\x1b[K`) : undefined)
  let shown = 0
  const timer = setInterval(() => {
    const p = d.status().progress
    if (!p?.total) return
    const line = `downloading: ${mb(p.done)} of ${mb(p.total)}`
    if (live) return void live(line)
    // a log file gets a line per quarter
    const quarter = Math.floor((p.done / p.total) * 4)
    if (quarter > shown) log(line)
    shown = Math.max(shown, quarter)
  }, 500)
  try {
    d.setup({ consent: true, ...(typeof model === "string" ? { model } : {}) })
    await d.settled()
  } finally {
    clearInterval(timer)
    process.off("SIGINT", stop)
    live?.("")
  }
  const after = d.status()
  if (after.error || after.state !== "ready") throw new Error(`voice dictation was not installed: ${after.error ?? after.state}`)
  log(`${c.green("✓")} voice dictation is ready: ${process.platform === "darwin" ? "option" : "alt"}+v in Baton, or the microphone in the web app`)
}
