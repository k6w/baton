/**
 * `/doctor`, `/init` and `/login` inside the app: the same code `baton doctor`, `baton init` and `baton login`
 * run (doctor.ts, project-init.ts, the kernel's loginCommand), with the output handed back as text.
 * Sign-in is interactive: the terminal app suspends itself and runs it (see the TUI's login.ts); here, for the
 * web view or anything without a terminal, the answer is the exact command to run.
 */

import { loginCommand } from "@batonsh/kernel"
import { BATON_VERSION } from "@batonsh/protocol"
import { doctorReport, formatDoctor } from "./doctor.ts"
import { detectAgents, initProject, isInitialized } from "./project-init.ts"
import type { Runtime } from "./runtime.ts"

const ANSI = /\x1b\[[0-9;]*m/g
export const stripAnsi = (s: string): string => s.replace(ANSI, "")

/** `/doctor`: the checks, as plain text. The daemon line is this very process. */
export async function runDoctor(rt: Runtime): Promise<string> {
  const live = [...rt.agents.values()].filter((a) => !a.closing).length
  const report = await doctorReport({
    root: rt.projectRoot,
    version: BATON_VERSION,
    inApp: true,
    daemon: { level: "ok", text: `running (this session) · pid ${process.pid} · ${live} agent${live === 1 ? "" : "s"}` },
  })
  return formatDoctor(report)
}

/**
 * `/init`: (re)run project setup: AGENTS.md / CLAUDE.md and .baton/config.toml where they are missing, never
 * overwriting. It never asks a question (the app owns the terminal); a missing git repository is not created.
 */
export async function runInit(rt: Runtime): Promise<string> {
  const lines: string[] = []
  const was = isInitialized(rt.projectRoot)
  const r = await initProject({ root: rt.projectRoot, yes: true, gitInit: false, noPrompt: true, log: (l) => lines.push(stripAnsi(l)) })
  const tail = r.created.length ? `created: ${r.created.join(", ")}` : was ? "nothing to create: this project is already set up" : "done"
  return `${lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n${tail}${r.created.includes(".baton/config.toml") ? "\nconfig changes apply to agents started from now on (/settings edits them)" : ""}`.trim()
}

/** What `/login` needs for one agent: its sign-in command, or why there is none. */
export async function loginPlan(_rt: Runtime, agent: string): Promise<{ agent: string; command?: string[]; error?: string; auth?: string }> {
  const found = (await detectAgents()).find((a) => a.id === agent.toLowerCase())
  if (!found?.installed) return { agent, error: `"${agent}" isn't installed (/agents lists them)` }
  const command = loginCommand(found)
  if (!command) return { agent: found.id, error: `don't know how to sign in to ${found.id}${found.authHint ? ` — ${found.authHint}` : ""}`, auth: found.auth }
  return { agent: found.id, command, auth: found.auth }
}

/** `/login [agent]` where there is no terminal to hand over: name the command to run. */
export async function runLogin(rt: Runtime, args: string[]): Promise<string> {
  const want = args[0]
  if (!want) {
    const rows = (await detectAgents())
      .filter((a) => a.installed && loginCommand(a))
      .map(
        (a) =>
          `${a.id.padEnd(14)} ${a.auth === "ok" ? `logged in${a.authMethod ? ` · ${a.authMethod}` : ""}` : a.auth === "missing" ? "not logged in" : "unknown"}`,
      )
    return `${rows.length ? rows.join("\n") : "none of your installed agents has a sign-in command Baton knows"}\n/login <agent> signs in (each agent runs its own login; Baton never sees your credentials)`
  }
  const p = await loginPlan(rt, want)
  if (p.error) throw new Error(p.error)
  return `/login ${p.agent} needs an interactive terminal. Run this in one (or use Baton's own terminal app):\n  ${p.command!.join(" ")}\nor: baton login ${p.agent}`
}
