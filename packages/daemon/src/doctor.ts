/**
 * `baton doctor` / `/doctor`: the checks, as data. Pure pieces (git root, stray home config, memory) are tested on
 * their own; `doctorReport` collects everything so the CLI can print it in colors and the app as plain text.
 */
import { existsSync, readdirSync } from "node:fs"
import { homedir, totalmem } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { configDir, loadConfig, projectPaths } from "@batonsh/kernel"
import { availableMemory } from "@batonsh/protocol"
import { formatBytes, projectDiskUse } from "./gc.ts"
import { type DetectedAgent, detectAgents } from "./project-init.ts"
import { worktreeRoot } from "./workspace.ts"

export type Check = { level: "ok" | "warn" | "bad"; text: string }

const GIB = 1024 ** 3

/** The nearest git repo at or above `dir` (a .git dir or file), or undefined. */
export function gitRootOf(dir: string): string | undefined {
  let d = resolve(dir)
  while (true) {
    if (existsSync(join(d, ".git"))) return d
    const parent = dirname(d)
    if (parent === d) return undefined
    d = parent
  }
}

/**
 * A `.baton/config.toml` in the home folder while working in a git repo below it: the repo still
 * wins (the nearest project does), but anything outside a repo becomes "the home project", and
 * the file is usually a leftover of running Baton in ~ once. User settings belong in the config dir.
 */
export function strayHomeBaton(o: { cwd: string; home: string; configDir: string }): Check | undefined {
  const home = resolve(o.home)
  const stray = join(home, ".baton", "config.toml")
  if (!existsSync(stray)) return undefined
  const repo = gitRootOf(o.cwd)
  if (!repo || resolve(repo) === home) return undefined
  const rel = relative(home, repo)
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined
  return {
    level: "warn",
    text: `${stray} makes your home folder a Baton project (you're in ${repo}, a repo below it). If it's a leftover, delete ${join(home, ".baton")}; settings for every project go in ${join(o.configDir, "config.toml")}`,
  }
}

/** Free RAM against `resources.min_free_gib` (new agents wait below it). */
export function memoryCheck(freeBytes: number, totalBytes: number, minFreeGib: number): Check {
  const free = (freeBytes / GIB).toFixed(1)
  const total = (totalBytes / GIB).toFixed(1)
  if (!(minFreeGib > 0)) return { level: "ok", text: `${free} of ${total} GB free (no minimum: resources.min_free_gib = 0)` }
  if (freeBytes < minFreeGib * GIB)
    return {
      level: "warn",
      text: `${free} of ${total} GB free, below resources.min_free_gib = ${minFreeGib}: new agents won't start until memory frees up. Close other apps, or lower it (resources.min_free_gib = 0 turns the check off)`,
    }
  if (freeBytes < minFreeGib * 2 * GIB)
    return { level: "warn", text: `${free} of ${total} GB free, close to resources.min_free_gib = ${minFreeGib}: room for only a few more agents` }
  return { level: "ok", text: `${free} of ${total} GB free (resources.min_free_gib = ${minFreeGib})` }
}

/** tmux options Baton relies on. */
export function tmuxChecks(): Check[] {
  const opt = (name: string) => {
    const p = Bun.spawnSync(["tmux", "show-options", "-gv", name], { windowsHide: true, stdout: "pipe", stderr: "ignore" })
    return p.exitCode === 0 ? p.stdout.toString().trim() : undefined
  }
  const out: Check[] = []
  const good = (ok: boolean, text: string) => out.push({ level: ok ? "ok" : "warn", text })
  const ext = opt("extended-keys")
  if (ext === "on" || ext === "always") good(true, "tmux: extended-keys on (shift+tab, ctrl+ combinations reach Baton)")
  else good(false, "tmux: `set -g extended-keys on` and `set -as terminal-features 'xterm*:extkeys'` so shift+tab and ctrl+keys work")
  const pass = opt("allow-passthrough")
  if (pass === "on" || pass === "all") good(true, "tmux: allow-passthrough on (notifications, logos)")
  else good(false, "tmux: `set -g allow-passthrough on` for desktop notifications and logos")
  if (opt("set-clipboard") === "off") good(false, "tmux: `set -g set-clipboard on` so copying from Baton reaches your clipboard")
  if (opt("focus-events") === "off") good(false, "tmux: `set -g focus-events on` so Baton knows when to notify you")
  return out
}

/** A Nerd Font file in the usual font folders (or fc-list), by name. */
export function nerdFontInstalled(): string | undefined {
  const dirs = [
    join(homedir(), "Library", "Fonts"),
    "/Library/Fonts",
    join(homedir(), ".local", "share", "fonts"),
    join(homedir(), ".fonts"),
    "/usr/share/fonts",
  ]
  for (const dir of dirs) {
    try {
      const hit = readdirSync(dir, { recursive: true })
        .map(String)
        .find((f) => /nerd ?font|NerdFont|\bNF\b|-NF[-.]/i.test(f))
      if (hit) return basename(hit).replace(/\.(ttf|otf|ttc)$/i, "")
    } catch {}
  }
  if (Bun.which("fc-list")) {
    const r = Bun.spawnSync(["fc-list", ":", "family"], { windowsHide: true, stdout: "pipe", stderr: "ignore" })
    const hit = r.stdout
      .toString()
      .split("\n")
      .find((l) => /nerd font/i.test(l))
    if (hit) return hit.split(",")[0]
  }
  return undefined
}

/** One line of the report. `dim`: informational (an agent that isn't installed). `mark`: the glyph to use instead of the level's. */
export interface DoctorItem {
  level: Check["level"] | "dim"
  text: string
  mark?: string
}
export interface DoctorSection {
  title: string
  items: DoctorItem[]
}

export interface DoctorOptions {
  /** The project folder. */
  root: string
  /** Where the user is (for the stray ~/.baton check). */
  cwd?: string
  version: string
  /** Already-detected agents (the app has them; the CLI detects). */
  agents?: DetectedAgent[]
  /** The daemon line: the CLI probes the socket, the app *is* the daemon. */
  daemon?: DoctorItem
  /** The config layers' problems are the same either way; this only adds the `baton init` hint. */
  inApp?: boolean
}

/** Everything `doctor` checks, grouped. Never throws for a failed probe: that is a line in the report. */
export async function doctorReport(o: DoctorOptions): Promise<{ title: string; project: string; sections: DoctorSection[] }> {
  const sections: DoctorSection[] = []
  const add = (title: string, items: DoctorItem[]) => sections.push({ title, items })
  add("Runtime", [{ level: "ok", text: `bun ${Bun.version} · ${process.platform}/${process.arch}` }])

  const term = process.env.TERM_PROGRAM ?? process.env.TERM ?? "unknown"
  const t: DoctorItem[] = [
    { level: "ok", text: `${term}${process.env.TERM_PROGRAM_VERSION ? ` ${process.env.TERM_PROGRAM_VERSION}` : ""} · TERM=${process.env.TERM ?? "?"}` },
  ]
  if (process.env.COLORTERM === "truecolor" || process.env.COLORTERM === "24bit") t.push({ level: "ok", text: "truecolor" })
  else t.push({ level: "warn", text: "COLORTERM is not truecolor — colors may be approximated (export COLORTERM=truecolor)" })
  if (process.env.TMUX) t.push(...tmuxChecks())
  if (process.env.WT_SESSION) t.push({ level: "ok", text: "Windows Terminal (truecolor, good key support)" })
  if (process.platform === "win32" && !Bun.which("git"))
    t.push({ level: "bad", text: "git is not on PATH — install Git for Windows (https://git-scm.com/download/win); Baton needs it for worktrees" })
  else if (process.platform === "win32" && !Bun.which("bash"))
    t.push({ level: "warn", text: "no bash found — the Baton agent's commands will run in PowerShell (Git for Windows adds bash)" })
  if (process.env.TERM_PROGRAM === "Apple_Terminal")
    t.push({ level: "warn", text: "Terminal.app has no truecolor or inline images — iTerm2, Ghostty, WezTerm or Kitty look much better" })
  if (/kitty|ghostty|wezterm|iterm|konsole|warp/i.test(term)) t.push({ level: "ok", text: "likely supports inline images (logos)" })
  else t.push({ level: "warn", text: "terminal may not support Kitty/Sixel images — logos fall back to glyphs (ui.icons)" })
  const nerd = nerdFontInstalled()
  if (nerd) t.push({ level: "ok", text: `Nerd Font installed (${nerd}) — if your terminal uses it, try ui.icons = "nerd" and status_style = "powerline"` })
  else t.push({ level: "warn", text: "no Nerd Font found — the powerline status bar and nerd icons need one (https://www.nerdfonts.com)" })
  add("Terminal", t)

  const agents = o.agents ?? (await detectAgents().catch(() => [] as DetectedAgent[]))
  add(
    "Agents",
    agents.map((a): DoctorItem => {
      if (!a.installed) return { level: "dim", text: a.id, mark: "○" }
      const auth =
        a.auth === "ok"
          ? `logged in${a.authMethod ? ` · ${a.authMethod}` : ""}`
          : a.auth === "missing"
            ? `not logged in${a.authHint ? ` — ${a.authHint}` : ""}`
            : "auth unknown"
      return { level: a.auth === "ok" ? "ok" : "warn", mark: "●", text: `${a.id.padEnd(14)} v${a.version ?? "?"} · ${a.protocols.join(", ")}  ${auth}` }
    }),
  )

  const loaded = loadConfig({ projectRoot: o.root })
  const cfg: DoctorItem[] = loaded.layers.map((l) => ({ level: "ok", text: `${l.name}${l.path ? ` ${l.path}` : ""}` }))
  if (!existsSync(projectPaths(o.root).config))
    cfg.push({ level: "warn", text: `project not set up yet — run \`baton init\`${o.inApp ? " (or /init here)" : " (or `baton`)"}` })
  for (const e of loaded.errors) cfg.push({ level: "bad", text: e })
  if (loaded.untrusted.length)
    cfg.push({
      level: "warn",
      text: `${loaded.untrusted.length} project setting(s) held back until trusted: ${loaded.untrusted.map((e) => e.path).join(", ")} — run \`baton trust\``,
    })
  const stray = strayHomeBaton({ cwd: o.cwd ?? o.root, home: homedir(), configDir: configDir() })
  if (stray) cfg.push(stray)
  add("Config", cfg)

  add("Memory", [memoryCheck(availableMemory(), totalmem(), loaded.config.resources.min_free_gib)])
  const disk = await projectDiskUse(o.root, worktreeRoot(o.root, loaded.config.workspace)).catch(() => undefined)
  add(
    "Disk",
    disk
      ? [
          {
            level: disk.total > 5 * 1024 ** 3 ? "warn" : "ok",
            text: `Baton uses ${formatBytes(disk.total)} for this project — \`baton clean\` shows what can go`,
          },
        ]
      : [],
  )
  if (o.daemon) add("Daemon", [o.daemon])
  return { title: `baton ${o.version} doctor`, project: o.root, sections }
}

/** The report as plain text (the app shows it as a note). */
export function formatDoctor(r: Awaited<ReturnType<typeof doctorReport>>): string {
  const glyph = (i: DoctorItem) => i.mark ?? (i.level === "ok" ? "✓" : i.level === "warn" ? "!" : i.level === "bad" ? "✗" : "○")
  const lines = [r.title, `  project ${r.project}`]
  for (const s of r.sections) {
    if (!s.items.length) continue
    lines.push("", s.title, ...s.items.map((i) => `  ${glyph(i)} ${i.text}`))
  }
  return lines.join("\n")
}
