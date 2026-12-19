/**
 * Terminal-only halves of three in-app commands: `/memory edit` ($EDITOR), `/login <agent>` (the agent's own
 * interactive sign-in) — both suspend the renderer like ctrl+g does — and the completion list of custom slash
 * commands (the files are read by the kernel; the daemon runs them).
 */
import { BUILTIN_COMMAND_NAMES, loadCustomCommands, loginCommand, memoryForEdit, saveMemory } from "@batonsh/kernel"
import type { BatonClient } from "@batonsh/sdk"
import { type EditorEnv, editInEditor, type Spawner, type Suspendable } from "./editor.ts"

/** `/memory edit`: AGENTS.md in $EDITOR (a starting template when it doesn't exist). Returns what to tell the user. */
export async function editMemory(
  root: string,
  opts: { renderer?: Suspendable; editor?: EditorEnv; edit?: typeof editInEditor; spawn?: Spawner } = {},
): Promise<string> {
  const cur = memoryForEdit(root)
  const out = await (opts.edit ?? editInEditor)(cur.text, {
    ...(opts.renderer ? { renderer: opts.renderer } : {}),
    ...(opts.editor ? { editor: opts.editor } : {}),
    ...(opts.spawn ? { spawn: opts.spawn } : {}),
    name: "AGENTS.md",
  })
  // a file that already had text keeps it byte for byte when nothing was typed
  if (!saveMemory(root, out, cur.text)) return "AGENTS.md unchanged"
  return `${cur.exists ? "saved" : "created"} AGENTS.md · agents started from now on read it`
}

const defaultSpawn: Spawner = async (argv) => {
  const p = Bun.spawn(argv, { stdin: "inherit", stdout: "inherit", stderr: "inherit" })
  return await p.exited
}

/**
 * `/login <agent>`: suspend the app, run the agent's own sign-in on the real terminal, come back and report
 * whether it took. Baton never sees the credentials.
 */
export async function loginInApp(
  client: BatonClient,
  agent: string,
  opts: { renderer?: Suspendable; spawn?: Spawner } = {},
): Promise<{ message: string; level: "info" | "warn" | "error" }> {
  const { adapters } = await client.call("agents.detect", { refresh: true })
  const found = adapters.find((a) => a.id === agent.toLowerCase())
  if (!found?.installed) return { message: `"${agent}" isn't installed (/agents lists them)`, level: "error" }
  const cmd = loginCommand(found)
  if (!cmd) return { message: `don't know how to sign in to ${found.id}${found.authHint ? ` — ${found.authHint}` : ""}`, level: "error" }
  let code: number
  let suspended = false
  try {
    if (opts.renderer) {
      await opts.renderer.suspend()
      suspended = true
    }
    process.stdout.write(`→ ${cmd.join(" ")}\n`)
    code = await (opts.spawn ?? defaultSpawn)(cmd)
  } catch (e) {
    return { message: `couldn't run ${cmd.join(" ")}: ${e instanceof Error ? e.message : String(e)}`, level: "error" }
  } finally {
    if (suspended) await opts.renderer?.resume()
  }
  const after = (await client.call("agents.detect", { refresh: true }).catch(() => undefined))?.adapters.find((a) => a.id === found.id)
  if (after?.auth === "ok") return { message: `${found.id} is signed in${after.authMethod ? ` (${after.authMethod})` : ""}`, level: "info" }
  return { message: `${found.id}: still not signed in${code !== 0 ? ` (login exited with code ${code})` : ""}`, level: "warn" }
}

let cache: { root: string; at: number; list: { v: string; d: string }[] } | undefined

/** Custom commands for `/` completion: name + description, built-in names left out (the built-in wins). Cached for a few seconds. */
export function customCommandOptions(root: string | undefined, now = Date.now()): { v: string; d: string }[] {
  if (!root) return []
  if (cache && cache.root === root && now - cache.at < 3000) return cache.list
  let list: { v: string; d: string }[] = []
  try {
    list = loadCustomCommands(root, { reserved: BUILTIN_COMMAND_NAMES }).commands.map((c) => ({
      v: c.name,
      d: `${c.description || firstLine(c.body)}${c.agent ? ` · to ${c.agent}` : ""} · custom`,
    }))
  } catch {}
  cache = { root, at: now, list }
  return list
}

export const forgetCustomCommandCache = () => {
  cache = undefined
}

function firstLine(text: string): string {
  const l = text.split("\n").find((x) => x.trim()) ?? ""
  return l.length > 70 ? `${l.slice(0, 69)}…` : l
}
