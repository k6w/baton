/**
 * `/memory`: the instruction files the agents read here (AGENTS.md, CLAUDE.md, GEMINI.md, your user-level ones),
 * `/memory add <text>` appends a line to the project's AGENTS.md, `/memory show [file]` prints one.
 * `/memory edit` opens AGENTS.md in $EDITOR: that needs the terminal, so the TUI runs it (here it explains).
 */
import { basename, relative } from "node:path"
import { agentsMdPath, appendMemory, listMemoryFiles, type MemoryFile, readMemoryFile } from "@batonsh/kernel"
import type { Runtime } from "./runtime.ts"

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`)

export function memoryListing(root: string, files: MemoryFile[] = listMemoryFiles(root)): string {
  const shown = (f: MemoryFile) => (f.scope === "project" ? relative(root, f.path) : f.path.replace(/^.*?([\\/]\.[^\\/]+[\\/].*)$/, "~$1"))
  const rows = files
    .filter((f) => f.exists || (f.scope === "project" && basename(f.path) === "AGENTS.md"))
    .map((f) => {
      const state = f.exists ? `${f.lines} line${f.lines === 1 ? "" : "s"}, ${kb(f.bytes)}` : "not there yet — /memory add creates it"
      return `${f.exists ? "✓" : "○"} ${shown(f).padEnd(24)} ${f.scope.padEnd(7)} ${state} · ${f.readers}${f.importsAgents ? " · imports AGENTS.md" : ""}`
    })
  const claude = files.find((f) => f.scope === "project" && basename(f.path) === "CLAUDE.md")
  const agents = files.find((f) => f.scope === "project" && basename(f.path) === "AGENTS.md")
  const tips: string[] = []
  if (claude?.exists && agents?.exists && !claude.importsAgents)
    tips.push("CLAUDE.md doesn't import AGENTS.md: Claude Code and the others read different text (add `@AGENTS.md` to CLAUDE.md)")
  tips.push("/memory add <text> · /memory show [file] · /memory edit (opens AGENTS.md in $EDITOR)")
  return `${rows.join("\n")}\n${tips.join("\n")}`
}

export function runMemoryCommand(rt: Runtime, args: string[], rest: string, opts: { shell?: boolean } = {}): { output: string } {
  const sub = args[0]?.toLowerCase()
  const root = rt.projectRoot
  if (!sub || sub === "list" || sub === "ls") return { output: memoryListing(root) }
  if (sub === "show" || sub === "cat") {
    const want = args[1]?.toLowerCase()
    const files = listMemoryFiles(root).filter((f) => f.exists)
    const f = want
      ? files.find((x) => basename(x.path).toLowerCase() === want || basename(x.path).toLowerCase() === `${want}.md`)
      : files.find((x) => x.scope === "project")
    if (!f)
      return { output: want ? `no ${want} here (/memory lists the files)` : "no instruction file in this project yet: /memory add <text> creates AGENTS.md" }
    const text = readMemoryFile(f.path)
    return { output: `${f.path}\n${text.length > 8000 ? `${text.slice(0, 8000)}\n… (${text.length - 8000} more characters)` : text}` }
  }
  if (sub === "add" || sub === "append") {
    // it writes text every agent will follow: for the person at this machine's terminal, never a phone or an agent
    if (!opts.shell) throw new Error("/memory add only works in Baton's own terminal app")
    const text = rest.slice(sub.length).trim()
    const r = appendMemory(root, text)
    if (!r.added) return { output: `already in ${relative(root, r.path)}: ${r.line}` }
    return {
      output: `${r.created ? "created" : "added to"} ${relative(root, agentsMdPath(root))}: ${r.line}${r.hint ? `\n! ${r.hint}` : ""}\nagents started from now on read it`,
    }
  }
  if (sub === "edit" || sub === "open") throw new Error("/memory edit opens $EDITOR, so it only works in Baton's own terminal app (or edit AGENTS.md yourself)")
  throw new Error("usage: /memory [list] · /memory add <text> · /memory show [file] · /memory edit")
}
