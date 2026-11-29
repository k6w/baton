/**
 * `baton team export <name> [-o file]` and `baton team import <file>`: a saved team, its roles,
 * skills and agent profiles as one portable JSON file (secrets redacted), and back.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { applyTeamImport, describeTeamImport, exportTeam, parseTeamFile, serializeTeamFile } from "@batonsh/kernel"
import { confirm, type SkillArgs } from "./skills.ts"
import { c } from "./style.ts"

export const TEAM_USAGE = "usage: baton team export <name> [-o file] · baton team import <file> [--yes]"

export async function cmdTeam(root: string, args: SkillArgs, log: (s: string) => void = console.log): Promise<void> {
  const [sub, arg] = args._
  if (sub === "export") {
    if (!arg) throw new Error(TEAM_USAGE)
    const file = exportTeam(root, arg)
    const text = serializeTeamFile(file)
    const out = typeof args.flags.output === "string" ? args.flags.output : undefined
    if (!out) {
      process.stdout.write(text)
      return
    }
    writeFileSync(resolve(out), text)
    log(
      `${c.green("✓")} ${out}: team ${file.name} · ${Object.keys(file.roles).length} role(s) · ${file.skills.length} skill(s)${file.config.agents ? ` · ${Object.keys(file.config.agents).length} agent profile(s), secrets redacted` : ""}`,
    )
    for (const n of file.notes ?? []) log(c.dim(`  note: ${n}`))
    return
  }
  if (sub === "import") {
    if (!arg) throw new Error(TEAM_USAGE)
    const path = resolve(arg)
    const team = parseTeamFile(readFileSync(path, "utf8"))
    log(`${c.bold("Import")} ${c.dim(path)}`)
    for (const l of describeTeamImport(team, root)) log(l)
    log(c.dim("Skills and roles are instructions for agents; Baton never runs skill scripts. Commands in the file wait for baton trust."))
    if (!(await confirm(args, "Import?", log))) return log("not imported")
    const done = await applyTeamImport(team, root, path)
    log(`${c.green("✓")} ${done.join(" · ")}\n${c.dim(`/team ${team.name} [task] starts it`)}`)
    return
  }
  throw new Error(TEAM_USAGE)
}
