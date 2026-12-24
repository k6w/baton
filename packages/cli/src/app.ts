/**
 * `baton web --app`: open Baton in the browser and return, with nothing left in a terminal. It is what the desktop
 * shortcut runs (shortcut.ts), so there may be no console at all: whatever goes wrong becomes a page in the
 * browser and a line in the launcher's log. The daemon it starts lives as long as the page is open.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { projectName, projectPaths, recentProjects, redactSecrets, stateDir, touchRecentProject } from "@batonsh/kernel"
import { type BatonClient, connect, waitForDaemonGone } from "@batonsh/sdk"
import { runToContinue } from "./continue.ts"
import { openBrowser, shouldOpenBrowser } from "./web-mode.ts"

export const appDir = () => join(stateDir(), "app")
export const appLog = () => join(appDir(), "launcher.log")

/** Exit code when it failed and the browser already shows why (the shortcut's script then stays quiet). */
export const EXIT_SHOWN = 3

function log(line: string): void {
  try {
    mkdirSync(appDir(), { recursive: true })
    const big = (statSync(appLog(), { throwIfNoEntry: false })?.size ?? 0) > 256 * 1024
    ;(big ? writeFileSync : appendFileSync)(appLog(), `${new Date().toISOString()} ${line}\n`)
  } catch {}
}

export interface AppDeps {
  daemonCommand: (root: string) => string[]
  /** Shrinks an old event log before a daemon opens it. */
  prepare?: (root: string) => Promise<void>
}

export interface OpenedProject {
  /** One-time link: opened on this machine, the browser gets full control. */
  url: string
  /** A daemon was started for it. */
  started: boolean
  /** The rest (agents of the last run coming back); rejects when that failed. */
  settled: Promise<void>
}

/** Start or find the daemon of `root`, turn its web view on and get a link that pairs this machine's browser. */
export async function openProject(root: string, deps: AppDeps): Promise<OpenedProject> {
  const running = await connect({ cwd: root, autostart: false, clientName: "web-host" }).catch(() => undefined)
  let client = running
  if (!client) {
    await deps.prepare?.(root)
    const start = () => connect({ cwd: root, daemonCommand: deps.daemonCommand, clientName: "web-host", startTimeoutMs: 30_000 })
    client = await start().catch(async (e) => {
      // the last one may still be shutting down: it holds the project until its agents are gone
      if (!(await waitForDaemonGone(root, 40_000))) throw e
      return start()
    })
  }
  return pairWith(client, root, !running)
}

/** Its web view on, and a link to it. */
async function pairWith(client: BatonClient, root: string, started: boolean): Promise<OpenedProject> {
  try {
    // only a daemon started for this lives by its pages; one from a terminal still ends with that terminal
    const r = await client.call("remote.start", { launcher: true, ...(started ? { session: true } : {}) })
    touchRecentProject(root)
    return { url: r.localPairUrl ?? r.pairUrl, started, settled: continueRun(client, started) }
  } catch (e) {
    client.close()
    throw e
  }
}

/** Like `baton web`: a run left with its lead up goes on. Lets go of the daemon when done. */
async function continueRun(client: BatonClient, started: boolean): Promise<void> {
  try {
    if (!started) return
    const run = runToContinue((await client.call("runs.list", { limit: 50 })).runs)
    if (run) await client.call("run.resume", { runId: run.runId })
  } finally {
    client.close()
  }
}

/** Open `root`, or the most recent project. Returns the exit code. */
export async function runApp(root: string | undefined, flags: Record<string, string | boolean>, deps: AppDeps): Promise<number> {
  const t0 = Date.now()
  const fail = (title: string, text: string, project?: string): number => {
    log(`${title}: ${text}`)
    console.error(`baton: ${title}: ${text}`)
    const page = join(appDir(), "error.html")
    try {
      mkdirSync(appDir(), { recursive: true })
      writeFileSync(page, errorPage({ title, text, logs: [...(project ? [projectPaths(project).log] : []), appLog()] }), { mode: 0o600 })
    } catch {
      return 1
    }
    return shouldOpenBrowser(flags) && openBrowser(pathToFileURL(page).href) ? EXIT_SHOWN : 1
  }
  const project = root ?? recentProjects()[0]?.root
  if (!project) return fail("No project yet", "Baton opens the project you used last, and there is none. Run baton once in a project's folder, then try again.")
  if (!existsSync(project)) return fail("That folder is gone", `${project} is not there any more.`)
  let opened: OpenedProject
  try {
    opened = await openProject(project, deps)
  } catch (e) {
    return fail(`Baton could not start in ${projectName(project)}`, e instanceof Error ? e.message : String(e), project)
  }
  let code = show(opened, project, flags, t0)
  await opened.settled.catch((e) => {
    code = fail(
      "The last run could not be continued",
      `${e instanceof Error ? e.message : e}. Baton is open with a new chat; History has the old run.`,
      project,
    )
  })
  return code
}

/** Put the page in the browser. Returns the exit code. */
function show(opened: OpenedProject, project: string, flags: Record<string, string | boolean>, t0: number): number {
  let code = 0
  if (!shouldOpenBrowser(flags)) console.log(opened.url)
  else if (!openBrowser(opened.url)) {
    log("no way to open a browser here")
    console.error(`baton: couldn't open a browser here. Open this link yourself: ${opened.url}`)
    code = 1
  }
  log(`${opened.started ? "started" : "found"} ${project} in ${Date.now() - t0} ms`)
  return code
}

/** `baton web --app` when the most recent project is already running; undefined when it isn't (runApp starts it). */
export async function openIfRunning(): Promise<number | undefined> {
  const t0 = Date.now()
  const project = recentProjects().at(0)?.root
  if (!project) return undefined
  const client = await connect({ cwd: project, autostart: false, clientName: "web-host" }).catch(() => undefined)
  if (!client) return undefined
  return show(await pairWith(client, project, false), project, {}, t0)
}

/** For the web view's project switcher (daemon side): the caller opens the link. */
export async function openForPage(root: string, self: string[]): Promise<{ url: string }> {
  // through a process of its own that exits: started from this daemon, the other one would be in its process tree
  // and die with it when this one has to be killed
  const p = Bun.spawn([...self, "web", "--app", "--root", root, "--no-open"], {
    windowsHide: true,
    cwd: root,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const errors = new Response(p.stderr).text()
  const decoder = new TextDecoder()
  let out = ""
  for await (const chunk of p.stdout) {
    out += decoder.decode(chunk, { stream: true })
    const url = /^(https?:\/\/\S+)\r?\n/m.exec(out)?.[1]
    if (url) return { url }
  }
  throw new Error((await errors).trim().replace(/^baton: /, "") || `see ${appLog()}`)
}

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] as string)

function tail(path: string): string {
  try {
    return redactSecrets(readFileSync(path, "utf8").trimEnd().split("\n").slice(-20).join("\n")).text
  } catch {
    return ""
  }
}

/** A page of its own: there is no daemon to serve one. */
export function errorPage(o: { title: string; text: string; logs: string[] }): string {
  const logs = o.logs.map((path) => ({ path, text: tail(path) })).filter((l) => l.text)
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Baton: ${esc(o.title)}</title>
<style>
:root { color-scheme: dark }
body { margin: 0; background: #000; color: #ececf0; font: 16px/1.55 system-ui, sans-serif }
main { max-width: 46rem; margin: 0 auto; padding: 12vh 1.5rem 4rem }
h1 { font-size: 1.5rem; line-height: 1.25; margin: 0 0 .75rem }
h2 { font-size: .875rem; font-weight: 500; color: #a5a5b0; margin: 2rem 0 .5rem; overflow-wrap: anywhere }
pre { margin: 0; padding: 1rem; background: #17171b; border-radius: .5rem; font-size: .8125rem; white-space: pre-wrap; overflow-wrap: anywhere }
</style>
<main><h1>${esc(o.title)}</h1><p>${esc(o.text)}</p>
${logs.map((l) => `<h2>${esc(l.path)}</h2><pre>${esc(l.text)}</pre>`).join("\n")}
</main></html>
`
}
