/**
 * Onboarding state + starter-task suggestions derived from the repository.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, extname, join } from "node:path"
import { stateDir } from "@batonsh/kernel"

export interface Onboarding {
  welcomed?: boolean
  /** Guide lessons already opened (ids). */
  lessons?: string[]
  /** How often you've used each hinted command (ui.hints = auto retires a hint at HINT_RETIRE). */
  keys?: Record<string, number>
  /** Index of the next tip on the empty lead pane. */
  tip?: number
}

/** Uses after which a hint stops showing (ui.hints = auto). */
export const HINT_RETIRE = 3

/** Whether a hint for `id` still shows: always, or (auto) until you've used it HINT_RETIRE times. */
export function hintShows(mode: "auto" | "always" | "never", uses: Record<string, number> | undefined, id: string | undefined): boolean {
  if (mode === "never") return false
  if (mode === "always" || !id) return true
  return (uses?.[id] ?? 0) < HINT_RETIRE
}

function file(): string {
  return join(stateDir(), "onboarding.json")
}

export function loadOnboarding(): Onboarding {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as Onboarding
  } catch {
    return {}
  }
}

export function saveOnboarding(o: Onboarding): void {
  try {
    mkdirSync(stateDir(), { recursive: true })
    writeFileSync(file(), JSON.stringify(o, null, 2))
  } catch {}
}

const SOURCE = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".py",
  ".go",
  ".rs",
  ".rb",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".cpp",
  ".cs",
  ".php",
  ".ex",
  ".vue",
  ".svelte",
])

function isTest(p: string): boolean {
  return /(^|\/)(tests?|__tests__|spec)\//.test(p) || /[._-](test|spec)\.[a-z]+$/.test(p) || /_test\.go$/.test(p) || /(^|\/)test_[^/]+\.py$/.test(p)
}

/** Three concrete first tasks for this repo (falls back to generic ones). */
export function suggestTasks(root: string): string[] {
  const out: string[] = []
  let files: string[] = []
  try {
    const r = Bun.spawnSync(["git", "ls-files"], { windowsHide: true, cwd: root, stdout: "pipe", stderr: "ignore" })
    if (r.exitCode === 0) files = r.stdout.toString().split("\n").filter(Boolean).slice(0, 5000)
  } catch {}
  const src = files.filter((f) => SOURCE.has(extname(f)) && !isTest(f) && !f.includes("node_modules/") && !f.startsWith("."))
  const tested = new Set(
    files.filter(isTest).map((f) =>
      basename(f)
        .replace(/[._-](test|spec)(?=\.)/, "")
        .replace(/^test_/, "")
        .replace(/_test(?=\.go$)/, ""),
    ),
  )
  const untested = src
    .filter((f) => !tested.has(basename(f)))
    .map((f) => ({ f, size: safeSize(join(root, f)) }))
    .filter((x) => x.size > 400)
    .sort((a, b) => b.size - a.size)
  if (untested[0]) out.push(`Add focused tests for ${untested[0].f} and make sure they pass`)
  // TODO / FIXME hotspot
  let todoFile = ""
  let todoCount = 0
  for (const f of src.slice(0, 400)) {
    try {
      const n = (readFileSync(join(root, f), "utf8").match(/\b(TODO|FIXME|XXX)\b/g) ?? []).length
      if (n > todoCount) {
        todoCount = n
        todoFile = f
      }
    } catch {}
  }
  if (todoCount > 0) out.push(`Resolve the ${todoCount} TODO/FIXME comment${todoCount === 1 ? "" : "s"} in ${todoFile}`)
  if (!files.some((f) => /^readme(\.|$)/i.test(f))) out.push("Write a README: what this project does, how to run it, how to test it")
  else if (src.length > 0)
    out.push(`Review ${src.length > 20 ? "the codebase" : "this project"} for bugs and risky code; have a second agent from another vendor verify each finding`)
  const generic = [
    "Find the slowest test or build step and make it faster",
    "Add input validation and clear error messages to the main entry point",
    "Set up linting and formatting, then fix what it reports",
  ]
  for (const g of generic) if (out.length < 3) out.push(g)
  return out.slice(0, 3)
}

function safeSize(p: string): number {
  try {
    return statSync(p).size
  } catch {
    return 0
  }
}

export function hasProjectConfig(root: string): boolean {
  return existsSync(join(root, ".baton", "config.toml"))
}

// ── /doctor: the same checks as `baton doctor`, as data for the TUI modal

export type DetectedAdapter = {
  id: string
  displayName: string
  installed: boolean
  version?: string
  auth: "ok" | "missing" | "unknown"
  authHint?: string
  authMethod?: string
  login?: string[]
}

/** What a check's fix-it key does: copy a command, put text in the message box, or open a screen. */
export type DoctorFix = { label: string; kind: "copy" | "prefill" | "init" | "overlay"; value: string }

export interface DoctorCheck {
  group: "Terminal" | "Agents" | "Config" | "Daemon"
  level: "ok" | "warn" | "bad"
  text: string
  fix?: DoctorFix
}

export interface DoctorInput {
  env: Record<string, string | undefined>
  platform: string
  /** Is a command on PATH? */
  has: (cmd: string) => boolean
  layers: { name: string; path?: string }[]
  errors: string[]
  untrusted: { path: string }[]
  initialized: boolean
  adapters?: DetectedAdapter[]
  daemon?: { pid?: number; agents: number }
}

/** The sign-in command an agent names: its own, else the one in its hint ("run `codex login`"). */
export function loginCommand(a: { login?: string[]; authHint?: string }): string | undefined {
  if (a.login?.length) return a.login.join(" ")
  const m = /`([^`]+)`/.exec(a.authHint ?? "")
  return m && !/^baton\b/.test(m[1]!) ? m[1] : undefined
}

export function doctorChecks(i: DoctorInput): DoctorCheck[] {
  const out: DoctorCheck[] = []
  const add = (group: DoctorCheck["group"], level: DoctorCheck["level"], text: string, fix?: DoctorFix) =>
    out.push({ group, level, text, ...(fix ? { fix } : {}) })
  const term = i.env.TERM_PROGRAM ?? i.env.TERM ?? "unknown"
  add("Terminal", "ok", `${term}${i.env.TERM_PROGRAM_VERSION ? ` ${i.env.TERM_PROGRAM_VERSION}` : ""}`)
  if (i.env.COLORTERM === "truecolor" || i.env.COLORTERM === "24bit" || i.env.WT_SESSION) add("Terminal", "ok", "truecolor")
  else
    add("Terminal", "warn", "COLORTERM isn't truecolor: colours may be approximated", {
      label: "copy the fix",
      kind: "copy",
      value: i.platform === "win32" ? "$env:COLORTERM = 'truecolor'" : "export COLORTERM=truecolor",
    })
  if (!i.has("git"))
    add("Terminal", "bad", "git is not on PATH: Baton needs it for worktrees", {
      label: "copy the download link",
      kind: "copy",
      value: i.platform === "win32" ? "https://git-scm.com/download/win" : "https://git-scm.com/downloads",
    })
  else add("Terminal", "ok", "git")
  if (i.platform === "win32" && !i.has("bash")) add("Terminal", "warn", "no bash: agents' commands run in PowerShell (Git for Windows adds bash)")
  if (i.adapters === undefined) add("Agents", "warn", "checking agents…")
  else {
    const installed = i.adapters.filter((a) => a.installed)
    if (!installed.length)
      add("Agents", "bad", "no agent CLI installed: install claude, codex or opencode", {
        label: "copy install",
        kind: "copy",
        value: "npm i -g @anthropic-ai/claude-code",
      })
    for (const a of installed) {
      const v = a.version ? ` v${a.version}` : ""
      if (a.auth === "ok") add("Agents", "ok", `${a.id}${v} · logged in${a.authMethod ? ` · ${a.authMethod}` : ""}`)
      else if (a.auth === "missing") {
        const cmd = loginCommand(a)
        add("Agents", "warn", `${a.id}${v} · not logged in`, cmd ? { label: `copy \`${cmd}\``, kind: "copy", value: cmd } : undefined)
      } else add("Agents", "warn", `${a.id}${v} · can't tell if it's logged in`)
    }
  }
  for (const l of i.layers) add("Config", "ok", `${l.name}${l.path ? ` ${l.path}` : ""}`)
  if (!i.initialized) add("Config", "warn", "project not set up yet", { label: "run /init", kind: "init", value: "" })
  for (const e of i.errors) add("Config", "bad", e, { label: "open Settings", kind: "overlay", value: "settings" })
  if (i.untrusted.length)
    add("Config", "warn", `${i.untrusted.length} project setting(s) held back until trusted: ${i.untrusted.map((e) => e.path).join(", ")}`, {
      label: "copy `baton trust`",
      kind: "copy",
      value: "baton trust",
    })
  if (i.daemon) add("Daemon", "ok", `running${i.daemon.pid ? ` · pid ${i.daemon.pid}` : ""} · ${i.daemon.agents} agent${i.daemon.agents === 1 ? "" : "s"}`)
  else add("Daemon", "warn", "not connected")
  return out
}

// ── /init: run `baton init`, then show what it wrote and keep or discard it

/** Files `baton init` may create or change, relative to the project root. */
export const INIT_FILES = ["AGENTS.md", "CLAUDE.md", ".baton/config.toml", ".baton/.gitignore"]

export type FileSnapshot = Record<string, string | undefined>

export function snapshotFiles(root: string, files = INIT_FILES): FileSnapshot {
  const out: FileSnapshot = {}
  for (const f of files) {
    try {
      out[f] = existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : undefined
    } catch {
      out[f] = undefined
    }
  }
  return out
}

/** Put the files back the way they were (created ones are removed). */
export function restoreFiles(root: string, before: FileSnapshot): void {
  for (const [f, text] of Object.entries(before)) {
    const p = join(root, f)
    try {
      if (text === undefined) {
        if (existsSync(p)) rmSync(p)
      } else writeFileSync(p, text)
    } catch {}
  }
}

export interface FileChange {
  file: string
  kind: "created" | "changed"
  /** Unified-style lines: "+ x", "- y", "  z". */
  lines: string[]
}

/** What changed between two snapshots, with a simple line diff per file. */
export function snapshotDiff(before: FileSnapshot, after: FileSnapshot): FileChange[] {
  const out: FileChange[] = []
  for (const f of Object.keys(after)) {
    const a = before[f]
    const b = after[f]
    if (b === undefined || a === b) continue
    out.push({ file: f, kind: a === undefined ? "created" : "changed", lines: lineDiff(a ?? "", b) })
  }
  return out
}

/** Minimal LCS line diff (files here are small). */
export function lineDiff(a: string, b: string): string[] {
  const x = a ? a.replace(/\n$/, "").split("\n") : []
  const y = b.replace(/\n$/, "").split("\n")
  const n = x.length
  const m = y.length
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!)
  const out: string[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push(`  ${x[i]}`)
      i++
      j++
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push(`- ${x[i++]}`)
    else out.push(`+ ${y[j++]}`)
  }
  while (i < n) out.push(`- ${x[i++]}`)
  while (j < m) out.push(`+ ${y[j++]}`)
  return out
}

/** How to run the baton CLI from inside the TUI: BATON_BIN, else this same binary (or script in dev). */
export function batonCommand(): string[] {
  if (process.env.BATON_BIN) return [process.env.BATON_BIN]
  // compiled: this binary is baton; dev: bun running the CLI script
  return /^bun(\.exe)?$/i.test(basename(process.execPath)) ? [process.execPath, Bun.main] : [process.execPath]
}
