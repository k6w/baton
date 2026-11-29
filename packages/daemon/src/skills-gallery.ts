/**
 * `/skills` in the app: the gallery (every skill with where it came from — built in, yours, the
 * project's, installed from git with its pinned commit) and `/skills add <source>`, which fetches
 * and shows what would be installed; `/skills confirm` then installs exactly that commit
 * (`/skills cancel` drops it). Installing is for the person at this machine's terminal only:
 * the web view and MCP clients get the gallery, never the install.
 */
import {
  applySkillInstall,
  describeInstallPlan,
  listInstalledSkills,
  planSkillInstall,
  removeInstalledSkill,
  type SkillInstallPlan,
  type SkillScope,
  sourceLabel,
} from "@batonsh/kernel"
import type { Runtime } from "./runtime.ts"

const pending = new WeakMap<Runtime, SkillInstallPlan>()

const SOURCE_LABEL: Record<string, string> = {
  builtin: "built in",
  user: "yours",
  project: "project",
  claude: ".claude/skills",
  "claude-user": "~/.claude/skills",
  config: "skills.dirs",
}

/** The gallery: loaded skills grouped by source, then installs that don't load (untrusted, missing). */
export function skillsGallery(rt: Runtime): string {
  const skills = [...rt.skills().values()]
  const installed = listInstalledSkills(rt.projectRoot)
  const pin = new Map(installed.map((s) => [`${s.scope === "project" ? "project" : "user"}:${s.name}`, s]))
  const lines: string[] = []
  for (const src of ["project", "claude", "config", "user", "claude-user", "builtin"]) {
    const group = skills.filter((s) => s.source === src)
    if (!group.length) continue
    lines.push(`${SOURCE_LABEL[src] ?? src}:`)
    for (const s of group) {
      const lock = pin.get(`${s.source}:${s.name}`)
      const from = lock
        ? ` · ${sourceLabel(lock.entry)}${lock.entry.sha ? ` @ ${lock.entry.sha.slice(0, 7)}` : ""}${lock.modified ? " · modified locally" : ""}`
        : ""
      lines.push(`  ${s.name.padEnd(18)} ${s.description}${from}`)
    }
  }
  const held = installed.filter((s) => s.missing || !s.trusted)
  if (held.length) {
    lines.push("installed, not loading:")
    for (const s of held) lines.push(`  ${s.name.padEnd(18)} ${s.missing ? "folder missing" : "not trusted yet: run baton trust"} · ${sourceLabel(s.entry)}`)
  }
  if (!lines.length) lines.push("no skills yet")
  lines.push("/skills add <git url | owner/repo>[#ref] installs more · workers load them with load_skill")
  return lines.join("\n")
}

/** `/skills add <source> [--path <dir>] [--name <name>] [--global]`: fetch and preview. */
export async function previewSkillAdd(rt: Runtime, args: string[]): Promise<string> {
  const words: string[] = []
  const opts: { path?: string; name?: string; scope: SkillScope } = { scope: "project" }
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string
    if (a === "--path" && args[i + 1]) opts.path = args[++i] as string
    else if (a === "--name" && args[i + 1]) opts.name = args[++i] as string
    else if (a === "--global") opts.scope = "global"
    else if (a === "--project") opts.scope = "project"
    else words.push(a)
  }
  const spec = words[0]
  if (!spec) throw new Error("usage: /skills add <git url | owner/repo>[#ref] [--path <dir>] [--name <name>] [--global]")
  const plan = await planSkillInstall(spec, { projectRoot: rt.projectRoot, ...opts })
  pending.set(rt, plan)
  return [
    `Install ${plan.skills.length} skill${plan.skills.length === 1 ? "" : "s"} from ${describeInstallPlan(plan).join("\n")}`,
    "Skills are instructions for agents; Baton never runs their scripts.",
    "/skills confirm installs exactly this commit · /skills cancel drops it",
  ].join("\n")
}

export function confirmSkillAdd(rt: Runtime): string {
  const plan = pending.get(rt)
  if (!plan) throw new Error("nothing to confirm: /skills add <source> first")
  pending.delete(rt)
  const names = applySkillInstall(plan)
  return `installed ${names.join(", ")} @ ${plan.source.sha.slice(0, 12)} (pinned in ${plan.scope === "project" ? ".baton/skills.lock" : "the config dir's skills.lock"}) · new workers get them`
}

export function cancelSkillAdd(rt: Runtime): string {
  const had = pending.delete(rt)
  return had ? "dropped the pending install" : "nothing pending"
}

export function removeSkill(rt: Runtime, name: string | undefined): string {
  if (!name) throw new Error("usage: /skills remove <name>")
  const s = removeInstalledSkill(rt.projectRoot, name)
  if (!s) throw new Error(`no installed skill "${name}" (hand-written skills you delete yourself)`)
  return `removed ${s.name} (${s.scope})`
}
