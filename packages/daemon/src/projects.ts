/**
 * The other projects Baton was used in, for the web view: the list, and opening one. Each project has its own
 * daemon and web view, so opening means starting (or finding) that daemon and handing back its pairing link.
 */
import { createHash } from "node:crypto"
import { isSamePath, projectName, recentProjects } from "@batonsh/kernel"
import type { Runtime } from "./runtime.ts"
import { listDaemons } from "./update-restart.ts"

export interface ProjectEntry {
  /** What `openProject` takes: streamer mode masks the path. */
  id: string
  root: string
  name: string
  openedAt: number
  /** Baton is running there now. */
  running: boolean
  current: boolean
}

/** Starts (or finds) the daemon of `root` and gives its one-time full-control link (set by the CLI). */
export type ProjectOpener = (root: string) => Promise<{ url: string }>

const openers = new WeakMap<Runtime, ProjectOpener>()
export function setProjectOpener(rt: Runtime, fn: ProjectOpener): void {
  openers.set(rt, fn)
}

const projectId = (root: string) => createHash("sha1").update(root).digest("hex").slice(0, 12)

export function projectList(rt: Runtime): ProjectEntry[] {
  const up = listDaemons()
  return recentProjects().map((p) => ({
    id: projectId(p.root),
    root: p.root,
    name: projectName(p.root),
    openedAt: p.openedAt,
    running: up.some((d) => isSamePath(d.root, p.root)),
    current: isSamePath(p.root, rt.projectRoot),
  }))
}

/** Only a project from the list: the page can't start Baton in any folder. */
export async function openProject(rt: Runtime, id: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const p = projectList(rt).find((x) => x.id === id)
  if (!p) return { ok: false, error: "That is not one of your recent projects. Run `baton` in it once." }
  if (p.current) return { ok: false, error: `${p.name} is the project you are looking at.` }
  const open = openers.get(rt)
  if (!open) return { ok: false, error: `This Baton can't open another project. Run \`baton web\` in ${p.root}.` }
  try {
    return { ok: true, url: (await open(p.root)).url }
  } catch (e) {
    return { ok: false, error: `${p.name} did not open: ${e instanceof Error ? e.message : String(e)}` }
  }
}
