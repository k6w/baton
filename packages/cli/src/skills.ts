/**
 * `baton skills add | update | remove | list`: skills installed from git, pinned in skills.lock.
 * Every install and update shows what it would write (names, files, scripts) and asks first;
 * `--yes` skips the question (scripts, CI). Baton never runs a skill's scripts.
 */
import {
  applySkillInstall,
  applySkillUpdate,
  type BatonConfig,
  describeInstallPlan,
  describeUpdatePlan,
  findInstalledSkill,
  listInstalledSkills,
  loadSkills,
  planSkillInstall,
  planSkillUpdate,
  removeInstalledSkill,
  type SkillScope,
  type SkillUpdatePlan,
  sourceLabel,
} from "@batonsh/kernel"
import { ask } from "./init.ts"
import { c } from "./style.ts"

export interface SkillArgs {
  _: string[]
  flags: Record<string, string | boolean>
}

export const SKILLS_USAGE = "usage: baton skills [list | new <name> | add <source> | update [name] | remove <name>]"

export function scopeFlag(args: SkillArgs): SkillScope | undefined {
  if (args.flags.global && args.flags.project) throw new Error("--project or --global, not both")
  return args.flags.global ? "global" : args.flags.project ? "project" : undefined
}

/** y/N in a terminal; without one, only --yes goes ahead. */
export async function confirm(args: SkillArgs, q: string, log: (s: string) => void = console.log): Promise<boolean> {
  if (args.flags.yes) return true
  if (!process.stdin.isTTY) {
    log(c.yellow("not a terminal: pass --yes to go ahead without asking"))
    return false
  }
  return ask(q, false)
}

/** `baton skills` with a subcommand; returns false when the subcommand isn't one of these. */
export async function cmdSkillsSub(root: string, args: SkillArgs, log: (s: string) => void = console.log): Promise<boolean> {
  const sub = args._[0]
  if (sub === "add" || sub === "install") await skillsAdd(root, args, log)
  else if (sub === "update" || sub === "upgrade") await skillsUpdate(root, args, log)
  else if (sub === "remove" || sub === "rm" || sub === "uninstall") skillsRemove(root, args, log)
  else return false
  return true
}

async function skillsAdd(root: string, args: SkillArgs, log: (s: string) => void) {
  const spec = args._[1]
  if (!spec) throw new Error("usage: baton skills add <git url | owner/repo>[#ref] [--path <dir>] [--name <name>] [--project|--global] [--yes]")
  const scope = scopeFlag(args) ?? "project"
  log(c.dim(`fetching ${spec} …`))
  const plan = await planSkillInstall(spec, {
    projectRoot: root,
    scope,
    cwd: process.cwd(),
    ...(typeof args.flags.path === "string" ? { path: args.flags.path } : {}),
    ...(typeof args.flags.name === "string" ? { name: args.flags.name } : {}),
  })
  log(`${c.bold(`Install ${plan.skills.length} skill${plan.skills.length === 1 ? "" : "s"}`)} from ${describeInstallPlan(plan).join("\n")}`)
  log(c.dim("Skills are instructions for agents: read them like text you would paste into a prompt. Baton never runs their scripts."))
  if (!(await confirm(args, "Install?", log))) return log("not installed")
  const names = applySkillInstall(plan)
  log(`${c.green("✓")} installed ${names.join(", ")} ${c.dim(`(pinned in ${scope === "project" ? ".baton/skills.lock" : "the config dir's skills.lock"})`)}`)
}

async function skillsUpdate(root: string, args: SkillArgs, log: (s: string) => void) {
  const name = args._[1]
  const scope = scopeFlag(args)
  const targets = name
    ? [findInstalledSkill(root, name, scope)].filter((s): s is NonNullable<typeof s> => !!s)
    : listInstalledSkills(root).filter((s) => (!scope || s.scope === scope) && !s.entry.url.startsWith("team:"))
  if (name && !targets.length) throw new Error(`no installed skill "${name}" (baton skills add installs one)`)
  if (!targets.length) return log(c.dim("no skills installed from git (baton skills add <source>)"))
  const ref = typeof args.flags.ref === "string" ? args.flags.ref : undefined
  for (const s of targets) {
    let plan: SkillUpdatePlan
    try {
      plan = await planSkillUpdate(root, s, ref)
    } catch (e) {
      log(c.red(`  ${s.name}: ${e instanceof Error ? e.message : String(e)}`))
      continue
    }
    const lines = describeUpdatePlan(plan)
    if (plan.upToDate) {
      log(c.dim(`  ${lines[0]}`))
      continue
    }
    log(lines.join("\n"))
    if (!(await confirm(args, `Update ${s.name}?`, log))) {
      log("  kept as it was")
      continue
    }
    applySkillUpdate(root, plan)
    log(`  ${c.green("✓")} ${s.name} @ ${plan.source.sha.slice(0, 12)}`)
  }
}

function skillsRemove(root: string, args: SkillArgs, log: (s: string) => void) {
  const name = args._[1]
  if (!name) throw new Error("usage: baton skills remove <name> [--project|--global]")
  const s = removeInstalledSkill(root, name, scopeFlag(args))
  if (!s) throw new Error(`no installed skill "${name}" (baton skills lists them; hand-written ones you delete yourself)`)
  log(`${c.green("✓")} removed ${s.name} ${c.dim(`(${s.dir})`)}`)
}

/** The list: every loaded skill with where it came from, then installs that don't load. */
export function skillsList(root: string, config: BatonConfig, log: (s: string) => void = console.log): void {
  const skills = [...loadSkills(root, config).values()]
  const installed = listInstalledSkills(root)
  if (!skills.length && !installed.length) {
    log(c.dim("no skills yet: baton skills add <git url | owner/repo>, baton skill new <name>, or folders with a SKILL.md in .baton/skills/"))
    return
  }
  const pin = new Map(installed.map((s) => [`${s.scope === "project" ? "project" : "user"}:${s.name}`, s]))
  for (const sk of skills) {
    const lock = pin.get(`${sk.source}:${sk.name}`)
    const from = lock ? ` · ${sourceLabel(lock.entry)}${lock.entry.sha ? ` @ ${lock.entry.sha.slice(0, 7)}` : ""}` : ""
    log(`  ${c.bold(sk.name.padEnd(18))} ${sk.description}${c.dim(` · ${sk.source}${from}`)}${lock?.modified ? c.yellow(" · modified locally") : ""}`)
  }
  // installed but not loading: a cloned repo's skills before `baton trust`, or a deleted folder
  for (const s of installed.filter((x) => x.missing || !x.trusted))
    log(
      `  ${c.bold(s.name.padEnd(18))} ${c.yellow(s.missing ? "folder missing: baton skills update or remove it" : `not trusted${s.modified ? " (modified locally)" : ""}: run baton trust to load it`)}${c.dim(` · ${s.scope} · ${sourceLabel(s.entry)}`)}`,
    )
}
